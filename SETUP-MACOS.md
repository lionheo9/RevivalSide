# RevivalSide on macOS (CrossOver) — setup, fixes, and open work

Native Node + .NET 8 + Python on macOS arm64; only the frozen game client runs
under Wine/CrossOver. The Steam-managed CounterSide install is never modified —
it is only the freeze source.

Everything below was established by measurement on this machine. Where something
is unverified or unfinished, it says so.

---

## 1. Quick start

Double-click **`launcher.command`** in Finder, or:

```bash
cd ~/RevivalSide && ./start.sh
```

`start.sh` sources the environment, clears a stale listener off the ports, tees
output to `logs/latest.log`, then runs the normal flow (gameplay cache → client
patch + routing audit → listener on TCP 22000 / HTTP 8088 → launches the frozen
client through CrossOver).

It only kills a process whose command line is RevivalSide's own (`cs-listener.js`,
`revivalside-launcher-backend.js`, `CombatHost`). Anything else on those ports is
reported and the script exits rather than killing it.

`./start.sh --metal-hud` adds Apple's frame overlay to the game window (§13.5);
`--no-metal-hud` forces it off. `./start.sh --help` lists them.

Manual equivalent:

```bash
source revivalside-env.sh
npm run listen
```

`npm install` is a no-op — the repo has zero npm dependencies.

### Stopping it

**Ctrl-C in the terminal running it**, or `pkill -INT -f cs-listener.js`. Saves are
debounced by 750 ms, and SIGINT/SIGTERM trigger `flushUserDb()`; **`kill -9`
skips that handler and can lose up to 750 ms of progress.**

By default the whole stack now shuts down when you quit the game (§3.5). While it
runs it holds ~1.7 GB resident across three processes (launcher backend,
`cs-listener.js`, `CombatHost`) — that is RAM, not disk. CPU is ~0% when no client
is connected. In Activity Monitor they appear as plain `node`/`dotnet`, so the
reliable check is:

```bash
lsof -nP -iTCP:22000 -sTCP:LISTEN
```

---

## 2. Prerequisites installed

| Component | Why | Install |
| --- | --- | --- |
| Node (Homebrew) | listener | already present |
| .NET 8 SDK | CombatHost, client patcher | `brew install dotnet@8` (keg-only) |
| Python + UnityPy | `tools/cs_asset_decrypt.py` builds the Lua cache | project `.venv/` |
| Lua 5.4 | game code P/Invokes `lua54` | `brew install lua@5.4` (keg-only) |
| Wireshark CLI | packet capture + extraction | `brew install wireshark` |

### `revivalside-env.sh`

Source this in every shell that runs RevivalSide. It sets `DOTNET_ROOT`, puts
dotnet@8 on `PATH`, prepends `.macos-bin/`, and exports `CS_PYTHON_PATH` and
`REVIVALSIDE_NATIVE_LIBRARY_DIR`.

---

## 3. macOS fixes applied

### 3.1 `dotnet.exe` shim — `.macos-bin/dotnet.exe`

`toolPaths()` in `tools/revivalside-launcher-backend.js` resolves the client
patcher via `resolveTool('dotnet.exe')`, and `findOnPath` only strips extensions
when the name has none. With the literal `.exe` it finds nothing on macOS and
freeze/patch fails with *"CounterSide client patcher was not found."*

A symlink named `dotnet.exe` on `PATH` satisfies it. **No `sudo` needed** —
`findOnPath` scans `PATH` verbatim, so there is no reason to touch
`/usr/local/bin`.

### 3.2 `.env` (from `.env.example`)

| Key | Value | Why |
| --- | --- | --- |
| `CS_CAPTURED_FLOW_DIR` | `./server-data/captured-flows` | `.\...` becomes a literal filename on macOS |
| `CS_CAPTURED_TCP_DIR` | `./server-data/captured-tcp` | same |
| `CS_CAPTURED_GAME_FLOW_DIR` | `./server-data/official-game-flow` | see §5.4 |
| `CS_CSHARP_COMBAT_HOST_PROJECT` | `./combat-host/CombatHost.csproj` | same backslash issue |
| `CS_DOTNET_PATH` | `/opt/homebrew/opt/dotnet@8/bin/dotnet` | `findDefaultDotnetRuntime()` falls back to bare `dotnet`, not on PATH for a keg-only install |
| `CS_PYTHON_PATH` | `.venv/bin/python3` | UnityPy lives there |
| `CS_NEW_ACCOUNT_ROSTER_MODE` | `all` | see §6.1 |
| `CS_INVENTORY_MAX_ALL` | `10000` | see §6.2 |
| `CS_INVENTORY_MAX_SHIP` | `1000` | see §6.2 |

`CS_COUNTERSIDE_MANAGED_DIR` is deliberately left empty:
`buildListenerEnvironment()` deletes it and re-derives it from the launcher
settings file.

### 3.3 `launchClient()` → CrossOver

`tools/revivalside-launcher-backend.js` spawned `CounterSide.exe` directly, which
cannot work from a native macOS Node process. Now routed through a
`spawnFrozenClient()` helper using CrossOver's `cxstart` on darwin, keeping the
original path on Windows.

Override with `REVIVALSIDE_CX_BOTTLE` (default `Steam`) or `REVIVALSIDE_CXSTART`.

Note `npm run listen` is *not* only a listener — `startListenerService()` ends by
calling `launchClient()`. "Skip launch-client" and "run npm run listen" are
contradictory instructions; this patch reconciles them.

### 3.4 UnityPy

`tools/cs_asset_decrypt.py` needs `UnityPy`. Without it every asset bundle fails
with `files=0 errors=1` and startup dies at
`installed gameplay asset cache did not produce ...LUA_STAGE_TEMPLET.luac`.
With it, the cache builds 22,378 Lua bytecode files.

### 3.5 Shutting down with the game

`cxstart` returns immediately and the client actually runs under `wineserver`
with a different pid, so the spawned child's lifetime says nothing about whether
the game is up. `exitWhenClientExits()` in
`tools/revivalside-launcher-backend.js` polls for a `CounterSide.exe` process
instead, and stops the listener once it disappears.

`UnityCrashHandler64.exe` lives in the same frozen directory, but its command
line ends in `UnityCrashHandler64.exe`, so a `CounterSide\.exe` match does not
pick it up — verified against real process command lines.

Shutdown goes through `stopChildProcess`, which sends SIGTERM, which the
listener's `flushUserDb()` handler catches — pending debounced saves are written
before exit.

| Env var | Default | Effect |
| --- | --- | --- |
| `CS_EXIT_WITH_CLIENT` | on | `0` keeps the listener warm across relaunches (skips the ~6 s warmup) |
| `CS_EXIT_WITH_CLIENT_STARTUP_MS` | 180000 | how long to wait for the client to appear; if it never does, the listener stays up rather than exiting spuriously |
| `CS_EXIT_WITH_CLIENT_POLL_MS` | 3000 | poll interval |

Verified end-to-end with a stand-in `cxstart` (`REVIVALSIDE_CXSTART`) that spawns
a process resembling the frozen client: watcher armed, client killed, listener
stopped, ports released.

---

## 4. Combat host: four stacked defects (all fixed)

The client used to hang on the loading screen in a reconnect loop because the
managed combat host would not load.

### 4.1 `BehaviorDesigner.Runtime.dll` — IL that CoreCLR rejects, Mono accepts

`Assembly.LoadFrom` fails with `0x8007000C` "The access code is invalid", from a
path **and** from memory. Ruled out by experiment: file bytes identical to the
Steam copy, metadata streams standard `#~`, CLI header flags matching DLLs that
load fine, filesystem perms/xattrs identical, and a Mono.Cecil round-trip still
fails. Gutting the method bodies makes it load instantly — so it is the **IL**,
not the container. This is why the game runs under Wine but a native .NET 8 host
cannot load the DLL.

Fix: `ManagedAssemblyPatcher.GetShapeOnlyShimPath()`
(`combat-host/ManagedAssemblyPatcher.cs:85`) builds a shim keeping every type and
member signature, replacing each method body with `ldnull; throw`. The host only
needs these types to *resolve* — it reflects over packet types, it never runs
behavior trees. The game's own copy is untouched.

### 4.2 CoreCLR caches failed binds per assembly identity

Attempting the real DLL first poisons the name `BehaviorDesigner.Runtime` for the
whole context, so the shim could never load afterwards. Symptom: the fallback
logged "trying shim" and then silently did nothing.

Fix: `IsLoadableByRuntime()` (`combat-host/ManagedAssemblyPatcher.cs:48`) probes
in a side context first; only then does the default context commit to a file.
Used from `ResolveManagedAssembly` (`combat-host/ManagedCombatBridge.cs:3419`).

### 4.3 The probe itself crashed the runtime

A *collectible* probe context blew up the finalizer thread inside
`LoaderAllocator::Destroy` (SIGSEGV, `EXC_BAD_ACCESS`). Fix: one non-collectible
probe context, never unloaded, results cached. Leaking a probe context is the
cheap, safe trade.

### 4.4 `lua54` native library

Managed code P/Invokes `lua54`; the game ships only a Windows
`Data/Plugins/x86_64/lua54.dll`. Its exports are stock Lua 5.4, so Homebrew's
`lua@5.4` is ABI-compatible. `.macos-native/lua54.dylib` symlinks to it and
`REVIVALSIDE_NATIVE_LIBRARY_DIR` points there — that env var is already the first
entry in the host's native search path, so no code change was needed.

Verified: host warmup returns `{"ok":true}`; the listener logs
`[combat-host] warmup ok` with no fallback warning.

---

## 5. Account import from a live packet capture

The official servers are gone. The files in `captures/` are now the **only** copy
of the account state and can be re-imported into a fresh `users.json` at any time.
Keep them; ideally off this machine.

### 5.1 What was captured

| | capture 1 | capture 2 (**the good one**) |
| --- | --- | --- |
| file | `official-login.pcapng` 9.7 MB | `official-login-2.pcapng` 2.6 MB |
| session | 275 s | 428 s |
| game-stream payload | 362,973 B | **525,704 B** |
| distinct server packet ids | 19 | **55** |
| superset of the other | no | **yes — nothing lost** |

File size is a bad proxy: `-f tcp` on `en0` sweeps up all host traffic. Measure
the game stream. Capture 2 was taken with deliberate menu browsing and is a strict
superset, including the `GAME_*` combat family (804, 808, 809, 811, 817, 819, 822,
830) that capture 1 lacked entirely.

### 5.2 How to capture (for reference; servers are down)

```bash
sudo /opt/homebrew/bin/dumpcap -i en0 -w ~/RevivalSide/captures/official-login.pcapng -f tcp
```

Start before launching the game, launch the **official Steam** client (not the
frozen copy), log in, browse mail/friends/guild/shop/PvP/dive/units/office, then
**Ctrl-C in dumpcap's own terminal**. Then:

```bash
sudo chown $(whoami) ~/RevivalSide/captures/official-login.pcapng
./import-official.sh captures/official-login.pcapng
```

Three things that trip this up:

- `dumpcap` keeps running until Ctrl-C **in its own terminal**. Running the import
  from a second terminal while it is still capturing reads an unfinished file.
- The capture is written **root-owned, mode 0600**, so `chown` first.
- The importer requires `server-data/users.json` to exist. `import-official.sh`
  writes an empty skeleton when it is missing.

`import-official.sh` finds the game TCP stream itself: it extracts every candidate
stream and keeps the one containing packet id 205 (`JOIN_LOBBY_ACK`), then runs
the importer with `--switch-active --preserve-official-uid
--preserve-official-friend-code`.

macOS notes for that path: `extract-cs-pcap-fixtures.js` shells out to tshark via
`CS_TSHARK_PATH` (defaults to a Windows path); `findDefaultCombatHostPath()` in
the importer only looks for `CombatHost.exe` and Windows-RID paths, so the helper
passes `--combat-host combat-host/bin/Debug/net8.0/CombatHost.dll` explicitly
(`runDirectly` is `.exe`-only, so a `.dll` is correctly run through `dotnet`).

### 5.3 Verifying a capture

1. `tshark -r <pcap> -Y 'tcp.stream==N && tcp.analysis.lost_segment'` — a flagged
   gap only matters if no retransmission refills the range. Both captures had one
   gap; both were refilled.
2. The real proof is that the ACK **deserializes end-to-end through the game's own
   deserializer**. A hole in a varint-framed packet fails loudly.
3. Neither proves *account* completeness. `JOIN_LOBBY_ACK` has a fixed 73-field
   schema (47 populated here). Mail, friends, guild, shop and PvP data live in
   separate packets and exist only if those screens were opened while capturing.

Cross-validation: both captures import to an identical profile — level 128, 473
units, 16 ships, 44 operators, 1,759 equips, 1,729 dungeon clears, 1,448 missions.
Two independent captures agreeing is the strongest evidence available.

### 5.4 The captured-template trap

`getCapturedServerPayloadTemplate()` (`server/listener.js:4797`) reads
`CS_CAPTURED_GAME_FLOW_DIR` and returns whatever packet 205 it finds. Out of the
box that is the template **shipped with the repo** — a capture of somebody else's
fresh account. Falling back to it makes the client render a new-account tutorial,
correctly, because that is whose snapshot it was sent.

Do **not** simply repoint `CS_CAPTURED_GAME_FLOW_DIR` at an extracted capture: the
bundled template has 26 packet ids, a login capture has fewer, and the missing
ones are combat-critical.

`server-data/official-game-flow/` is therefore capture 2 (304 entries, 58 packet
ids) with 813, 1618 and 3905 backfilled from the bundled template — those were
never triggered in-session.

Sanity check by size: the bundled 205 template is 231,916 bytes decoded; a real
account's is much larger (1,040,319 here). If a fallback logs `official=231916`,
it is serving the stranger's account.

**Which templates actually matter:** with `CS_REPLAY_CAPTURED_GAME_FLOW=0` only
**205 `JOIN_LOBBY_ACK`** and **804 `GAME_LOAD_ACK`** are read (via
`getCapturedServerPayloadTemplate`). Everything else, including the three
backfills, is inert — all 8 handler call sites that send a captured payload are
gated behind `REPLAY_CAPTURED_GAME_FLOW && ctx.capturedGameFlow`, and
`capturedGameFlow` is `null` when replay is off.

### 5.5 The malformed local ACK (root cause found and fixed — see §12.2)

After importing from capture 1, the locally built `JOIN_LOBBY_ACK` did not survive
a round-trip through the client's deserializer:

```
LOCAL payload failed to deserialize (499525 bytes)
  System.Exception: [PacketReader] Malformed Varint64
    at Cs.Protocol.PacketReader.ReadRawVarInt64()
    at NKM.NKMDiveGameData.Serialize(IPacketStream stream)
    at NKM.NKMUserData.Serialize(IPacketStream stream)
```

`NKMDiveGameData` is where it *crashes*, not where it breaks — a malformed varint
desyncs the reader, so it dies at whatever field it lands on next. The real
corruption is earlier in `NKMUserData`. (`m_DiveGameData` is null for this account
and the builder correctly writes null.)

**With the capture-2 import the merge succeeds and the workaround does not fire:**

```
[JOIN_LOBBY_ACK merge] official=1040319 local=499427 merged=1204580
```

It returned, and the cause turned out to be exactly where the stack trace
pointed. `NKMDiveGameData.diveUid` is an `Int64`, and world-map uids were
generated as `userUid * 1000000n` — fine for the placeholder uid, ~375,000x over
Int64 for an imported account. The overflowing value encodes to a 12-byte varint
where 10 is the maximum, so `ReadRawVarInt64` desynced and the payload died at
whatever field it landed on. Nothing exercised it until dive became functional,
because `m_DiveGameData` had always been null. Fixed in §12.2.

`isLocalJoinLobbyAckUnusableError()` stays as the safety net, and it is worth
knowing what it costs: serving the captured official ACK hands the client a
**stale reconnectKey**, the reconnect then resolves to `uid=1000000001`
"LocalAdmin", and the player gets a level-1 account with tutorial boot templates
until they restart. If that symptom ever reappears, the local ACK is malformed
again — look for a new Int64 overflow first.

---

## 6. Account configuration

### 6.1 Roster mode applies to existing accounts

Upstream, `CS_NEW_ACCOUNT_ROSTER_MODE` is only read in the account *creation*
path, so changing it does nothing for an account that already exists.
`applyRosterModeToExistingUser()` (`server/listener.js:10378`) now runs on both
existing-user login paths in `getOrCreateUserForSteam()`. It skips accounts
already seeded at the current mode, so it fires once when the mode changes, not
every login.

Modes: `none` (official-like, empty) · `starter`/`safe` · `all`/`debug-all`.

Applied here at `all`, **merging** rather than replacing:

```
[user-db] roster-mode-applied mode=all units=43 ships=182 operators=15 changed=true
```

→ 516 units / 198 ships / 59 operators.

### 6.2 Inventory / storage caps

Capacity is clamped to a per-type `max`. Stock: equip 2200, unit 1100, ship 60,
operator 500, trophy 2000. An imported account resets to the minimums because
capacity is **not carried in `JOIN_LOBBY_ACK`**.

`modules/inventory-capacity/index.js` now reads the ceiling from the environment:
`CS_INVENTORY_MAX_ALL` raises every type, `CS_INVENTORY_MAX_<TYPE>`
(EQUIP/UNIT/SHIP/OPERATOR/TROPHY) overrides one. Set to 10,000 (ship 1,000), and
the account's stored capacity was granted directly so no expansion items are
needed.

`.env` is loaded at `server/listener.js:8`, before the module is required at
line 85, so the env vars are visible when the definitions are frozen.

---

### 6.3 Game options now persist across relaunch

**Symptom:** settings on the in-game Options → Game screen reverted on every
launch. 카메라 연출 was stuck on `all` and 카메라 추적 stuck `on`, no matter what
you set them to.

The 1636 `GAME_OPTION_CHANGE_REQ` handler echoed the request back as the ACK, so a
change stuck for the session and looked like it worked. Nothing stored it. These
options ship to the client inside `JOIN_LOBBY_ACK` as `NKMUserData.m_UserOption`,
and `buildMinimalUserOption()` (`server/listener.js`) **hardcoded** them:

```js
writeSignedVarInt(1),  // ActionCameraType.All   <- 카메라 연출 pinned to 'all'
writeBool(true),       // m_bTrackCamera         <- 카메라 추적 pinned 'on'
```

`m_UserOption` is in the host's `LocalJoinLobbyUserDataFields`, so the local
value **overrides** the captured official snapshot — those constants won on every
login.

Fixed by persisting to `user.options` in the 1636 handler and having
`buildMinimalUserOption()` read them back (`getSavedUserOptions` /
`saveUserGameOptions`). This also repairs a latent second case: the 1634
`GAME_OPTION_PLAY_CUTSCENE_REQ` handler in `modules/lobby/index.js` was *already*
saving `playCutscene`, but the builder ignored it, so that setting could never
have persisted either.

Defaults deliberately match the old hardcoded values, so an account that never
touches the options screen serializes **byte-identically** to before.

Persisted fields (all from packet 1636 unless noted):

| field | screen label |
| --- | --- |
| `actionCameraType` | 카메라 연출 (enum: None / All / MyTeam, clamped 0–2) |
| `trackCamera` | 카메라 추적 |
| `viewSkillCutIn` | skill cut-in toggle |
| `autoSyncFriendDeck` | another toggle on the same screen (read by `NKCUIGameOptionGame.SetContent`); label not resolved — **untested** |
| `defaultPvpAutoRespawn` | PvP default auto-respawn |
| `playCutscene` | from packet 1634 |

Confirmed persisting in-game for the two camera settings. The rest use the same
path.

---

## 7. Performance work

### 7.1 `users.json` size (real, but **not** the skip bottleneck)

An imported profile made `users.json` 46 MB, and `saveUserDb()` is called after
nearly every action.

- `officialSnapshot` was 17 MB of the 21.8 MB record (78%) — a dormant import
  archive with **no runtime reader** (`server/userManager.js` already lists it in
  `ARCHIVED_PROFILE_FIELDS`; only the importer touches it, at import time). Moved
  to `server-data/official-snapshots/<uid>.json` with an
  `officialSnapshotArchived` pointer left behind.
- `saveUserDb()` (`server/listener.js:10342`) now coalesces writes with a 750 ms
  debounce (`CS_USER_DB_SAVE_DEBOUNCE_MS`), auto-compacts once serialized output
  exceeds `CS_USER_DB_COMPACT_BYTES` (default 4 MB), and flushes on
  exit/SIGINT/SIGTERM.

| | before | after |
| --- | --- | --- |
| `users.json` | 46 MB | 4.6 MB |
| serialize per write | 794 ms | 23 ms |

**Honest note:** a real inefficiency, but *not* what made skipping slow. The
debounce had already moved writes off the hot path (`save=0` in the phase log).
Measure before optimizing.

### 7.2 Dungeon skip — the actual cause (fixed, confirmed fast in-game)

Phase instrumentation in `buildDungeonSkipAckPayload`
(`server/listener.js:3972`) and the `DUNGEON_SKIP_REQ` handler
(`modules/simulation/index.js`) produced:

```
runs=1   loot=1 exp=0 dungeonClear=0 unlock=1 missionTrack=706  rewardSet=0 save=0
runs=10  loot=4 exp=0 dungeonClear=0 unlock=0 missionTrack=6899 rewardSet=2 save=1
total=7741ms decode=0 build=6909 send=0 missionUpdate=832
```

Mission tracking was ~690 ms **per run**; everything else single-digit ms. Two
causes, both fixed:

1. **`refreshMissionProgress` ran once per skip run.** It rescans the whole
   mission templet table and prunes every stored mission
   (`modules/account-progression/index.js:326`). Counters accumulate, so only the
   final refresh matters. `trackStageClearMissionProgress`
   (`server/listener.js:6462`) now takes `{ deferRefresh, collectConditions }`,
   and the skip loop refreshes **once** afterwards over the union of changed
   conditions.
2. **`sendStageClearMissionUpdate` passed no condition filter.**
   `sendMissionUpdateForTabs` (`server/listener.js:6606`) rebuilds every mission
   in every lobby tab without one. The skip now stashes the conditions it changed
   on `socket.session.pendingMissionConditions`, and
   `sendStageClearMissionUpdate` (`server/listener.js:6554`) consumes them.

Ruled out by direct benchmark against the real account: `ensureAccountProgress`
6.4 ms, `trackMissionEvent` 0.4 ms, dungeon/stage catalogs both cached
(`cachedDungeonCatalog`).

The phase log line remains in place (`[dungeon-skip:phases] ... missionRefresh=`)
and is the first thing to check if skipping ever slows down again.

---

## 8. Operators (fixed)

**Symptom:** the operator portrait/skill UI never appeared in battle, and operator
skills never took effect. That turned out to be **five** independent defects, not
one, which is why it looked like a single dead feature.

**Patch the managed object, not the bytes.** `getGameLoadAckPatchSpans()` is the
**JS fallback**, not the live path. With `CS_CSHARP_COMBAT_HOST=1` (the default
here) battles are built by the combat host: `ManagedCombatBridge.TryStart`
deserializes the captured 804 into a real managed `NKMGameData`, mutates it by
reflection, and re-serializes with `BuildGameLoadAck`. Mutate it there and the
game's own serializer handles the layout — no byte-span walking, and no need to
recover the layout by diffing captures.

### 8.1 Where the operator lives

`NKMGameData.m_NKMGameTeamDataA.m_Operator`, type `NKM.NKMOperator`, serialized
9th in `NKMGameTeamData`, immediately after `m_MainShip`. Fields, in wire order:
`id`, `uid`, `level`, `exp`, `bLock`, `mainSkill`, `subSkill`, `fromContract`
(the two skills are `NKM.NKMOperatorSkill`: `id`, `level` as a **byte**, `exp`).

That maps 1:1 onto the operator records already in `users.json`, which is why the
JS side needed only extra fields, not new plumbing.

`packet-schema.json` does not describe `NKMGameData` at all, so it cannot answer
these questions — see §10.

### 8.2 The five defects

1. **Operator identity was never taken from the deck.** Nothing populated
   `m_Operator`, so whatever operator was equipped when capture 2 was taken got
   sent for every battle. It only looked right on this account because the deck's
   operator *is* the captured one (32701).
2. **A stale tactical command rode along.** The in-battle panel is driven by
   `m_listTacticalCommandData`, and **nothing ever clears it**:
   `NKMGame.SetDefaultTacticalCommand` is literally `ret`, and `AddTacticalCommand`
   only appends. Critically, **the client does not rebuild that list** —
   `NKCGameClient` does not override `SetDefaultTacticalCommand`, so its
   `callvirt` lands on the no-op. Whatever the server sends is what the player
   sees; the client then appended its own entry on top of the stale one.
3. **The operator-skill and tactical-command templet tables were not loaded** in
   the host, so `AddTacticalCommand` bailed silently at the templet lookup and the
   host could never build the command itself.
4. **Packet 842 `GAME_TACTICAL_COMMAND_REQ` had no handler.** It was being
   answered by `modules/packet-hydration` with a schema-shaped **default** ACK, so
   the client believed the skill fired while the simulation never ran it.
5. **`NKMUnitTempletBase.StatTemplet` was null for all 4249 units**, so
   enemy-targeting commands threw. See §8.5 — this one is the deepest and had the
   widest blast radius.

### 8.3 The fix, file by file

| File | Change |
| --- | --- |
| `combat-host/ManagedCombatBridge.cs` | `ApplyPlayerOperatorTeamA()` builds `NKM.NKMOperator` from the player's deck and clears the stale command list — called **before** `SetGameData` so `NKCGameServerLocal` sees it too, not just the outgoing 804. `LoadOperatorSkillTables()` loads `LUA_OPERATOR_SKILL_TEMPLET` + `LUA_TACTICAL_COMMAND_TEMPLET`. `HandleTacticalCommand()` runs the command through `NKCGameServerLocal.OnRecv`, mirroring the ship-skill path. |
| `combat-host/StateModels.cs` | `PlayerDeckData` gains operator exp / locked / fromContract / main+sub skill (`PlayerOperatorSkillData`). |
| `combat-host/CombatEngine.cs` | routes the `handleTacticalCommand` command. |
| `modules/unit/index.js` | `buildPlayerDeckForGameLoad` sends those operator fields. **Essential** — without `mainSkill`, `AddTacticalCommand` bails and no command is ever built. |
| `combat-handler/index.js` | `handleTacticalCommand` (thin wrapper over the existing generic `handleManagedSkill`). |
| `packet-handlers/0842-game-tactical-command-req.js` | **new** — owns 842. |
| `modules/packet-hydration/handlers/0402-0842-hydrated-reqs.js` | 842 removed from the hydrated list, like 818 and 829 already were. Handler files load by **basename**, so `0402-…` wins over `0842-…` on a tie — removing it from the list is the fix, not renaming. |
| `server/listener.js` | decoder, dispatcher, and a client-safe fallback ACK. |

**The fallback ACK must never carry a null `cTacticalCommandData`.**
`NKCGameClient.OnRecv` dereferences it on *every* path, including the error path,
so a null one faults the client mid-battle. The fallback sends a real object with
error code 93.

### 8.4 Two repairs that were worse than the bug

Both were attempts to work around §8.2 item 5 before its real cause was known.
Recorded because both looked reasonable and both made things materially worse:

- **Calling `NKMUnitManager.LoadFromLUA` to reload the stat tables.** It `Clear()`s
  `m_dicNKMUnitStatTempletBy{StrID,ID}` **and** `m_dicNKMUnitTemplet{StrID,ID}`
  before reloading. The last two are working unit tables populated by `NKCInit`,
  so this wiped good data and forced a re-walk of 4249 per-unit files → slow
  battle loads and a battle crash. It was also redundant: `NKCInit` already loads
  all four stat files.
- **Filling the null `StatTemplet`s with a default instance.** Scoped to a single
  call, an applied buff outlives the command and is re-evaluated on the next
  frame against a restored null — that stalls the sync loop and **freezes the
  client mid-battle** (cost, AI and animation all stop, indistinguishable from a
  disconnect). Applied permanently, every unit got zeroed stats and battles broke
  outright.

**A fallback that reports success while doing nothing is worse than the failure it
replaces.** The default templet made the linkage diagnostic read a healthy
`4249/4249` while every stat was zero — which is what got this misdiagnosed as a
broken gameplay cache.

### 8.5 Why enemy-targeting operators failed (and only those)

`NKMUnit.IsBuffAllowed` only reads unit stats for buffs carrying an
`m_AffectCostRange` (defined in `LUA_BUFF_TEMPLET2.luac` as `{min, max}`). With
`StatTemplet` null, exactly those buffs threw.

Of **43** operator commands, **5** carry cost-gated buffs:

| operator | TCID | cost gates |
| --- | --- | --- |
| VIVIEN | 32601 | `{4,10}` |
| MITCH | 32711 | `{1,3}` + `{4,10}` |
| ASHA | 32716 | `{4,10}` |
| RAT | 32721 | `{1,3}` + `{4,10}` |
| LEEJISOO (이지수) | 32723 | `{1,4}` + `{5,10}` |

The other 38 — SYSOP (시솝) included — never reach that code path, which is why
the breakage looked selective and random.

Real cause: `ManagedAssemblyPatcher.PatchNkcInitCombatOnly` truncates `NKCInit` at
IL_0416, before NKCInit's own `NKCTempletContainerUtil.InvokeJoin()` at IL_12b0.
`NKMUnitTempletBase.Join()` is the **only** code in the assembly that assigns
`StatTemplet`. The stats had loaded correctly all along; nothing ever linked them.
Fixed by `JoinUnitTempletBases()` — one reflective
`NKMTempletContainer<NKMUnitTempletBase>.Join()`.

Consequence worth knowing: units now carry **real stats for the first time**, so
combat numbers moved across the board. That is the join landing, not a regression.

### 8.6 Verified

Through the real host path (JS-built deck → `startBattle` → `inspectGameLoadAck`),
with no workaround in place:

```
statTemplet  NUT_NORMAL=3567/3567 NUT_OPERATOR=43/43 NUT_SHIP=633/633 NUT_SYSTEM=6/6
teamA        operator=32723/920109336341864723 lv=100 main=32723:lv8 sub=1013:lv11
             tcResolve=[m_Tactical → TC_OPR_LEEJISOO → tcTemplet=32723]
             tacticalCommands=1[tcid=32723:lv8]
```

Each deck operator now resolves its own command instead of the capture's 32701,
and four different operators fire and survive 120 post-command sync frames.
Timing unchanged: warmup ~0.8 s, `startBattle` ~90 ms, 0.4 ms/sync frame.

Confirmed working in-game for SYSOP and LEEJISOO. **MITCH, RAT, VIVIEN and ASHA
were not tested individually** — same code path, so they should behave the same.

### 8.7 Still open — summon operators are probably still broken

`m_listOperatorUnitData` is left empty (`operatorUnits=0[]` above). The official
capture also has it empty, so it matches the captured payload, but that is not the
same as being correct: **6 of the 43** operator commands summon a unit, and a
summon needs that list populated.

| operator | summoned unit |
| --- | --- |
| ANASTASIA | `NKM_UNIT_OPR_ANASTASIA_SUMMON` |
| GRAFFITI | `NKM_UNIT_OPR_GRAFFITI_SUMMON` |
| MOTHER | `NKM_UNIT_OPR_MOTHER_SUMMON` |
| GRACE | `NKM_UNIT_OPR_GRACE_SUMMON` |
| NATALIA | `NKM_UNIT_OPR_NATALIA_SUMMON` |
| CREW | `NKM_UNIT_OPR_CREW_SUMMON` |

`NKMGameServerHost.UseTacticalCommand_RealAffect` reads
`m_listOperatorUnitData` at its tail (IL_01F8) and calls `RespawnUnit` for each
entry, guarded by `String.IsNullOrEmpty(m_UnitStrID)`. With the list empty the
buff/debuff half of those six commands still applies, but nothing is ever
summoned. **Untested — none of the six were tried in game.**

The lever is `NKMDungeonManager.MakeOperatorUnitData(teamData)` — the game's own
builder, which fills the list from `m_Operator`. In the official flow it is called
from `NKCLocalServerManager.MakeDevGameData`, the local-server path this host
emulates. Calling it from `ApplyPlayerOperatorTeamA` is the obvious next step, and
it must run **after** `ApplyPlayerDeckTeamA`, which also clears the list and never
refills it. Not done here because it adds units to a battle and could not be
verified without a real session.

---

## 9. Other known gaps

- **Storage cap not carried in the ACK** — hence §6.2. Any other capacity-like
  field imported from a capture will show official-default values, not upgraded
  ones.
- **Local ACK builder (§5.5)** — root cause found and fixed (§12.2). The safety net stays; if it ever fires again, suspect a new Int64 overflow.
- **`officialSnapshot` archived** — if a future tool needs it, it is at
  `server-data/official-snapshots/<uid>.json`, not inline in `users.json`.
- **Capture completeness** — only what the client requested during those two
  sessions exists. Anything never opened on screen was never sent.
- **`NKCInit` is truncated by the assembly patcher** (§8.5). `JoinUnitTempletBases()`
  restores the one consequence that was found. Anything else `NKCInit` does after
  IL_0416 is still skipped, so a templet that mysteriously reads empty or unlinked
  in the host is worth checking against that cut before assuming the data is bad.
- **`m_listOperatorUnitData` unused** (§8.7).

---

## 10. Debugging notes

- `summarizeHostError()` (`combat-handler/index.js`) and `summarizeErrorLine()`
  (`server/listener.js`) both truncate errors to a **single line**, hiding inner
  exceptions and `ReflectionTypeLoadException.LoaderExceptions`. Set
  `CS_COMBAT_HOST_VERBOSE=1` to print the full text in both.
- The combat host's **stderr is only surfaced when the host process exits**
  (`combat-handler/csharpHostWorker.js` buffers it), so `Console.Error` in a
  running host goes nowhere.
- `TryMergeJoinLobbyAck` deserializes the official and local payloads through the
  same code path; a stack trace alone cannot tell them apart. They are now in
  separate try/catch blocks labelling `OFFICIAL payload failed...` /
  `LOCAL payload failed...` with byte counts.
- `dotnet build` writes to `combat-host/bin/Debug/net8.0/`, but the listener runs
  a copy under `combat-host/bin/host-cache/<hash>/`. Testing the host by hand
  means running the freshly built DLL, **not** whatever is in `host-cache`.
- `CS_USE_LOCAL_JOIN_LOBBY_ACK=0` does **not** bypass the local ACK builder — it
  was tried and the malformed packet was still produced and sent.
- Do not read `[JOIN_LOBBY_ACK local]` as "the lobby loaded". It only means the
  server sent an ACK; heartbeats continue on a stuck loading screen. A client that
  really reached the lobby issues shop/mission/roster requests — if the only
  packet types are login, `JOIN_LOBBY` and `RECONNECT`, it is looping.
- The listener writes nothing to disk on its own; `start.sh` tees to
  `logs/latest.log`.
- **Recovering a packet layout offline.** `packet-schema.json` omits whole types —
  `NKMGameData` is not in it at all — so it cannot answer questions about game
  data. Dump the `Serialize` IL from
  `frozen-client/*/Data/Managed/Assembly-CSharp.dll` with Mono.Cecil instead
  (already in the NuGet cache via `combat-host/CombatHost.csproj`). The bodies are
  linear `stream.PutOrGet(ref this.<field>)` sequences, so **IL order is wire
  order**, and the encodings match the existing helpers in `server/listener.js`
  one for one. Scanning method bodies for a field reference also answers "who
  reads this field".
- **Reading a cached Lua table — `lua -e` is a trap.** `lua -e 'script' FILE` puts
  the path in **`arg[0]`**, not `arg[1]`, so `loadfile(arg[1])` reads empty stdin
  and *every* table looks empty, including ones that load fine. This produced a
  confident, wrong "the gameplay cache is corrupt" diagnosis. Inline the path:
  `lua -e 'loadfile("/abs/path")(); print(type(_G.m_SomeTable))'`, or pass it to a
  real `.lua` script file, where `arg[1]` does work. Check that a control case
  actually passes under the same command before concluding a file is bad.
- The host's warmup response now carries the table-load status as `Summary`
  (`tableLoad[...]`, `statTemplet[...]`, `stats[...]`), and `combat-handler` logs
  it — a bad run is usually diagnosable from that one line.
- Captured flow payloads under `server-data/official-game-flow/` are **lz4-framed**
  when `manifest.json` marks the entry `compressed: true`, and XOR-masked
  otherwise. Feeding a raw `.payload.bin` to the host fails with a misleading
  `Malformed Varint`; decode with `lz4StreamDecompress` / `decryptCopy` first.
- Port already in use: `lsof -nP -iTCP:22000 -sTCP:LISTEN -t | xargs kill`
  (`start.sh` does this automatically for RevivalSide's own processes).

---

## 11. Files

### Created (untracked)

| Path | Purpose |
| --- | --- |
| `revivalside-env.sh` | environment for every shell |
| `start.sh` | launcher: port reclaim + logging + `npm run listen` |
| `import-official.sh` | pcap → extract → import a profile |
| `launcher.command` | Finder double-click → `start.sh` |
| `.macos-bin/dotnet.exe` | symlink satisfying `resolveTool('dotnet.exe')` |
| `.macos-native/lua54.dylib` | symlink to Homebrew liblua 5.4 |
| `.venv/` | Python + UnityPy |
| `server-data/official-game-flow/` | capture-2 packet templates (4.4 MB) |
| `server-data/official-snapshots/` | archived `officialSnapshot` (16 MB) |
| `captures/*.pcapng` | **irreplaceable** account captures (30 MB) |
| `packet-handlers/0842-game-tactical-command-req.js` | operator skill activation (§8) — unlike the rest of this table, repo source that should be committed |

Committed tooling added in §12:

| Path | Purpose |
| --- | --- |
| `tools/recover-equip-presets.js` | rebuild equip presets from the captured 1039 (§12.5) |
| `tools/check-trim-dungeon-skip.js` | guards packet 859 ownership + ACK shape; runs in `check:listener` |

### Modified tracked files — expect `git pull` conflicts

```
combat-handler/index.js                 verbose host error output,
                                        handleTacticalCommand
combat-host/CombatEngine.cs             handleTacticalCommand routing
combat-host/ManagedAssemblyPatcher.cs   shape-only shim + loadability probe
combat-host/ManagedCombatBridge.cs      probe-first resolve, labelled merge failures,
                                        operator + tactical command (§8),
                                        operator/tactical templet loading,
                                        JoinUnitTempletBases (§8.5)
combat-host/StateModels.cs              operator fields on PlayerDeckData
modules/inventory-capacity/index.js     env-configurable caps
modules/packet-hydration/handlers/      842 removed from the hydrated list (§8.3)
  0402-0842-hydrated-reqs.js
modules/simulation/index.js             dungeon-skip phase timing
modules/unit/index.js                   operator fields in the game-load deck
server/listener.js                      ACK fallback, roster-on-existing, debounced
                                        saves, mission-refresh deferral, skip timing,
                                        tactical command 842/843, persisted game
                                        options (§6.3)
packet-handlers/1636-game-option-       persist options instead of only echoing
  change-req.js
tools/revivalside-launcher-backend.js   launchClient via cxstart, Metal HUD (§13.5)
tools/check-revivalside-launcher-        Metal HUD launch-environment guard
  backend.js
tools/CounterPassClientPatcher/         120 FPS frame-limit option (§13)
  Program.cs
```

Since the §12 merge, these also carry upstream feature code, not just macOS
fixes — so a future `git pull` conflict here is expected to be substantial:

```
combat-host/ManagedCombatBridge.cs      battle-condition levels, assist units,
                                        dungeon team-A units preserved
combat-host/StateModels.cs              BattleConditionLevels, AssistUnits
modules/world-map/index.js              uid bounds, dive deck set, dive artifact
                                        conditions, DIVE_START cityID echo
modules/misc-stages/handlers/           packet 859 TRIM_DUNGEON_SKIP_REQ
  0000-1221-misc-stage-starts.js
packet-handlers/0801-game-load-req.js   dive assist units + artifact conditions
server/listener.js                      trim conditions and levels, trim skip
                                        payload, dive condition passthrough
```

The shim and probe fixes in `combat-host/` are arguably upstreamable — they are
platform-conditional in effect, not macOS-specific in code.

### Backups

- `server-data/users.json.pre-archive-*`, `.pre-capture2-*`, `.snapshot-*`,
  `.bak-*`
- `server-data/users.backups/*-import-official-profile.json` (pre-import)
- `captures/official-login.pcapng.bak`

The captures outrank all of these: they can regenerate `users.json` from scratch.

---

## 12. Upstream merge and game-mode work (2026-08-27)

The fork's branches were merged in, then the dimension-trimming and dive modes
they added were debugged against the real account.

### 12.1 The repo has no shared history with its own branches

`upstream/main` is a **single orphan commit** with no parents — a squashed
snapshot. Every feature branch descends from a different root
(`e7031bf5 Initial RevivalSide repo setup`, 95 commits). So `git merge` reports
unrelated histories, and merging a branch *tip* reverts main's newer work.
Cherry-pick the specific feature commits instead.

`remote.upstream.fetch` was also pinned to `main` only, which is why the other
branches were invisible:

```bash
git config --unset-all remote.upstream.fetch
git config --add remote.upstream.fetch '+refs/heads/*:refs/remotes/upstream/*'
```

Merged: `feature/dive` (PR #28 — dive + dimension trimming), the private-PvP
relay, and an imported-save achievement fix. Skipped: the Android/`kmp` commits
(mobile), and `sqlite-migration-test` (a 288k-line checkpoint dump that deletes
files main has).

### 12.2 World-map uids must stay inside Int64

`defaultNextUid` computed `userUid * 1000000n`. See §5.5 — this is the bug that
made the account render as level 1 with the tutorial. Uids now fold the account
into 1e12 before scaling, a stored cursor that fails the bound is re-seeded, and
`normalizeDiveState` folds already-persisted dive uids so an existing save
repairs itself on load.

**Any new uid handed to the client must fit Int64.** That is the standing lesson.

### 12.3 Dimension trimming

`LUA_TRIM_DUNGEON` carries two battle-condition columns nobody read:

| column | meaning |
| --- | --- |
| `TrimDungeonBC` | the dungeon's environmental effect — `BC_TRIM_JUNGLE_01` (41021) is the periodic heal on jungle mobs, `BC_TRIM_VOLCANO_01` (41011) the health degradation on volcano |
| `TrimLevelBC` | `BC_TRIM_MOB_BUFF` (41000), the level-scaled mob buff |

`classifyMiscDungeon`'s trim branch returned neither, so trim battles ran with an
empty condition set. The fierce branch three lines above resolves its conditions
the same way — that is the shape to copy.

**`m_BattleConditionIDs` is a `Dictionary<int,int>` of id → LEVEL, and the level
scales the effect.** Both writers pinned it to 1 (`battleConditionLevelEntries`
emitted `[id, 1]`, and the host's `ApplyBattleConditionIds` assigned `= 1`), so
`DEBUFF_BC_TRIM_VOLCANO_HP_REGEN` (`m_StatValue1` -120, `m_StatAddPerLevel1` -25)
drained 1.20%/s at every dimension level. Confirmed in game: level 20 now drains
5.95%/s, matching `value + addPerLevel * (level - 1)`.

The level itself came from the dungeon row's `TrimLevel_Low` — the bottom of the
band — so a level-20 run on a 15-20 dungeon resolved as 15. It now comes from
`user.miscStages.trim.current.trimLevel`.

**Volcano's third map spawns friendly units.** `NKM_BATTLE_TRIM_VOLCANO_1_3` has
`m_listDungeonUnitRespawnA` with six `NKM_MOB_NORMAL_CHALLENGE_TRIM_TOWER_MISSILE`
on team A; the first map has no team-A list, which is why only the third map felt
impossible without them. `NKMDungeonManager.MakeGameTeamData` builds them into
`m_listEvevtUnitData`, and `ApplyPlayerDeck` cleared that list a few lines later
and refilled only `m_listUnitData`. Snapshot/restore now protects it.

**Packet 859 `TRIM_DUNGEON_SKIP_REQ` had no handler** — it sat in
packet-hydration's list and got a schema-shaped default ACK, so the client saw a
success and nothing ran. Same failure mode as packet 842 (§8.2). Now owned by
`modules/misc-stages`, guarded by `tools/check-trim-dungeon-skip.js`.

Two traps worth remembering from that work:

- The skip must **not** send `TRIM_INTERVAL_INFO_NOT` (1242). Its first field is
  `trimIntervalId` and `buildTrimIntervalInfoNotPayload` hardcodes it to 0, which
  reads as "no trim week is running": the client answered a skip with
  "주간이 종료되었습니다" and bounced to the world map. `TRIM_END_REQ` sends the
  same packet harmlessly only because the client is already leaving.
- The rejection ACK must carry a **real zeroed** `NKMTrimClearData`, never null —
  the same lesson as `cTacticalCommandData` in §8.3.

### 12.4 Dive

- **Dive squads live in a separate deck set.** `resolveDeckIndexForGameLoad`
  routes to `DECK_TYPE_DIVE` only when the request carries a `diveStageID`.
  Without it the lookup falls through to the daily/normal decks — a different set
  of teams. This produced reinforcements from the wrong roster, and could hand
  back a unit already fielded, which then could not deploy.
- **The free reinforcement slot is `m_listAssistUnitData`.**
  `NKCGameHud.SetAssistDeck` renders it as HUD deck slot 5, and
  `NKMGameServerHost.GetNextAutoRespawnIndexAssist` walks the list in order, which
  is what makes the idle squads' leaders arrive one at a time.
  `ApplyPlayerDeck` cleared it and never refilled it — the same shape as the
  volcano towers above.
- **`DIVE_START_ACK.cityID` is a branch, not decoration.** There are two dive
  families: `DIVE_SEARCH_1..80` (stages 1010..1800), opened from its own menu and
  belonging to no city, and `DIVE_EVENT_1..80` (10101..10180), a world-map event
  owned by a city — only the latter has a matching `WET_DIVE` row in
  `LUA_WORLDMAP_EVENT_GROUP` (`WET_DIVE = 1`, which is the ordinal the client
  tests). A plain dive sends `cityID` 0 and expects 0 back; answering with a
  defaulted city id sent the client into the city branch, where
  `NKMWorldMapEventTemplet.Find(0)` returned null and was dereferenced with no
  null check. The handler threw before `ScenChangeFade(21)`, so the dive was
  created and the token spent without ever being entered — hence the button
  reading "resume dive" and needing a second press.
- **Artifacts are battle conditions.** `LUA_DIVE_ARTIFACT.m_RefBattleCondition_ID`
  is each artifact's effect (112 of 116 rows have one; the other four are resource
  turn-ins). Nothing passed them to the game load, so collected artifacts did
  nothing. Note `m_Category` is display-only in the client — `NKCUtilString` uses
  it for description and sort order, nothing gates on it — and the id space is
  sparse (116 rows spanning 1..166), so a high id is not evidence of a bug.

### 12.5 Equip presets

Presets never travel in `JOIN_LOBBY_ACK` — `NKMInventoryData` has five fields and
none is a preset list. The client fetches them with `EQUIP_PRESET_LIST_REQ`
(1038) and the server answers 1039 from `inventory.equipPresets`, which the
official-profile importer never fills: it handles *office* presets, not *equip*
presets. The account's real presets were in the capture all along.

```bash
node tools/recover-equip-presets.js            # dry run
node tools/recover-equip-presets.js --apply    # writes, backing up first
```

Recovered 100 presets (52 named). Re-encoding them through packet-codec's own
`buildEquipPresetData` reproduces the captured payload byte for byte.

### 12.6 The recurring shape of these bugs

Nearly every defect in this section is the same one: **the machinery exists and
the data table exists, but nothing connects them.** Before writing new logic,
check whether the columns are already there and simply unread —
`TrimDungeonBC`, `TrimLevelBC`, `m_listDungeonUnitRespawnA`,
`m_RefBattleCondition_ID`, `m_listAssistUnitData` were all in that state. Two
tables are still unread today: `LUA_TRIM_POINT` (60 rows of per-level scoring,
which is why trim scores are always 0 — there is a literal
`// TODO: Calculate score based on battle performance`) and
`LUA_TRIM_GROUP.TrimGroupCombatPenalty`.

Dumping IL with Mono.Cecil (§10) answered every one of these faster than reading
the JS did. The client is the specification.

### 12.7 Still open

- Dive map lines render only for nodes the player clicks. `GetMovableSlotRange`
  allows `SlotIndex ± 1`, so *some* missing edges are correct by design; whether
  adjacent lanes are also missing is unconfirmed.
- Trim score is always 0 (`LUA_TRIM_POINT` unread).
- `buildTrimIntervalInfoNotPayload` reports `trimIntervalId = 0`.
- Gacha ceiling — the user intends to redesign it rather than restore it.

---

## 13. 120 FPS and the Metal HUD (2026-08-28)

### 13.1 Game time is not frame-dependent — verified before touching anything

The worry with raising a frame cap is that the simulation advances per *frame*
rather than per *second*, so more frames means faster combat. It does not, on
either side.

**Authoritative side: a fixed 1/30 accumulator, no matter what the renderer
does.** `NKCLocalServerManager.Update(dt)` banks `Time.deltaTime` and calls
`UpdateInner(0.033333335f)` once per whole step:

```
updateTime += dt
while (updateTime >= 1/30) { updateTime -= 1/30; UpdateInner(1/30); }
```

RevivalSide's own host uses the same constant —
`ManagedFrameDelta = 0.033333335f` (`combat-host/ManagedCombatBridge.cs:28`),
clamped to at most 3 catch-up frames per call and driven by
`DYNAMIC_BATTLE_SYNC_INTERVAL_MS` = 33 ms (`combat-handler/index.js:427`).
`NKMGameServerHost.Update(delta)` then advances
`m_GameTime += delta * m_GameSpeed` and hands that delta to every subsystem, so
the tick is a real-time step, not a frame counter.

**Client side: delta-scaled, and it consumes syncs by game time, not by frame
count.** `NKC_SCEN_GAME.ScenUpdate` calls
`NKCGameClient.Update(Time.deltaTime)`, which multiplies by the speed factor and
calls `UpdateInner` — no accumulator, so the client's copy of the game does step
once per rendered frame. That copy is presentation and prediction only; outcomes
arrive in `GAME_SYNC`, and `NKCGameClient.SyncGameTimer` applies a queued sync
only once `m_GameTime` has passed the packet's own `m_fGameTime`. Frame rate
changes how finely that gap is walked, never how far.

The only two hardcoded 1/60 constants left in the client are caps on how much a
single frame may add to the "no packet received" watchdogs —
`m_fLastRecvTime` in `NKCGameClient.UpdateInner` and `m_fNoSyncDataTime` in
`ProcessSyncDataLatency`:

```
if (m_fDeltaTime >= 1/60) accumulator += 1/60; else accumulator += m_fDeltaTime;
```

A frame shorter than 1/60 banks its real delta, so at 120 both watchdogs keep
true wall-clock time — identical to 60. **30 is the odd one out**: it accumulates
at half speed, so its nominal 10 s reconnect timeout is really 20 s. Raising the
cap makes those timers *more* correct, not less.

`Data/globalgamemanagers` has `vSyncCount = 0` on both quality levels, so
`Application.targetFrameRate` is the thing that actually decides.

### 13.2 The patch

`tools/CounterPassClientPatcher/Program.cs`, `PatchGameFrameLimit`, applied
automatically with every other client patch:

| Target | Change |
| --- | --- |
| `NKCGameOptionData.GetFrameLimit()` | body rewritten whole: `0 → 30`, `1 → 60`, anything higher → the configured ceiling |
| `NKCUIGameOptionGraphic.Init` | label array grown from 2 to 3 entries with a literal `"120 FPS"`, and the slot-5 button's `max` raised from 1 to 2 so `NKCUIGameOptionMultiStateButton` cycles through it |
| `NKCGameOptionData.SetSpineHalfUpdate` + `ApplyToGame` | `frameLimit == Sixty` → `frameLimit != Thirty` |

That last one is not cosmetic. `Spine.Unity.SkeletonGraphic.UseHalfUpdate` is
what Normal animation quality buys, and both writers gated it on
`== Sixty` — so selecting 120 would have silently promoted every UI skeleton to
a full-rate update. `NKCAnimSpine.Update` already asks the question the other way
(`if (GameFrameLimit == Thirty) halfUpdate = false`); the patch makes the other
two agree with it. At 120 with Normal quality, Spine now runs at 60 — the same
halving 60 gets.

`GET_STRING_OPTION_30_FPS` / `_60_FPS` resolve to the literals `"30 FPS"` and
`"60 FPS"` in both the English and Korean tables, so an untranslated `"120 FPS"`
matches the row it sits in.

The enum is left alone. `GraphicOptionGameFrameLimit.ENUM_COUNT` is still 2 and
nothing in the client range-checks the field: `LoadLocal` reads the PlayerPrefs
int unclamped (default 1) and `Save` writes it straight back, so the third state
persists across relaunch exactly like the other two. It is a **local** option —
`NKM_LOCAL_SAVE_GAME_OPTION_GRAPHIC_GAME_FRAME_LIMIT` in PlayerPrefs, not
`NKMUserOption` — so unlike §6.3 there is nothing for the server to store.

### 13.3 Tuning it

| Knob | Default | Effect |
| --- | --- | --- |
| `CS_GAME_FRAME_LIMIT_MAX` (or `--game-frame-limit-max <n>`) | 120 | the third option's value, clamped to 61–1000 |
| same, set to `0` | — | skips the patch and leaves the stock 30/60 pair |

Re-running with a different number retunes in place (the `GetFrameLimit` body is
rewritten whole rather than edited), and running twice with the same number is a
no-op — the patcher reports `already patched`. `--status` prints
`[counter-pass-patch] game-frame-limit-max=120`; on an unpatched DLL it reads
`60`.

### 13.4 Deliberately not changed

- **The 30 Hz server tick stays.** `ManagedFrameDelta` is the same constant the
  client's own local server uses. Raising it would move combat maths, not
  smoothness, and would desync the host from what the client expects.
- **The graphic-quality presets.** `SetGameOptionDataByGrahpicQuality` still
  writes frame limit 0 or 1, so picking a preset drops 120 back to 60 — the same
  way it already drops 60 to 30.
- **The two boot-time `targetFrameRate = 30` constants.**
  `NKCScenManager.Awake` sets it before `NKCScenManager.Start` applies the saved
  option a moment later, and `NKCPatcherManager.Init` is only reachable from the
  updater coroutine that the frozen-official-update bypass skips.

### 13.5 Metal HUD — why `launchctl setenv` cannot work here

There is no in-game toggle to build. The Metal HUD is drawn by the driver, and
Metal reads `MTL_HUD_ENABLED` once as the process comes up — nothing running
inside the client can turn it on afterwards. So it is a launch-time decision:

```bash
./start.sh --metal-hud       # on
./start.sh --no-metal-hud    # off, even if .env or the shell asked for it
```

`REVIVALSIDE_METAL_HUD=1` in `.env` turns it on for the Finder launcher too, and
a hand-exported `MTL_HUD_ENABLED` is honoured when neither is set. Every other
`MTL_HUD_*` knob (alignment, scale, opacity) is inherited untouched.

**`launchctl setenv MTL_HUD_ENABLED 1` fails for two independent reasons**, and
the second is the one that matters:

1. `launchctl setenv` only seeds processes launchd itself starts. `start.sh`
   already has its environment by then, and the client is spawned from the
   launcher backend, not from launchd.
2. **The bottle overrides it.** `cxbottle.conf` for the Steam bottle carries
   `"MTL_HUD_ENABLED" = "0"`, and `CXBottle::set_environment` applies the
   `[EnvironmentVariables]` section *after* the inherited environment
   (`CrossOver/bin/wine:653`). Exporting the variable into the launching process
   is therefore not enough either — the bottle wins.

`cxstart --env` is read last of all (`wine:722`), after both, so it is the one
handle that beats the bottle. `spawnFrozenClient` now appends
`--env MTL_HUD_ENABLED=<value>` when the HUD is wanted
(`frozenClientLaunchArgs`), and omits it otherwise so the bottle's own 0 stands.

Measured directly, which is how the override was found:

```
$ MTL_HUD_ENABLED=1 cxstart --bottle Steam -- cmd /c set | grep MTL_HUD
MTL_HUD_ENABLED=0                    <- inherited value discarded

$ cxstart --bottle Steam --env "MTL_HUD_ENABLED=1" -- cmd /c set | grep MTL_HUD
MTL_HUD_ENABLED=1                    <- --env wins
```

The same probe confirms `CX_GRAPHICS_BACKEND=d3dmetal`, so there is a Metal
backend for the HUD to attach to. `tools/check-revivalside-launcher-backend.js`
guards both halves — the environment resolution and the `--env` argument — since
a HUD that silently never appears looks exactly like a HUD that is switched off.

### 13.6 Still open

- **Confirmed in game by feel, not by measurement.** The third option appears on
  Options → Graphics and selecting it is perceptibly smoother; nothing has
  actually counted the frames yet, which is what §13.5 is for. On the tooling
  side, patch / retune / re-run / `--restore` were all exercised against a
  scratch copy of the stock DLL and the frozen client's routing audit passes.
- The Metal HUD override is verified as far as the wine process environment
  (`cmd /c set` reports `MTL_HUD_ENABLED=1`). **Whether the overlay actually
  draws over a D3DMetal game window has not been seen yet.**
