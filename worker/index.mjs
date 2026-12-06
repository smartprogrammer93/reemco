#!/usr/bin/env node
// Reemco catalog ingest worker — the pg-boss consumer for the catalog Postgres.
//
// Runs as the `ingest` service in infra/compose.prod.yml, built from the
// `ingest` target of infra/Dockerfile at the same commit as the app image.
// Retailer fetches happen here and only here, never in a shopper request
// (Recovery Plan §3.1). The per-retailer ingesters land in P1.2; until then
// every job is acknowledged after it is logged.
//
//   node index.mjs                 # consume the queue (container default)
//   node index.mjs --check         # connect + migrate the queue schema, exit
//   node index.mjs --enqueue test  # enqueue one job of a given type, exit
//
// Env: DATABASE_URL (required), REEMCO_INGEST_QUEUE (default `ingest`),
// REEMCO_INGEST_HEARTBEAT (default /data/ingest/heartbeat.json).
import fs from "node:fs";
import path from "node:path";
import { PgBoss } from "pg-boss";

const QUEUE = process.env.REEMCO_INGEST_QUEUE || "ingest";
const HEARTBEAT =
  process.env.REEMCO_INGEST_HEARTBEAT || "/data/ingest/heartbeat.json";
const DATABASE_URL = process.env.DATABASE_URL || "";

const now = () => new Date().toISOString();
const log = (msg, extra = {}) =>
  console.log(JSON.stringify({ ts: now(), msg, ...extra }));

// Durable liveness marker for the box/board: written atomically (tmp + rename)
// so a reader never sees a half-written file.
function heartbeat(extra = {}) {
  try {
    fs.mkdirSync(path.dirname(HEARTBEAT), { recursive: true });
    const tmp = `${HEARTBEAT}.${process.pid}.tmp`;
    fs.writeFileSync(
      tmp,
      JSON.stringify({ pid: process.pid, queue: QUEUE, ts: now(), ...extra }),
    );
    fs.renameSync(tmp, HEARTBEAT);
  } catch (err) {
    log("heartbeat-write-failed", { error: String(err) });
  }
}

async function main() {
  if (!DATABASE_URL) {
    log("fatal", { error: "DATABASE_URL is not set" });
    process.exit(1);
  }

  const mode = process.argv[2] || "";
  const boss = new PgBoss({
    connectionString: DATABASE_URL,
    application_name: "reemco-ingest",
  });
  boss.on("error", (err) => log("queue-error", { error: String(err) }));

  await boss.start();
  await boss.createQueue(QUEUE);

  if (mode === "--check") {
    log("db-ok", { queue: QUEUE });
    await boss.stop({ graceful: false });
    return;
  }

  if (mode === "--enqueue") {
    const data = { type: process.argv[3] || "test", at: now(), source: "cli" };
    const id = await boss.send(QUEUE, data);
    log("enqueued", { id, queue: QUEUE, data });
    await boss.stop({ graceful: false });
    return;
  }

  log("worker-started", { queue: QUEUE });
  heartbeat({ state: "idle" });

  await boss.work(
    QUEUE,
    { batchSize: 1, pollingIntervalSeconds: 2 },
    async ([job]) => {
      const started = Date.now();
      log("job-consumed", { id: job.id, name: job.name, data: job.data });
      heartbeat({ state: "working", lastJobId: job.id, lastJobAt: now() });
      log("job-done", { id: job.id, ms: Date.now() - started });
      heartbeat({ state: "idle", lastJobId: job.id, lastJobAt: now() });
    },
  );

  const stop = async (signal) => {
    log("worker-stopping", { signal });
    await boss.stop({ graceful: true, timeout: 30000 });
    process.exit(0);
  };
  process.on("SIGTERM", () => stop("SIGTERM"));
  process.on("SIGINT", () => stop("SIGINT"));
}

main().catch((err) => {
  log("fatal", { error: String((err && err.stack) || err) });
  process.exit(1);
});
