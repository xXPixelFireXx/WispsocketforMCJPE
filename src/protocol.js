const PACKET = {
  // Client -> Server
  CONNECT_JAVA_SERVER: 0x01,
  PLAYER_MOVE_LOOK: 0x02,
  BLOCK_ACTION: 0x03,
  INVENTORY_SWAP: 0x04,
  SELECT_HOTBAR: 0x05,
  CHAT_SEND: 0x06,

  // Server -> Client
  CONNECTION_STATUS: 0x10,
  CHUNK_SLICE_SYNC: 0x11,
  BLOCK_UPDATE: 0x12,
  PLAYER_POS_SYNC: 0x13,
  ENTITY_BATCH_SYNC: 0x14,
  INVENTORY_FULL_SYNC: 0x15,
  CHAT_RECEIVE: 0x16,
};

function writeUtf8(chunks, str) {
  const buf = Buffer.from(String(str || ''), 'utf8');
  const lenBuf = Buffer.alloc(2);
  lenBuf.writeUInt16BE(buf.length, 0);
  chunks.push(lenBuf, buf);
}

function readUtf8(buf, offset) {
  if (offset + 2 > buf.length) return null;
  const len = buf.readUInt16BE(offset);
  offset += 2;
  if (offset + len > buf.length) return null;
  const value = buf.toString('utf8', offset, offset + len);
  return { value, offset: offset + len };
}

function encodeFrame(packetId, payloadBuf) {
  const payload = payloadBuf || Buffer.alloc(0);
  const frameLen = 1 + payload.length;
  const out = Buffer.alloc(2 + frameLen);
  out.writeUInt16BE(frameLen, 0);
  out.writeUInt8(packetId, 2);
  payload.copy(out, 3);
  return out;
}

/**
 * Extracts complete framed packets from a streaming Buffer accumulator.
 * Returns { frames: [{ packetId, payload }], remainder: Buffer }.
 */
function extractFrames(buffer) {
  const frames = [];
  let offset = 0;

  while (offset + 2 <= buffer.length) {
    const frameLen = buffer.readUInt16BE(offset);
    if (frameLen < 1) {
      offset += 2;
      continue;
    }
    if (offset + 2 + frameLen > buffer.length) {
      break;
    }
    const packetId = buffer.readUInt8(offset + 2);
    const payload = buffer.subarray(offset + 3, offset + 2 + frameLen);
    frames.push({ packetId, payload });
    offset += 2 + frameLen;
  }

  return {
    frames,
    remainder: Buffer.from(buffer.subarray(offset)),
  };
}

function decodeClientPacket(packetId, buf) {
  let o = 0;
  switch (packetId) {
    case PACKET.CONNECT_JAVA_SERVER: {
      const hostRes = readUtf8(buf, o);
      if (!hostRes) return null;
      o = hostRes.offset;
      if (o + 2 > buf.length) return null;
      const port = buf.readUInt16BE(o);
      o += 2;
      const userRes = readUtf8(buf, o);
      if (!userRes) return null;
      o = userRes.offset;
      const authMode = o < buf.length ? buf.readUInt8(o) : 0;
      return {
        type: 'CONNECT_JAVA_SERVER',
        host: hostRes.value,
        port,
        username: userRes.value,
        authMode,
      };
    }

    case PACKET.PLAYER_MOVE_LOOK: {
      if (buf.length < 21) return null;
      return {
        type: 'PLAYER_MOVE_LOOK',
        x: buf.readFloatBE(0),
        y: buf.readFloatBE(4),
        z: buf.readFloatBE(8),
        yaw: buf.readFloatBE(12),
        pitch: buf.readFloatBE(16),
        flags: buf.readUInt8(20),
      };
    }

    case PACKET.BLOCK_ACTION: {
      if (buf.length < 15) return null;
      return {
        type: 'BLOCK_ACTION',
        action: buf.readUInt8(0),
        x: buf.readInt32BE(1),
        y: buf.readInt32BE(5),
        z: buf.readInt32BE(9),
        face: buf.readUInt8(13),
        hotbarSlot: buf.readUInt8(14),
      };
    }

    case PACKET.INVENTORY_SWAP: {
      if (buf.length < 2) return null;
      return {
        type: 'INVENTORY_SWAP',
        fromSlot: buf.readUInt8(0),
        toSlot: buf.readUInt8(1),
      };
    }

    case PACKET.SELECT_HOTBAR: {
      if (buf.length < 1) return null;
      return {
        type: 'SELECT_HOTBAR',
        slot: buf.readUInt8(0),
      };
    }

    case PACKET.CHAT_SEND: {
      const msgRes = readUtf8(buf, 0);
      if (!msgRes) return null;
      return {
        type: 'CHAT_SEND',
        message: msgRes.value,
      };
    }

    default:
      return null;
  }
}

function encodeConnectionStatus(status, reason) {
  const chunks = [Buffer.from([status & 0xff])];
  writeUtf8(chunks, reason || '');
  return encodeFrame(PACKET.CONNECTION_STATUS, Buffer.concat(chunks));
}

function encodeChatReceive(formattedText) {
  const chunks = [];
  writeUtf8(chunks, formattedText);
  return encodeFrame(PACKET.CHAT_RECEIVE, Buffer.concat(chunks));
}

function encodePlayerPosSync(x, y, z, yaw, pitch, health, food) {
  const payload = Buffer.alloc(25);
  payload.writeFloatBE(x, 0);
  payload.writeFloatBE(y, 4);
  payload.writeFloatBE(z, 8);
  payload.writeFloatBE(yaw, 12);
  payload.writeFloatBE(pitch, 16);
  payload.writeFloatBE(health, 20);
  payload.writeUInt8(Math.max(0, Math.min(255, food | 0)), 24);
  return encodeFrame(PACKET.PLAYER_POS_SYNC, payload);
}

function encodeBlockUpdate(x, y, z, blockRegistryId) {
  const payload = Buffer.alloc(14);
  payload.writeInt32BE(x, 0);
  payload.writeInt32BE(y, 4);
  payload.writeInt32BE(z, 8);
  payload.writeUInt16BE(blockRegistryId & 0xffff, 12);
  return encodeFrame(PACKET.BLOCK_UPDATE, payload);
}

/**
 * Encodes a compact chunk slice with RLE-compressed uint16 block IDs.
 * blockIds: Array/Uint16Array of length (radius*2+1)^2 * sectionHeight
 */
function encodeChunkSliceSync(centerChunkX, centerChunkZ, radiusChunks, minY, height, blockIds) {
  const rlePairs = [];
  if (blockIds && blockIds.length > 0) {
    let currentId = blockIds[0] & 0xffff;
    let run = 1;
    for (let i = 1; i < blockIds.length; i++) {
      const id = blockIds[i] & 0xffff;
      if (id === currentId && run < 65535) {
        run++;
      } else {
        rlePairs.push(currentId, run);
        currentId = id;
        run = 1;
      }
    }
    rlePairs.push(currentId, run);
  }

  const header = Buffer.alloc(15);
  header.writeInt32BE(centerChunkX, 0);
  header.writeInt32BE(centerChunkZ, 4);
  header.writeUInt8(radiusChunks & 0xff, 8);
  header.writeInt16BE(minY, 9);
  header.writeUInt16BE(height & 0xffff, 11);
  header.writeUInt16BE((rlePairs.length / 2) & 0xffff, 13);

  const rleBuf = Buffer.alloc(rlePairs.length * 2);
  for (let i = 0; i < rlePairs.length; i++) {
    rleBuf.writeUInt16BE(rlePairs[i] & 0xffff, i * 2);
  }

  return encodeFrame(PACKET.CHUNK_SLICE_SYNC, Buffer.concat([header, rleBuf]));
}

/**
 * entities: array of { entityId, entityType (0=other_player, 1=mob), mobRegistryId, x, y, z, yaw, pitch, removed }
 */
function encodeEntityBatchSync(entities) {
  const list = Array.isArray(entities) ? entities : [];
  const recSize = 4 + 1 + 2 + 4 + 4 + 4 + 4 + 4 + 1; // 30 bytes per entity
  const buf = Buffer.alloc(2 + list.length * recSize);
  buf.writeUInt16BE(list.length & 0xffff, 0);

  let o = 2;
  for (const e of list) {
    buf.writeInt32BE(e.entityId | 0, o); o += 4;
    buf.writeUInt8(e.entityType & 0xff, o); o += 1;
    buf.writeUInt16BE((e.mobRegistryId || 0) & 0xffff, o); o += 2;
    buf.writeFloatBE(e.x || 0, o); o += 4;
    buf.writeFloatBE(e.y || 0, o); o += 4;
    buf.writeFloatBE(e.z || 0, o); o += 4;
    buf.writeFloatBE(e.yaw || 0, o); o += 4;
    buf.writeFloatBE(e.pitch || 0, o); o += 4;
    buf.writeUInt8(e.removed ? 1 : 0, o); o += 1;
  }

  return encodeFrame(PACKET.ENTITY_BATCH_SYNC, buf);
}

/**
 * slots: array of up to 36 items { itemRegistryId, count, damageOrState }
 */
function encodeInventoryFullSync(slots) {
  const buf = Buffer.alloc(36 * 4);
  for (let i = 0; i < 36; i++) {
    const s = (slots && slots[i]) || { itemRegistryId: 0, count: 0, damageOrState: 0 };
    const off = i * 4;
    buf.writeUInt16BE((s.itemRegistryId || 0) & 0xffff, off);
    buf.writeUInt8(Math.max(0, Math.min(255, s.count || 0)), off + 2);
    buf.writeUInt8(Math.max(0, Math.min(255, s.damageOrState || 0)), off + 3);
  }
  return encodeFrame(PACKET.INVENTORY_FULL_SYNC, buf);
}

module.exports = {
  PACKET,
  encodeFrame,
  extractFrames,
  decodeClientPacket,
  encodeConnectionStatus,
  encodeChatReceive,
  encodePlayerPosSync,
  encodeBlockUpdate,
  encodeChunkSliceSync,
  encodeEntityBatchSync,
  encodeInventoryFullSync,
};
