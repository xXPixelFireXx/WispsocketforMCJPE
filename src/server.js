function attachJavaClient(session, sendBinary, { host, port, username, authMode }) {
  if (session.mcClient) {
    try {
      session.mcClient.end();
    } catch (_) {}
    session.mcClient = null;
  }

  const cleanHost = String(host || '').trim();
  const parsedPort = Number(port);
  const targetPort = Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535
    ? parsedPort
    : 25565;

  if (!cleanHost) {
    sendBinary(encodeConnectionStatus(2, 'Missing server host'));
    return;
  }

  console.log(`[MC] Connecting to ${cleanHost}:${targetPort} as ${username || 'JPE_Player'}`);
  sendBinary(encodeConnectionStatus(0, `Connecting to ${cleanHost}:${targetPort}...`));

  let client;
  try {
    client = mc.createClient({
      host: cleanHost,
      port: targetPort,
      username: username || 'JPE_Player',
      auth: authMode === 1 ? 'microsoft' : 'offline',
      version: false,
      connectTimeout: 10000,
    });
  } catch (err) {
    const msg = err && err.message ? err.message : 'Failed to create MC client';
    console.error('[MC] createClient threw:', msg);
    sendBinary(encodeConnectionStatus(2, msg));
    return;
  }

  session.mcClient = client;

  client.on('connect', () => {
    console.log(`[MC] TCP connected to ${cleanHost}:${targetPort}`);
    sendBinary(encodeConnectionStatus(0, 'Handshaking with Java server...'));
  });

  client.on('login', (packet) => {
    console.log('[MC] Login complete, entityId:', packet && packet.entityId);
    if (packet && typeof packet.entityId === 'number') {
      session.playerEntityId = packet.entityId;
    }
    sendBinary(encodeConnectionStatus(1, 'Connected'));
    sendBinary(encodeChatReceive('Connected to Java server via JPE bridge.'));
  });

  client.on('position', (packet) => {
    if (typeof packet.x === 'number') session.player.x = packet.x;
    if (typeof packet.y === 'number') session.player.y = packet.y;
    if (typeof packet.z === 'number') session.player.z = packet.z;
    if (typeof packet.yaw === 'number') session.player.yaw = packet.yaw;
    if (typeof packet.pitch === 'number') session.player.pitch = packet.pitch;
  });

  client.on('playerChat', (ev) => {
    const sender = ev.senderName || 'Server';
    const text = ev.plainMessage || ev.unsignedChat || '';
    if (text) {
      sendBinary(encodeChatReceive(`<${sender}> ${text}`));
    }
  });

  client.on('systemChat', (packet) => {
    if (!packet || !packet.formattedMessage) return;
    try {
      const parsed = JSON.parse(packet.formattedMessage);
      const plain = typeof parsed === 'string' ? parsed : (parsed.text || JSON.stringify(parsed));
      if (plain) sendBinary(encodeChatReceive(plain));
    } catch (_) {
      sendBinary(encodeChatReceive(String(packet.formattedMessage)));
    }
  });

  client.on('spawn_entity', (packet) => {
    if (!packet || typeof packet.entityId !== 'number') return;
    const isPlayer = packet.type === 128 || String(packet.type).includes('player');
    session.entities.set(packet.entityId, {
      entityId: packet.entityId,
      entityType: isPlayer ? 0 : 1,
      mobRegistryId: isPlayer ? MOB_ID.PLAYER_STEVE : mapMobNameToId(packet.type),
      x: packet.x || 0,
      y: packet.y || 0,
      z: packet.z || 0,
      yaw: packet.yaw || 0,
      pitch: packet.pitch || 0,
      removed: false,
    });
  });

  client.on('entity_move_look', (packet) => {
    if (!packet || typeof packet.entityId !== 'number') return;
    const ent = session.entities.get(packet.entityId);
    if (!ent) return;
    ent.x += (packet.dX || 0) / 4096;
    ent.y += (packet.dY || 0) / 4096;
    ent.z += (packet.dZ || 0) / 4096;
    if (typeof packet.yaw === 'number') ent.yaw = packet.yaw;
    if (typeof packet.pitch === 'number') ent.pitch = packet.pitch;
  });

  client.on('entity_destroy', (packet) => {
    if (!packet || !Array.isArray(packet.entityIds)) return;
    for (const id of packet.entityIds) {
      const ent = session.entities.get(id);
      if (ent) {
        ent.removed = true;
        session.entities.delete(id);
      }
    }
  });

  client.on('set_slot', (packet) => {
    if (!packet || typeof packet.slot !== 'number') return;
    let idx = -1;
    if (packet.slot >= 36 && packet.slot <= 44) idx = packet.slot - 36;
    else if (packet.slot >= 9 && packet.slot <= 35) idx = packet.slot;
    if (idx >= 0 && idx < 36) {
      const item = packet.item || {};
      session.inventory[idx] = {
        itemRegistryId: item.present && item.itemId ? mapItemNameToId(String(item.itemId)) : 0,
        count: item.present ? (item.itemCount || 1) : 0,
        damageOrState: 0,
      };
      sendBinary(encodeInventoryFullSync(session.inventory));
    }
  });

  client.on('disconnect', (packet) => {
    const reason = packet && packet.reason ? String(packet.reason) : 'Kicked by server';
    console.warn('[MC] Server disconnect packet:', reason);
    sendBinary(encodeConnectionStatus(2, reason));
  });

  client.on('end', (reason) => {
    const msg = reason ? String(reason) : 'Connection ended';
    console.warn('[MC] Client ended:', msg);
    sendBinary(encodeConnectionStatus(2, msg));
  });

  client.on('error', (err) => {
    const msg = err && err.message ? err.message : 'Unknown MC client error';
    console.error('[MC] Client error:', msg);
    sendBinary(encodeConnectionStatus(2, msg));
  });
}
