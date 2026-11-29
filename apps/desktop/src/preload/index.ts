import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import type { StreamEvent } from "@pc/client";
import type { OfflineState } from "@pc/shared-types";
import { IPC, type DesktopBridge } from "../shared/ipc.ts";

const listen = <T>(channel: string, cb: (payload: T) => void) => {
  const handler = (_e: IpcRendererEvent, payload: T) => cb(payload);
  ipcRenderer.on(channel, handler);
  return () => void ipcRenderer.removeListener(channel, handler);
};

const clientIdArg = process.argv.find((a) => a.startsWith("--pc-client-id="));

const bridge: DesktopBridge = {
  api: { request: (method, path, body) => ipcRenderer.invoke(IPC.apiRequest, method, path, body) },
  auth: {
    login: (email, password) => ipcRenderer.invoke(IPC.login, email, password),
    register: (input) => ipcRenderer.invoke(IPC.register, input),
    logout: () => ipcRenderer.invoke(IPC.logout),
  },
  stream: {
    open: () => ipcRenderer.send(IPC.streamOpen),
    close: () => ipcRenderer.send(IPC.streamClose),
    onEvent: (cb) => listen<StreamEvent>(IPC.streamEvent, cb),
    onError: (cb) => listen<void>(IPC.streamError, () => cb()),
  },
  setTheme: (pref) => ipcRenderer.send(IPC.setTheme, pref),
  notify: (title, body) => ipcRenderer.send(IPC.notify, title, body),
  onQuickCapture: (cb) => listen<void>(IPC.quickCapture, () => cb()),
  offline: {
    getState: () => ipcRenderer.invoke(IPC.offlineGetState),
    onState: (cb) => listen<OfflineState>(IPC.offlineState, cb),
    resolve: (opId, action) => ipcRenderer.invoke(IPC.offlineResolve, opId, action),
    retryNow: () => ipcRenderer.send(IPC.offlineRetry),
  },
  clientId: clientIdArg ? clientIdArg.slice("--pc-client-id=".length) : "desktop",
};

contextBridge.exposeInMainWorld("pc", bridge);
