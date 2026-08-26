#!/usr/bin/env bash
# Extract an official JOIN_LOBBY_ACK from a packet capture and import it as a
# local profile.
#
#   ./import-official.sh captures/official-login.pcapng
#
# Finds the game TCP stream itself: it extracts each candidate stream and keeps
# the one that actually contains packet id 205 (JOIN_LOBBY_ACK).
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")"
ROOT="$PWD"
# shellcheck source=/dev/null
source "$ROOT/revivalside-env.sh"

PCAP="${1:-}"
if [ -z "$PCAP" ] || [ ! -f "$PCAP" ]; then
  echo "usage: ./import-official.sh <capture.pcapng>" >&2
  exit 2
fi

export CS_TSHARK_PATH="${CS_TSHARK_PATH:-/opt/homebrew/bin/tshark}"
if [ ! -x "$CS_TSHARK_PATH" ]; then
  echo "ERROR: tshark not found at $CS_TSHARK_PATH (brew install wireshark)" >&2
  exit 1
fi

# dumpcap runs under sudo, so its output file is root-owned and mode 0600.
if [ ! -r "$PCAP" ]; then
  echo "ERROR: cannot read $PCAP (owner $(stat -f '%Su' "$PCAP" 2>/dev/null), mode $(stat -f '%Sp' "$PCAP" 2>/dev/null))." >&2
  echo "       dumpcap ran as root. Take ownership first:" >&2
  echo "         sudo chown $(whoami) \"$PCAP\"" >&2
  exit 1
fi

# Surface tshark's own error instead of reporting it as "no streams".
if ! tshark_probe="$("$CS_TSHARK_PATH" -r "$PCAP" -c 1 2>&1)"; then
  echo "ERROR: tshark could not read $PCAP" >&2
  echo "       $tshark_probe" >&2
  exit 1
fi

if pgrep -f "dumpcap .*$(basename "$PCAP")" >/dev/null 2>&1; then
  echo "WARNING: dumpcap still appears to be capturing to this file." >&2
  echo "         Press Ctrl-C in its terminal first, or the capture may be incomplete." >&2
fi

# The importer requires users.json to exist; it is normally created by the
# listener on first run, so a fresh checkout (or a reset account) has none yet.
USER_DB="$ROOT/server-data/users.json"
if [ ! -f "$USER_DB" ]; then
  echo "[import] creating empty $USER_DB"
  mkdir -p "$(dirname "$USER_DB")"
  cat > "$USER_DB" <<'JSON'
{
  "schemaVersion": 1,
  "nextUserUid": "1000000001",
  "nextFriendCode": "10000001",
  "activeUserUid": "",
  "users": {}
}
JSON
fi

JOIN_LOBBY_ACK_PACKET_ID=205
CLIENT_IP="$(ipconfig getifaddr en0 2>/dev/null || true)"
[ -n "$CLIENT_IP" ] && echo "[import] client ip: $CLIENT_IP" || echo "[import] client ip: (unknown, letting the extractor infer it)"

MANAGED_DIR="$(ls -d "$ROOT"/frozen-client/*/Data/Managed 2>/dev/null | tail -1 || true)"
[ -n "$MANAGED_DIR" ] || MANAGED_DIR="$(ls -d "$ROOT"/frozen-client/*/Data/Managed 2>/dev/null | head -1 || true)"
COMBAT_HOST="$ROOT/combat-host/bin/Debug/net8.0/CombatHost.dll"
if [ ! -f "$COMBAT_HOST" ]; then
  echo "[import] building combat host..."
  dotnet build "$ROOT/combat-host/CombatHost.csproj" --nologo >/dev/null
fi

OUT_ROOT="$ROOT/captures/extracted"
rm -rf "$OUT_ROOT"; mkdir -p "$OUT_ROOT"

# Candidate streams: known game-server ports first, then everything else.
known_filter='tcp.port==22000 || tcp.port==20001 || tcp.port==20002 || tcp.port==20003 || tcp.port==20004'
streams_known="$("$CS_TSHARK_PATH" -r "$PCAP" -Y "$known_filter" -T fields -e tcp.stream 2>/dev/null | grep -E '^[0-9]+$' | sort -un || true)"
streams_all="$("$CS_TSHARK_PATH" -r "$PCAP" -Y 'tcp.len>0' -T fields -e tcp.stream 2>/dev/null | grep -E '^[0-9]+$' | sort -un || true)"
CANDIDATES="$(printf '%s\n%s\n' "$streams_known" "$streams_all" | awk 'NF && !seen[$0]++')"

if [ -z "$CANDIDATES" ]; then
  echo "ERROR: no TCP streams with payload in $PCAP" >&2
  echo "       The capture contains $("$CS_TSHARK_PATH" -r "$PCAP" -T fields -e frame.number 2>/dev/null | wc -l | xargs) frames," >&2
  echo "       but none carry TCP payload. Did the game actually log in while capturing?" >&2
  exit 1
fi
echo "[import] candidate streams: $(echo "$CANDIDATES" | tr '\n' ' ')"

FOUND_DIR=""
for s in $CANDIDATES; do
  dir="$OUT_ROOT/stream-$s"
  mkdir -p "$dir"
  if ! node "$ROOT/tools/extract-cs-pcap-fixtures.js" "$PCAP" "$dir" game "$s" "$CLIENT_IP" >/dev/null 2>&1; then
    rm -rf "$dir"; continue
  fi
  [ -f "$dir/manifest.json" ] || { rm -rf "$dir"; continue; }
  hits="$(python3 - "$dir/manifest.json" "$JOIN_LOBBY_ACK_PACKET_ID" <<'PY'
import json, sys
try:
    manifest = json.load(open(sys.argv[1]))
except Exception:
    print(0)
    raise SystemExit
want = int(sys.argv[2])
entries = manifest.get("server") or []
print(sum(1 for e in entries if str(e.get("packetId", "")) == str(want)))
PY
)" || hits=0
  if [ "${hits:-0}" -gt 0 ] 2>/dev/null; then
    echo "[import] stream $s contains $hits JOIN_LOBBY_ACK packet(s)"
    FOUND_DIR="$dir"
    break
  fi
  rm -rf "$dir"
done

if [ -z "$FOUND_DIR" ]; then
  echo "ERROR: no JOIN_LOBBY_ACK (packet id $JOIN_LOBBY_ACK_PACKET_ID) found in any stream." >&2
  echo "       The capture probably does not cover a full login through to the lobby." >&2
  exit 1
fi

echo "[import] importing from $FOUND_DIR"
node "$ROOT/tools/import-official-join-lobby-profile.js" \
  --capture-dir "$FOUND_DIR" \
  --combat-host "$COMBAT_HOST" \
  ${MANAGED_DIR:+--managed-dir "$MANAGED_DIR"} \
  --switch-active \
  --preserve-official-uid \
  --preserve-official-friend-code \
  "${@:2}"

echo "[import] done. Start the server with ./start.sh"
