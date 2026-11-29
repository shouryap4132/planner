import { and, asc, eq, gt, max } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { changeLog, type Database } from "@pc/database";
import type { ChangeDTO, ChangesResponse, SyncEntity } from "@pc/shared-types";
import { changesQuery } from "@pc/validation";
import { parse } from "../lib/validate.ts";

const PAGE = 500;
const HEARTBEAT_MS = 25_000;

export function registerSyncRoutes(app: FastifyInstance, db: Database) {
  const openStreams = new Set<() => void>();
  const latestSeq = async (userId: string) => {
    const [row] = await db.select({ seq: max(changeLog.seq) }).from(changeLog).where(eq(changeLog.userId, userId));
    return Number(row?.seq ?? 0);
  };

  /** Pull-based catch-up: everything that changed after `since`, oldest first. */
  app.get("/v1/sync/changes", async (req): Promise<ChangesResponse> => {
    const userId = req.auth!.user.id;
    const { since } = parse(changesQuery, req.query);
    const rows = await db
      .select()
      .from(changeLog)
      .where(and(eq(changeLog.userId, userId), gt(changeLog.seq, since)))
      .orderBy(asc(changeLog.seq))
      .limit(PAGE);
    const changes: ChangeDTO[] = rows.map((r) => ({
      seq: r.seq,
      entity: r.entity as SyncEntity,
      entityId: r.entityId,
      op: r.op as "upsert" | "delete",
      originClientId: r.originClientId,
      at: r.at.toISOString(),
    }));
    return { changes, latestSeq: changes.length === PAGE ? changes[PAGE - 1]!.seq : await latestSeq(userId) };
  });

  /** Server-Sent Events push channel. Each message is a ChangeDTO. */
  app.get("/v1/sync/stream", async (req, reply) => {
    const userId = req.auth!.user.id;
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });
    const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    send("hello", { latestSeq: await latestSeq(userId) });
    const unsubscribe = app.hub.subscribe(userId, (change) => send("change", change));
    const heartbeat = setInterval(() => res.write(": ping\n\n"), HEARTBEAT_MS);
    const close = () => {
      clearInterval(heartbeat);
      unsubscribe();
      openStreams.delete(end);
    };
    const end = () => {
      close();
      res.end();
    };
    openStreams.add(end);
    req.raw.on("close", close);
  });

  app.addHook("onClose", async () => {
    for (const end of [...openStreams]) end();
  });
}
