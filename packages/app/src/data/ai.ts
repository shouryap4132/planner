import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, NetworkError } from "@pc/client";
import { useToast } from "@pc/ui";
import { useApi } from "./api.tsx";

/** Every AI-related query lives under ["ai", …] so one invalidation refreshes them all. */
export const aiKeys = {
  all: ["ai"] as const,
  status: ["ai", "status"] as const,
  captures: (classId?: string) => ["ai", "captures", classId ?? "all"] as const,
  capture: (id: string) => ["ai", "capture", id] as const,
  review: (status: string) => ["ai", "review", status] as const,
  notifications: ["ai", "notifications"] as const,
  emails: (classId?: string) => ["ai", "emails", classId ?? "all"] as const,
  email: (id: string) => ["ai", "email", id] as const,
  conversations: ["ai", "conversations"] as const,
  messages: (id: string) => ["ai", "messages", id] as const,
  briefing: (kind: string) => ["ai", "briefing", kind] as const,
  priorities: ["ai", "priorities"] as const,
  automation: ["ai", "automation"] as const,
  jobs: ["ai", "jobs"] as const,
  connections: ["ai", "connections"] as const,
};

export const errorText = (e: unknown) =>
  e instanceof ApiError ? e.message : e instanceof NetworkError ? "You're offline. AI features need a connection." : "Something went wrong.";

export function useAiStatus() {
  const api = useApi();
  return useQuery({ queryKey: aiKeys.status, queryFn: () => api.ai.status(), refetchInterval: 60_000, retry: false });
}

export function useCapture(id: string | null) {
  const api = useApi();
  return useQuery({
    queryKey: aiKeys.capture(id ?? "none"),
    queryFn: () => api.ai.captures.get(id!),
    enabled: !!id,
    // Poll while Claude is reading it; stop once there's a preview or an error.
    refetchInterval: (q) => (q.state.data?.status === "processing" ? 1200 : false),
  });
}

export function useCaptures(classId?: string) {
  const api = useApi();
  return useQuery({ queryKey: aiKeys.captures(classId), queryFn: () => api.ai.captures.list(classId) });
}

export function useReview(status: "pending" | "approved" | "rejected" = "pending") {
  const api = useApi();
  return useQuery({ queryKey: aiKeys.review(status), queryFn: () => api.ai.review.list(status) });
}

export function useNotifications() {
  const api = useApi();
  return useQuery({ queryKey: aiKeys.notifications, queryFn: () => api.ai.notifications.list(), refetchInterval: 60_000 });
}

export function useEmails(classId?: string) {
  const api = useApi();
  return useQuery({ queryKey: aiKeys.emails(classId), queryFn: () => api.ai.emails.list({ classId }) });
}

export function useEmail(id: string | null) {
  const api = useApi();
  return useQuery({ queryKey: aiKeys.email(id ?? "none"), queryFn: () => api.ai.emails.get(id!), enabled: !!id });
}

export function useConversations() {
  const api = useApi();
  return useQuery({ queryKey: aiKeys.conversations, queryFn: () => api.ai.chat.conversations() });
}

export function useMessages(id: string | null) {
  const api = useApi();
  return useQuery({ queryKey: aiKeys.messages(id ?? "none"), queryFn: () => api.ai.chat.messages(id!), enabled: !!id });
}

export function useBriefing(kind: "daily" | "weekly") {
  const api = useApi();
  return useQuery({ queryKey: aiKeys.briefing(kind), queryFn: () => api.ai.briefings.latest(kind) });
}

export function usePriorities() {
  const api = useApi();
  return useQuery({ queryKey: aiKeys.priorities, queryFn: () => api.ai.priorities() });
}

export function useAutomation() {
  const api = useApi();
  return useQuery({ queryKey: aiKeys.automation, queryFn: () => api.ai.automation.get() });
}

export function useJobs() {
  const api = useApi();
  return useQuery({ queryKey: aiKeys.jobs, queryFn: () => api.ai.jobs.list(), refetchInterval: 15_000 });
}

export function useConnections() {
  const api = useApi();
  return useQuery({ queryKey: aiKeys.connections, queryFn: () => api.integrations.list(), refetchInterval: 30_000 });
}

/** Mutation helper: toasts errors and refreshes all AI data afterwards. */
export function useAiMutation<TVars, TResult>(fn: (vars: TVars) => Promise<TResult>, opts: { success?: (r: TResult) => string | null } = {}) {
  const qc = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: fn,
    onSuccess: (r) => {
      const msg = opts.success?.(r);
      if (msg) toast({ tone: "success", message: msg });
    },
    onError: (e) => toast({ tone: "danger", message: errorText(e) }),
    onSettled: () => qc.invalidateQueries({ queryKey: aiKeys.all }),
  });
}
