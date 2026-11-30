import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  BrowserWindow,
  Menu,
  Notification,
  app,
  globalShortcut,
  ipcMain,
  nativeTheme,
  powerMonitor,
  safeStorage,
  session,
  shell,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
} from "electron";
import { createSseParser } from "@pc/client";
import { OfflineEngine } from "@pc/offline";
import { THEME_PREFERENCES, type ThemePreference } from "@pc/shared-types";
import { IPC, type AuthResult } from "../shared/ipc.ts";

// The API URL is main-process configuration; it is never baked into the renderer bundle.
const API_URL = (process.env.PC_API_URL ?? process.env.PC_DEFAULT_API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
const DEV_URL = process.env.PC_RENDERER_URL; // set by scripts/dev.mjs
const RENDERER_FILE = join(__dirname, "../renderer/index.html");
const QUICK_CAPTURE_ACCELERATOR = "CommandOrControl+Shift+Space";

let win: BrowserWindow | null = null;

// ── Secure session storage ──────────────────────────────────────────────────
// The bearer token is encrypted with the OS keystore (DPAPI on Windows) and only ever lives in
// this process. If OS encryption is unavailable we keep it in memory rather than write plaintext.

const dataDir = () => {
  const dir = app.getPath("userData");
  mkdirSync(dir, { recursive: true });
  return dir;
};
const tokenFile = () => join(dataDir(), "session.bin");
let token: string | null = null;

function loadToken() {
  try {
    if (safeStorage.isEncryptionAvailable() && existsSync(tokenFile())) {
      token = safeStorage.decryptString(readFileSync(tokenFile()));
    }
  } catch {
    token = null;
  }
}
function saveToken(value: string | null) {
  token = value;
  try {
    if (!value) rmSync(tokenFile(), { force: true });
    else if (safeStorage.isEncryptionAvailable()) writeFileSync(tokenFile(), safeStorage.encryptString(value));
  } catch {
    /* fall back to in-memory only */
  }
}

function clientId(): string {
  const file = join(dataDir(), "client-id");
  try {
    return readFileSync(file, "utf8").trim();
  } catch {
    const id = `desktop-${randomUUID()}`;
    writeFileSync(file, id);
    return id;
  }
}

// ── Offline store ───────────────────────────────────────────────────────────
// One SQLite file per account. Queued changes survive restarts and sign-out, and replay the next
// time the same account signs in on this computer.

let engine: OfflineEngine | null = null;
let engineDb: DatabaseSync | null = null;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const lastUserFile = () => join(dataDir(), "last-user");

function openEngine(userId: string) {
  if (!UUID_RE.test(userId)) return;
  closeEngine();
  engineDb = new DatabaseSync(join(dataDir(), `offline-${userId.toLowerCase()}.db`));
  engine = new OfflineEngine(engineDb, callApi, (state) => {
    if (win && !win.isDestroyed()) win.webContents.send(IPC.offlineState, state);
  });
  writeFileSync(lastUserFile(), userId);
  void engine.flush(); // replay anything left from a previous session
}

function closeEngine() {
  engine?.dispose();
  engine = null;
  engineDb?.close();
  engineDb = null;
}

function restoreEngine() {
  try {
    if (token) openEngine(readFileSync(lastUserFile(), "utf8").trim());
  } catch {
    /* first run or signed out */
  }
}

// ── API proxy ───────────────────────────────────────────────────────────────

const ALLOWED_METHODS = new Set(["GET", "POST", "PATCH", "DELETE"]);
// Auth endpoints that return tokens have dedicated handlers so tokens never reach the renderer.
const BLOCKED_PATHS = /^\/v1\/auth\/(login|register)\b/;
const PATH_RE = /^\/v1\/[A-Za-z0-9\-_/]*(\?[A-Za-z0-9\-_=&.%:+]*)?$/;

async function callApi(method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { "x-pc-client-id": cid };
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    return { status: 0, body: null };
  }
  const text = await res.text();
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }
  if (res.status === 401 && token && !path.startsWith("/v1/auth/")) saveToken(null);
  return { status: res.status, body: parsed };
}

/** Only our own renderer may use the bridge (defends against a navigated or injected frame). */
function trusted(e: IpcMainInvokeEvent | IpcMainEvent): boolean {
  const url = e.senderFrame?.url ?? "";
  if (e.sender !== win?.webContents) return false;
  return DEV_URL ? url.startsWith(DEV_URL) : url.startsWith("file://");
}

let cid = "desktop";
let stream: AbortController | null = null;

function registerIpc() {
  ipcMain.handle(IPC.apiRequest, async (e, method: unknown, path: unknown, body: unknown) => {
    if (!trusted(e)) return { status: 403, body: { error: "forbidden", message: "Untrusted sender" } };
    if (typeof method !== "string" || !ALLOWED_METHODS.has(method)) return { status: 400, body: { error: "bad_request", message: "Method not allowed" } };
    if (typeof path !== "string" || !PATH_RE.test(path) || path.includes("..") || BLOCKED_PATHS.test(path)) {
      return { status: 400, body: { error: "bad_request", message: "Path not allowed" } };
    }
    if (engine) return engine.request(method, path, body);
    const res = await callApi(method, path, body);
    // Signed in before the offline store existed (or first run after upgrade): open it now.
    const id = (res.body as { user?: { id?: string } } | null)?.user?.id;
    if (path === "/v1/me" && res.status === 200 && typeof id === "string") {
      openEngine(id);
      return engine ? (engine as OfflineEngine).request(method, path, body) : res;
    }
    return res;
  });

  ipcMain.handle(IPC.offlineGetState, (e) => (trusted(e) && engine ? engine.state() : null));
  ipcMain.handle(IPC.offlineResolve, async (e, opId: unknown, action: unknown) => {
    if (!trusted(e) || !engine || !Number.isInteger(opId) || (action !== "retry" && action !== "discard")) return;
    await engine.resolve(opId as number, action);
  });
  ipcMain.on(IPC.offlineRetry, (e) => {
    if (trusted(e)) engine?.kick();
  });

  const authenticate = async (path: string, payload: Record<string, unknown>): Promise<AuthResult> => {
    const res = await callApi("POST", path, { ...payload, client: "desktop" });
    const b = res.body as { token?: string; user?: AuthResult["user"] } | null;
    if (res.status >= 200 && res.status < 300 && b?.token && b.user) {
      saveToken(b.token);
      openEngine(b.user.id);
      return { ok: true, user: b.user };
    }
    return { ok: false, status: res.status, body: res.body };
  };

  ipcMain.handle(IPC.login, async (e, email: unknown, password: unknown) => {
    if (!trusted(e) || typeof email !== "string" || typeof password !== "string") return { ok: false, status: 400 };
    return authenticate("/v1/auth/login", { email, password });
  });
  ipcMain.handle(IPC.register, async (e, input: unknown) => {
    if (!trusted(e) || typeof input !== "object" || !input) return { ok: false, status: 400 };
    const { email, password, displayName } = input as Record<string, unknown>;
    return authenticate("/v1/auth/register", { email, password, displayName });
  });
  ipcMain.handle(IPC.logout, async (e) => {
    if (!trusted(e)) return;
    stream?.abort();
    await callApi("POST", "/v1/auth/logout");
    saveToken(null);
    // Close (never delete) the store: unsynced changes stay on disk for this account's next sign-in.
    closeEngine();
    rmSync(lastUserFile(), { force: true });
  });

  ipcMain.on(IPC.streamOpen, (e) => {
    if (!trusted(e)) return;
    void openStream();
  });
  ipcMain.on(IPC.streamClose, (e) => {
    if (trusted(e)) stream?.abort();
  });

  ipcMain.on(IPC.setTheme, (e, pref: unknown) => {
    if (!trusted(e) || !(THEME_PREFERENCES as readonly unknown[]).includes(pref)) return;
    nativeTheme.themeSource = pref as ThemePreference;
    win?.setBackgroundColor(nativeTheme.shouldUseDarkColors ? "#17181b" : "#f6f7f9");
  });

  ipcMain.on(IPC.notify, (e, title: unknown, body: unknown) => {
    if (!trusted(e) || typeof title !== "string" || !Notification.isSupported()) return;
    new Notification({ title: title.slice(0, 120), body: typeof body === "string" ? body.slice(0, 400) : undefined }).show();
  });
}

/** Holds the SSE connection in the main process (it needs the token) and forwards events. */
async function openStream() {
  stream?.abort();
  const controller = new AbortController();
  stream = controller;
  const send = (channel: string, payload?: unknown) => {
    if (stream === controller && win && !win.isDestroyed()) win.webContents.send(channel, payload);
  };
  try {
    const res = await fetch(`${API_URL}/v1/sync/stream`, {
      headers: { authorization: `Bearer ${token ?? ""}`, accept: "text/event-stream" },
      signal: controller.signal,
    });
    if (!res.ok || !res.body) throw new Error(`stream ${res.status}`);
    const feed = createSseParser((event) => send(IPC.streamEvent, event));
    const decoder = new TextDecoder();
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) feed(decoder.decode(chunk, { stream: true }));
    throw new Error("stream ended");
  } catch {
    if (!controller.signal.aborted) send(IPC.streamError);
  }
}

// ── Window ──────────────────────────────────────────────────────────────────

function createWindow() {
  win = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 880,
    minHeight: 600,
    show: false,
    title: "Planner",
    icon: join(__dirname, "../../assets/icon.ico"),
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#17181b" : "#f6f7f9",
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, "../preload/index.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: true,
      additionalArguments: [`--pc-client-id=${cid}`],
    },
  });

  win.once("ready-to-show", () => win?.show());

  // Never open new Electron windows; send http(s) links to the user's browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  // The app window may only ever show the app.
  win.webContents.on("will-navigate", (e, url) => {
    const allowed = DEV_URL ? url.startsWith(DEV_URL) : url.startsWith("file://");
    if (!allowed) e.preventDefault();
  });

  if (DEV_URL) void win.loadURL(DEV_URL);
  else void win.loadFile(RENDERER_FILE);

  win.on("closed", () => {
    stream?.abort();
    win = null;
  });
}

function showAndFocus() {
  if (!win) createWindow();
  if (win?.isMinimized()) win.restore();
  win?.show();
  win?.focus();
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", showAndFocus);
  app.setAppUserModelId("com.personal.planner");

  void app.whenReady().then(() => {
    cid = clientId();
    loadToken();
    restoreEngine();
    powerMonitor.on("resume", () => engine?.kick());
    // Deny every web permission prompt (camera, geolocation, …); notifications go through main.
    session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
    if (!DEV_URL) Menu.setApplicationMenu(null);
    registerIpc();
    createWindow();

    const ok = globalShortcut.register(QUICK_CAPTURE_ACCELERATOR, () => {
      showAndFocus();
      win?.webContents.send(IPC.quickCapture);
    });
    if (!ok) console.warn(`Quick Capture shortcut ${QUICK_CAPTURE_ACCELERATOR} is in use by another app.`);
  });

  app.on("will-quit", () => {
    globalShortcut.unregisterAll();
    closeEngine();
  });
  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
  app.on("activate", showAndFocus);
}
