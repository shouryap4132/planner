import type { ReactNode } from "react";
import { Monitor, Moon, Sun } from "lucide-react";
import type { ThemePreference } from "@pc/shared-types";
import { Badge, Button, Card, cn } from "@pc/ui";
import { useSession } from "../auth.tsx";
import { useOffline } from "../data/offline.tsx";
import { useConnection } from "../data/sync.tsx";
import { syncSummary } from "../shell/AppShell.tsx";
import { usePlatform } from "../platform.tsx";
import { useTheme } from "../theme.tsx";

const THEMES: { value: ThemePreference; label: string; icon: ReactNode }[] = [
  { value: "light", label: "Light", icon: <Sun className="size-4" /> },
  { value: "dark", label: "Dark", icon: <Moon className="size-4" /> },
  { value: "system", label: "System", icon: <Monitor className="size-4" /> },
];

/** Planned integrations, shown with honest status. None are connected until Phase 4 ships them. */
const INTEGRATIONS = [
  { name: "Main Gmail", detail: "Assignment and schedule emails" },
  { name: "School Gmail", detail: "Teacher and district announcements" },
  { name: "Palomar email", detail: "Provider to be verified before setup" },
  { name: "Poway Canvas (ICS)", detail: "Private feed URL, stored server-side" },
  { name: "Canvas API", detail: "Optional, richer assignment data" },
  { name: "Google Calendar", detail: "Optional two-way sync" },
];

export function Settings() {
  const { user, signOut } = useSession();
  const { preference, resolved, setPreference } = useTheme();
  const connection = useConnection();
  const platform = usePlatform();
  const offline = useOffline();
  const summary = syncSummary(connection, offline.state);
  const pending = (offline.state?.pending ?? 0) + (offline.state?.issues.length ?? 0);

  return (
    <div className="mx-auto max-w-2xl px-4 py-6 md:px-8 md:py-10">
      <h1 className="mb-6 text-2xl font-semibold tracking-tight">Settings</h1>

      <Section title="Appearance" description="System follows your Windows or browser setting automatically. Your choice syncs to all your devices.">
        <div role="radiogroup" aria-label="Theme" className="grid grid-cols-3 gap-3">
          {THEMES.map((t) => (
            <button
              key={t.value}
              role="radio"
              aria-checked={preference === t.value}
              onClick={() => setPreference(t.value)}
              className={cn(
                "group flex flex-col gap-2 rounded-xl border p-2 text-left transition-all",
                preference === t.value ? "border-accent ring-3 ring-accent/20" : "border-border hover:border-border-strong",
              )}
            >
              <ThemePreview mode={t.value} />
              <span className="flex items-center gap-1.5 px-1 pb-0.5 text-[13px] font-medium">
                {t.icon}
                {t.label}
              </span>
            </button>
          ))}
        </div>
        {preference === "system" && <p className="mt-3 text-xs text-fg-muted">Currently {resolved}.</p>}
      </Section>

      <Section title="Account">
        <Row label="Name" value={user.displayName} />
        <Row label="Email" value={user.email} />
        <Row
          label="Sync"
          value={
            <span className="flex items-center gap-2">
              <span className={cn("size-2 rounded-full", summary.tone === "success" ? "bg-success" : summary.tone === "danger" ? "bg-danger" : "bg-warning")} />
              {summary.text} · {platform.kind === "desktop" ? "Windows app" : "Web"}
            </span>
          }
        />
        {offline.state && (
          <Row
            label="Last synced"
            value={offline.state.lastSyncedAt ? new Date(offline.state.lastSyncedAt).toLocaleString() : "Not yet"}
          />
        )}
        {platform.kind === "desktop" && (
          <p className="pt-3 text-xs text-fg-muted">
            This computer keeps a local copy of your data so the app works offline. Changes you make offline are saved here
            and sync automatically when you reconnect.
          </p>
        )}
        {pending > 0 && (
          <p className="mt-3 rounded-lg bg-warning-soft px-3 py-2 text-[13px] text-fg">
            {pending} change{pending === 1 ? " hasn't" : "s haven't"} synced yet. If you sign out, they stay saved on this computer
            and sync the next time you sign in to this account here.
          </p>
        )}
        <div className="pt-3">
          <Button variant="danger" onClick={() => void signOut()}>
            Sign out
          </Button>
        </div>
      </Section>

      <Section title="Integrations" description="Connections are built in Phase 4. Credentials and private feed URLs will be stored encrypted on the server, never in the app.">
        <div className="divide-y divide-border">
          {INTEGRATIONS.map((i) => (
            <div key={i.name} className="flex items-center justify-between py-2.5">
              <div>
                <p className="text-sm">{i.name}</p>
                <p className="text-xs text-fg-muted">{i.detail}</p>
              </div>
              <Badge>Not available yet</Badge>
            </div>
          ))}
        </div>
      </Section>
    </div>
  );
}

function Section({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <Card className="mb-5 p-5">
      <h2 className="text-[15px] font-semibold tracking-tight">{title}</h2>
      {description && <p className="mt-1 text-[13px] text-fg-muted">{description}</p>}
      <div className="mt-4">{children}</div>
    </Card>
  );
}

function Row({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex items-center justify-between border-b border-border py-2.5 text-sm last:border-0">
      <span className="text-fg-muted">{label}</span>
      <span className="text-right">{value}</span>
    </div>
  );
}

/** Miniature window rendered with fixed palettes so each option previews itself regardless of the current theme. */
function ThemePreview({ mode }: { mode: ThemePreference }) {
  const light = { bg: "#f6f7f9", panel: "#ffffff", line: "#e3e5ea", accent: "#3b82f6" };
  const dark = { bg: "#17181b", panel: "#212226", line: "#34363c", accent: "#5b9cff" };
  const pane = (p: typeof light, clip?: string) => (
    <div className="absolute inset-0 flex gap-1.5 p-1.5" style={{ background: p.bg, clipPath: clip }}>
      <div className="w-1/4 rounded" style={{ background: p.panel }} />
      <div className="flex flex-1 flex-col gap-1 rounded p-1.5" style={{ background: p.panel }}>
        <div className="h-1.5 w-1/2 rounded-full" style={{ background: p.accent }} />
        <div className="h-1 w-3/4 rounded-full" style={{ background: p.line }} />
        <div className="h-1 w-2/3 rounded-full" style={{ background: p.line }} />
      </div>
    </div>
  );
  return (
    <div className="relative aspect-[16/10] overflow-hidden rounded-lg border border-border">
      {mode === "dark" ? pane(dark) : pane(light)}
      {mode === "system" && pane(dark, "polygon(100% 0, 100% 100%, 0 100%)")}
    </div>
  );
}
