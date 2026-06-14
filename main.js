const HARVESTER = "h";
const BUILDER = "b";
const UPGRADER = "u";

const LOG_CONFIG = {
  enabled: true,
  level: 2,
  throttle: 50,
  stuckTicks: 4,
  idleTicks: 3,
  summaryInterval: 500,
  memoryExport: true,
  memoryLevel: 1,
  memoryLimit: 150,
  memoryMessageLimit: 220,
  memoryKeyLimit: 120
};

const LOG_LEVELS = {
  error: 0,
  warn: 1,
  info: 2,
  debug: 3
};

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
  prepareLogging();
  cleanCreepMemory();

  const roomCounts = countCreepsByHome();
  const handledRooms = {};

  for (const name in Game.spawns) {
    const spawn = Game.spawns[name];
    const ctx = getRoomContext(spawn.room);

    if (!handledRooms[spawn.room.name]) {
      runTowers(ctx);
      planBase(spawn, ctx);
      logRoomSummary(ctx, roomCounts[spawn.room.name] || emptyCounts());
      handledRooms[spawn.room.name] = true;
    }

    spawnNext(spawn, ctx, roomCounts[spawn.room.name] || emptyCounts());
  }

  for (const name in Game.creeps) {
    const creep = Game.creeps[name];
    if (creep.spawning) continue;

    beginCreepTick(creep);

    const ctx = getRoomContext(creep.room);
    const role = roleOf(creep.name);

    if (role === BUILDER) runBuilder(creep, ctx);
    else if (role === UPGRADER) runUpgrader(creep, ctx);
    else runHarvester(creep, ctx);

    finishCreepTick(creep);
  }
};

function runHarvester(creep, ctx) {
  if (creep.store.getFreeCapacity(RESOURCE_ENERGY) > 0) {
    if (!collectEnergy(creep, ctx)) noteIdle(creep, "unable to collect energy");
  } else if (!deliverEnergy(creep, ctx)) {
    if (!buildRepairOrUpgrade(creep, ctx)) noteIdle(creep, "no delivery, build, repair, or upgrade target");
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
    noteAction(creep, "withdraw", store, result, [ERR_NOT_IN_RANGE, ERR_NOT_ENOUGH_RESOURCES]);
    if (result === ERR_NOT_IN_RANGE) move(creep, store, MOVE_1, "withdraw");
    if (result === OK || result === ERR_NOT_IN_RANGE) return true;
  }

  const source = pickSource(creep, ctx);
  if (!source) {
    noteIdle(creep, "no source available");
    return false;
  }

  const result = creep.harvest(source);
  noteAction(creep, "harvest", source, result, [ERR_NOT_IN_RANGE, ERR_NOT_ENOUGH_RESOURCES]);
  if (result === ERR_NOT_IN_RANGE) move(creep, source, MOVE_1, "harvest");
  return true;
}

function deliverEnergy(creep, ctx) {
  const target = creep.pos.findClosestByRange(ctx.energyTargets);
  if (!target) {
    noteIdle(creep, "no energy delivery target");
    return false;
  }

  const result = creep.transfer(target, RESOURCE_ENERGY);
  noteAction(creep, "transfer", target, result, [ERR_NOT_IN_RANGE, ERR_FULL]);
  if (result === ERR_NOT_IN_RANGE) move(creep, target, MOVE_1, "transfer");
  return result === OK || result === ERR_NOT_IN_RANGE;
}

function buildRepairOrUpgrade(creep, ctx) {
  const site = creep.pos.findClosestByRange(ctx.sites);
  if (site) {
    const result = creep.build(site);
    noteAction(creep, "build", site, result, [ERR_NOT_IN_RANGE, ERR_NOT_ENOUGH_RESOURCES]);
    if (result === ERR_NOT_IN_RANGE) move(creep, site, MOVE_3, "build");
    return true;
  }

  const repairTarget = creep.pos.findClosestByRange(ctx.repairTargets);
  if (repairTarget) {
    const result = creep.repair(repairTarget);
    noteAction(creep, "repair", repairTarget, result, [ERR_NOT_IN_RANGE, ERR_NOT_ENOUGH_RESOURCES]);
    if (result === ERR_NOT_IN_RANGE) move(creep, repairTarget, MOVE_3, "repair");
    return true;
  }

  return upgrade(creep, ctx);
}

function upgrade(creep, ctx) {
  if (!ctx.controller || !ctx.controller.my) {
    noteIdle(creep, "no owned controller available");
    return false;
  }
  const result = creep.upgradeController(ctx.controller);
  noteAction(creep, "upgrade", ctx.controller, result, [ERR_NOT_IN_RANGE, ERR_NOT_ENOUGH_RESOURCES]);
  if (result === ERR_NOT_IN_RANGE) move(creep, ctx.controller, MOVE_3, "upgrade");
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
    if (bodyCost(body) > spawn.room.energyAvailable) {
      log("debug", `spawn:${spawn.name}:wait:${role}`, `${spawn.name} waiting for energy to spawn ${role}`, 25);
      return;
    }

    const name = `${role}${spawn.room.name}-${Game.time}-${spawn.name}`;
    const result = spawn.spawnCreep(body, name);
    if (result === OK) {
      counts[role]++;
      log("info", `spawn:${spawn.name}:${role}`, `${spawn.name} spawned ${name} body=${body.join(",")}`, 20);
    } else if (result !== ERR_NOT_ENOUGH_ENERGY) {
      log("warn", `spawn:${spawn.name}:fail:${role}:${result}`, `${spawn.name} failed to spawn ${role}: ${resultName(result)}`, 20);
    }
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
      log("warn", `tower:${ctx.room.name}:attack`, `${tower.id} attacking hostile in ${ctx.room.name}`, 10);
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
  const initialNeed = need;

  for (const [dx, dy] of BUILD_PATTERN) {
    if (need <= 0) return;

    const pos = new RoomPosition(spawn.pos.x + dx, spawn.pos.y + dy, spawn.room.name);
    if (canBuild(pos, type) && pos.createConstructionSite(type) === OK) {
      need--;
      log("info", `plan:${spawn.room.name}:${type}`, `planned ${type} at ${posKey(pos)}`, 25);
    }
  }

  if (need === initialNeed) {
    log("warn", `plan:${spawn.room.name}:${type}:blocked`, `could not find build spots for ${type} near ${spawn.name}`, 100);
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

    if (!path.length) {
      log("warn", `road:${spawn.room.name}:no-path:${posKey(target.pos)}`, `no road path from ${spawn.name} to ${posKey(target.pos)}`, 100);
      continue;
    }

    for (const step of path) {
      if (made >= limit) return;
      const pos = new RoomPosition(step.x, step.y, spawn.room.name);
      if (canBuild(pos, STRUCTURE_ROAD) && pos.createConstructionSite(STRUCTURE_ROAD) === OK) {
        made++;
        log("debug", `road:${spawn.room.name}:site`, `planned road at ${posKey(pos)}`, 25);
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
      log("info", `container:${ctx.room.name}:${source.id}`, `planned source container near ${targetLabel(source)}`, 100);
    } else if (!pos) {
      log("warn", `container:${ctx.room.name}:${source.id}:blocked`, `no container build spot near ${targetLabel(source)}`, 100);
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

function prepareLogging() {
  if (!global.logGate) global.logGate = {};
  if (!global.creepTrace) global.creepTrace = {};
  if (Game.time % 100 === 0) cleanRuntimeLogs();
}

function log(level, key, message, throttle) {
  if (!logEnabled() || LOG_LEVELS[level] > logLevel()) return;

  const wait = throttle === undefined ? LOG_CONFIG.throttle : throttle;
  const last = global.logGate[key] || 0;
  if (Game.time - last < wait) return;

  global.logGate[key] = Game.time;
  console.log(`[${Game.time}] ${level.toUpperCase()} ${message}`);
  exportLog(level, key, message);
}

function logEnabled() {
  return global.logEnabled === undefined ? LOG_CONFIG.enabled : !!global.logEnabled;
}

function logLevel() {
  return typeof global.logLevel === "number" ? global.logLevel : LOG_CONFIG.level;
}

function exportLog(level, key, message) {
  if (!memoryLogEnabled() || LOG_LEVELS[level] > memoryLogLevel()) return;

  if (!Array.isArray(Memory.logs)) Memory.logs = [];

  Memory.logs.push({
    t: Game.time,
    l: level[0],
    k: shorten(key, LOG_CONFIG.memoryKeyLimit),
    m: shorten(message, LOG_CONFIG.memoryMessageLimit)
  });

  const limit = memoryLogLimit();
  if (Memory.logs.length > limit) {
    Memory.logs.splice(0, Memory.logs.length - limit);
  }
}

function memoryLogEnabled() {
  return global.logExportEnabled === undefined ? LOG_CONFIG.memoryExport : !!global.logExportEnabled;
}

function memoryLogLevel() {
  return typeof global.logExportLevel === "number" ? global.logExportLevel : LOG_CONFIG.memoryLevel;
}

function memoryLogLimit() {
  if (typeof global.logExportLimit === "number" && global.logExportLimit > 0) {
    return Math.min(500, Math.floor(global.logExportLimit));
  }

  return LOG_CONFIG.memoryLimit;
}

function shorten(value, limit) {
  const text = String(value);
  return text.length > limit ? `${text.slice(0, limit - 3)}...` : text;
}

function logRoomSummary(ctx, counts) {
  if (Game.time % LOG_CONFIG.summaryInterval !== 0) return;

  log(
    "info",
    `room:${ctx.room.name}:summary`,
    `${ctx.room.name} energy=${ctx.room.energyAvailable}/${ctx.room.energyCapacityAvailable} creeps h/b/u=${counts[HARVESTER]}/${counts[BUILDER]}/${counts[UPGRADER]} sites=${ctx.sites.length} repairs=${ctx.repairTargets.length}`,
    LOG_CONFIG.summaryInterval - 1
  );
}

function beginCreepTick(creep) {
  const trace = traceFor(creep);
  trace.acted = false;
  trace.tickIdleReason = "no action selected";
  trace.lastTick = Game.time;
}

function finishCreepTick(creep) {
  const trace = traceFor(creep);
  if (trace.acted) {
    trace.idleTicks = 0;
    return;
  }

  const currentPos = posKey(creep.pos);
  if (trace.idlePos === currentPos && trace.idleReason === trace.tickIdleReason) {
    trace.idleTicks = (trace.idleTicks || 0) + 1;
  } else {
    trace.idleTicks = 1;
  }

  trace.idlePos = currentPos;
  trace.idleReason = trace.tickIdleReason;

  if (trace.idleTicks >= LOG_CONFIG.idleTicks) {
    log(
      "warn",
      `c:${creep.name}:idle:${trace.tickIdleReason}`,
      `${creep.name} inactive ${trace.idleTicks} ticks at ${currentPos}: ${trace.tickIdleReason}`,
      LOG_CONFIG.throttle
    );
  }
}

function noteAction(creep, action, target, result, expectedResults) {
  const trace = traceFor(creep);
  trace.acted = true;
  trace.lastAction = action;
  trace.lastResult = result;
  trace.lastTarget = targetLabel(target);

  const expected = expectedResults || [];
  if (result !== OK && expected.indexOf(result) === -1) {
    log(
      "warn",
      `c:${creep.name}:action:${action}:${result}`,
      `${creep.name} ${action} returned ${resultName(result)} on ${trace.lastTarget}`,
      LOG_CONFIG.throttle
    );
  }
}

function noteIdle(creep, reason) {
  const trace = traceFor(creep);
  trace.tickIdleReason = reason;
}

function move(creep, target, opts, reason) {
  const result = creep.moveTo(target, opts);
  const trace = traceFor(creep);
  const currentPos = posKey(creep.pos);
  const targetText = targetLabel(target);

  trace.acted = true;
  trace.lastAction = `move:${reason}`;
  trace.lastResult = result;
  trace.lastTarget = targetText;

  if (result === OK || result === ERR_TIRED) {
    if (
      trace.movePos === currentPos &&
      trace.moveReason === reason &&
      trace.moveTarget === targetText
    ) {
      trace.stuckTicks = (trace.stuckTicks || 0) + 1;
    } else {
      trace.stuckTicks = 1;
    }

    trace.movePos = currentPos;
    trace.moveReason = reason;
    trace.moveTarget = targetText;

    if (trace.stuckTicks >= LOG_CONFIG.stuckTicks) {
      log(
        "warn",
        `c:${creep.name}:stuck:${reason}:${targetText}`,
        `${creep.name} may be stuck ${trace.stuckTicks} ticks at ${currentPos} while moving to ${targetText} for ${reason}; move=${resultName(result)}`,
        LOG_CONFIG.throttle
      );
    }
  } else {
    trace.stuckTicks = 0;
    if (result === ERR_NO_PATH) {
      log(
        "warn",
        `c:${creep.name}:path:${reason}:${targetText}`,
        `${creep.name} cannot path from ${currentPos} to ${targetText} for ${reason}`,
        LOG_CONFIG.throttle
      );
    } else if (result !== ERR_BUSY) {
      log(
        "warn",
        `c:${creep.name}:move:${reason}:${result}`,
        `${creep.name} move failed for ${reason}: ${resultName(result)} target=${targetText}`,
        LOG_CONFIG.throttle
      );
    }
  }

  return result;
}

function traceFor(creep) {
  if (!global.creepTrace) global.creepTrace = {};
  if (!global.creepTrace[creep.name]) global.creepTrace[creep.name] = {};
  return global.creepTrace[creep.name];
}

function cleanRuntimeLogs() {
  if (global.creepTrace) {
    for (const name in global.creepTrace) {
      if (!Game.creeps[name]) delete global.creepTrace[name];
    }
  }

  if (!global.logGate) return;
  for (const key in global.logGate) {
    if (key.indexOf("c:") !== 0) continue;
    const creepName = key.slice(2).split(":")[0];
    if (!Game.creeps[creepName]) delete global.logGate[key];
  }
}

function targetLabel(target) {
  if (!target) return "none";

  const type = target.structureType ||
    (target.energyCapacity !== undefined ? "source" : "") ||
    (target.owner !== undefined || target.level !== undefined ? "controller" : "") ||
    target.name ||
    "target";
  const id = target.id ? `#${target.id}` : "";
  const pos = target.pos ? `@${posKey(target.pos)}` : "";

  return `${type}${id}${pos}`;
}

function posKey(pos) {
  return `${pos.roomName}:${pos.x},${pos.y}`;
}

function resultName(result) {
  switch (result) {
    case OK: return "OK";
    case ERR_NOT_OWNER: return "ERR_NOT_OWNER";
    case ERR_NO_PATH: return "ERR_NO_PATH";
    case ERR_NAME_EXISTS: return "ERR_NAME_EXISTS";
    case ERR_BUSY: return "ERR_BUSY";
    case ERR_NOT_FOUND: return "ERR_NOT_FOUND";
    case ERR_NOT_ENOUGH_ENERGY: return "ERR_NOT_ENOUGH_ENERGY";
    case ERR_NOT_ENOUGH_RESOURCES: return "ERR_NOT_ENOUGH_RESOURCES";
    case ERR_INVALID_TARGET: return "ERR_INVALID_TARGET";
    case ERR_FULL: return "ERR_FULL";
    case ERR_NOT_IN_RANGE: return "ERR_NOT_IN_RANGE";
    case ERR_INVALID_ARGS: return "ERR_INVALID_ARGS";
    case ERR_TIRED: return "ERR_TIRED";
    case ERR_NO_BODYPART: return "ERR_NO_BODYPART";
    case ERR_NOT_ENOUGH_EXTENSIONS: return "ERR_NOT_ENOUGH_EXTENSIONS";
    case ERR_RCL_NOT_ENOUGH: return "ERR_RCL_NOT_ENOUGH";
    case ERR_GCL_NOT_ENOUGH: return "ERR_GCL_NOT_ENOUGH";
    default: return String(result);
  }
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
