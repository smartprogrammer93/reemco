#!/usr/bin/env bash
# Deploy a pinned image tag on the Reemco host.
#
#   /opt/reemco/scripts/deploy.sh --tag <40-char-sha> [--dry-run]
#   /opt/reemco/scripts/deploy.sh --reconcile
#   /opt/reemco/scripts/rollback.sh [--tag <sha>]     (wrapper: prev slot/tag)
#
# ZERO-DOWNTIME BLUE/GREEN. The contract:
#
#   1. Start the INACTIVE app slot (`app` or `app_green`) with the new tag on
#      its own loopback port, ALONGSIDE the running slot. Nothing is stopped yet.
#   2. Do not touch the proxy until that slot answers 200 on /__commit.txt (the
#      exact tag) AND the home page. A slot that cannot answer never receives
#      shopper traffic.
#   3. Switch Caddy's upstream with a validated `caddy reload` (the Caddyfile
#      reads REEMCO_APP_UPSTREAM). Caddy keeps the running config on error, so a
#      failed reload leaves the old slot serving.
#   4. Run the full verify.sh gate on the switched surface. If it fails (health
#      check included), reload the upstream back to the old slot and stop the
#      new one.
#   5. Only then stop the old slot. Its container is kept (stopped, not removed)
#      so a rollback is a start + switch, not a rebuild.
#
# There are no deploy holds here: a push always moves the head. The GitHub
# concurrency group is the only queueing. A rollback (`--mode rollback`) is
# never blocked. No per-hour serve cap.
#
# The tag is the ONLY variable; deploy state lives in /etc/reemco/image-tag.env
# (blue tag, green tag, active slot, upstream) and the rollback target in
# /etc/reemco/image-tag.prev.env. Nothing is edited on the host by hand.
#
# Idempotency: deploying the tag that is already active reconciles the stack
# shape and re-verifies instead of switching. The whole run holds an flock, so
# two deploys cannot interleave (the workflow also serialises them).
set -euo pipefail

COMPOSE=/opt/reemco/compose.prod.yml
ETC=/etc/reemco
TAG_FILE="$ETC/image-tag.env"
PREV_FILE="$ETC/image-tag.prev.env"
RELEASE_ENV="$ETC/release.env"
APP_ENV="$ETC/app.env"
# P1.1 — the catalog Postgres credential. Created here on first use and never
# rewritten: POSTGRES_PASSWORD is only read on the first initdb, so a new value
# would not reach an existing database.
DB_ENV="$ETC/db.env"
# REEA-1845 — hash of the ingest worker's source at its last restart. A deploy
# that does not change it leaves the worker (and its long job) running.
INGEST_SOURCE_FILE="$ETC/ingest-source.sha"
LOG=/var/log/reemco/deploy.log
LOCK=/var/lock/reemco-deploy.lock
# The provenance ledger is written ONLY here (and on a revert), so
# GET /api/deploys can answer when the served stamp went live.
LEDGER=/opt/reemco/scripts/deploy-ledger.sh

TAG=""
DRY_RUN=0
RECONCILE=0
MODE="deploy"
DEPLOY_RUN_ID="${REEMCO_DEPLOY_RUN_ID:-manual}"
while [ $# -gt 0 ]; do
  case "$1" in
    --tag) TAG="${2:-}"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    --reconcile) RECONCILE=1; shift ;;
    --mode) MODE="${2:-deploy}"; shift 2 ;;
    --run-id) DEPLOY_RUN_ID="${2:-manual}"; shift 2 ;;
    *) echo "deploy.sh: unknown argument $1" >&2; exit 2 ;;
  esac
done

log() { printf '%s %s\n' "$(date -u +%FT%TZ)" "$*" | tee -a "$LOG"; }
die() { log "FAILED: $*"; exit 1; }

# record_served <tag> <slot> <event> [<outgoing tag>] — append the provenance
# transition when the served head changes (served / reverted / reconciled).
# Best-effort: a ledger write must never turn a healthy deploy into a failed one.
record_served() {
  local tag="$1" slot="$2" event="$3" from="${4:-}"
  [ -n "$tag" ] || return 0
  if [ -x "$LEDGER" ]; then
    "$LEDGER" record --stamp "$tag" --slot "$slot" --mode "$MODE" --event "$event" \
      --run-id "$DEPLOY_RUN_ID" --from "$from" >>"$LOG" 2>&1 \
      || log "warning: deploy ledger write failed for $tag (GET /api/deploys may report served_since=null)"
  else
    log "warning: $LEDGER missing — deploy ledger not updated for $tag"
  fi
}

# ledger_head_stamp — newest recorded stamp (empty when none/unreadable).
ledger_head_stamp() {
  [ -x "$LEDGER" ] || { printf ''; return 0; }
  "$LEDGER" head-stamp 2>/dev/null || true
}

# reconcile_ledger <tag> <slot> — if the ledger's newest transition is not the
# tag this stack is actually serving, append a reconciled entry. This is the
# anti-drift guard for a stack brought up without a switch (restore, manual
# `compose up`, ansible reconcile).
reconcile_ledger() {
  local tag="$1" slot="$2" head
  [ -n "$tag" ] || return 0
  head=$(ledger_head_stamp)
  if [ "$head" = "$tag" ]; then
    log "deploy ledger head already $tag"
  else
    log "deploy ledger head '${head:-none}' != served $tag — recording reconciled transition"
    record_served "$tag" "$slot" "reconciled" "$head"
  fi
}

# --- static config ----------------------------------------------------------
[ -f "$COMPOSE" ] || die "missing $COMPOSE (run infra/ansible/playbook.yml)"
[ -f "$RELEASE_ENV" ] || die "missing $RELEASE_ENV (site address is unset)"
[ -f "$APP_ENV" ] || die "missing $APP_ENV (runtime secrets are unset)"

REPO=$(sed -n 's/^REEMCO_IMAGE_REPO=//p' "$RELEASE_ENV" | tail -1)
REPO=${REPO:-ghcr.io/smartprogrammer93/reemco}
SITE=$(sed -n 's/^REEMCO_SITE_ADDRESS=//p' "$RELEASE_ENV" | tail -1)
case "$SITE" in
  http://*|https://*) : ;;
  "") : ;;
  *) SITE="https://$SITE" ;;
esac
SITE="${SITE%/}"
PROFILES=$(sed -n 's/^REEMCO_COMPOSE_PROFILES=//p' "$RELEASE_ENV" | tail -1)
PROFILE_ARGS=()
for p in $PROFILES; do PROFILE_ARGS+=(--profile "$p"); done
INGEST_REPO=$(sed -n 's/^REEMCO_INGEST_IMAGE=//p' "$RELEASE_ENV" | tail -1)
INGEST_REPO=${INGEST_REPO:-reemco/ingest}

# P1.1 — the catalog database credential exists before any compose call, so a
# deploy can never render a stack with an unset DATABASE_URL. 0600 root:deploy,
# generated once; the value never appears in git, a log line or a comment.
if [ ! -f "$DB_ENV" ]; then
  tmp=$(mktemp "$ETC/db.env.XXXXXX")
  {
    echo "# Written by deploy.sh. Do not hand-edit."
    echo "# Postgres reads POSTGRES_PASSWORD only on the first initdb, so this"
    echo "# value must not change once the database exists."
    echo "REEMCO_DB_PASSWORD=$(openssl rand -hex 24)"
  } >"$tmp"
  chmod 0600 "$tmp"
  chown root:deploy "$tmp" 2>/dev/null || true
  mv "$tmp" "$DB_ENV"
  log "created $DB_ENV with a new catalog database credential"
fi

# Plan §3.1 — the admin surfaces (/admin/ingest, /admin/match) are board-auth
# only. One shared board credential lives in app.env, never in git; generate it
# once on the box so a fresh deploy does not leave /admin answering 401. The
# value is logged on that first deploy only (the app.env file is the source of
# truth); rotate by editing /etc/reemco/app.env and letting the next deploy
# recreate the slot. The generation line is emitted as a GitHub Actions
# ::add-mask:: first, so the value is masked in the public Actions log; the
# on-box log keeps it (root-only).
if ! grep -q '^ADMIN_PASSWORD=.' "$APP_ENV" 2>/dev/null; then
  admin_password=$(openssl rand -hex 16)
  if grep -q '^ADMIN_PASSWORD=' "$APP_ENV" 2>/dev/null; then
    # The example ships an empty line; fill it instead of adding a second key.
    sed -i "s|^ADMIN_PASSWORD=.*|ADMIN_PASSWORD=$admin_password|" "$APP_ENV"
  else
    printf 'ADMIN_PASSWORD=%s\n' "$admin_password" >>"$APP_ENV"
  fi
  printf '::add-mask::%s\n' "$admin_password"
  log "generated ADMIN_PASSWORD in $APP_ENV for /admin (user: ${ADMIN_USER:-reemco}): $admin_password"
  unset admin_password
fi

# P1.1 — install and enable the versioned catalog-backup timer. deploy.sh runs
# as root (the deploy user's sudo allow-list carries this script, not systemctl),
# so the units shipped to /opt/reemco/systemd are installed here; a fresh box
# gets the same units from the ansible playbook. A failure is a warning, not a
# deploy failure: the timer is not in the shopper path.
install_backup_timer() {
  local src=/opt/reemco/systemd dest=/etc/systemd/system
  [ -f "$src/reemco-pg-backup.service" ] || return 0
  install -m 0644 "$src/reemco-pg-backup.service" "$dest/reemco-pg-backup.service" || return 1
  install -m 0644 "$src/reemco-pg-backup.timer" "$dest/reemco-pg-backup.timer" || return 1
  systemctl daemon-reload || return 1
  systemctl enable --now reemco-pg-backup.timer || return 1
  # REEA-1845 — keep the /api/catalog/stats memo warm so its first call after
  # an app restart is not a cold 8.7 s computation. Optional units: a box that
  # has not synced them yet just skips this.
  if [ -f "$src/reemco-stats-warm.service" ] && [ -f "$src/reemco-stats-warm.timer" ]; then
    install -m 0644 "$src/reemco-stats-warm.service" "$dest/reemco-stats-warm.service" || return 1
    install -m 0644 "$src/reemco-stats-warm.timer" "$dest/reemco-stats-warm.timer" || return 1
    systemctl enable --now reemco-stats-warm.timer || return 1
  fi
  # REEA-1919 — the box alerts timer. The script keeps its de-duplication state
  # in /var/lib/reemco, which the deploy user (the unit's user) must own.
  if [ -f "$src/reemco-alerts.service" ] && [ -f "$src/reemco-alerts.timer" ]; then
    install -d -m 0755 -o deploy -g deploy /var/lib/reemco || return 1
    install -m 0644 "$src/reemco-alerts.service" "$dest/reemco-alerts.service" || return 1
    install -m 0644 "$src/reemco-alerts.timer" "$dest/reemco-alerts.timer" || return 1
    systemctl enable --now reemco-alerts.timer || return 1
  fi
}
if install_backup_timer; then
  log "catalog backup timer installed and enabled"
else
  log "warning: could not install/enable the catalog backup timer"
fi

# P3.2 — price alerts and the weekly digest need a signing secret, a From
# address and SMTP. Fill the defaults ONCE on a fresh box and never overwrite
# what is already there: swapping the relay for an ESP later is an app.env edit,
# not a deploy behaviour change. The secret is generated here and only its
# length is ever logged.
MAIL_HOSTNAME="${REEMCO_SITE_ADDRESS:-ns539626.ip-144-217-72.net}"
set_env_default() {
  local key="$1" value="$2"
  grep -q "^${key}=." "$APP_ENV" 2>/dev/null && return 0
  if grep -q "^${key}=" "$APP_ENV" 2>/dev/null; then
    # The example ships an empty line; fill it instead of adding a second key.
    sed -i "s|^${key}=.*|${key}=${value}|" "$APP_ENV"
  else
    printf '%s=%s\n' "$key" "$value" >>"$APP_ENV"
  fi
}
if ! grep -q '^REEMCO_ALERT_TOKEN_SECRET=.' "$APP_ENV" 2>/dev/null; then
  set_env_default REEMCO_ALERT_TOKEN_SECRET "$(openssl rand -hex 32)"
  log "generated REEMCO_ALERT_TOKEN_SECRET in $APP_ENV (64 hex chars)"
fi
set_env_default REEMCO_ALERT_FROM "\"Reemco <alerts@${MAIL_HOSTNAME}>\""
set_env_default SMTP_HOST host.docker.internal
set_env_default SMTP_PORT 25
set_env_default SMTP_SECURE false

# P3.2 — there is no ESP account on this box, so the alert mail leaves through a
# null-client MTA: postfix, direct-to-MX over port 25, no relay account and no
# SMTP credential. compose.prod.yml gives the app and the worker
# host.docker.internal for the submission side. Idempotent: install once, then
# only rewrite main.cf when it differs. A failure is a warning, not a deploy
# failure — email is not in the shopper path, and without it the app still
# serves and the worker still ingests (alerts answer 503).
install_mail_relay() {
  if ! command -v postfix >/dev/null 2>&1; then
    echo "postfix postfix/main_mailer_type select No configuration" | debconf-set-selections
    echo "postfix postfix/mailname string $MAIL_HOSTNAME" | debconf-set-selections
    apt-get update -qq || return 1
    DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=l \
      apt-get install -y -qq postfix >/dev/null || return 1
  fi
  local tmp
  tmp=$(mktemp /etc/postfix/main.cf.XXXXXX)
  cat >"$tmp" <<CFG
# Written by deploy.sh. Do not hand-edit on the box; change it here.
# Null client: this host delivers its own mail direct to the recipient's MX.
myhostname = ${MAIL_HOSTNAME}
myorigin = \$myhostname
mydestination =
relayhost =
inet_interfaces = all
inet_protocols = all
# Only this host and the docker bridges may submit; nothing else can relay.
mynetworks = 127.0.0.0/8 [::1]/128 172.16.0.0/12
smtpd_relay_restrictions = permit_mynetworks, reject_unauth_destination
smtpd_helo_required = yes
disable_vrfy_command = yes
message_size_limit = 10485760
compatibility_level = 3.6
CFG
  chmod 0644 "$tmp"
  if cmp -s "$tmp" /etc/postfix/main.cf; then
    rm -f "$tmp"
  else
    mv "$tmp" /etc/postfix/main.cf
  fi
  postfix check || return 1
  systemctl enable postfix >/dev/null 2>&1 || true
  systemctl restart postfix || return 1
  # The app submits from a docker bridge, which is host INPUT traffic: ufw's
  # default-deny drops it unless the docker subnets are allowed on 25. The rule
  # is idempotent and scoped to those subnets, so port 25 stays closed to the
  # internet. Never fatal — email is not in the shopper path.
  if command -v ufw >/dev/null 2>&1; then
    ufw allow from 172.16.0.0/12 to any port 25 proto tcp \
      comment 'reemco alert relay (docker -> postfix)' >/dev/null 2>&1 || true
  fi
}
if install_mail_relay; then
  log "alert mail relay (postfix null client) installed"
else
  log "warning: could not install the alert mail relay"
fi

# One deploy at a time. A half-applied slot switch is worse than a queued run.
mkdir -p "$(dirname "$LOCK")"
exec 9>"$LOCK"
flock -w 900 9 || die "another deploy is holding $LOCK (waited 900s)"

# --- deploy state -----------------------------------------------------------
BLUE_TAG=""
GREEN_TAG=""
ACTIVE="app"

read_state() {
  if [ -f "$TAG_FILE" ]; then
    BLUE_TAG=$(sed -n 's/^REEMCO_IMAGE_TAG=//p' "$TAG_FILE" | tail -1)
    GREEN_TAG=$(sed -n 's/^REEMCO_IMAGE_TAG_GREEN=//p' "$TAG_FILE" | tail -1)
    ACTIVE=$(sed -n 's/^REEMCO_ACTIVE_SLOT=//p' "$TAG_FILE" | tail -1)
  fi
  case "$ACTIVE" in
    app|app_green) : ;;
    *) ACTIVE="app" ;;
  esac
  # Migration from the pre-REE-A-1262 single-slot file: the green slot did not
  # exist, so it starts on the same image as blue until the first switch.
  [ -n "$GREEN_TAG" ] || GREEN_TAG="$BLUE_TAG"
}

# write_state <blue_tag> <green_tag> <active_slot>
# Atomic (tmp + rename) so an interrupted deploy cannot leave a half-written
# state file, and it keeps the 0640 root:deploy posture of /etc/reemco.
# P1.1 — REEMCO_INGEST_TAG always names the tag the ACTIVE slot runs, so the
# worker only ever restarts onto a commit that is actually serving.
write_state() {
  local blue="$1" green="$2" active="$3" ingest tmp
  ingest="$blue"
  [ "$active" = "app_green" ] && ingest="$green"
  tmp=$(mktemp "$ETC/image-tag.env.XXXXXX")
  {
    echo "# Written by deploy.sh/rollback.sh. Do not hand-edit."
    echo "REEMCO_IMAGE_TAG=$blue"
    echo "REEMCO_IMAGE_TAG_GREEN=$green"
    echo "REEMCO_ACTIVE_SLOT=$active"
    echo "REEMCO_APP_UPSTREAM=$active:3000"
    echo "REEMCO_INGEST_TAG=$ingest"
  } >"$tmp"
  chmod 0640 "$tmp"
  chown root:deploy "$tmp" 2>/dev/null || true
  mv "$tmp" "$TAG_FILE"
}

# write_prev <tag> <slot> — the rollback target, written BEFORE any mutation.
write_prev() {
  local tag="$1" slot="$2" tmp
  tmp=$(mktemp "$ETC/image-tag.prev.env.XXXXXX")
  {
    echo "# Written by deploy.sh. Do not hand-edit."
    echo "REEMCO_IMAGE_TAG=$tag"
    echo "REEMCO_PREV_SLOT=$slot"
  } >"$tmp"
  chmod 0640 "$tmp"
  chown root:deploy "$tmp" 2>/dev/null || true
  mv "$tmp" "$PREV_FILE"
}

slot_tag() {
  case "$1" in
    app) printf '%s' "$BLUE_TAG" ;;
    app_green) printf '%s' "$GREEN_TAG" ;;
  esac
}
slot_port() {
  case "$1" in
    app) echo 3000 ;;
    app_green) echo 3001 ;;
  esac
}
other_slot() {
  if [ "$1" = "app" ]; then echo app_green; else echo app; fi
}

compose() {
  docker compose -f "$COMPOSE" "${PROFILE_ARGS[@]}" \
    --env-file "$RELEASE_ENV" --env-file "$TAG_FILE" --env-file "$DB_ENV" "$@"
}

# redis, the proxy and the catalog Postgres run as non-root users, but a named
# volume is created root-owned on first use. Chown the volumes idempotently
# before `up` using the same digest-pinned images (no extra image, no mutable
# tag). P1.1 adds pgdata (postgres), images (the app user 1001 writes WebP, the
# proxy reads them) and ingest (the worker's heartbeat) — created here so a
# first `up` cannot start a container whose volume it cannot write.
ensure_volume_ownership() {
  local cfg redis_img proxy_img postgres_img app_img
  local redis_vol caddy_data caddy_config pgdata images ingest
  cfg=$(compose config --format json 2>/dev/null) || {
    log "warning: compose config failed; skipping volume ownership fix"
    return 0
  }
  redis_img=$(jq -r '.services.redis.image // empty' <<<"$cfg")
  proxy_img=$(jq -r '.services.proxy.image // empty' <<<"$cfg")
  postgres_img=$(jq -r '.services.postgres.image // empty' <<<"$cfg")
  app_img=$(jq -r '.services.app.image // empty' <<<"$cfg")
  redis_vol=$(jq -r '.volumes.redis.name // "reemco_redis"' <<<"$cfg")
  caddy_data=$(jq -r '.volumes["caddy-data"].name // "reemco_caddy-data"' <<<"$cfg")
  caddy_config=$(jq -r '.volumes["caddy-config"].name // "reemco_caddy-config"' <<<"$cfg")
  pgdata=$(jq -r '.volumes.pgdata.name // "reemco_pgdata"' <<<"$cfg")
  images=$(jq -r '.volumes.images.name // "reemco_images"' <<<"$cfg")
  ingest=$(jq -r '.volumes.ingest.name // "reemco_ingest"' <<<"$cfg")

  if [ -n "$redis_img" ] && docker volume inspect "$redis_vol" >/dev/null 2>&1; then
    docker run --rm -v "$redis_vol:/data" --entrypoint sh "$redis_img" \
      -c 'chown -R valkey:valkey /data' >/dev/null 2>&1 \
      || log "warning: could not chown $redis_vol to valkey"
  fi
  if [ -n "$proxy_img" ] && docker volume inspect "$caddy_data" >/dev/null 2>&1; then
    docker run --rm -v "$caddy_data:/data" -v "$caddy_config:/config" --entrypoint sh "$proxy_img" \
      -c 'chown -R 1000:1000 /data /config' >/dev/null 2>&1 \
      || log "warning: could not chown $caddy_data/$caddy_config to 1000:1000"
  fi

  # P1.1 — create the catalog volumes if absent, then fix only the root entry
  # (non-recursive: postgres/the worker create their own subdirectories, and a
  # recursive chown over a growing image store would slow every deploy).
  local v
  for v in "$pgdata" "$images" "$ingest"; do
    docker volume inspect "$v" >/dev/null 2>&1 || docker volume create "$v" >/dev/null 2>&1 \
      || log "warning: could not create volume $v"
  done
  if [ -n "$postgres_img" ]; then
    docker run --rm -v "$pgdata:/pgdata" --entrypoint sh "$postgres_img" \
      -c 'chown postgres:postgres /pgdata && chmod 0700 /pgdata' >/dev/null 2>&1 \
      || log "warning: could not chown $pgdata to postgres"
  fi
  if [ -n "$app_img" ]; then
    # -u 0: the app image's USER is reemco (1001), and chown needs root. Also
    # seed the image-store probe file the deploy smoke asserts (P1.1): written
    # once, never overwritten, and a real image never carries this name.
    docker run --rm -u 0 -v "$images:/images" -v "$ingest:/ingest" --entrypoint sh "$app_img" \
      -c 'chown 1001:1001 /images /ingest; if [ ! -s /images/test.webp ]; then printf %s UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA | base64 -d > /images/test.webp && chmod 0644 /images/test.webp; fi' \
      >/dev/null 2>&1 \
      || log "warning: could not prepare $images/$ingest (chown or /img probe file)"
  fi
}

# switch_upstream <slot> — point Caddy at the given slot. The CLI adapts the
# versioned Caddyfile with the exec environment (the same placeholder the
# proxy's own env carries), and Caddy validates before swapping: on error the
# RUNNING config is kept, so the caller can rely on the old slot still serving.
#
# REEA-1919 — a single `docker exec` can lose the switch without Caddy
# rejecting anything: the container may be restarting (a reboot, a proxy
# recreate, a concurrent operator restart), and then the exec fails before the
# POST. That left the proxy on the slot the deploy had just stopped (one
# 11-minute outage). Retry briefly, then read the live dial from Caddy's admin
# API and require it to be the slot asked for — an exit code alone is not proof.
switch_upstream() {
  local slot="$1" proxy_cid attempt dial
  proxy_cid=$(compose ps -q proxy 2>/dev/null | head -1)
  [ -n "$proxy_cid" ] || proxy_cid=$(docker ps -q --filter "label=com.docker.compose.service=proxy" | head -1)
  [ -n "$proxy_cid" ] || die "no proxy container found (compose project reemco)"

  for attempt in 1 2 3 4 5; do
    log "switching proxy upstream to ${slot}:3000 (attempt ${attempt})"
    if docker exec -e REEMCO_APP_UPSTREAM="${slot}:3000" "$proxy_cid" \
      caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile >>"$LOG" 2>&1; then
      dial=$(docker exec "$proxy_cid" sh -c \
        'wget -qO- http://127.0.0.1:2019/config/ 2>/dev/null | grep -o "\"dial\":\"[^\"]*\"" | head -1 | sed "s/.*\"dial\":\"//;s/\"$//"' \
        2>/dev/null || true)
      if [ "$dial" = "${slot}:3000" ]; then
        return 0
      fi
      log "proxy reload succeeded but the live dial is '${dial:-unknown}' — retrying"
    fi
    sleep 2
  done
  log "proxy still not on ${slot}:3000 after 5 attempts"
  return 1
}

# wait_ready <slot> <tag> — the new build must answer 200 on the commit stamp
# (the exact artifact) and on the home page on its OWN port before it can
# receive a shopper request. The full health walk runs after the switch in
# verify.sh (which auto-rolls-back on failure), so readiness stays cheap.
#
# REEA-1843 — the home probe is a HEAD, not a GET. `/` streams its live
# sections, so the BODY can take 7–32 s while the ingest queue is writing, and
# a `-m 15` GET then reports 000 on a perfectly healthy slot: three consecutive
# deploys were rolled back this way ("home returned 200000 — retrying", which is
# curl's 200 code followed by the `|| echo 000` fallback for the cut transfer).
# The headers arrive at TTFB (measured 0.03–0.09 s), so HEAD answers the only
# question this gate asks — does the slot serve 200? — and verify.sh still runs
# the full health walk after the switch.
wait_ready() {
  local slot="$1" tag="$2" port deadline commit code
  port=$(slot_port "$slot")
  deadline=$((SECONDS + ${READY_TIMEOUT:-180}))
  while [ "$SECONDS" -lt "$deadline" ]; do
    commit=$(curl -fsS -m 5 "http://127.0.0.1:${port}/__commit.txt" 2>/dev/null | tr -d '[:space:]' || true)
    if [ "$commit" = "$tag" ]; then
      # `%{http_code}` already prints 000 when curl cannot connect, so no
      # fallback echo: appending one turned a 200 into the string "200000".
      code=$(curl -sI -o /dev/null -w '%{http_code}' -m 15 "http://127.0.0.1:${port}/" 2>/dev/null || true)
      if [ "$code" = "200" ]; then
        log "slot $slot ready: stamp=$tag home=200"
        return 0
      fi
      log "slot $slot: home returned $code — retrying"
    else
      log "slot $slot: stamp '${commit:-none}' != $tag — waiting"
    fi
    sleep 3
  done
  return 1
}

# reconcile_stack <slot> — converge the stack shape without a switch: start
# redis/proxy plus the ACTIVE slot, then make sure Caddy points at it. Used by
# the ansible "reconcile stack" task and by the idempotent same-tag deploy.
reconcile_stack() {
  local slot="$1"
  ensure_volume_ownership
  compose up -d --remove-orphans redis proxy postgres "$slot" >>"$LOG" 2>&1 \
    || log "warning: compose reconcile failed; verifying the running stack as-is"
  switch_upstream "$slot" || log "warning: caddy reload failed — proxy keeps its previous upstream"
  # Best-effort here: the reconcile must still verify the app when the worker
  # cannot start. The deploy path checks the return value and fails.
  reconcile_ingest "$(slot_tag "$slot")" || log "warning: ingest worker did not stay up"
}

# ensure_proxy_definition — P1.1 / REEA-1919: a `caddy reload` cannot add a
# mount or change the container's command, so either one needs a recreate ONCE.
# Check the RUNNING container against the declared compose definition rather
# than running `compose up` on every deploy: the upstream env legitimately
# changes on every switch, so a full `compose up` would restart the edge on
# every deploy (a real serving gap).
ensure_proxy_definition() {
  local proxy_cid dests declared running
  proxy_cid=$(compose ps -q proxy 2>/dev/null | head -1)
  [ -n "$proxy_cid" ] || proxy_cid=$(docker ps -q --filter "label=com.docker.compose.service=proxy" | head -1)
  [ -n "$proxy_cid" ] || return 0
  dests=$(docker inspect --format '{{range .Mounts}}{{.Destination}} {{end}}' "$proxy_cid" 2>/dev/null || true)
  case " $dests " in
    *" /srv/img "*) : ;;
    *)
      log "proxy has no /srv/img mount — recreating it to attach the catalog image volume"
      compose up -d --no-deps proxy >>"$LOG" 2>&1 || log "warning: proxy did not converge"
      return 0
      ;;
  esac
  # REEA-1919 — the proxy must run with --resume (compose.prod.yml), so a
  # restart or reboot resumes the last reloaded (active) upstream instead of
  # the stale creation-time env. A command change needs a recreate, so converge
  # it once here rather than restarting the edge on every deploy.
  declared=$(compose config --format json 2>/dev/null | jq -c '.services.proxy.command // empty' 2>/dev/null || true)
  running=$(docker inspect --format '{{json .Config.Cmd}}' "$proxy_cid" 2>/dev/null || true)
  if [ -n "$declared" ] && [ "$declared" != "$running" ]; then
    log "proxy command drifted from compose (running ${running:-none}, declared $declared) — recreating it once"
    compose up -d --no-deps proxy >>"$LOG" 2>&1 || log "warning: proxy did not converge"
  fi
}

# run_long <label> <command...> — run a slow compose step in the background and
# print a heartbeat every 30 s until it exits. The ingest worker can spend its
# full 300 s stop grace checkpointing, and that silent stretch is what made the
# deploy SSH session look dead (client_loop: send disconnect: Broken pipe, exit
# 255). A line on stdout keeps the job log honest; the SSH client's keepalive
# keeps the TCP path alive. Returns the command's exit status, so the caller's
# success/failure branch is unchanged.
run_long() {
  local label="$1" pid waited=0
  shift
  "$@" >>"$LOG" 2>&1 &
  pid=$!
  while kill -0 "$pid" 2>/dev/null; do
    sleep 5
    waited=$((waited + 5))
    if [ $((waited % 30)) -eq 0 ]; then
      log "$label still running (${waited}s)"
    fi
  done
  wait "$pid"
}

# reconcile_ingest <tag> — run the ingest worker on the tag that is actually
# serving. Best-effort: the worker is not in the shopper path, so a missing
# image or a failed `up` logs and leaves the current worker running.
#
# REEA-1845 — restart ONLY when the worker's own source changed. Every deploy
# used to restart it, which aborts the matcher rebuild (one transaction over
# the whole catalog) and the in-flight job, so a job longer than the gap
# between deploys never finished. The hash below covers the files the ingest
# image runs; a docs/app-only deploy leaves the worker untouched. The worker
# gets SIGTERM first and up to stop_grace_period (60 s) to checkpoint; the
# worker stops every task at its next checkpoint and exits within 45 s.
#
# REEA-1876 — also cover the two files that shape the worker without being
# worker source: the Dockerfile's ingest stage (packages, CMD, memory cap) and
# the rendered ingest compose service (env, limits, mounts, stop grace). A
# deploy that changed only one of those used to match the old hash and leave
# the running container on its old image indefinitely.
#
# REEA-1896 — hash ONLY what the worker loads. Hashing every file under src/lib
# restarted the worker on shopper-only commits (src/lib/results, src/lib/home,
# src/lib/search) about 60 times a day; each restart aborted the in-flight
# Kuwait sweep, so the long sweeps never finished. scripts/ingest-source.mjs
# walks the import graph from worker/index.mjs, so the set stays exact as the
# worker gains modules. A UI-only deploy cannot change this hash.
ingest_source_sha() {
  local tag="$1" src=/opt/reemco/src graph stage cfg
  # Run the graph walker from the checked-out tree (mounted read-only) inside
  # the ingest image: the host has no node. Any ingest image has node, so a
  # rollback to an older tag still works.
  graph=$(docker run --rm --network none -v "$src:/src:ro" -w /src \
    --entrypoint node "${INGEST_REPO}:${tag}" /src/scripts/ingest-source.mjs /src 2>/dev/null) || graph=""
  # The ingest stage only: a change to the app runtime stage cannot affect it.
  stage=$(awk '
    f && /^FROM / { exit }
    /^FROM .* AS ingest([[:space:]]|$)/ { f = 1 }
    f { print }
  ' "$src/infra/Dockerfile" 2>/dev/null) || stage=""
  # The rendered ingest service only. Normalise the image tag: write_state
  # already wrote this deploy's tag into image-tag.env, and a per-deploy tag
  # must not look like a config change.
  cfg=$(compose config ingest 2>/dev/null \
    | sed -E 's#^([[:space:]]*)image:.*#\1image: ingest#') || cfg=""
  if [ -z "$graph" ] || [ -z "$stage" ] || [ -z "$cfg" ]; then
    log "warning: ingest source hash incomplete (graph=${#graph} stage=${#stage} config=${#cfg} bytes) — treating the worker as changed" >&2
    return 0
  fi
  printf 'v2:%s\n' "$(printf 'v2:%s:%s:%s\n' "$graph" "$stage" "$cfg" | sha256sum | cut -d' ' -f1)"
}

# ingest_source_sha_v1 — the pre-REE-A-1896 hash (every file under src/lib and
# src/types, worker, db, the loader, the lockfile, the whole Dockerfile and the
# whole compose file). Kept for the one deploy that migrates the recorded hash
# to the v2 format: if this still matches, the worker's own code has not
# changed and it must not be restarted just because the hash definition did.
# Delete once /etc/reemco/ingest-source.sha starts with v2:.
ingest_source_sha_v1() {
  local src=/opt/reemco/src
  {
    find "$src/worker" "$src/src/lib" "$src/src/types" "$src/db" -type f -print 2>/dev/null
    printf '%s\n' "$src/scripts/ts-path-loader.mjs" "$src/package.json" "$src/package-lock.json" \
      "$src/infra/Dockerfile" "$COMPOSE"
  } | LC_ALL=C sort | xargs sha256sum 2>/dev/null | sha256sum | cut -d' ' -f1
}

reconcile_ingest() {
  local tag="$1" want have have_tag cid running_image desired baseline verdict alive count
  [ -n "$tag" ] || return 0
  case "$tag" in 0000000000000000000000000000000000000000) return 0 ;; esac
  if ! docker image inspect "${INGEST_REPO}:${tag}" >/dev/null 2>&1; then
    log "warning: ${INGEST_REPO}:${tag} is not on this host — the ingest worker keeps its current tag"
    return 0
  fi
  want=$(ingest_source_sha "$tag")
  have=$(sed -n '1p' "$INGEST_SOURCE_FILE" 2>/dev/null || true)
  have_tag=$(sed -n '2p' "$INGEST_SOURCE_FILE" 2>/dev/null || true)
  baseline=$(sed -n '3p' "$INGEST_SOURCE_FILE" 2>/dev/null || true)
  cid=$(compose ps -q ingest 2>/dev/null | head -1)
  running_image=$(docker inspect --format '{{.Config.Image}}' "$cid" 2>/dev/null || true)
  desired="${INGEST_REPO}:${tag}"
  # REEA-1919 — `State.Running` is true during Docker's restart back-off, so a
  # crash-looping worker used to look alive and later deploys stayed green.
  # Read the health status and the RestartCount delta against the baseline the
  # last good deploy recorded instead (line 3 of the state file).
  verdict=$(/opt/reemco/scripts/ingest-liveness.sh "$baseline" 2>&1) || alive=$?
  alive=${alive:-0}
  count=$(printf '%s\n' "$verdict" | sed -n 's/.*restarts=\([0-9][0-9]*\).*/\1/p')
  if [ "$alive" -ne 0 ]; then
    log "ingest worker is not alive (${verdict}) — reconciling it"
  fi
  # REEA-1876 — the hash is only trusted while the container is still the one
  # it was written for. If the running image tag drifted (a manual restart, a
  # failed `up`, a stack reconcile onto another tag), reconcile instead of
  # leaving a container that no longer matches the recorded source.
  if [ "$alive" -eq 0 ] && [ -n "$want" ] && [ "$want" = "$have" ] \
     && [ -n "$have_tag" ] && [ "$running_image" = "${INGEST_REPO}:${have_tag}" ]; then
    printf '%s\n%s\n%s\n' "$want" "$have_tag" "${count:-0}" > "$INGEST_SOURCE_FILE"
    log "ingest source unchanged (${want:0:12}) — leaving the running worker on ${running_image} (${verdict})"
    return 0
  fi
  # One-time migration to the v2 hash: recompute the old hash, and when it still
  # matches the recorded value the worker's code did not change — record v2 and
  # leave the worker (and its in-flight sweep) running.
  case "$have" in
    v2:*) : ;;
    "")
      ;;
    *)
      if [ "$alive" -eq 0 ] && [ -n "$want" ] && [ -n "$have_tag" ] \
         && [ "$running_image" = "${INGEST_REPO}:${have_tag}" ] \
         && [ "$(ingest_source_sha_v1)" = "$have" ]; then
        printf '%s\n%s\n%s\n' "$want" "$have_tag" "${count:-0}" > "$INGEST_SOURCE_FILE"
        log "ingest source unchanged (legacy hash ${have:0:12} matches; recorded v2 ${want:0:12}) — leaving the running worker on ${running_image} (${verdict})"
        return 0
      fi
      ;;
  esac
  if run_long "ingest worker restart" compose up -d --no-deps ingest; then
    # `compose up` exits green even when the new worker crash-loops (a
    # type-only import left as a value import, a failed migration), so a deploy
    # used to be green with no ingest at all. Watch the new container: a
    # restart, or a container that is not running, fails the deploy.
    if ! verify_ingest_started; then
      log "FAILED: the ingest worker on ${desired} did not stay up — the app is serving, but ingest is down"
      return 1
    fi
    # REEA-1919 — record the new container's RestartCount as the baseline, so
    # the next deploy can tell a fresh restart from a crash loop.
    verdict=$(/opt/reemco/scripts/ingest-liveness.sh "" 2>&1 || true)
    count=$(printf '%s\n' "$verdict" | sed -n 's/.*restarts=\([0-9][0-9]*\).*/\1/p')
    printf '%s\n%s\n%s\n' "$want" "$tag" "${count:-0}" > "$INGEST_SOURCE_FILE"
    log "ingest worker reconciled on ${desired} (source ${want:0:12}, was ${have:0:12}, running ${running_image:-none}; ${verdict})"
  else
    log "FAILED: could not reconcile the ingest worker on ${desired}"
    return 1
  fi
}

# verify_ingest_started — watch the running ingest container for 60 s. Docker's
# RestartCount only moves when the container actually restarts, so a worker that
# dies on startup (fatal, crash loop) is visible here; `compose up` alone is not.
verify_ingest_started() {
  local cid started=$SECONDS running restarts
  cid=$(compose ps -q ingest 2>/dev/null | head -1)
  if [ -z "$cid" ]; then
    log "no ingest container to verify"
    return 1
  fi
  while [ $((SECONDS - started)) -lt 60 ]; do
    sleep 5
    running=$(docker inspect --format '{{.State.Running}}' "$cid" 2>/dev/null || true)
    restarts=$(docker inspect --format '{{.RestartCount}}' "$cid" 2>/dev/null || echo 0)
    case "$restarts" in ''|*[!0-9]*) restarts=0 ;; esac
    if [ "$restarts" -gt 0 ]; then
      log "ingest worker restarted ${restarts} time(s) in its first $((SECONDS - started))s — it is crash-looping"
      return 1
    fi
    if [ "$running" != "true" ]; then
      log "ingest worker is not running (${running:-gone}) after $((SECONDS - started))s"
      return 1
    fi
  done
  log "ingest worker stayed up for 60 s (restart count 0)"
  return 0
}

# migrate_catalog <tag> — apply db/migrations with the NEW ingest image BEFORE
# the new app slot starts. Without this the new build serves against the
# previous schema until the worker restarts (and applies them itself), which is
# the wrong order: a reader can hit a column the migration has not added yet.
#
# The ingest image is the one that carries db/migrations and
# scripts/migrate.mjs. `compose run` gives it the same DATABASE_URL, user and
# networks as the worker; REEMCO_INGEST_TAG points the run at the new image
# (the shell environment beats the env file write_state just wrote).
#
# A failed migration stops the deploy here: the current slot keeps serving. The
# runner sets a 5 s lock_timeout and retries, so a migration waits out a long
# ingest transaction instead of failing. Migrations must stay backward
# compatible with the app that is still serving — expand, deploy, contract
# (AGENTS.md); a no-transaction file must be one idempotent statement.
migrate_catalog() {
  local tag="$1"
  [ -n "$tag" ] || return 0
  case "$tag" in 0000000000000000000000000000000000000000) return 0 ;; esac
  if ! docker image inspect "${INGEST_REPO}:${tag}" >/dev/null 2>&1; then
    log "warning: ${INGEST_REPO}:${tag} is not on this host — the worker applies the migrations after the switch instead"
    return 0
  fi
  log "applying catalog migrations with ${INGEST_REPO}:${tag} before starting the new slot"
  if REEMCO_INGEST_TAG="$tag" run_long "catalog migration" \
       compose run --rm -T --no-deps ingest node scripts/migrate.mjs; then
    log "catalog migrations applied"
    return 0
  fi
  return 1
}

# reconcile_infra — apply compose-level config changes to the database and the
# cache. `compose up` is a no-op when the rendered config is unchanged; a real
# change (REEA-1845: Postgres 6 CPUs / 8 GB and its tuning) restarts that one
# service. Best-effort: the app slots and the proxy are handled elsewhere.
reconcile_infra() {
  if run_long "postgres/redis reconcile" compose up -d --no-deps postgres redis; then
    log "infrastructure services reconciled (postgres, redis)"
  else
    log "warning: could not reconcile postgres/redis — the running config stays"
  fi
}

# warm_stats_memo <slot> — REEA-1845: GET /api/catalog/stats is a reporting
# read (many count(*) scans) memoized for 60 s; its first call after a slot
# starts would otherwise sit behind an 8-40 s scan. Run it on the standby slot
# BEFORE the switch (the live slot keeps serving), so the memo is populated the
# moment the new slot receives traffic. Best-effort: a failure only logs.
warm_stats_memo() {
  local port code
  port=$(slot_port "$1")
  code=$(curl -s -o /dev/null -m 120 -w '%{http_code}' \
    "http://127.0.0.1:${port}/api/catalog/stats" 2>/dev/null || true)
  log "warmed /api/catalog/stats on slot $1 (HTTP ${code:-000})"
}

# warm_department_pages <slot> — REEA-1938: the department pages cache their
# catalog read for five minutes, but the first scan after a slot starts costs
# 4-6 s. Run them on the standby slot BEFORE the switch (the live slot keeps
# serving), so no shopper's first department visit pays it. The list is the
# seven shopper departments in src/lib/departments.ts (the browsable tiles; the
# "other" bucket is not in the navigation). Best-effort: a failure only logs.
warm_department_pages() {
  local port slug code
  port=$(slot_port "$1")
  for slug in electronics home-furniture fashion beauty-care groceries pharmacy-health toys; do
    code=$(curl -s -o /dev/null -m 90 -w '%{http_code}' \
      "http://127.0.0.1:${port}/d/${slug}" 2>/dev/null || true)
    log "warmed /d/${slug} on slot $1 (HTTP ${code:-000})"
  done
}

# ---------------------------------------------------------------------------
read_state

if [ "$RECONCILE" = "1" ]; then
  log "reconcile requested: active=$ACTIVE blue=${BLUE_TAG:-none} green=${GREEN_TAG:-none}"
  write_state "$BLUE_TAG" "$GREEN_TAG" "$ACTIVE"
  reconcile_stack "$ACTIVE"
  ACTIVE_TAG=$(slot_tag "$ACTIVE")
  case "$ACTIVE_TAG" in
    ""|0000000000000000000000000000000000000000)
      log "no tag deployed yet — reconcile only"
      exit 0
      ;;
  esac
  reconcile_ledger "$ACTIVE_TAG" "$ACTIVE"
  exec /opt/reemco/scripts/verify.sh --tag "$ACTIVE_TAG" --app-base "http://127.0.0.1:$(slot_port "$ACTIVE")"
fi

[ -n "$TAG" ] || die "--tag is required (the pinned 40-char commit sha)"
printf '%s' "$TAG" | grep -Eq '^[0-9a-f]{40}$' || die "tag '$TAG' is not a 40-char lowercase commit sha"

ACTIVE_TAG=$(slot_tag "$ACTIVE")
log "${MODE} requested: tag=$TAG active=$ACTIVE (${ACTIVE_TAG:-none}) dry_run=$DRY_RUN"

if [ "$TAG" = "$ACTIVE_TAG" ]; then
  # Idempotent re-check: the tag is unchanged, but the stack shape may not be
  # (e.g. a service was added). Converge it, then run the same gate.
  log "tag $TAG is already active on $ACTIVE — reconciling stack shape, then re-verifying"
  write_state "$BLUE_TAG" "$GREEN_TAG" "$ACTIVE"
  reconcile_stack "$ACTIVE"
  reconcile_ledger "$TAG" "$ACTIVE"
  exec /opt/reemco/scripts/verify.sh --tag "$TAG" --app-base "http://127.0.0.1:$(slot_port "$ACTIVE")"
fi

TARGET=$(other_slot "$ACTIVE")
TARGET_TAG=$(slot_tag "$TARGET")

# Fail BEFORE mutating anything if the artifact is not on the box.
if ! docker image inspect "${REPO}:${TAG}" >/dev/null 2>&1; then
  die "image ${REPO}:${TAG} is not present on this host — service untouched (still on ${ACTIVE_TAG:-nothing}). Build it first: docker build -f infra/Dockerfile --build-arg REEMCO_COMMIT=$TAG -t ${REPO}:$TAG ."
fi

if [ "$DRY_RUN" = "1" ]; then
  log "dry run: would start $TARGET with $TAG alongside $ACTIVE, wait for stamp+home 200, switch the proxy, verify (auto-rollback on failure), then stop $ACTIVE"
  exit 0
fi

# Point the target slot at the new tag in the state file. The active slot keeps
# its tag, so both images stay addressable by compose.
if [ "$TARGET" = "app" ]; then
  NEW_BLUE="$TAG"
  NEW_GREEN="$GREEN_TAG"
else
  NEW_BLUE="$BLUE_TAG"
  NEW_GREEN="$TAG"
fi
write_state "$NEW_BLUE" "$NEW_GREEN" "$ACTIVE"

ensure_volume_ownership
# P1.1 / REEA-1919 — the proxy gains the catalog image volume and runs with
# --resume; a mount or command needs a container recreate, not a reload, so
# converge it before the slot switch. Caddy is back in about a second, and the
# switch below still waits for the new slot to answer.
ensure_proxy_definition
# P1.1 — the catalog database and image store converge before the app slot, so
# an app that starts using DATABASE_URL never finds an empty address. Both are
# idempotent and not shopper-facing: a failure logs instead of failing the
# deploy (the app slot is the shopper surface and is gated below).
compose up -d --no-deps postgres >>"$LOG" 2>&1 || log "warning: postgres did not converge"
# Apply the catalog migrations BEFORE the new slot starts, with the new image.
# The schema must be ready for the build that is about to serve; the old slot
# keeps serving if a migration fails. Migrations stay backward compatible with
# the running build (expand, deploy, contract — AGENTS.md).
if ! migrate_catalog "$TAG"; then
  log "catalog migration failed for $TAG — $ACTIVE is still serving ${ACTIVE_TAG:-nothing}; no switch happened"
  exit 1
fi
log "starting $TARGET with $TAG alongside $ACTIVE (${ACTIVE_TAG:-none})"
if ! compose up -d --no-deps --force-recreate "$TARGET" >>"$LOG" 2>&1; then
  log "compose up failed for $TARGET — $ACTIVE is still serving; no switch happened"
  compose stop "$TARGET" >>"$LOG" 2>&1 || true
  exit 1
fi

if ! wait_ready "$TARGET" "$TAG"; then
  log "new build $TAG never became ready on $TARGET — stopping it; $ACTIVE keeps serving ${ACTIVE_TAG:-nothing}"
  compose stop "$TARGET" >>"$LOG" 2>&1 || true
  exit 1
fi

# REEA-1845 — warm the new slot's stats memo before it serves, so the first
# /api/catalog/stats call after the switch is a memo hit, not a cold 8.7 s scan.
warm_stats_memo "$TARGET"

# REEA-1938 — same for the seven department pages: their catalog read is
# cached for five minutes, but the first scan is 4-6 s. Warm it on the standby
# slot so the first shopper after the switch gets the cached read.
warm_department_pages "$TARGET"

# REEA-1919 — record the rollback target only now, immediately before the
# switch. A deploy that fails earlier (a migration, readiness) used to overwrite
# the target left by the last successful deploy, losing the older rollback.
write_prev "$ACTIVE_TAG" "$ACTIVE"
log "rollback target recorded: $ACTIVE (${ACTIVE_TAG:-none})"

if ! switch_upstream "$TARGET"; then
  log "caddy reload failed — proxy kept ${ACTIVE}:3000; stopping $TARGET"
  compose stop "$TARGET" >>"$LOG" 2>&1 || true
  exit 1
fi

# From here the new build is the served one. Record it before verifying so the
# state file cannot describe an upstream that is no longer live.
write_state "$NEW_BLUE" "$NEW_GREEN" "$TARGET"
record_served "$TAG" "$TARGET" "served" "$ACTIVE_TAG"

if /opt/reemco/scripts/verify.sh --tag "$TAG" --app-base "http://127.0.0.1:$(slot_port "$TARGET")"; then
  log "deploy verified: $TAG on $TARGET"
  # REEA-1845 — apply compose-level infra changes (Postgres limits/tuning)
  # before touching the worker, so the worker restarts onto the new database.
  reconcile_infra
  # P1.1 — only now move the ingest worker onto the verified commit: the worker
  # restarts on a tag that is proven serving, and a failed deploy leaves it on
  # the last good one. REEA-1845: only when its source changed. A worker that
  # cannot start fails the deploy: the app is serving, but ingest is down.
  if ! reconcile_ingest "$TAG"; then
    log "FAILED: the ingest worker did not come up on $TAG — $TARGET keeps serving, ingest is down"
    exit 1
  fi
else
  log "post-switch verify FAILED for $TAG — switching the proxy back to $ACTIVE"
  if switch_upstream "$ACTIVE"; then
    record_served "$ACTIVE_TAG" "$ACTIVE" "reverted" "$TAG"
    write_state "$NEW_BLUE" "$NEW_GREEN" "$ACTIVE"
    compose stop "$TARGET" >>"$LOG" 2>&1 || true
  else
    # REEA-1919 — the proxy may still be on $TARGET, so never stop it: a
    # stopped slot behind a live upstream is a 503 for every shopper, while an
    # idle extra slot costs nothing. The next deploy re-switches cleanly.
    log "ROLLBACK SWITCH FAILED — page the on-call; leaving $TARGET running (the proxy may still point at it)"
  fi
  exit 1
fi

log "stopping $ACTIVE (${ACTIVE_TAG:-none}) — kept stopped for rollback, not removed"
compose stop "$ACTIVE" >>"$LOG" 2>&1 || log "warning: could not stop $ACTIVE; it is idle (proxy points at $TARGET)"

log "deploy complete: $TAG is served by $TARGET; rollback target $ACTIVE (${ACTIVE_TAG:-none}) recorded in $PREV_FILE"
