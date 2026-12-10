import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// REEA-1919 — the served slot lived only in Caddy's memory. The proxy's
// REEMCO_APP_UPSTREAM env is fixed when the container is created, and the
// proxy is deliberately not recreated on a deploy, so the env goes stale at
// the first slot switch: a `docker restart`/reboot then points Caddy at the
// stopped slot and shoppers get the 503 page until the next deploy.
//
// The fix is Caddy's own persistence: the proxy runs with `--resume`, so it
// boots the config autosaved at the last `caddy reload` (the active slot) on
// the caddy-config volume; with no autosave it falls back to the Caddyfile's
// cold-start default. deploy.sh recreates the proxy once when its running
// command drifts from the declared compose one, so the flag reaches an
// already-running host without a reboot.
describe("REEA-1919 persisted proxy upstream", () => {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const read = (p: string) => readFileSync(path.join(repoRoot, p), "utf8");

  const compose = read("infra/compose.prod.yml");
  const caddy = read("infra/Caddyfile");
  const deploy = read("infra/scripts/deploy.sh");
  const rollback = read("infra/scripts/rollback.sh");

  const proxyStart = compose.indexOf("\n  proxy:");
  const volumesStart = compose.indexOf("\nvolumes:");
  const proxy = compose.slice(proxyStart, volumesStart);

  it("runs the proxy with --resume so a restart boots the last reloaded slot", () => {
    expect(proxyStart).toBeGreaterThan(-1);
    expect(proxy).toContain(
      'command: ["caddy", "run", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile", "--resume"]',
    );
    // Exactly one service command carries the flag; comments mention it too.
    expect(compose.match(/^\s*command:.*--resume/mg)?.length).toBe(1);
  });

  it("keeps the switch a validated reload, which is what --resume persists", () => {
    expect(deploy).toContain("caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile");
    expect(deploy).toContain('docker exec -e REEMCO_APP_UPSTREAM="${slot}:3000"');
  });

  it("retries a switch lost to a restarting proxy and proves the live dial", () => {
    const start = deploy.indexOf("switch_upstream() {");
    expect(start).toBeGreaterThan(-1);
    const body = deploy.slice(start, deploy.indexOf("\n}\n", start));
    expect(body).toMatch(/for attempt in 1 2 3 4 5/);
    expect(body).toContain("http://127.0.0.1:2019/config/");
    expect(body).toContain('if [ "$dial" = "${slot}:3000" ]');
    expect(body).toContain("sleep 2");
  });

  it("never stops the target slot when the rollback switch failed", () => {
    const branch = deploy.slice(
      deploy.indexOf('log "post-switch verify FAILED'),
      deploy.indexOf('log "stopping $ACTIVE'),
    );
    expect(branch).toContain("if switch_upstream \"$ACTIVE\"; then");
    expect(branch).toContain("compose stop \"$TARGET\"");
    expect(branch).toContain("leaving $TARGET running");
    // The stop lives inside the success branch only.
    const failAt = branch.indexOf("ROLLBACK SWITCH FAILED");
    const stopAt = branch.indexOf('compose stop "$TARGET"');
    expect(stopAt).toBeLessThan(failAt);
  });

  it("converges a proxy whose running command drifted from compose, once", () => {
    expect(deploy).toContain("ensure_proxy_definition() {");
    expect(deploy).toContain(".services.proxy.command // empty");
    expect(deploy).toContain("{{json .Config.Cmd}}");
    expect(deploy).toContain('compose up -d --no-deps proxy');
    // The old mount-only name is gone, so no call site keeps the narrow check.
    expect(deploy).not.toContain("ensure_proxy_mounts");
  });

  it("converges the proxy before the slot switch, not on every deploy", () => {
    const convergeAt = deploy.indexOf("\nensure_proxy_definition\n");
    const switchAt = deploy.indexOf('if ! switch_upstream "$TARGET"; then');
    expect(convergeAt).toBeGreaterThan(-1);
    expect(switchAt).toBeGreaterThan(-1);
    expect(convergeAt).toBeLessThan(switchAt);
    // The recreate is conditional on drift, never unconditional.
    const body = deploy.slice(deploy.indexOf("ensure_proxy_definition() {"));
    expect(body).toContain('[ "$declared" != "$running" ]');
  });

  it("rolls back through the same switch, so the persisted slot follows a rollback", () => {
    expect(rollback).toContain('exec /opt/reemco/scripts/deploy.sh --tag "$TAG" --mode rollback');
    expect(caddy).toContain("reverse_proxy {$REEMCO_APP_UPSTREAM:app:3000}");
  });
});
