"use strict";

// Guards the dimension (trim) dungeon skip.
//
// Packet 859 TRIM_DUNGEON_SKIP_REQ used to sit in packet-hydration's hydrated
// list with no real handler, so the client received a schema-shaped default ACK
// and believed the skip had succeeded while nothing ran — the same failure mode
// as packet 842 in SETUP-MACOS.md section 8.2. This asserts that 859 is owned by
// a real handler and that the 860 ACK this server builds is accepted by the
// client's own deserializer.

const assert = require("assert");
const path = require("path");
const {
  writeBool,
  writeSignedVarInt,
  writeNullableObject,
  writeObjectList,
  buildRewardData,
  buildItemMiscData,
} = require("../modules/packet-codec");
const { loadPacketHandlers } = require("../server/packetHandlerLoader");
const { createCsharpCombatHost } = require("../combat-handler/csharpHost");
const { findCounterSideManagedDir } = require("../modules/counterside-install");
const { getDefaultGameplayTablesDir } = require("../modules/gameplay-jsons");

const rootDir = path.resolve(__dirname, "..");
const TRIM_DUNGEON_SKIP_REQ = 859;
const TRIM_DUNGEON_SKIP_ACK = 860;

const handlers = loadPacketHandlers(
  [path.join(rootDir, "packet-handlers"), path.join(rootDir, "modules")],
  { rootDir }
);
const owner = handlers.get(TRIM_DUNGEON_SKIP_REQ);
assert(owner, `packet ${TRIM_DUNGEON_SKIP_REQ} has no handler`);
assert(
  /misc-stages/.test(owner.fileName),
  `packet ${TRIM_DUNGEON_SKIP_REQ} is owned by ${owner.fileName}, expected the misc-stages handler`
);
assert(
  !/packet-hydration/.test(owner.fileName),
  `packet ${TRIM_DUNGEON_SKIP_REQ} fell back to a hydrated default ACK`
);

// Mirrors buildTrimDungeonSkipAckPayloadData / buildTrimClearData in
// server/listener.js: errorCode, NKMTrimClearData, List<NKMRewardData>,
// List<NKMItemMiscData>, List<UnitLoyaltyUpdateData>.
function trimClearData(entry) {
  return Buffer.concat([
    writeBool(entry.isWin === true),
    writeSignedVarInt(entry.trimId),
    writeSignedVarInt(entry.trimLevel),
    writeSignedVarInt(entry.score),
    writeNullableObject(buildRewardData(entry.reward || {})),
  ]);
}

function skipAck(errorCode, clearData, rewards, costItems) {
  return Buffer.concat([
    writeSignedVarInt(errorCode),
    writeNullableObject(trimClearData(clearData || { isWin: false, trimId: 0, trimLevel: 1, score: 0, reward: {} })),
    writeObjectList(rewards.map((reward) => writeNullableObject(buildRewardData(reward)))),
    writeObjectList(costItems.map((item) => writeNullableObject(buildItemMiscData(item)))),
    writeObjectList([]),
  ]);
}

const managedDir = findCounterSideManagedDir({ rootDir, env: process.env });
if (!managedDir) {
  console.log("[trim-skip-check] PASS handler ownership; managed=SKIP (no CounterSide managed dir)");
  process.exit(0);
}

const combatHost = createCsharpCombatHost({
  enabled: true,
  projectPath: path.join(rootDir, "combat-host", "CombatHost.csproj"),
  dllPath: process.env.CS_COMBAT_HOST_PATH || undefined,
  managedDir,
  gameplayTablesDir: getDefaultGameplayTablesDir({ rootDir, env: process.env }),
  timeoutMs: 60000,
});

const cases = [
  ["3 runs", skipAck(0, { isWin: true, trimId: 102, trimLevel: 20, score: 1400, reward: {} }, [{}, {}, {}], [{ itemId: 1, countFree: "3" }])],
  ["single run", skipAck(0, { isWin: true, trimId: 101, trimLevel: 15, score: 0, reward: {} }, [{}], [])],
  ["rejection carries a zeroed object, never null", skipAck(1, null, [], [])],
];

for (const [label, payload] of cases) {
  const validation = combatHost.request("validatePacket", {
    packetId: TRIM_DUNGEON_SKIP_ACK,
    payloadBase64: payload.toString("base64"),
  });
  assert(
    validation.ok,
    `managed client schema rejected TRIM_DUNGEON_SKIP_ACK (${label}): ${validation.error || "unknown error"}`
  );
  // validatePacket only echoes the re-serialized bytes for some packet types;
  // when it does, hold the ACK to a byte-exact round trip.
  if (validation.payloadBase64) {
    const roundTrip = Buffer.from(validation.payloadBase64, "base64");
    assert.strictEqual(
      roundTrip.equals(payload),
      true,
      `TRIM_DUNGEON_SKIP_ACK (${label}) did not survive a round trip through the client's serializer`
    );
  }
}

console.log(`[trim-skip-check] PASS 859 owned by ${owner.fileName}; ${cases.length} ACK shapes accepted by the client schema`);
process.exit(0);
