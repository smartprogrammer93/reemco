/**
 * REEA-1897 — `/api/memory` is the headroom gate's probe now that `/api/echo`
 * is retired. It must answer the same memory object the gate reads, with no
 * store contact and an explicitly uncacheable answer.
 */
import { describe, expect, it } from "vitest";

import { GET } from "@/app/api/memory/route";

describe("/api/memory", () => {
  it("answers the runtime memory picture with no-store", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as {
      ok: boolean;
      memory: {
        heapCapOk: boolean;
        uptimeSeconds: number;
        limitBytes: number | null;
        anonBytes: number | null;
      };
    };
    expect(body.ok).toBe(true);
    expect(typeof body.memory).toBe("object");
    // The gate's baseline assertions read these two fields.
    expect(typeof body.memory.heapCapOk).toBe("boolean");
    expect(typeof body.memory.uptimeSeconds).toBe("number");
    // A test host may have no cgroup; the shape must still be present.
    expect("limitBytes" in body.memory).toBe(true);
    expect("anonBytes" in body.memory).toBe(true);
  });
});
