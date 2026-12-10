#!/usr/bin/env bash
# Reemco box alerts — one timer, four conditions, de-duplicated mail.
#
#   /opt/reemco/scripts/alerts.sh          (systemd timer, every 5 minutes)
#
# Conditions (the ticket's list):
#   1. ingest stall: no ingest job has finished for 30 minutes;
#   2. a store with fresh_12h = 0 for 6 hours (no offer fetched in the
#      trailing 12 h window for that long — i.e. its last fetch is 18 h old);
#   3. the root filesystem above 85% used;
#   4. the ingest worker restarting more than 3 times in an hour.
#
# Each condition mails once per incident: the state file remembers the last
# send per key and suppresses repeats for the cooldown; when the condition
# clears the key is removed, so the next incident mails immediately. The state
# file lives in /var/lib/reemco (created by deploy.sh, owned by deploy).
#
# Thresholds are env-overridable so a staged test can force each condition:
#   ALERT_INGEST_STALL_MIN=0 ALERT_STORE_STALE_H=0 ALERT_DISK_PCT=0 \
#   ALERT_RESTARTS_PER_HOUR=0 /opt/reemco/scripts/alerts.sh
#
# Mail leaves through the box's null-client postfix (deploy.sh installs it).
# Recipient: REEMCO_ALERT_TO in /etc/reemco/release.env, else the board owner.
# Exit status is always 0 unless the state dir is unwritable: an alert script
# must not fail a timer because one check could not read its input.
set -uo pipefail

SITE=$(sed -n 's/^REEMCO_SITE_ADDRESS=//p' /etc/reemco/release.env 2>/dev/null | tail -1)
SITE=${SITE:-ns539626.ip-144-217-72.net}
TO=${ALERT_TO:-$(sed -n 's/^REEMCO_ALERT_TO=//p' /etc/reemco/release.env 2>/dev/null | tail -1)}
TO=${TO:-smartprogrammer@windowslive.com}
FROM=$(sed -n 's/^REEMCO_ALERT_FROM=//p' /etc/reemco/app.env 2>/dev/null | tail -1)
FROM=${FROM:-"Reemco <alerts@${SITE}>"}
FROM=${FROM#\"}
FROM=${FROM%\"}
SENDMAIL=${ALERT_SENDMAIL:-/usr/sbin/sendmail}

STALL_MIN=${ALERT_INGEST_STALL_MIN:-30}
STORE_H=${ALERT_STORE_STALE_H:-6}
DISK_PCT=${ALERT_DISK_PCT:-85}
RESTARTS=${ALERT_RESTARTS_PER_HOUR:-3}
COOLDOWN_H=${ALERT_COOLDOWN_H:-6}
STATE_DIR=${ALERT_STATE_DIR:-/var/lib/reemco}
STATE="$STATE_DIR/alerts.state"
NOW=$(date +%s)
ISO=$(date -u +%FT%TZ)

log() { printf '%s alerts: %s\n' "$ISO" "$*"; }

mkdir -p "$STATE_DIR" 2>/dev/null || true
if [ ! -w "$STATE_DIR" ]; then
  log "warning: state dir $STATE_DIR is not writable — mail will not be de-duplicated"
fi
[ -f "$STATE" ] || printf '' >"$STATE" 2>/dev/null

kv_get() { sed -n "s/^$1=//p" "$STATE" 2>/dev/null | tail -1; }
kv_set() {
  local key="$1" value="$2" tmp
  tmp=$(mktemp "$STATE.XXXXXX" 2>/dev/null) || return 0
  { grep -v "^${key}=" "$STATE" 2>/dev/null || true; printf '%s=%s\n' "$key" "$value"; } >"$tmp" \
    && mv "$tmp" "$STATE" 2>/dev/null || rm -f "$tmp"
}
kv_del() {
  local key="$1" tmp
  tmp=$(mktemp "$STATE.XXXXXX" 2>/dev/null) || return 0
  { grep -v "^${key}=" "$STATE" 2>/dev/null || true; } >"$tmp" \
    && mv "$tmp" "$STATE" 2>/dev/null || rm -f "$tmp"
}

send_mail() { # subject body
  {
    printf 'To: %s\n' "$TO"
    printf 'From: %s\n' "$FROM"
    printf 'Subject: %s\n' "$1"
    printf 'Date: %s\n' "$(date -R)"
    printf 'Auto-Submitted: auto-generated\n'
    printf 'MIME-Version: 1.0\n'
    printf 'Content-Type: text/plain; charset=UTF-8\n\n'
    printf '%s\n' "$2"
  } | "$SENDMAIL" -t
}

# alert_once <key> <subject> <body> — mail unless this incident already mailed
# inside the cooldown. The key is what the state file remembers.
alert_once() {
  local key="$1" last
  last=$(kv_get "sent.$key")
  if [ -n "$last" ] && [ $((NOW - last)) -lt $((COOLDOWN_H * 3600)) ]; then
    log "suppressed $key (sent $(( (NOW - last) / 60 )) min ago)"
    return 0
  fi
  if send_mail "$2" "$3"; then
    kv_set "sent.$key" "$NOW"
    log "SENT $key"
  else
    log "mail failed for $key"
  fi
}

clear_alert() { kv_del "sent.$1"; }

container_for() { # compose service name -> container id
  docker ps -q --filter "label=com.docker.compose.service=$1" 2>/dev/null | head -1
}

psqlq() { # one -tA query, pipe-separated rows
  local pg
  pg=$(container_for postgres)
  [ -n "$pg" ] || return 1
  docker exec "$pg" psql -U reemco -d reemco -tA -F '|' -c "$1" 2>/dev/null
}

check_ingest_stall() {
  local age counts last
  age=$(psqlq "select coalesce(extract(epoch from now() - max(updated_at)), 999999)::bigint from ingest_jobs where status = 'done'") || {
    log "ingest stall: database unreachable — skipped"
    return 0
  }
  [ -n "$age" ] || age=999999
  if [ "$age" -le $((STALL_MIN * 60)) ]; then
    clear_alert ingest_stall
    return 0
  fi
  counts=$(psqlq "select count(*) filter (where status='queued'), count(*) filter (where status='running'), count(*) filter (where status='failed' and updated_at > now() - interval '24 hours') from ingest_jobs") || counts="?|?|?"
  last=$(psqlq "select coalesce(to_char(max(updated_at) at time zone 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"'), 'never') from ingest_jobs where status='done'") || last=unknown
  alert_once ingest_stall \
    "[Reemco] ingest stall: no job finished in $((age / 60)) min" \
    "Reemco box alert: ingest stall

Host: ${SITE}
At:   ${ISO}
No ingest job has finished for $((age / 60)) minutes (threshold ${STALL_MIN}).
Last finished job: ${last}
Queued | running | failed 24h: ${counts}

Check: docker logs --tail 80 reemco-ingest-1
       sudo grep -E 'ingest|worker' /var/log/reemco/deploy.log | tail -20
A stalled queue leaves every store's prices frozen; best price ignores offers
older than 48 h."
}

check_store_stale() {
  local rows slug age fresh window_h
  window_h=$((12 + STORE_H))
  rows=$(psqlq "select r.slug, extract(epoch from now() - max(o.fetched_at))::bigint as age, count(*) filter (where o.fetched_at > now() - interval '12 hours') as fresh from retailers r join offers o on o.retailer_id = r.id where r.enabled and r.country = 'KW' group by r.slug order by r.slug") || {
    log "store freshness: database unreachable — skipped"
    return 0
  }
  [ -n "$rows" ] || return 0
  while IFS='|' read -r slug age fresh; do
    [ -n "$slug" ] || continue
    if [ "${fresh:-0}" -gt 0 ] || [ "${age:-0}" -lt $((window_h * 3600)) ]; then
      clear_alert "store.$slug"
      continue
    fi
    alert_once "store.$slug" \
      "[Reemco] ${slug}: no fresh offers for ${STORE_H}h" \
      "Reemco box alert: store stale

Host:  ${SITE}
At:    ${ISO}
Store: ${slug}
fresh_12h has been 0 for ${STORE_H} h (the 12 h window is empty; last offer
fetched $((age / 3600)) h ago).

Check the store's lane: docker logs --tail 80 reemco-ingest-1 | grep ${slug}
and GET /admin/ingest. A store with no fresh offers shows stale prices or none."
  done <<<"$rows"
}

check_disk() {
  local pct
  pct=$(df -P / 2>/dev/null | awk 'NR==2 { gsub(/%/, "", $5); print $5 }')
  [ -n "$pct" ] || { log "disk: df failed — skipped"; return 0; }
  if [ "$pct" -le "$DISK_PCT" ]; then
    clear_alert disk
    return 0
  fi
  alert_once disk \
    "[Reemco] disk ${pct}% full (threshold ${DISK_PCT}%)" \
    "Reemco box alert: disk above ${DISK_PCT}%

Host: ${SITE}
At:   ${ISO}
/ is ${pct}% used.

The box is the only host. Check: df -h /; docker system df;
/var/log/reemco/*.log; docker images. deploy.sh prunes old images on every
deploy, so a jump here is usually logs or the image store."
}

check_worker_restarts() {
  local cid count prev events kept n e
  cid=$(container_for ingest)
  [ -n "$cid" ] || { log "worker restarts: no ingest container — skipped"; return 0; }
  count=$(docker inspect --format '{{.RestartCount}}' "$cid" 2>/dev/null) || {
    log "worker restarts: inspect failed — skipped"
    return 0
  }
  [ -n "$count" ] || return 0
  prev=$(kv_get restarts.count)
  events=$(kv_get restarts.events)
  kept=""
  for e in ${events//,/ }; do
    [ $((NOW - e)) -lt 3600 ] && kept="${kept}${kept:+,}${e}"
  done
  if [ -n "$prev" ] && [ "$count" -gt "$prev" ]; then
    for ((e = prev + 1; e <= count; e++)); do
      kept="${kept}${kept:+,}${NOW}"
    done
    log "worker restart detected (RestartCount ${prev} -> ${count})"
  fi
  kv_set restarts.count "$count"
  kv_set restarts.events "$kept"
  n=0
  for e in ${kept//,/ }; do n=$((n + 1)); done
  if [ "$n" -le "$RESTARTS" ]; then
    clear_alert restarts
    return 0
  fi
  alert_once restarts \
    "[Reemco] ingest worker restarted ${n} times in an hour" \
    "Reemco box alert: ingest worker crash loop

Host: ${SITE}
At:   ${ISO}
${n} restarts in the last hour (threshold ${RESTARTS}); RestartCount is now ${count}.

Check: docker inspect reemco-ingest-1 --format '{{.RestartCount}} {{.State.Health.Status}}'
       docker logs --tail 100 reemco-ingest-1
A worker that restarts in back-off can look Running to a deploy while it has
not claimed a job since the last restart."
}

check_ingest_stall
check_store_stale
check_disk
check_worker_restarts
exit 0
