"use strict";

// Recovers equip presets from the captured official EQUIP_PRESET_LIST_ACK.
//
// Equip presets never travel in JOIN_LOBBY_ACK — NKMInventoryData has no preset
// field. The client asks for them with EQUIP_PRESET_LIST_REQ (1038) and the
// server answers 1039 from inventory.equipPresets, which the official-profile
// importer never populates (it imports office presets, not equip presets). So an
// imported account always shows an empty preset page.
//
// The account's real presets do exist: packet 1039 is in the captured flow. This
// reads that capture and writes the presets into the user record, after which
// presetListAck serves them normally.
//
//   node tools/recover-equip-presets.js                 # dry run, prints what it found
//   node tools/recover-equip-presets.js --apply         # writes users.json (backs it up first)
//
// Options: --flow-dir <dir>  --users <path>  --uid <userUid>

const fs = require("fs");
const path = require("path");
const {
  readSignedVarInt,
  readSignedVarLong,
  readString,
  readSignedVarLongList,
} = require("../modules/packet-codec");

const EQUIP_PRESET_LIST_ACK = 1039;

function parseArgs(argv) {
  const args = { apply: false, flowDir: null, users: null, uid: null };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--apply") args.apply = true;
    else if (arg === "--flow-dir") args.flowDir = argv[++index];
    else if (arg === "--users") args.users = argv[++index];
    else if (arg === "--uid") args.uid = String(argv[++index] || "");
  }
  return args;
}

// Unsigned varint. packet-codec exports only the zigzag readers, and list counts
// are written with writeVarInt, so decoding them as signed would be wrong.
function readVarInt(buffer, offset = 0) {
  let result = 0;
  let shift = 0;
  for (;;) {
    if (offset >= buffer.length) throw new Error("varint ran past end of buffer");
    const byte = buffer[offset++];
    result |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) break;
    shift += 7;
  }
  return { value: result >>> 0, offset };
}

// Mirrors lz4StreamDecompress / lz4BlockDecode in server/listener.js. Kept local
// so this tool does not have to load the listener, which starts a server on
// require.
function lz4BlockDecode(input, outputLength) {
  const output = Buffer.alloc(outputLength);
  let inputOffset = 0;
  let outputOffset = 0;
  while (inputOffset < input.length) {
    const token = input[inputOffset++];
    let literalLength = token >> 4;
    if (literalLength === 15) {
      let value;
      do {
        value = input[inputOffset++];
        literalLength += value;
      } while (value === 255);
    }
    input.copy(output, outputOffset, inputOffset, inputOffset + literalLength);
    inputOffset += literalLength;
    outputOffset += literalLength;
    if (inputOffset >= input.length) break;
    const matchOffset = input[inputOffset] | (input[inputOffset + 1] << 8);
    inputOffset += 2;
    let matchLength = token & 0x0f;
    if (matchLength === 15) {
      let value;
      do {
        value = input[inputOffset++];
        matchLength += value;
      } while (value === 255);
    }
    matchLength += 4;
    for (let index = 0; index < matchLength; index += 1) {
      output[outputOffset + index] = output[outputOffset - matchOffset + index];
    }
    outputOffset += matchLength;
  }
  if (outputOffset !== outputLength) {
    throw new Error(`lz4 output length mismatch: expected ${outputLength}, decoded ${outputOffset}`);
  }
  return output;
}

function lz4StreamDecompress(payload) {
  let offset = 0;
  const chunks = [];
  while (offset < payload.length) {
    const flags = readVarInt(payload, offset);
    offset = flags.offset;
    const outputLength = readVarInt(payload, offset);
    offset = outputLength.offset;
    const compressed = (flags.value & 1) !== 0;
    let inputLength = outputLength.value;
    if (compressed) {
      const rawInputLength = readVarInt(payload, offset);
      offset = rawInputLength.offset;
      inputLength = rawInputLength.value;
    }
    const block = payload.subarray(offset, offset + inputLength);
    offset += inputLength;
    chunks.push(compressed ? lz4BlockDecode(block, outputLength.value) : Buffer.from(block));
  }
  return Buffer.concat(chunks);
}

// NKMPacket_EQUIP_PRESET_LIST_ACK: errorCode, List<NKMEquipPresetData>.
// NKMEquipPresetData: presetIndex, presetType, presetName, List<long> equipUids.
function decodePresetListAck(payload) {
  let offset = 0;
  const errorCode = readSignedVarInt(payload, offset);
  offset = errorCode.offset;
  const count = readVarInt(payload, offset);
  offset = count.offset;

  const presets = [];
  for (let index = 0; index < count.value; index += 1) {
    // Elements are written through writeNullableObject: a bool marker, then body.
    const present = payload[offset] !== 0;
    offset += 1;
    if (!present) continue;
    const presetIndex = readSignedVarInt(payload, offset);
    offset = presetIndex.offset;
    const presetType = readSignedVarInt(payload, offset);
    offset = presetType.offset;
    const presetName = readString(payload, offset);
    offset = presetName.offset;
    const equipUids = readSignedVarLongList(payload, offset);
    offset = equipUids.offset;
    presets.push({
      presetIndex: presetIndex.value,
      presetType: presetType.value,
      presetName: presetName.value,
      equipUids: equipUids.value.map((value) => String(value)),
    });
  }
  return { errorCode: errorCode.value, presets, consumed: offset, total: payload.length };
}

function findCapturedAck(flowDir) {
  const manifestPath = path.join(flowDir, "manifest.json");
  if (fs.existsSync(manifestPath)) {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    const entries = Array.isArray(manifest) ? manifest : manifest.entries || manifest.packets || [];
    const entry = entries.find((row) => row && Number(row.packetId) === EQUIP_PRESET_LIST_ACK);
    if (entry) {
      return {
        file: path.join(flowDir, entry.payloadFile),
        compressed: entry.compressed === true,
      };
    }
  }
  const fallback = fs
    .readdirSync(flowDir)
    .filter((name) => name.endsWith(`_${EQUIP_PRESET_LIST_ACK}.payload.bin`))
    .sort();
  if (!fallback.length) return null;
  return { file: path.join(flowDir, fallback[0]), compressed: true };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const root = path.resolve(__dirname, "..");
  const flowDir = path.resolve(args.flowDir || path.join(root, "server-data", "official-game-flow"));
  const usersPath = path.resolve(args.users || path.join(root, "server-data", "users.json"));

  const located = findCapturedAck(flowDir);
  if (!located) {
    console.error(`no captured packet ${EQUIP_PRESET_LIST_ACK} found under ${flowDir}`);
    process.exit(1);
  }

  const raw = fs.readFileSync(located.file);
  const payload = located.compressed ? lz4StreamDecompress(raw) : raw;
  const decoded = decodePresetListAck(payload);

  console.log(`[presets] source ${path.relative(root, located.file)} (${raw.length}b -> ${payload.length}b)`);
  console.log(`[presets] errorCode=${decoded.errorCode} presets=${decoded.presets.length} consumed=${decoded.consumed}/${decoded.total}`);
  if (decoded.consumed !== decoded.total) {
    console.error(`[presets] REFUSING: ${decoded.total - decoded.consumed} trailing bytes; the layout does not match`);
    process.exit(1);
  }

  const named = decoded.presets.filter((preset) => preset.presetName);
  const filled = decoded.presets.filter((preset) => preset.equipUids.some((uid) => uid !== "0"));
  console.log(`[presets] named=${named.length} withEquips=${filled.length}`);
  for (const preset of decoded.presets.slice(0, 10)) {
    console.log(`   [${preset.presetIndex}] type=${preset.presetType} name=${JSON.stringify(preset.presetName)} equips=[${preset.equipUids.join(", ")}]`);
  }
  if (decoded.presets.length > 10) console.log(`   ... ${decoded.presets.length - 10} more`);

  const usersRaw = fs.readFileSync(usersPath, "utf8");
  const db = JSON.parse(usersRaw);
  // saveUserDb writes compact once the file passes CS_USER_DB_COMPACT_BYTES.
  // Re-indenting a compacted 4 MB save here would balloon it until the listener
  // next compacts, so keep whatever shape it already has.
  const wasCompact = !/\n\s+"/.test(usersRaw.slice(0, 4096));
  const users = db.users || db;
  const uid = args.uid || Object.keys(users)[0];
  const user = users[uid];
  if (!user) {
    console.error(`user ${uid} not found in ${usersPath}`);
    process.exit(1);
  }

  // A preset pointing at an equip the account no longer holds would show as an
  // empty slot in game, so report the overlap before writing anything.
  const equips = (user.inventory && user.inventory.equips) || null;
  const owned = new Set(
    Array.isArray(equips)
      ? equips.map((equip) => String((equip && (equip.uid || equip.equipUid)) || ""))
      : Object.keys(equips || {}).map(String)
  );
  const referenced = new Set();
  for (const preset of decoded.presets) {
    for (const equipUid of preset.equipUids) if (equipUid !== "0") referenced.add(String(equipUid));
  }
  const missing = [...referenced].filter((equipUid) => !owned.has(equipUid));
  console.log(`[presets] equip refs=${referenced.size} owned=${owned.size} missing=${missing.length}`);
  if (missing.length) console.log(`   missing sample: ${missing.slice(0, 5).join(", ")}`);

  if (!args.apply) {
    console.log("\n[presets] dry run; re-run with --apply to write them into users.json");
    return;
  }

  user.inventory = user.inventory && typeof user.inventory === "object" ? user.inventory : {};
  const before = Array.isArray(user.inventory.equipPresets) ? user.inventory.equipPresets.length : 0;

  const backup = `${usersPath}.pre-preset-recovery-${new Date().toISOString().replace(/[:.]/g, "").replace("T", "-").slice(0, 15)}`;
  fs.copyFileSync(usersPath, backup);

  user.inventory.equipPresets = decoded.presets;
  fs.writeFileSync(usersPath, `${JSON.stringify(db, null, wasCompact ? 0 : 2)}\n`);

  console.log(`\n[presets] backup  ${path.relative(root, backup)}`);
  console.log(`[presets] applied uid=${uid} equipPresets ${before} -> ${decoded.presets.length}`);
}

main();
