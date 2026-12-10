import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// REEA-1919 — one timer script on the box with four conditions (ingest stall,
// a store with fresh_12h 0 for 6 h, disk >85%, ingest worker restarting >3/h)
// and de-duplicated mail. The checks below drive the real script against fake
// docker/df/sendmail inputs, so the firing, the de-duplication and the
// clear-on-recovery are proven, not just pinned by reading the file.
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p: string) => readFileSync(path.join(repoRoot, p), "utf8");

const script = read("infra/scripts/alerts.sh");
const deploy = read("infra/scripts/deploy.sh");
const workflow = read(".github/workflows/deploy-selfhosted.yml");
const ansible = read("infra/ansible/playbook.yml");

function harness() {
  const dir = mkdtempSync(path.join(tmpdir(), "reemco-alerts-"));
  const bin = path.join(dir, "bin");
  mkdirSync(bin);
  mkdirSync(path.join(dir, "state"));

  const write = (name: string, body: string) => {
    const p = path.join(bin, name);
    writeFileSync(p, body);
    chmodSync(p, 0o755);
  };

  write(
    "docker",
    `#!/usr/bin/env bash
case "$1" in
  ps)
    for a in "$@"; do
      case "$a" in
        *service=postgres*) echo pgcid; exit 0 ;;
        *service=ingest*) echo ingestcid; exit 0 ;;
      esac
    done
    ;;
  exec)
    shift; shift
    sql="$*"
    case "$sql" in
      *retailers*) cat "${dir}/stores" ;;
      *to_char*) echo "2026-12-10T00:00:00Z" ;;
      *"count(*) filter"*) cat "${dir}/jobcounts" ;;
      *"max(updated_at)"*) cat "${dir}/stall_age" ;;
      *) echo "" ;;
    esac
    ;;
  inspect) cat "${dir}/restartcount" ;;
esac
`,
  );
  write(
    "df",
    `#!/usr/bin/env bash
printf 'Filesystem 1024-blocks Used Available Capacity Mounted on\\n'
printf '/dev/md3 100 90 10 %s%% /\\n' "$(cat "${dir}/disk")"
`,
  );
  write(
    "sendmail",
    `#!/usr/bin/env bash
cat >> "${dir}/mail.log"
printf '%s\\n' '---END---' >> "${dir}/mail.log"
`,
  );

  const set = (name: string, value: string) => writeFileSync(path.join(dir, name), value + "\n");
  set("stall_age", "3600");
  set("jobcounts", "10|2|0");
  set("stores", "alpha-store|158400|0\n");
  set("disk", "90");
  set("restartcount", "0");

  const mailLog = path.join(dir, "mail.log");
  let seen = 0;
  const run = (extraEnv: Record<string, string> = {}) => {
    execFileSync("bash", [path.join(repoRoot, "infra/scripts/alerts.sh")], {
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH ?? ""}`,
        ALERT_STATE_DIR: path.join(dir, "state"),
        ALERT_SENDMAIL: path.join(bin, "sendmail"),
        ALERT_TO: "alerts-test@example.com",
        ALERT_STALL_MIN: "0",
        ALERT_STORE_STALE_H: "6",
        ALERT_DISK_PCT: "85",
        ALERT_RESTARTS_PER_HOUR: "3",
        ...extraEnv,
      },
      stdio: "pipe",
    });
    let all = "";
    try {
      all = readFileSync(mailLog, "utf8");
    } catch {
      all = "";
    }
    const fresh = all.slice(seen);
    seen = all.length;
    return fresh;
  };

  return { dir, set, run };
}

describe("REEA-1919 box alerts", () => {
  it("mails the three conditions that are true on the first pass", () => {
    const h = harness();
    const log = h.run();
    const subjects = log.split("\n").filter((l) => l.startsWith("Subject: "));
    expect(subjects).toHaveLength(3);
    expect(subjects.join("\n")).toContain("ingest stall");
    expect(subjects.join("\n")).toContain("alpha-store");
    expect(subjects.join("\n")).toContain("disk 90%");
    // RestartCount has no previous sample yet, so no restart mail.
    expect(subjects.join("\n")).not.toContain("restarted");
  });

  it("fires the restart alert from a RestartCount delta and de-duplicates repeats", () => {
    const h = harness();
    h.run();
    const before = h.run();
    h.set("restartcount", "4");
    const after = h.run();
    const subjects = after.split("\n").filter((l) => l.startsWith("Subject: "));
    expect(subjects).toHaveLength(1);
    expect(subjects[0]).toContain("restarted 4 times");
    // The three earlier alerts are still true, but they mailed once already.
    expect(before).toBe("");
  });

  it("clears the state when a condition recovers, so the next incident mails", () => {
    const h = harness();
    h.run();
    h.set("restartcount", "4");
    h.run();
    // Everything healthy: the stall age is small, the store is fresh, the disk
    // is low, and the four restart events are below a raised threshold.
    h.set("stall_age", "60");
    h.set("stores", "alpha-store|600|120\n");
    h.set("disk", "50");
    h.run({ ALERT_RESTARTS_PER_HOUR: "10" });
    const cleared = readFileSync(path.join(h.dir, "state/alerts.state"), "utf8");
    expect(cleared).not.toContain("sent.ingest_stall");
    expect(cleared).not.toContain("sent.store.alpha-store");
    expect(cleared).not.toContain("sent.disk");
    expect(cleared).not.toContain("sent.restarts");
    // A new stall mails immediately: no cooldown survives a cleared condition.
    h.set("stall_age", "3600");
    const again = h.run({ ALERT_RESTARTS_PER_HOUR: "10" });
    expect(again.split("\n").filter((l) => l.startsWith("Subject: "))).toHaveLength(1);
  });

  it("is installed by deploy.sh, synced by CI and the playbook, with a 5-minute timer", () => {
    expect(deploy).toContain("install -m 0644 \"$src/reemco-alerts.service\"");
    expect(deploy).toContain("systemctl enable --now reemco-alerts.timer");
    expect(deploy).toContain("install -d -m 0755 -o deploy -g deploy /var/lib/reemco");
    expect(workflow).toContain("infra/scripts/alerts.sh");
    expect(ansible).toContain('scripts/alerts.sh", dest: "/opt/reemco/scripts/alerts.sh"');
    expect(ansible).toContain("- reemco-alerts.timer");
    expect(read("infra/systemd/reemco-alerts.timer")).toContain("OnCalendar=*:0/5");
    expect(read("infra/systemd/reemco-alerts.service")).toContain("ExecStart=/opt/reemco/scripts/alerts.sh");
  });

  it("mails through the box relay and reads the recipient from release.env", () => {
    expect(script).toContain("/usr/sbin/sendmail");
    expect(script).toContain("REEMCO_ALERT_TO");
    expect(read("infra/release.env.example")).toContain("REEMCO_ALERT_TO=");
  });
});
