import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, useContext, useState, type FormEvent, type ReactNode } from "react";
import { ApiError } from "@pc/client";
import type { UserDTO } from "@pc/shared-types";
import { Button, Field, Input, Spinner } from "@pc/ui";
import { useApi } from "./data/api.tsx";
import { qk } from "./data/queries.ts";
import { usePlatform } from "./platform.tsx";

const Ctx = createContext<{ user: UserDTO; signOut: () => Promise<void> } | null>(null);
export const useSession = () => {
  const v = useContext(Ctx);
  if (!v) throw new Error("AuthGate missing");
  return v;
};

export function AuthGate({ children }: { children: ReactNode }) {
  const api = useApi();
  const platform = usePlatform();
  const qc = useQueryClient();
  const me = useQuery({
    queryKey: qk.me,
    queryFn: async () => {
      try {
        return (await api.me()).user;
      } catch (e) {
        if (e instanceof ApiError && e.isUnauthorized) return null;
        throw e;
      }
    },
    retry: (n, e) => !(e instanceof ApiError) && n < 2,
    staleTime: Infinity,
  });

  if (me.isPending) {
    return (
      <div className="grid h-full place-items-center text-fg-subtle">
        <Spinner />
      </div>
    );
  }
  if (me.isError) {
    return (
      <div className="grid h-full place-items-center p-6 text-center">
        <div>
          <p className="font-medium">Can't reach your calendar server</p>
          <p className="mt-1 text-sm text-fg-muted">Check your connection; we'll keep trying.</p>
          <Button className="mt-4" onClick={() => me.refetch()}>
            Retry
          </Button>
        </div>
      </div>
    );
  }
  if (!me.data) return <SignIn />;

  const signOut = async () => {
    await platform.auth.logout().catch(() => {});
    qc.clear();
    qc.setQueryData(qk.me, null);
  };
  return <Ctx.Provider value={{ user: me.data, signOut }}>{children}</Ctx.Provider>;
}

function SignIn() {
  const platform = usePlatform();
  const qc = useQueryClient();
  const [mode, setMode] = useState<"signin" | "register">("signin");
  const [form, setForm] = useState({ email: "", password: "", displayName: "" });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const user =
        mode === "signin"
          ? await platform.auth.login(form.email, form.password)
          : await platform.auth.register(form);
      qc.setQueryData(qk.me, user);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? ((err.body as { details?: { message: string }[] })?.details?.[0]?.message ?? err.message)
          : "Can't reach the server.",
      );
    } finally {
      setBusy(false);
    }
  };

  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value });

  return (
    <div className="flex min-h-full items-center justify-center p-6">
      <div className="w-full max-w-sm animate-pop-in">
        <div className="mb-8 text-center">
          <div className="mx-auto mb-4 grid size-12 place-items-center rounded-2xl bg-accent text-accent-fg shadow-float">
            <svg viewBox="0 0 24 24" className="size-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <rect x="3.5" y="5" width="17" height="15" rx="3" />
              <path d="M3.5 10h17M8 3v4M16 3v4" />
            </svg>
          </div>
          <h1 className="text-xl font-semibold tracking-tight">{mode === "signin" ? "Welcome back" : "Create your account"}</h1>
          <p className="mt-1 text-sm text-fg-muted">Your calendar, classes and tasks, on every device.</p>
        </div>
        <form onSubmit={submit} className="flex flex-col gap-4 rounded-2xl border border-border bg-surface p-6 shadow-soft">
          {mode === "register" && (
            <Field label="Name">
              {(id) => <Input id={id} value={form.displayName} onChange={set("displayName")} autoComplete="name" required />}
            </Field>
          )}
          <Field label="Email">
            {(id) => <Input id={id} type="email" value={form.email} onChange={set("email")} autoComplete="email" required />}
          </Field>
          <Field label="Password" hint={mode === "register" ? "At least 10 characters." : undefined}>
            {(id) => (
              <Input
                id={id}
                type="password"
                value={form.password}
                onChange={set("password")}
                autoComplete={mode === "signin" ? "current-password" : "new-password"}
                required
              />
            )}
          </Field>
          {error && <p className="rounded-lg bg-danger-soft px-3 py-2 text-[13px] text-danger">{error}</p>}
          <Button type="submit" variant="primary" size="lg" loading={busy} className="mt-1 justify-center">
            {mode === "signin" ? "Sign in" : "Create account"}
          </Button>
        </form>
        <p className="mt-5 text-center text-[13px] text-fg-muted">
          {mode === "signin" ? "New here?" : "Already have an account?"}{" "}
          <button className="font-medium text-accent hover:underline" onClick={() => (setMode(mode === "signin" ? "register" : "signin"), setError(null))}>
            {mode === "signin" ? "Create an account" : "Sign in"}
          </button>
        </p>
      </div>
    </div>
  );
}
