import { useMemo, useState, type ReactNode } from "react";
import { CalendarDays, CalendarPlus, GraduationCap, Inbox as InboxIcon, ListTodo, Monitor, Moon, NotebookPen, Plus, Search, Settings, Sparkles, Sun, Sunrise } from "lucide-react";
import { useLocation } from "wouter";
import { Dialog, Kbd, cn } from "@pc/ui";
import { useClassCapture } from "../components/Capture.tsx";
import { useComposer } from "../components/editors.tsx";
import { useAssignments, useClasses } from "../data/queries.ts";
import { useTheme } from "../theme.tsx";

interface Command {
  id: string;
  label: string;
  hint?: string;
  icon: ReactNode;
  run: () => void;
}

export function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [, navigate] = useLocation();
  const composer = useComposer();
  const capture = useClassCapture();
  const { setPreference } = useTheme();
  const assignments = useAssignments();
  const classes = useClasses();
  const [q, setQ] = useState("");
  const [index, setIndex] = useState(0);

  const commands = useMemo<Command[]>(() => {
    const base: Command[] = [
      { id: "new-a", label: "New assignment", hint: "N", icon: <Plus className="size-4" />, run: () => composer.assignment() },
      { id: "new-e", label: "New event", hint: "E", icon: <CalendarPlus className="size-4" />, run: () => composer.event() },
      { id: "new-c", label: "New class", icon: <GraduationCap className="size-4" />, run: () => composer.klass() },
      { id: "go-today", label: "Go to Today", icon: <Sunrise className="size-4" />, run: () => navigate("/") },
      { id: "go-cal", label: "Go to Calendar", icon: <CalendarDays className="size-4" />, run: () => navigate("/calendar") },
      { id: "go-tasks", label: "Go to Tasks", icon: <ListTodo className="size-4" />, run: () => navigate("/tasks") },
      { id: "go-classes", label: "Go to Classes", icon: <GraduationCap className="size-4" />, run: () => navigate("/classes") },
      { id: "capture", label: "Class Capture: tell Claude what happened in class", hint: "C", icon: <NotebookPen className="size-4" />, run: () => capture.open() },
      { id: "go-assistant", label: "Ask the assistant", icon: <Sparkles className="size-4" />, run: () => navigate("/assistant") },
      { id: "go-inbox", label: "Go to Inbox", icon: <InboxIcon className="size-4" />, run: () => navigate("/inbox") },
      { id: "go-settings", label: "Open Settings", icon: <Settings className="size-4" />, run: () => navigate("/settings") },
      { id: "t-light", label: "Theme: Light", icon: <Sun className="size-4" />, run: () => setPreference("light") },
      { id: "t-dark", label: "Theme: Dark", icon: <Moon className="size-4" />, run: () => setPreference("dark") },
      { id: "t-system", label: "Theme: Match system", icon: <Monitor className="size-4" />, run: () => setPreference("system") },
    ];
    const items: Command[] = [
      ...(classes.data ?? []).map((c) => ({
        id: `c-${c.id}`,
        label: c.name,
        hint: "Class",
        icon: <span className="ml-1 size-2.5 rounded-full" style={{ background: c.color }} />,
        run: () => navigate(`/classes/${c.id}`),
      })),
      ...(assignments.data ?? [])
        .filter((a) => a.status !== "done")
        .map((a) => ({ id: `a-${a.id}`, label: a.title, hint: "Task", icon: <ListTodo className="size-4" />, run: () => composer.assignment(a) })),
    ];
    const needle = q.trim().toLowerCase();
    if (!needle) return base;
    return [...base, ...items].filter((c) => c.label.toLowerCase().includes(needle)).slice(0, 30);
  }, [q, classes.data, assignments.data, composer, capture, navigate, setPreference]);

  const run = (c: Command | undefined) => {
    if (!c) return;
    onClose();
    setQ("");
    c.run();
  };

  return (
    <Dialog open={open} onClose={onClose} placement="top" className="max-w-lg">
      <div className="-mx-5 -my-3 flex flex-col">
        <div className="flex items-center gap-2 border-b border-border px-4">
          <Search className="size-4 text-fg-subtle" />
          <input
            data-autofocus
            value={q}
            onChange={(e) => (setQ(e.target.value), setIndex(0))}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") (e.preventDefault(), setIndex((i) => Math.min(i + 1, commands.length - 1)));
              else if (e.key === "ArrowUp") (e.preventDefault(), setIndex((i) => Math.max(i - 1, 0)));
              else if (e.key === "Enter") (e.preventDefault(), run(commands[index]));
            }}
            placeholder="Search tasks and classes, or type a command…"
            aria-label="Command"
            className="h-12 flex-1 bg-transparent text-[15px] outline-none placeholder:text-fg-subtle"
          />
          <Kbd>Esc</Kbd>
        </div>
        <ul role="listbox" className="max-h-80 overflow-y-auto p-2">
          {commands.length === 0 && <li className="px-3 py-6 text-center text-sm text-fg-muted">No matches</li>}
          {commands.map((c, i) => (
            <li key={c.id} role="option" aria-selected={i === index}>
              <button
                onMouseMove={() => setIndex(i)}
                onClick={() => run(c)}
                className={cn("flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm", i === index ? "bg-accent-soft text-fg" : "text-fg-muted")}
              >
                <span className="grid w-5 place-items-center">{c.icon}</span>
                <span className="flex-1 truncate">{c.label}</span>
                {c.hint && <span className="text-xs text-fg-subtle">{c.hint}</span>}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </Dialog>
  );
}
