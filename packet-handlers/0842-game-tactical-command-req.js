module.exports = {
  packetId: 842,
  name: "GAME_TACTICAL_COMMAND_REQ",
  handle(ctx, socket, packet) {
    const req = ctx.decodeGameTacticalCommandReq(packet.payload);
    if (req) {
      console.log(`[GAME_TACTICAL_COMMAND_REQ] tcid=${req.tcid}`);
    }
    if (ctx.config.DYNAMIC_BATTLE_MANAGER && ctx.handleDynamicBattleTacticalCommand(socket, req)) {
      return true;
    }
    return false;
  },
};
