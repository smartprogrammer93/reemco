import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// REEA-1506 — deploy run 46602241928 attempt 1 failed at "Deploy pinned tag"
// AFTER the new slot had already been switched in, because an orphaned
// `caddy-probe` container (caddy pinned digest, publishing 18080/18443) tripped
// `assert_published_ports()` in infra/scripts/assert-containers.sh. The gate
// rolled the proxy back and burned the deploy window for a container that was
// never part of the ingress surface.
//
// The fix is an explicit opt-out: a container carrying
// `com.reemco.ingress=probe` is skipped, with the skip reason printed. The
// default must NOT weaken — an unlabelled container publishing outside the
// allow-list still FAILs. Both sides are pinned here by running the REAL script
// against a fake docker/iptables on PATH, so a future edit to the jq filter or
// the label lookup cannot silently invert either behaviour.

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const scriptPath = path.join(repoRoot, "infra", "scripts", "assert-containers.sh");

const PINNED_REDIS =
  "valkey/valkey@sha256:1111111111111111111111111111111111111111111111111111111111111111";
const PINNED_PROXY =
  "caddy@sha256:2222222222222222222222222222222222222222222222222222222222222222";
const ACTIVE_TAG = "3333333333333333333333333333333333333333";

type FakeContainer = {
  id: string;
  name: string;
  ports: Record<string, Array<{ HostIp: string; HostPort: string }> | null>;
  labels?: Record<string, string>;
  user?: string;
  capDrop?: string[];
  capAdd?: string[];
  pids?: number;
  networks?: string[];
  imageRef?: string;
  imageId?: string;
  repoDigest?: string;
  readonlyRootfs?: boolean;
};

// A fully hardened compose stack, so the ONLY thing that can flip the exit code
// between the two cases below is the probe label.
const baseStack: FakeContainer[] = [
  {
    id: "rid",
    name: "reemco-redis-1",
    ports: { "6379/tcp": null },
    user: "999:999",
    capDrop: ["ALL"],
    capAdd: [],
    pids: 256,
    networks: ["reemco_data"],
    imageId: "sha256:redisimg",
    repoDigest: PINNED_REDIS,
    readonlyRootfs: true,
  },
  {
    id: "pid",
    name: "reemco-proxy-1",
    ports: {
      "80/tcp": [{ HostIp: "0.0.0.0", HostPort: "80" }, { HostIp: "::", HostPort: "80" }],
      "443/tcp": [{ HostIp: "0.0.0.0", HostPort: "443" }, { HostIp: "::", HostPort: "443" }],
      "443/udp": [{ HostIp: "0.0.0.0", HostPort: "443" }, { HostIp: "::", HostPort: "443" }],
    },
    user: "1000:1000",
    capDrop: ["ALL"],
    capAdd: ["NET_BIND_SERVICE"],
    pids: 128,
    networks: ["reemco_edge"],
    imageId: "sha256:proxyimg",
    repoDigest: PINNED_PROXY,
    readonlyRootfs: true,
  },
  {
    id: "aid",
    name: "reemco-app-1",
    ports: { "3000/tcp": [{ HostIp: "127.0.0.1", HostPort: "3000" }] },
    user: "1000:1000",
    capDrop: ["ALL"],
    capAdd: [],
    pids: 2048,
    networks: ["reemco_data", "reemco_edge"],
    imageRef: `reemco/app:${ACTIVE_TAG}`,
  },
];

const probePorts = {
  "18080/tcp": [{ HostIp: "0.0.0.0", HostPort: "18080" }],
  "18443/tcp": [{ HostIp: "0.0.0.0", HostPort: "18443" }],
};

const FAKE_DOCKER = `#!/usr/bin/env node
const fs = require("node:fs");
const fixture = JSON.parse(fs.readFileSync(process.env.FAKE_DOCKER_FIXTURE, "utf8"));
const args = process.argv.slice(2);
const fmtIndex = args.indexOf("--format");
const fmt = fmtIndex === -1 ? "" : args[fmtIndex + 1];
const positional = args.filter((a, i) => a !== "--format" && (fmtIndex === -1 || i !== fmtIndex + 1));
const containers = fixture.containers;
const find = (id) => containers.find((c) => c.id === id);
const out = (s) => process.stdout.write(s + "\\n");

if (args[0] === "info") process.exit(0);

if (args[0] === "compose") {
  if (positional.includes("config")) {
    out(JSON.stringify(fixture.compose));
    process.exit(0);
  }
  if (positional.includes("ps")) {
    const svc = positional[positional.length - 1];
    const match = containers.find((c) => c.service === svc);
    out(match ? match.id : "");
    process.exit(0);
  }
  process.exit(0);
}

if (args[0] === "ps") {
  const filter = positional.find((p) => p.startsWith("label="));
  if (filter) {
    const svc = filter.split("=").pop();
    out(containers.filter((c) => c.service === svc).map((c) => c.id).join("\\n"));
  } else {
    out(containers.map((c) => c.id).join("\\n"));
  }
  process.exit(0);
}

if (args[0] === "inspect") {
  const c = find(positional[positional.length - 1]);
  if (!c) process.exit(1);
  if (fmt.includes(".State.Running")) out(c.running === false ? "false" : "true");
  else if (fmt.includes(".Config.User")) out(c.user || "");
  else if (fmt.includes("CapDrop")) out(JSON.stringify(c.capDrop || []));
  else if (fmt.includes("CapAdd")) out(JSON.stringify(c.capAdd || []));
  else if (fmt.includes(".HostConfig.Privileged")) out("false");
  else if (fmt.includes("SecurityOpt")) out(JSON.stringify(["no-new-privileges:true"]));
  else if (fmt.includes("ReadonlyRootfs")) out(c.readonlyRootfs ? "true" : "false");
  else if (fmt.includes("PidsLimit")) out(String(c.pids || 0));
  else if (fmt.includes(".NetworkSettings.Networks")) out((c.networks || []).join(" ") + " ");
  else if (fmt.includes(".Config.Image")) out(c.imageRef || "");
  else if (fmt.includes(".Image")) out(c.imageId || "");
  else if (fmt.includes(".Name")) out("/" + c.name);
  else if (fmt.includes("NetworkSettings.Ports")) out(JSON.stringify(c.ports || {}));
  else if (fmt.includes("Config.Labels")) out((c.labels || {})["com.reemco.ingress"] || "");
  else out("");
  process.exit(0);
}

if (args[0] === "image") {
  const id = positional[positional.length - 1];
  const c = containers.find((x) => x.imageId === id);
  out(c && c.repoDigest ? c.repoDigest : "");
  process.exit(0);
}

if (args[0] === "exec") {
  const c = find(args[1]);
  if (!c) process.exit(1);
  if (args[2] === "id" && args[3] === "-u") {
    out((c.user || "1000:1000").split(":")[0]);
  }
  process.exit(0);
}

process.exit(0);
`;

const FAKE_FIREWALL = `#!/usr/bin/env bash
chain="\${2:-}"
case "$chain" in
  DOCKER-USER) echo "-A DOCKER-USER -j REEMCO-DOCKER-INGRESS" ;;
  REEMCO-DOCKER-INGRESS) echo "-A REEMCO-DOCKER-INGRESS -j DROP" ;;
esac
exit 0
`;

// Each case starts the real script, which spawns dozens of short-lived
// processes (one fake `docker` per inspect/exec). Alone this file takes about
// 5 s; on a busy machine single cases crossed vitest's 5 s default and failed
// the full run even though nothing was broken. Give this file its own
// realistic budget rather than raising the global timeout, which would hide a
// real hang elsewhere in the suite. One shim directory for the whole file also
// removes the per-case mkdtemp + script writes.
const FILE_TIMEOUT_MS = 30_000;

let shim: { dir: string; bin: string };

beforeAll(() => {
  const dir = mkdtempSync(path.join(tmpdir(), "reea1506-"));
  const bin = path.join(dir, "bin");
  mkdirSync(bin);

  for (const tool of ["docker"]) {
    const p = path.join(bin, tool);
    writeFileSync(p, FAKE_DOCKER);
    chmodSync(p, 0o755);
  }
  for (const tool of ["iptables", "ip6tables"]) {
    const p = path.join(bin, tool);
    writeFileSync(p, FAKE_FIREWALL);
    chmodSync(p, 0o755);
  }

  // The script only requires the compose file to EXIST; the fake `docker
  // compose config` supplies the rendered JSON.
  writeFileSync(path.join(dir, "compose.prod.yml"), "services: {}\n");
  writeFileSync(
    path.join(dir, "image-tag.env"),
    `REEMCO_IMAGE_TAG=${ACTIVE_TAG}\nREEMCO_ACTIVE_SLOT=app\n`,
  );
  writeFileSync(path.join(dir, "release.env"), "");
  shim = { dir, bin };
});

afterAll(() => {
  rmSync(shim.dir, { recursive: true, force: true });
});

let fixtureSeq = 0;

function run(extra: FakeContainer[]) {
  const { dir, bin } = shim;
  const containers = [
    ...baseStack.map((c) => ({ ...c, service: c.id === "rid" ? "redis" : c.id === "pid" ? "proxy" : "app" })),
    ...extra,
  ];
  // Unique per case so the file stays correct if cases ever run concurrently.
  const fixturePath = path.join(dir, `docker-${++fixtureSeq}.json`);
  writeFileSync(
    fixturePath,
    JSON.stringify({
      containers,
      compose: {
        services: {
          redis: { image: PINNED_REDIS },
          proxy: { image: PINNED_PROXY },
          app: { image: `reemco/app:${ACTIVE_TAG}` },
          app_green: { image: `reemco/app:${ACTIVE_TAG}` },
        },
      },
    }),
  );

  const result = spawnSync("bash", [scriptPath], {
    cwd: repoRoot,
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      COMPOSE: path.join(dir, "compose.prod.yml"),
      RELEASE_ENV: path.join(dir, "release.env"),
      TAG_FILE: path.join(dir, "image-tag.env"),
      FAKE_DOCKER_FIXTURE: fixturePath,
    },
  });
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

describe("REEA-1506 published-port opt-out", { timeout: FILE_TIMEOUT_MS }, () => {
  it("passes for a labelled probe publishing 18080/18443 and prints the skip reason", () => {
    const { status, stdout } = run([
      {
        id: "probeid",
        name: "caddy-probe",
        ports: probePorts,
        labels: { "com.reemco.ingress": "probe" },
      },
    ]);
    expect(status, stdout).toBe(0);
    expect(stdout).toMatch(/ok: caddy-probe: skipped ingress assertion \(label com\.reemco\.ingress=probe/);
    // The skip line must name the HOST bindings (18080/18443), not just the
    // container-side port, so the deploy log shows what was actually skipped.
    expect(stdout).toContain("18080/tcp -> 0.0.0.0:18080");
    expect(stdout).toContain("18443/tcp -> 0.0.0.0:18443");
    expect(stdout).not.toContain("FAIL: caddy-probe");
  });

  it("still fails for the same container when it is NOT labelled", () => {
    const { status, stdout } = run([
      {
        id: "offenderid",
        name: "caddy-probe",
        ports: probePorts,
      },
    ]);
    expect(status).toBe(1);
    expect(stdout).toMatch(/FAIL: caddy-probe: published port outside the allow-list/);
    expect(stdout).toContain("18080/tcp");
    expect(stdout).toContain("18443/tcp");
  });

  it("does not let a label on one container excuse an unlabelled offender", () => {
    const { status, stdout } = run([
      {
        id: "probeid",
        name: "labelled-probe",
        ports: probePorts,
        labels: { "com.reemco.ingress": "probe" },
      },
      {
        id: "offenderid",
        name: "unlabelled-offender",
        ports: probePorts,
      },
    ]);
    expect(status).toBe(1);
    expect(stdout).toMatch(/ok: labelled-probe: skipped ingress assertion/);
    expect(stdout).toMatch(/FAIL: unlabelled-offender: published port outside the allow-list/);
  });

  it("ignores a label value other than `probe` (the allow-list stays the default)", () => {
    const { status, stdout } = run([
      {
        id: "otherid",
        name: "some-service",
        ports: probePorts,
        labels: { "com.reemco.ingress": "service" },
      },
    ]);
    expect(status).toBe(1);
    expect(stdout).toMatch(/FAIL: some-service: published port outside the allow-list/);
  });

  it("passes the untouched stack with no extra containers", () => {
    const { status, stdout } = run([]);
    expect(status, stdout).toBe(0);
    expect(stdout).toContain("container hardening assertions PASSED");
  });

  it("pins the opt-out mechanism in the script and documents it", () => {
    const script = readFileSync(scriptPath, "utf8");
    expect(script).toContain('com.reemco.ingress');
    expect(script).toContain('"$ingress" = "probe"');
    // The default must remain a FAIL: the bad-port branch is still present.
    expect(script).toContain("published port outside the allow-list");
    const readme = readFileSync(path.join(repoRoot, "infra", "README.md"), "utf8");
    expect(readme).toContain("com.reemco.ingress=probe");
  });
});
