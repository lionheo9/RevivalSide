const { createHydratedAckHandlers } = require("..");

module.exports = createHydratedAckHandlers([
  402, 404, 406, 409, 412, 414, 417,
  431, 433, 435, 437,
  439, 441, 443, 445, 447, 449, 457,
  459, 461, 463, 465, 469, 471, 473,
  475, 477, 479, 481, 483, 485, 487, 489,
  491, 497, 616, 803, 814,
  831, 833, 835, 838, 840,
]);

// 842 GAME_TACTICAL_COMMAND_REQ is intentionally absent: a schema-shaped default
// ACK makes the client think the operator skill fired while the managed
// simulation never runs it. packet-handlers/0842-game-tactical-command-req.js
// owns it, like the other in-battle skill packets (818, 829).
