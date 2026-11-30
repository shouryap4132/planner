import { useEffect, useState, type ReactNode } from "react";
import { CalendarDays, GraduationCap, Inbox as InboxIcon, ListTodo, NotebookPen, Plus, Search, Settings as SettingsIcon, Sparkles, Sunrise } from "lucide-react";
import { Link, Route, Switch, useLocation } from "wouter";
import { Kbd, cn } from "@pc/ui";
import { useClassCapture } from "../components/Capture.tsx";
import { useComposer } from "../components/editors.tsx";
import { useAiStatus } from "../data/ai.ts";
import { useClasses } from "../data/queries.ts";
import { useOffline } from "../data/offline.tsx";
import { useConnection } from "../data/sync.tsx";
import { modKey, usePlatform } from "../platform.tsx";
import { Assistant } from "../screens/Assistant.tsx";
import { Calendar } from "../screens/Calendar.tsx";
import { Inbox } from "../screens/Inbox.tsx";
import { ClassDetail, Classes } from "../screens/Classes.tsx";
import { Settings } from "../screens/Settings.tsx";
import { Tasks } from "../screens/Tasks.tsx";
import { Today } from "../screens/Today.tsx";
import { CommandPalette } from "./CommandPalette.tsx";

const NAV = [
  { href: "/", label: "Today", icon: Sunrise },
  { href: "/calendar", label: "Calendar", icon: CalendarDays },
  { href: "/tasks", label: "Tasks", icon: ListTodo },
  { href: "/classes", label: "Classes", icon: GraduationCap },
  { href: "/assistant", label: "Assistant", icon: Sparkles },
  { href: "/inbox", label: "Inbox", icon: InboxIcon },
] as const;

const isTyping = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName));

export function AppShell() {
  const [paletteOpen, setPaletteOpen] = useState(false);
  const composer = useComposer();
  const capture = useClassCapture();
  const platform = usePlatform();
  const [, navigate] = useLocation();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((o) => !o);
        return;
      }
      // Ctrl+1…6 switch sections in the desktop app (browsers reserve these for tabs).
      if (mod && platform.kind === "desktop" && /^[1-6]$/.test(e.key)) {
        e.preventDefault();
        navigate(NAV[Number(e.key) - 1]!.href);
        return;
      }
      if (mod || e.altKey || isTyping(e.target) || document.querySelector('[role="dialog"]')) return;
      if (e.key === "n") (e.preventDefault(), composer.assignment());
      else if (e.key === "e") (e.preventDefault(), composer.event());
      else if (e.key === "c") (e.preventDefault(), capture.open());
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [composer, capture, navigate, platform.kind]);

  // Desktop global shortcut (works even when the window is hidden).
  useEffect(() => platform.onQuickCapture?.(() => composer.assignment()), [platform, composer]);

  return (
    <div className="flex h-full">
      <Sidebar onSearch={() => setPaletteOpen(true)} />
      <main className="min-w-0 flex-1 overflow-y-auto pb-20 md:pb-0">
        <Switch>
          <Route path="/" component={Today} />
          <Route path="/calendar" component={Calendar} />
          <Route path="/tasks" component={() => <Tasks />} />
          <Route path="/classes" component={Classes} />
          <Route path="/classes/:id" component={ClassDetail} />
          <Route path="/settings" component={Settings} />
          <Route path="/assistant/:classId?" component={Assistant} />
          <Route path="/inbox" component={Inbox} />
          <Route>
            <Today />
          </Route>
        </Switch>
      </main>
      <MobileTabs onAdd={() => composer.assignment()} />
      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
    </div>
  );
}

function NavLink({ href, children, className }: { href: string; children: ReactNode; className?: string }) {
  const [location] = useLocation();
  const active = href === "/" ? location === "/" : location.startsWith(href);
  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className={cn(
        "flex h-8 items-center gap-2.5 rounded-lg px-2.5 text-[13px] font-medium transition-colors",
        active ? "bg-surface-3 text-fg" : "text-fg-muted hover:bg-surface-3/60 hover:text-fg",
        className,
      )}
    >
      {children}
    </Link>
  );
}

function Sidebar({ onSearch }: { onSearch: () => void }) {
  const classes = useClasses();
  const connection = useConnection();
  const capture = useClassCapture();
  const status = useAiStatus();
  const inboxCount = (status.data?.pendingReview ?? 0) + (status.data?.unreadNotifications ?? 0);
  return (
    <aside className="hidden w-60 shrink-0 flex-col border-r border-border bg-surface-2/60 px-3 py-4 md:flex">
      <div className="mb-4 flex items-center gap-2 px-2">
        <div className="grid size-7 place-items-center rounded-lg bg-accent text-accent-fg">
          <CalendarDays className="size-4" />
        </div>
        <span className="text-sm font-semibold tracking-tight">Planner</span>
      </div>
      <button
        onClick={onSearch}
        className="mb-4 flex h-8 items-center gap-2 rounded-lg border border-border bg-surface px-2.5 text-[13px] text-fg-subtle shadow-soft transition-colors hover:text-fg-muted"
      >
        <Search className="size-3.5" />
        <span className="flex-1 text-left">Search</span>
        <Kbd>{modKey()}</Kbd>
        <Kbd>K</Kbd>
      </button>
      <button
        onClick={() => capture.open()}
        className="mb-4 flex h-8 items-center gap-2 rounded-lg bg-accent-soft px-2.5 text-[13px] font-medium text-accent transition-colors hover:bg-accent hover:text-accent-fg"
      >
        <NotebookPen className="size-3.5" />
        <span className="flex-1 text-left">Class Capture</span>
        <Kbd className="border-transparent bg-transparent text-current">C</Kbd>
      </button>
      <nav className="flex flex-col gap-0.5">
        {NAV.map(({ href, label, icon: Icon }) => (
          <NavLink key={href} href={href}>
            <Icon className="size-4" />
            <span className="flex-1">{label}</span>
            {href === "/inbox" && inboxCount > 0 && (
              <span className="rounded-full bg-accent px-1.5 text-[11px] font-semibold text-accent-fg" aria-label={`${inboxCount} new`}>
                {inboxCount}
              </span>
            )}
          </NavLink>
        ))}
      </nav>
      {!!classes.data?.length && (
        <>
          <p className="mt-6 mb-1 px-2.5 text-[11px] font-semibold tracking-wide text-fg-subtle uppercase">Classes</p>
          <nav className="flex flex-col gap-0.5 overflow-y-auto">
            {classes.data
              .filter((c) => !c.archived)
              .map((c) => (
                <NavLink key={c.id} href={`/classes/${c.id}`}>
                  <span className="size-2 rounded-full" style={{ background: c.color }} />
                  <span className="truncate">{c.name}</span>
                </NavLink>
              ))}
          </nav>
        </>
      )}
      <div className="mt-auto flex flex-col gap-0.5 pt-4">
        <NavLink href="/settings">
          <SettingsIcon className="size-4" />
          Settings
        </NavLink>
        <SyncStatus connection={connection} />
      </div>
    </aside>
  );
}

/** One status line combining the live stream with the desktop's offline outbox. */
export function syncSummary(connection: ReturnType<typeof useConnection>, offline: ReturnType<typeof useOffline>["state"]) {
  const n = offline?.pending ?? 0;
  const changes = `${n} change${n === 1 ? "" : "s"}`;
  if (offline?.issues.length) return { tone: "danger", text: `${offline.issues.length} to review`, review: true } as const;
  if (offline && !offline.online) return { tone: "danger", text: n ? `Offline · ${changes} saved` : "Offline · working locally" } as const;
  if (n) return { tone: "warning", text: `Syncing ${changes}…` } as const;
  if (connection === "live") return { tone: "success", text: "Synced" } as const;
  if (connection === "offline") return { tone: "danger", text: "Offline" } as const;
  return { tone: "warning", text: "Connecting…" } as const;
}

function SyncStatus({ connection }: { connection: ReturnType<typeof useConnection> }) {
  const offline = useOffline();
  const platform = usePlatform();
  const s = syncSummary(connection, offline.state);
  const dot = cn("size-1.5 shrink-0 rounded-full", s.tone === "success" ? "bg-success" : s.tone === "danger" ? "bg-danger" : "animate-pulse bg-warning");
  const className = "flex items-center gap-2 rounded-md px-2.5 pt-2 text-left text-[11px] text-fg-subtle";
  if ("review" in s) {
    return (
      <button className={cn(className, "font-medium text-danger hover:underline")} onClick={offline.openReview}>
        <span className={dot} />
        {s.text}
      </button>
    );
  }
  return (
    <button
      className={className}
      title={offline.state?.lastSyncedAt ? `Last synced ${new Date(offline.state.lastSyncedAt).toLocaleString()}` : "Sync connection"}
      onClick={() => platform.offline?.retryNow()}
    >
      <span className={dot} />
      {s.text}
    </button>
  );
}

/** Phone navigation: thumb-reachable tab bar with a central add button. */
function MobileTabs({ onAdd }: { onAdd: () => void }) {
  const [location] = useLocation();
  const tabs = [NAV[0], NAV[1], null, NAV[2], NAV[4], NAV[5]] as const;
  return (
    <nav className="fixed inset-x-0 bottom-0 z-40 flex items-stretch border-t border-border bg-surface/85 pb-[env(safe-area-inset-bottom)] backdrop-blur-xl md:hidden">
      {tabs.map((t) =>
        t === null ? (
          <div key="add" className="flex flex-1 items-center justify-center">
            <button onClick={onAdd} aria-label="Add task" className="grid size-11 place-items-center rounded-full bg-accent text-accent-fg shadow-float active:scale-95">
              <Plus className="size-5" />
            </button>
          </div>
        ) : (
          <Link
            key={t.href}
            href={t.href}
            className={cn(
              "flex flex-1 flex-col items-center gap-0.5 py-2 text-[10px] font-medium",
              (t.href === "/" ? location === "/" : location.startsWith(t.href)) ? "text-accent" : "text-fg-subtle",
            )}
          >
            <t.icon className="size-5" />
            {t.label}
          </Link>
        ),
      )}
    </nav>
  );
}
