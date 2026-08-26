const GAME_OPTION_CHANGE_ACK = 1637;

module.exports = {
  packetId: 1636,
  name: "GAME_OPTION_CHANGE_REQ",
  handle(ctx, socket, packet) {
    // ACK mirrors the requested option payload with a success errorCode prefix.
    // The request body is already the option tuple:
    // actionCameraType, trackCamera, viewSkillCutIn, autoSyncFriendDeck,
    // defaultPvpAutoRespawn.
    const requestOptions = ctx.decryptCopy(packet.payload);
    const payload = Buffer.concat([ctx.writeSignedVarInt(0), requestOptions]);

    // Echoing the ACK only makes the change stick for this session. These
    // options ship to the client inside JOIN_LOBBY_ACK as NKMUserData.m_UserOption,
    // so persist them or the next launch serves the defaults again.
    const user = socket.session && socket.session.user;
    const req = ctx.decodeGameOptionChangeReq(packet.payload);
    if (user && req) {
      ctx.saveUserGameOptions(user, {
        actionCameraType: req.actionCameraType,
        trackCamera: req.trackCamera,
        viewSkillCutIn: req.viewSkillCutIn,
        autoSyncFriendDeck: req.autoSyncFriendDeck,
        defaultPvpAutoRespawn: req.defaultPvpAutoRespawn,
      });
      if (ctx.config.USE_LOCAL_USER_DB && typeof ctx.saveUserDb === "function") ctx.saveUserDb();
      console.log(
        `[GAME_OPTION_CHANGE_REQ] actionCamera=${req.actionCameraType} track=${req.trackCamera ? 1 : 0} ` +
          `skillCutIn=${req.viewSkillCutIn ? 1 : 0} autoSyncFriendDeck=${req.autoSyncFriendDeck ? 1 : 0} ` +
          `pvpAutoRespawn=${req.defaultPvpAutoRespawn}`
      );
    }

    if (socket.session && socket.session.gameReplay) {
      ctx.sendServerGamePacket(socket, GAME_OPTION_CHANGE_ACK, payload, "game-option-change");
      return true;
    }
    ctx.sendGameResponse(socket, packet, GAME_OPTION_CHANGE_ACK, payload, "game-option-change");
    return true;
  },
};
