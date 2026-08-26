#!/usr/bin/env bash
# RevivalSide launcher for macOS.
#
#   ./start.sh
#
# Sets up the environment, clears a stale listener off the ports if one is still
# holding them, then starts the normal listener flow.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")"
ROOT="$PWD"

# shellcheck source=/dev/null
source "$ROOT/revivalside-env.sh"

# Ports come from .env when set, otherwise the project defaults.
port_from_env() {
  local key="$1" fallback="$2" value=""
  [ -f "$ROOT/.env" ] && value="$(grep -E "^${key}=" "$ROOT/.env" | tail -1 | cut -d= -f2- | tr -d '"' | tr -d "'" | xargs || true)"
  [ -n "$value" ] && echo "$value" || echo "$fallback"
}

GAME_PORT="$(port_from_env CS_PORT 22000)"
HTTP_PORT="$(port_from_env CS_HTTP_MIRROR_PORT 8088)"

# Only ever kill our own listener. Anything else on these ports is someone
# else's process and gets reported, not killed.
reclaim_port() {
  local port="$1" pid cmd killed=0
  for pid in $(lsof -nP -iTCP:"$port" -sTCP:LISTEN -t 2>/dev/null || true); do
    cmd="$(ps -o command= -p "$pid" 2>/dev/null || true)"
    case "$cmd" in
      *cs-listener.js*|*revivalside-launcher-backend.js*|*CombatHost*)
        echo "[start] port $port held by stale RevivalSide listener (pid $pid) - stopping it"
        kill "$pid" 2>/dev/null || true
        killed=1
        ;;
      "")
        ;;
      *)
        echo "[start] ERROR: port $port is held by pid $pid, which is not RevivalSide:" >&2
        echo "        $cmd" >&2
        echo "        Refusing to kill it. Free the port yourself, or change CS_PORT/CS_HTTP_MIRROR_PORT in .env." >&2
        exit 1
        ;;
    esac
  done

  [ "$killed" -eq 1 ] || return 0
  for _ in $(seq 1 20); do
    lsof -nP -iTCP:"$port" -sTCP:LISTEN -t >/dev/null 2>&1 || return 0
    sleep 0.5
  done
  # Still there after 10s: escalate once, then give it a moment.
  for pid in $(lsof -nP -iTCP:"$port" -sTCP:LISTEN -t 2>/dev/null || true); do
    echo "[start] pid $pid did not exit, sending SIGKILL"
    kill -9 "$pid" 2>/dev/null || true
  done
  sleep 1
}

reclaim_port "$GAME_PORT"
reclaim_port "$HTTP_PORT"

mkdir -p "$ROOT/logs"
LOG="$ROOT/logs/listener-$(date +%Y%m%d-%H%M%S).log"
ln -sf "$LOG" "$ROOT/logs/latest.log"
echo "[start] listener on TCP $GAME_PORT / HTTP $HTTP_PORT"
echo "[start] logging to $LOG  (also logs/latest.log)"
# Keep the console output, but persist it so failures can be diagnosed afterwards.
exec npm run listen 2>&1 | tee "$LOG"
