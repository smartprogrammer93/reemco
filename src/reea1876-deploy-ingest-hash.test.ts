import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * REEA-1876 — a deploy that changes only the ingest image or its compose
 * service must restart the worker on the new tag.
 *
 * The old ingest source hash covered worker/, src/lib, src/types, db/ and the
 * lockfile only, so a Dockerfile or compose change matched the old hash and
 * reconcile_ingest returned before `compose up`, leaving the running container
 * on its old image indefinitely.
 */
const deploy = readFileSync(join(process.cwd(), "infra/scripts/deploy.sh"), "utf8");

function block(name: string): string {
  const start = deploy.indexOf(`${name}() {`);
  expect(start).toBeGreaterThan(-1);
  const end = deploy.indexOf("\n}\n", start);
  expect(end).toBeGreaterThan(start);
  return deploy.slice(start, end + 1);
}

describe("REEA-1876 ingest reconcile", () => {
  it("hashes the Dockerfile and the rendered compose file with the worker source", () => {
    const body = block("ingest_source_sha");
    expect(body).toContain("$src/infra/Dockerfile");
    expect(body).toContain('"$COMPOSE"');
  });

  it("only skips when the running container is still the image the hash was written for", () => {
    const body = block("reconcile_ingest");
    expect(body).toContain("running_image=$(docker inspect --format '{{.Config.Image}}'");
    expect(body).toContain('have_tag=$(sed -n \'2p\' "$INGEST_SOURCE_FILE"');
    expect(body).toMatch(/"\$running_image" = "\$\{INGEST_REPO\}:\$\{have_tag\}"/);
  });

  it("records the tag with the hash so a drifted container is reconciled", () => {
    const body = block("reconcile_ingest");
    expect(body).toContain('printf \'%s\\n%s\\n\' "$want" "$tag" > "$INGEST_SOURCE_FILE"');
  });
});
