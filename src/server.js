const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { WebSocketServer } = require('ws');
const mc = require('minecraft-protocol');
const wispPkg = require('@mercuryworkshop/wisp-js');
const {
  extractFrames,
  decodeClientPacket,
  encodeConnectionStatus,
  encodeChatReceive,
  encodePlayerPosSync,
  encodeChunkSliceSync,
  encodeEntityBatchSync,
  encodeInventoryFullSync,
} = require('./protocol');
const { BLOCK_ID, MOB_ID, mapMobNameToId, mapItemNameToId } = require('./registry');

process.on('uncaughtException', (err) => {
  console.error('[FATAL] Uncaught exception:', err && err.stack ? err.stack : err);
});

process.on('unhandledRejection', (reason) => {
  console.error('[FATAL] Unhandled rejection:', reason);
});

const PORT = Number(process.env.PORT || 3000);
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const INDEX_HTML = path.join(PUBLIC_DIR, 'index.html');

const wispServer = wispPkg && (wispPkg.server || wispPkg.default || wispPkg);
try {
  if (wispServer && wispServer.options) {
    if ('allow_tcp_streams' in wispServer.options) wispServer.options.allow_tcp_streams = true;
    if ('allow_udp_streams' in wispServer.options) wispServer.options.allow_udp_streams = false;
  }
} catch (err) {
  console.warn('[WISP] Could not set options:', err && err.message ? err.message : err);
}

const httpServer = http.createServer((req, res) => {
  if (req.url === '/' || req.url === '/index.html') {
    fs.readFile(INDEX_HTML, (err, data) => {
      if (err) {
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('JPE Server is online');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(data);
    });
    return;
  }

  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Not found');
});

const bridgeWss = new WebSocketServer({ noServer: true });

httpServer.on('upgrade', (req, socket, head) => {
  console.log('[WS] Upgrade request for:', req.url);
  if (req.url && req.url.startsWith('/bridge')) {
    bridgeWss.handleUpgrade(req, socket, head, (ws) => {
      console.log('[WS] /bridge connected');
      bridgeWss.emit('connection', ws, req);
    });
    return;
  }

  if (wispServer && typeof wispServer.routeRequest === 'function') {
    wispServer.routeRequest(req, socket, head);
  } else {
    console.warn('[WISP] No routeRequest handler available');
    socket.destroy();
  }
});

function createSessionState() {
  return {
    mcClient: null,
    rxBuf: Buffer.alloc(0),
    playerEntityId: null,
    player: { x: 0, y: 64, z: 0, yaw: 0, pitch: 0, health: 20, food: 20 },
    entities: new Map(),
    inventory: Array.from({ length: 36 }, () => ({ itemRegistryId: 0, count: 0, damageOrState: 0 })),
    selectedHotbar: 0,
    tickTimer: null,
    chunkTimer: null,
  };
}

function buildCompactSlice(session) {
  const radiusChunks = 2;
  const spanChunks = radiusChunks * 2 + 1;
  const centerChunkX = Math.floor(session.player.x / 16);
  const centerChunkZ = Math.floor(session.player.z / 16);
  const minY = Math.max(-64, Math.floor(session.player.y) - 8);
  const height = 16;

  const worldWidth = spanChunks * 16;
  const blocks = new Uint16Array(worldWidth * worldWidth * height);

  for (let x = 0; x < worldWidth; x++) {
    for (let z = 0; z < worldWidth; z++) {
      for (let dy = 0; dy < height; dy++) {
        const worldY = minY + dy;
        const idx = (dy * worldWidth * worldWidth) + (z * worldWidth) + x;
        if (worldY < 60) {
          blocks[idx] = BLOCK_ID.STONE;
        } else if (worldY === 60) {
          blocks[idx] = BLOCK_ID.GRASS_BLOCK;
        } else {
          blocks[idx] = BLOCK_ID.AIR;
        }
      }
    }
  }

  return encodeChunkSliceSync(centerChunkX, centerChunkZ, radiusChunks, minY, height, blocks);
}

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

function handleClientPacket(session, sendBinary, pkt) {
  console.log('[PKT] Decoded client packet:', pkt.type);
  switch (pkt.type) {
    case 'CONNECT_JAVA_SERVER':
      attachJavaClient(session, sendBinary, pkt);
      break;

    case 'PLAYER_MOVE_LOOK':
      session.player.x = pkt.x;
      session.player.y = pkt.y;
      session.player.z = pkt.z;
      session.player.yaw = pkt.yaw;
      session.player.pitch = pkt.pitch;
      if (session.mcClient) {
        try {
          session.mcClient.write('position_look', {
            x: pkt.x,
            y: pkt.y,
            z: pkt.z,
            yaw: pkt.yaw,
            pitch: pkt.pitch,
            onGround: Boolean(pkt.flags & 0x01),
          });
        } catch (_) {}
      }
      break;

    case 'SELECT_HOTBAR':
      session.selectedHotbar = Math.max(0, Math.min(8, pkt.slot));
      if (session.mcClient) {
        try {
          session.mcClient.write('held_item_slot', { slotId: session.selectedHotbar });
        } catch (_) {}
      }
      break;

    case 'INVENTORY_SWAP': {
      const a = Math.max(0, Math.min(35, pkt.fromSlot));
      const b = Math.max(0, Math.min(35, pkt.toSlot));
      const tmp = session.inventory[a];
      session.inventory[a] = session.inventory[b];
      session.inventory[b] = tmp;
      sendBinary(encodeInventoryFullSync(session.inventory));
      break;
    }

    case 'CHAT_SEND':
      if (session.mcClient && pkt.message) {
        try {
          session.mcClient.write('chat_message', {
            message: pkt.message.slice(0, 256),
            timestamp: BigInt(Date.now()),
            salt: 0n,
            offset: 0,
            acknowledged: Buffer.alloc(3),
          });
        } catch (_) {}
      }
      break;

    case 'BLOCK_ACTION':
      if (session.mcClient) {
        try {
          if (pkt.action === 2) {
            session.mcClient.write('block_place', {
              location: { x: pkt.x, y: pkt.y, z: pkt.z },
              direction: pkt.face,
              hand: 0,
              cursorX: 0.5,
              cursorY: 0.5,
              cursorZ: 0.5,
              insideBlock: false,
            });
          } else {
            session.mcClient.write('block_dig', {
              status: pkt.action === 0 ? 0 : 2,
              location: { x: pkt.x, y: pkt.y, z: pkt.z },
              face: pkt.face,
              sequence: 0,
            });
          }
        } catch (_) {}
      }
      break;
  }
}

bridgeWss.on('connection', (ws) => {
  const session = createSessionState();

  const sendBinary = (buf) => {
    if (ws.readyState === ws.OPEN) {
      ws.send(buf, { binary: true });
    }
  };

  session.tickTimer = setInterval(() => {
    if (ws.readyState !== ws.OPEN) return;
    const p = session.player;
    sendBinary(encodePlayerPosSync(p.x, p.y, p.z, p.yaw, p.pitch, p.health, p.food));
    if (session.entities.size > 0) {
      sendBinary(encodeEntityBatchSync(Array.from(session.entities.values())));
    }
  }, 100);

  session.chunkTimer = setInterval(() => {
    if (ws.readyState !== ws.OPEN) return;
    sendBinary(buildCompactSlice(session));
  }, 1500);

  ws.on('message', (data) => {
    const incoming = Buffer.isBuffer(data) ? data : Buffer.from(data);
    session.rxBuf = Buffer.concat([session.rxBuf, incoming]);
    const { frames, remainder } = extractFrames(session.rxBuf);
    session.rxBuf = remainder;

    for (const frame of frames) {
      const decoded = decodeClientPacket(frame.packetId, frame.payload);
      if (decoded) {
        handleClientPacket(session, sendBinary, decoded);
      } else {
        console.warn('[PKT] Unknown or incomplete packetId:', frame.packetId, 'len:', frame.payload.length);
      }
    }
  });

  ws.on('close', (code) => {
    console.log('[WS] /bridge closed with code:', code);
    clearInterval(session.tickTimer);
    clearInterval(session.chunkTimer);
    if (session.mcClient) {
      try {
        session.mcClient.end();
      } catch (_) {}
    }
  });
});

httpServer.listen(PORT, '0.0.0.0', () => {
  console.log(`JPE Server is online on port ${PORT}`);
});
