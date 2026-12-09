/**
 * REEA-1897 — the runtime memory picture for the nightly headroom gate.
 *
 * The retired `/api/echo` used to answer this after probing about a dozen
 * retailer feeds, so the memory gate paid for a collection walk just to read a
 * cgroup number. This route reads the process and the cgroup once and contacts
 * no store, so the gate keeps working after the echo route is gone.
 */
import { NextResponse } from "next/server";
import { flatMemorySnapshot } from "@/lib/runtime-memory";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  return NextResponse.json(
    { ok: true, memory: flatMemorySnapshot() },
    { headers: { "cache-control": "no-store" } },
  );
}
