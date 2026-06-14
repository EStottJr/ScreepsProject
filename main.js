const HARVESTER = "h";
const BUILDER = "b";
const UPGRADER = "u";

const MOVE_1 = { reusePath: 8, maxOps: 1200, range: 1 };
const MOVE_3 = { reusePath: 8, maxOps: 1200, range: 3 };

const BUILD_PATTERN = [];
for (let r = 1; r <= 6; r++) {
  for (let dx = -r; dx <= r; dx++) {
    for (let dy = -r; dy <= r; dy++) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) === r) BUILD_PATTERN.push([dx, dy]);
    }
  }
}

module.exports.loop = function () {
  cleanCreepMemory();

  const roomCounts = countCreepsByHome();
  const handledRooms = {};

  for (const name in Game.spawns) {
    const spawn = Game.spawns[name];
    const ctx = getRoomContext(spawn.room);

    if (!handledRooms[spawn.room.name]) {
      runTowers(ctx);
      planBase(spawn, ctx);
      handledRooms[spawn.room.name] = true;
    }

    spawnNext(spawn, ctx, roomCounts[spawn.room.name] || emptyCounts());
  }

  for (const name in Game.creeps) {
    const creep = Game.creeps[name];
    if (creep.spawning) continue;

    const ctx = getRoomContext(creep.room);
    const role = roleOf(creep.name);

    if (role === BUILDER) runBuilder(creep, ctx);
    else if (role === UPGRADER) runUpgrader(creep, ctx);
    else runHarvester(creep, ctx);
  }
};

function runHarvester(creep, ctx) {
  if (creep.store.getFreeCapacity(RESOURCE_ENERGY) > 0) {
    collectEnergy(creep, ctx);
  } else if (!deliverEnergy(creep, ctx)) {
    buildRepairOrUpgrade(creep, ctx);
  }
}

function runBuilder(creep, ctx) {
  if (needsEnergy(creep)) collectEnergy(creep, ctx);
  else buildRepairOrUpgrade(creep, ctx);
}

function runUpgrader(creep, ctx) {
  if (needsEnergy(creep)) collectEnergy(creep, ctx);
  else upgrade(creep, ctx);
}

function collectEnergy(creep, ctx) {
  const store = creep.pos.findClosestByRange(ctx.energyStores);
  if (store) {
    const result = creep.withdraw(store, RESOURCE_ENERGY);
    if (result === ERR_NOT_IN_RANGE) creep.moveTo(store, MOVE_1);
    if (result === OK || result === ERR_NOT_IN_RANGE) return true;
  }

  const source = pickSource(creep, ctx);
  if (!source) return false;

  const result = creep.harvest(source);
  if (result === ERR_NOT_IN_RANGE) creep.moveTo(source, MOVE_1);
  return true;
}

function deliverEnergy(creep, ctx) {
  const target = creep.pos.findClosestByRange(ctx.energyTargets);
  if (!target) return false;

  const result = creep.transfer(target, RESOURCE_ENERGY);
  if (result === ERR_NOT_IN_RANGE) creep.moveTo(target, MOVE_1);
  return result === OK || result === ERR_NOT_IN_RANGE;
}

function buildRepairOrUpgrade(creep, ctx) {
  const site = creep.pos.findClosestByRange(ctx.sites);
  if (site) {
    const result = creep.build(site);
    if (result === ERR_NOT_IN_RANGE) creep.moveTo(site, MOVE_3);
    return true;
  }

  const repairTarget = creep.pos.findClosestByRange(ctx.repairTargets);
  if (repairTarget) {
    const result = creep.repair(repairTarget);
    if (result === ERR_NOT_IN_RANGE) creep.moveTo(repairTarget, MOVE_3);
    return true;
  }

  return upgrade(creep, ctx);
}

function upgrade(creep, ctx) {
  if (!ctx.controller || !ctx.controller.my) return false;
  const result = creep.upgradeController(ctx.controller);
  if (result === ERR_NOT_IN_RANGE) creep.moveTo(ctx.controller, MOVE_3);
  return true;
}

function spawnNext(spawn, ctx, counts) {
  if (spawn.spawning) return;

  const desired = desiredCounts(ctx);
  const order = counts[HARVESTER] === 0
    ? [HARVESTER]
    : [HARVESTER, BUILDER, UPGRADER];

  for (const role of order) {
    if ((counts[role] || 0) >= desired[role]) continue;

    const budget = counts[HARVESTER] === 0
      ? spawn.room.energyAvailable
      : spawn.room.energyCapacityAvailable;

    const body = makeBody(role, budget);
    if (bodyCost(body) > spawn.room.energyAvailable) return;

    const name = `${role}${spawn.room.name}-${Game.time}-${spawn.name}`;
    const result = spawn.spawnCreep(body, name);
    if (result === OK) counts[role]++;
    return;
  }
}

function desiredCounts(ctx) {
  const sourceCount = Math.max(1, ctx.sources.length);
  const sitePressure = ctx.sites.length;

  return {
    [HARVESTER]: Math.min(6, Math.max(2, sourceCount + Math.floor(ctx.rcl / 3))),
    [BUILDER]: sitePressure ? Math.min(3, 1 + Math.floor(sitePressure / 6)) : 1,
    [UPGRADER]: ctx.controller && ctx.controller.my && ctx.rcl < 8 ? 1 : 0
  };
}

function makeBody(role, energy) {
  const body = [];

  if (role === HARVESTER && energy >= 300) {
    body.push(WORK, WORK, CARRY, MOVE);
    energy -= 300;
  }

  const maxParts = role === HARVESTER ? 16 : 12;
  while (energy >= 200 && body.length + 3 <= maxParts) {
    body.push(WORK, CARRY, MOVE);
    energy -= 200;
  }

  return body.length ? body : [WORK, CARRY, MOVE];
}

function getRoomContext(room) {
  if (!global.roomCache) global.roomCache = {};
  const cached = global.roomCache[room.name];
  if (cached && cached.tick === Game.time) return cached;

  const structures = room.find(FIND_STRUCTURES);
  const myStructures = room.find(FIND_MY_STRUCTURES);
  const sources = room.find(FIND_SOURCES);
  const sites = room.find(FIND_MY_CONSTRUCTION_SITES);
  const controller = room.controller;

  const ctx = {
    tick: Game.time,
    room,
    controller,
    rcl: controller ? controller.level : 0,
    sources,
    activeSources: sources.filter(s => s.energy > 0),
    sites,
    towers: myStructures.filter(s => s.structureType === STRUCTURE_TOWER),
    energyTargets: myStructures.filter(wantsEnergy),
    energyStores: structures.filter(hasWithdrawableEnergy),
    repairTargets: Game.time % 10 === 0 ? structures.filter(needsRepair) : []
  };

  global.roomCache[room.name] = ctx;
  return ctx;
}

function wantsEnergy(s) {
  return (
    (s.structureType === STRUCTURE_SPAWN ||
      s.structureType === STRUCTURE_EXTENSION ||
      s.structureType === STRUCTURE_TOWER) &&
    s.store.getFreeCapacity(RESOURCE_ENERGY) > 0
  );
}

function hasWithdrawableEnergy(s) {
  if (!s.store || s.store.getUsedCapacity(RESOURCE_ENERGY) < 80) return false;
  return (
    s.structureType === STRUCTURE_CONTAINER ||
    (s.structureType === STRUCTURE_STORAGE && s.my)
  );
}

function needsRepair(s) {
  if (!s.hits || s.hits >= s.hitsMax) return false;
  if (s.structureType === STRUCTURE_ROAD) return s.hits < s.hitsMax * 0.5;
  if (s.structureType === STRUCTURE_CONTAINER) return s.hits < s.hitsMax * 0.6;
  if (s.structureType === STRUCTURE_RAMPART) return s.my && s.hits < 10000;
  if (s.structureType === STRUCTURE_WALL) return s.hits < 10000;
  return s.my && s.hits < s.hitsMax * 0.75;
}

function runTowers(ctx) {
  const hostiles = ctx.room.find(FIND_HOSTILE_CREEPS);

  for (const tower of ctx.towers) {
    if (hostiles.length) {
      tower.attack(tower.pos.findClosestByRange(hostiles));
    } else if (
      Game.time % 10 === 0 &&
      tower.store.getUsedCapacity(RESOURCE_ENERGY) > 500 &&
      ctx.repairTargets.length
    ) {
      tower.repair(tower.pos.findClosestByRange(ctx.repairTargets));
    }
  }
}

function planBase(spawn, ctx) {
  if (!ctx.controller || !ctx.controller.my) return;
  if (Game.time % 100 !== 0 || ctx.sites.length > 12) return;

  ensureNearSpawn(spawn, ctx, STRUCTURE_EXTENSION);
  if (ctx.rcl >= 3) ensureNearSpawn(spawn, ctx, STRUCTURE_TOWER);

  if (Game.time % 300 === 0) {
    layRoads(spawn, ctx, 10);
    ensureSourceContainers(ctx, 3);
  }
}

function ensureNearSpawn(spawn, ctx, type) {
  const allowed = CONTROLLER_STRUCTURES[type][ctx.rcl] || 0;
  const existing =
    ctx.room.find(FIND_MY_STRUCTURES, { filter: s => s.structureType === type }).length +
    ctx.room.find(FIND_MY_CONSTRUCTION_SITES, { filter: s => s.structureType === type }).length;

  let need = allowed - existing;
  if (need <= 0) return;

  for (const [dx, dy] of BUILD_PATTERN) {
    if (need <= 0) return;

    const pos = new RoomPosition(spawn.pos.x + dx, spawn.pos.y + dy, spawn.room.name);
    if (canBuild(pos, type) && pos.createConstructionSite(type) === OK) need--;
  }
}

function layRoads(spawn, ctx, limit) {
  let made = 0;
  const targets = ctx.sources.map(s => ({ pos: s.pos, range: 1 }));
  if (ctx.controller) targets.push({ pos: ctx.controller.pos, range: 3 });

  for (const target of targets) {
    const path = spawn.pos.findPathTo(target.pos, {
      ignoreCreeps: true,
      range: target.range
    });

    for (const step of path) {
      if (made >= limit) return;
      const pos = new RoomPosition(step.x, step.y, spawn.room.name);
      if (canBuild(pos, STRUCTURE_ROAD) && pos.createConstructionSite(STRUCTURE_ROAD) === OK) {
        made++;
      }
    }
  }
}

function ensureSourceContainers(ctx, limit) {
  const allowed = CONTROLLER_STRUCTURES[STRUCTURE_CONTAINER][ctx.rcl] || 0;
  if (!allowed) return;

  let existing =
    ctx.room.find(FIND_STRUCTURES, { filter: s => s.structureType === STRUCTURE_CONTAINER }).length +
    ctx.room.find(FIND_MY_CONSTRUCTION_SITES, { filter: s => s.structureType === STRUCTURE_CONTAINER }).length;

  let made = 0;
  for (const source of ctx.sources) {
    if (existing >= allowed || made >= limit) return;

    const nearby = source.pos.findInRange(FIND_STRUCTURES, 1, {
      filter: s => s.structureType === STRUCTURE_CONTAINER
    }).length;

    if (nearby) continue;

    const pos = firstBuildSpotNear(source.pos, STRUCTURE_CONTAINER);
    if (pos && pos.createConstructionSite(STRUCTURE_CONTAINER) === OK) {
      existing++;
      made++;
    }
  }
}

function firstBuildSpotNear(origin, type) {
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      if (dx === 0 && dy === 0) continue;
      const pos = new RoomPosition(origin.x + dx, origin.y + dy, origin.roomName);
      if (canBuild(pos, type)) return pos;
    }
  }
  return null;
}

function canBuild(pos, type) {
  if (pos.x <= 0 || pos.x >= 49 || pos.y <= 0 || pos.y >= 49) return false;

  const terrain = Game.map.getRoomTerrain(pos.roomName);
  if (terrain.get(pos.x, pos.y) === TERRAIN_MASK_WALL) return false;

  if (pos.lookFor(LOOK_CONSTRUCTION_SITES).length) return false;

  const structures = pos.lookFor(LOOK_STRUCTURES);
  if (type === STRUCTURE_ROAD) {
    return !structures.some(s =>
      s.structureType === STRUCTURE_ROAD ||
      OBSTACLE_OBJECT_TYPES.includes(s.structureType)
    );
  }

  return structures.length === 0;
}

function pickSource(creep, ctx) {
  const sources = ctx.activeSources.length ? ctx.activeSources : ctx.sources;
  if (!sources.length) return null;
  return sources[hash(creep.name) % sources.length];
}

function needsEnergy(creep) {
  const used = creep.store.getUsedCapacity(RESOURCE_ENERGY);
  const cap = creep.store.getCapacity(RESOURCE_ENERGY);
  return used === 0 || used < cap * 0.8;
}

function countCreepsByHome() {
  const counts = {};
  for (const name in Game.creeps) {
    const creep = Game.creeps[name];
    const home = homeOf(name) || creep.room.name;
    const role = roleOf(name);

    if (!counts[home]) counts[home] = emptyCounts();
    if (role in counts[home]) counts[home][role]++;
  }
  return counts;
}

function emptyCounts() {
  return { [HARVESTER]: 0, [BUILDER]: 0, [UPGRADER]: 0 };
}

function roleOf(name) {
  return name[0];
}

function homeOf(name) {
  const dash = name.indexOf("-");
  return dash > 1 ? name.slice(1, dash) : null;
}

function bodyCost(body) {
  return body.reduce((sum, part) => sum + BODYPART_COST[part], 0);
}

function hash(text) {
  let value = 0;
  for (let i = 0; i < text.length; i++) value = ((value * 31) + text.charCodeAt(i)) | 0;
  return Math.abs(value);
}

function cleanCreepMemory() {
  if (Game.time % 100 !== 0 || !Memory.creeps) return;
  for (const name in Memory.creeps) {
    if (!Game.creeps[name]) delete Memory.creeps[name];
  }
}
