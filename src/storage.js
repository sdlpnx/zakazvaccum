const fs = require("node:fs");
const path = require("node:path");

const dataDir = path.join(__dirname, "..", "data");
const dbPath = path.join(dataDir, "runtime.json");
const configDir = path.join(__dirname, "..", "config");
const manualConfigPath = path.join(configDir, "guild-config.json");
const idKeys = [
  "ticketsCategoryId",
  "archiveCategoryId",
  "orderChannelId",
  "rulesChannelId",
  "priceChannelId",
  "portfolioChannelId",
  "howToOrderChannelId",
  "reviewsChannelId",
  "orderStatusChannelId",
  "ticketsLogChannelId",
  "paymentsLogChannelId",
  "readyOrdersChannelId",
  "infoCategoryId",
  "botCategoryId",
];
const roleArrayKeys = ["adminRoleIds", "managerRoleIds", "editorRoleIds"];

function ensureStorage() {
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
  }

  if (!fs.existsSync(dbPath)) {
    const initialState = {
      configs: {},
      tickets: {},
      counters: {},
    };
    fs.writeFileSync(dbPath, JSON.stringify(initialState, null, 2), "utf8");
  }
}

function readDb() {
  ensureStorage();
  return JSON.parse(fs.readFileSync(dbPath, "utf8"));
}

function readManualConfigs() {
  if (!fs.existsSync(manualConfigPath)) {
    return {};
  }

  return JSON.parse(fs.readFileSync(manualConfigPath, "utf8"));
}

function normalizeConfig(config) {
  if (!config || typeof config !== "object") {
    return {};
  }

  const normalized = { ...config };

  for (const key of idKeys) {
    const value = normalized[key];
    if (value === undefined || value === null || value === "") {
      continue;
    }
    normalized[key] = String(value);
  }

  for (const key of roleArrayKeys) {
    if (!(key in normalized)) {
      continue;
    }

    const value = normalized[key];
    if (!Array.isArray(value)) {
      normalized[key] = [];
      continue;
    }

    normalized[key] = value
      .filter((item) => item !== undefined && item !== null && item !== "")
      .map((item) => String(item));
  }

  return normalized;
}

function writeDb(data) {
  ensureStorage();
  fs.writeFileSync(dbPath, JSON.stringify(data, null, 2), "utf8");
}

function mutateDb(mutator) {
  const data = readDb();
  const result = mutator(data) || data;
  writeDb(result);
  return result;
}

function getGuildConfig(guildId) {
  const db = readDb();
  const manualConfigs = readManualConfigs();
  const manualConfig = normalizeConfig(manualConfigs[guildId] || manualConfigs.default || {});
  const runtimeConfig = normalizeConfig(db.configs[guildId] || {});
  const merged = {
    ...manualConfig,
    ...runtimeConfig,
  };

  if (!Object.keys(merged).length) {
    return null;
  }

  return {
    ...merged,
    guildId: String(guildId),
  };
}

function upsertGuildConfig(guildId, partialConfig) {
  const nextDb = mutateDb((db) => {
    const current = db.configs[guildId] || {};
    db.configs[guildId] = {
      ...current,
      ...partialConfig,
      guildId,
      updatedAt: new Date().toISOString(),
    };
    return db;
  });

  return nextDb.configs[guildId];
}

function nextTicketNumber(guildId) {
  const nextDb = mutateDb((db) => {
    db.counters[guildId] = (db.counters[guildId] || 0) + 1;
    return db;
  });
  return nextDb.counters[guildId];
}

function createTicket(ticket) {
  mutateDb((db) => {
    db.tickets[ticket.channelId] = ticket;
    return db;
  });
  return ticket;
}

function getTicketByChannelId(channelId) {
  const db = readDb();
  return db.tickets[channelId] || null;
}

function listTickets() {
  const db = readDb();
  return Object.values(db.tickets);
}

function updateTicket(channelId, partialTicket) {
  const nextDb = mutateDb((db) => {
    if (!db.tickets[channelId]) {
      return db;
    }

    db.tickets[channelId] = {
      ...db.tickets[channelId],
      ...partialTicket,
      updatedAt: new Date().toISOString(),
    };
    return db;
  });

  return nextDb.tickets[channelId] || null;
}

module.exports = {
  createTicket,
  ensureStorage,
  getGuildConfig,
  getTicketByChannelId,
  listTickets,
  nextTicketNumber,
  normalizeConfig,
  readManualConfigs,
  updateTicket,
  upsertGuildConfig,
};
