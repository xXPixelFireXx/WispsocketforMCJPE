const BLOCK_ID = {
  AIR: 0,
  STONE: 1,
  GRASS_BLOCK: 2,
  DIRT: 3,
  COBBLESTONE: 4,
  OAK_PLANKS: 5,
  OAK_LOG: 6,
  OAK_LEAVES: 7,
  WATER: 8,
  SAND: 9,
  GLASS: 10,
  BEDROCK: 11,
};

const MOB_ID = {
  NONE: 0,
  PLAYER_STEVE: 1, // Enforces standard Steve skin on client
  ZOMBIE: 2,
  SKELETON: 3,
  CREEPER: 4,
  SPIDER: 5,
  PIG: 6,
  COW: 7,
  SHEEP: 8,
};

function mapBlockNameToId(mcName) {
  if (!mcName) return BLOCK_ID.AIR;
  const clean = String(mcName).replace(/^minecraft:/, '');
  if (clean === 'air' || clean === 'cave_air' || clean === 'void_air') return BLOCK_ID.AIR;
  if (clean.includes('grass_block')) return BLOCK_ID.GRASS_BLOCK;
  if (clean.includes('dirt') || clean.includes('mud') || clean.includes('podzol')) return BLOCK_ID.DIRT;
  if (clean.includes('cobblestone') || clean.includes('deepslate')) return BLOCK_ID.COBBLESTONE;
  if (clean.includes('planks')) return BLOCK_ID.OAK_PLANKS;
  if (clean.includes('log') || clean.includes('wood') || clean.includes('stem')) return BLOCK_ID.OAK_LOG;
  if (clean.includes('leaves')) return BLOCK_ID.OAK_LEAVES;
  if (clean.includes('water')) return BLOCK_ID.WATER;
  if (clean.includes('sand') || clean.includes('gravel')) return BLOCK_ID.SAND;
  if (clean.includes('glass')) return BLOCK_ID.GLASS;
  if (clean === 'bedrock') return BLOCK_ID.BEDROCK;
  if (clean.includes('stone')) return BLOCK_ID.STONE;
  return BLOCK_ID.STONE;
}

function mapMobNameToId(mcEntityName) {
  if (!mcEntityName) return MOB_ID.ZOMBIE;
  const clean = String(mcEntityName).replace(/^minecraft:/, '');
  if (clean === 'player') return MOB_ID.PLAYER_STEVE;
  if (clean === 'zombie' || clean === 'husk' || clean === 'drowned') return MOB_ID.ZOMBIE;
  if (clean === 'skeleton' || clean === 'stray') return MOB_ID.SKELETON;
  if (clean === 'creeper') return MOB_ID.CREEPER;
  if (clean === 'spider' || clean === 'cave_spider') return MOB_ID.SPIDER;
  if (clean === 'pig' || clean === 'hoglin') return MOB_ID.PIG;
  if (clean === 'cow' || clean === 'mooshroom') return MOB_ID.COW;
  if (clean === 'sheep' || clean === 'goat') return MOB_ID.SHEEP;
  return MOB_ID.ZOMBIE;
}

function mapItemNameToId(mcItemName) {
  if (!mcItemName) return 0;
  const clean = String(mcItemName).replace(/^minecraft:/, '');
  let hash = 1;
  for (let i = 0; i < clean.length; i++) {
    hash = (hash * 31 + clean.charCodeAt(i)) & 0x7fff;
  }
  return hash || 1;
}

module.exports = {
  BLOCK_ID,
  MOB_ID,
  mapBlockNameToId,
  mapMobNameToId,
  mapItemNameToId,
};
