import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * REEA-1876 — a deploy that changes only the ingest image or its compose
 * service must restart the worker on the new tag.
 *
 * REEA-1896 narrowed the hash to what the worker actually loads: the import
 * graph of worker/index.mjs, the ingest stage of the Dockerfile and the
 * rendered ingest compose service. The coverage this test pins is the same;
 * the inputs are now exact, so a UI-only deploy cannot restart the worker.
 */
const deploy = readFileSync(join(process.cwd(), "infra/scripts/deploy.sh"), "utf8");

function block(name: string): string {
  const start = deploy.indexOf(`${name}() {`);
  expect(start).toBeGreaterThan(-1);
  const end = deploy.indexOf("\n}\n", start);
  expect(end).toBeGreaterThan(start);
  return deploy.slice(start, end + 1);
}

describe("REEA-1876/1896 ingest reconcile", () => {
  it("hashes the worker import graph, the ingest Dockerfile stage and the rendered ingest service", () => {
    const body = block("ingest_source_sha");
    expect(body).toContain("/src/scripts/ingest-source.mjs");
    expect(body).toContain("AS ingest");
    expect(body).toContain("compose config ingest");
    // The image tag changes on every deploy; it must not look like a config change.
    expect(body).toContain("image: ingest");
  });

  it("does not hash shopper-only code or the whole compose file", () => {
    const body = block("ingest_source_sha");
    expect(body).not.toContain('find "$src/worker" "$src/src/lib"');
    expect(body).not.toContain('"$COMPOSE"');
  });

  it("only skips when the running container is still the image the hash was written for", () => {
    const body = block("reconcile_ingest");
    expect(body).toContain("running_image=$(docker inspect --format '{{.Config.Image}}'");
    expect(body).toContain('have_tag=$(sed -n \'2p\' "$INGEST_SOURCE_FILE"');
    expect(body).toMatch(/"\$running_image" = "\$\{INGEST_REPO\}:\$\{have_tag\}"/);
  });

  it("records the tag with the hash so a drifted container is reconciled", () => {
    const body = block("reconcile_ingest");
    // REEA-1919 — line 3 is the RestartCount baseline the crash-loop check
    // reads; the first two lines keep the source hash and tag.
    expect(body).toContain('printf \'%s\\n%s\\n%s\\n\' "$want" "$tag" "${count:-0}" > "$INGEST_SOURCE_FILE"');
  });

  it("migrates a pre-v2 recorded hash without restarting an unchanged worker", () => {
    const body = block("reconcile_ingest");
    expect(body).toContain("v2:*)");
    expect(body).toContain('"$(ingest_source_sha_v1)" = "$have"');
    expect(body).toContain('printf \'%s\\n%s\\n%s\\n\' "$want" "$have_tag" "${count:-0}" > "$INGEST_SOURCE_FILE"');
  });
});
