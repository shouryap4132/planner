import { useMutation, useQuery, useQueryClient, type QueryClient, type QueryKey } from "@tanstack/react-query";
import { ApiError, type Api } from "@pc/client";
import type { AssignmentDTO, CalendarEventDTO, ClassDTO, SyncEntity } from "@pc/shared-types";
import type { AssignmentCreate, ClassCreate, EventCreate } from "@pc/validation";
import { useToast } from "@pc/ui";
import { useApi } from "./api.tsx";
import { useConflicts } from "./conflicts.tsx";

export const qk = {
  me: ["me"] as const,
  preferences: ["preferences"] as const,
  classes: ["classes"] as const,
  assignments: ["assignments"] as const,
  events: ["events"] as const,
  eventRange: (from: Date, to: Date) => ["events", from.toISOString(), to.toISOString()] as const,
};

/** Which cached queries a server-side change to an entity invalidates. */
export const ENTITY_KEYS: Record<SyncEntity, QueryKey[]> = {
  class: [qk.classes],
  assignment: [qk.assignments],
  event: [qk.events],
  note: [["notes"]],
  preferences: [qk.preferences],
};

export const useClasses = () => {
  const api = useApi();
  return useQuery({ queryKey: qk.classes, queryFn: () => api.classes.list() });
};
export const useAssignments = () => {
  const api = useApi();
  return useQuery({ queryKey: qk.assignments, queryFn: () => api.assignments.list() });
};
export const useEventRange = (from: Date, to: Date) => {
  const api = useApi();
  return useQuery({ queryKey: qk.eventRange(from, to), queryFn: () => api.events.range(from, to) });
};

type Entity = "classes" | "assignments" | "events";
type DTOOf<E extends Entity> = E extends "classes" ? ClassDTO : E extends "assignments" ? AssignmentDTO : CalendarEventDTO;
type CreateOf<E extends Entity> = E extends "classes" ? ClassCreate : E extends "assignments" ? AssignmentCreate : EventCreate;

const LABEL: Record<Entity, string> = { classes: "class", assignments: "assignment", events: "event" };
const rootKey = (e: Entity): QueryKey => qk[e];

function patchCaches<T extends { id: string }>(qc: QueryClient, key: QueryKey, fn: (list: T[]) => T[]) {
  const snapshots = qc.getQueriesData<T[]>({ queryKey: key });
  for (const [k, list] of snapshots) if (list) qc.setQueryData<T[]>(k, fn(list));
  return () => snapshots.forEach(([k, list]) => qc.setQueryData(k, list));
}

const errorMessage = (e: unknown) =>
  e instanceof ApiError ? e.message : "You're offline. The change wasn't saved. Try again when connected.";

export function useCreate<E extends Entity>(entity: E) {
  const api = useApi() as Api;
  const qc = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: (input: CreateOf<E>) => (api[entity] as unknown as { create: (i: CreateOf<E>) => Promise<DTOOf<E>> }).create(input),
    onSuccess: (created) => {
      patchCaches<DTOOf<E>>(qc, rootKey(entity), (list) => (list.some((x) => x.id === created.id) ? list : [...list, created]));
      void qc.invalidateQueries({ queryKey: rootKey(entity) });
    },
    onError: (e) => toast({ tone: "danger", message: errorMessage(e) }),
  });
}

/**
 * Optimistic update with version-checked writes. On a 409 the optimistic value is rolled back
 * and the user decides between the latest server version and their edit; nothing is overwritten silently.
 */
export function useUpdate<E extends Entity>(entity: E) {
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const conflicts = useConflicts();
  const res = api[entity] as unknown as {
    update: (id: string, patch: Partial<DTOOf<E>>, v: number) => Promise<DTOOf<E>>;
  };

  const m = useMutation({
    mutationFn: (v: { item: DTOOf<E>; patch: Partial<DTOOf<E>> }) => res.update(v.item.id, v.patch, v.item.version),
    onMutate: async ({ item, patch }) => {
      await qc.cancelQueries({ queryKey: rootKey(entity) });
      return {
        rollback: patchCaches<DTOOf<E>>(qc, rootKey(entity), (list) =>
          list.map((x) => (x.id === item.id ? { ...x, ...patch } : x)),
        ),
      };
    },
    onError: (e, vars, ctx) => {
      ctx?.rollback();
      if (e instanceof ApiError && e.isConflict) {
        const current = (e.body as { current: DTOOf<E> }).current;
        conflicts.open({
          label: LABEL[entity],
          mine: vars.patch as Record<string, unknown>,
          current: current as unknown as Record<string, unknown>,
          applyMine: () => m.mutate({ item: current, patch: vars.patch }),
        });
      } else {
        toast({ tone: "danger", message: errorMessage(e) });
      }
    },
    onSuccess: (updated) =>
      patchCaches<DTOOf<E>>(qc, rootKey(entity), (list) => list.map((x) => (x.id === updated.id ? updated : x))),
    onSettled: () => qc.invalidateQueries({ queryKey: rootKey(entity) }),
  });
  return m;
}

export function useRemove<E extends Entity>(entity: E) {
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const conflicts = useConflicts();
  const res = api[entity] as unknown as { remove: (id: string, v: number) => Promise<void> };
  return useMutation({
    mutationFn: (item: DTOOf<E>) => res.remove(item.id, item.version),
    onMutate: async (item) => {
      await qc.cancelQueries({ queryKey: rootKey(entity) });
      return { rollback: patchCaches<DTOOf<E>>(qc, rootKey(entity), (list) => list.filter((x) => x.id !== item.id)) };
    },
    onError: (e, _item, ctx) => {
      ctx?.rollback();
      if (e instanceof ApiError && e.isConflict) {
        conflicts.open({
          label: LABEL[entity],
          mine: { deleted: true },
          current: (e.body as { current: Record<string, unknown> }).current,
          applyMine: () => {
            const current = (e.body as { current: DTOOf<E> }).current;
            void res.remove(current.id, current.version).then(() => qc.invalidateQueries({ queryKey: rootKey(entity) }));
          },
        });
      } else toast({ tone: "danger", message: errorMessage(e) });
    },
    onSuccess: () => toast({ message: `Deleted ${LABEL[entity]}` }),
    onSettled: () => qc.invalidateQueries({ queryKey: rootKey(entity) }),
  });
}
