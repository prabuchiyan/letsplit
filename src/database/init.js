const { getDatabase } = require('./sqliteClient');

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS groups (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  currency TEXT NOT NULL DEFAULT 'INR',
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  created_by_uid TEXT,
  member_user_ids_json TEXT NOT NULL DEFAULT '[]',
  removed_member_ids_json TEXT NOT NULL DEFAULT '[]',
  last_join_invite_hash TEXT,
  created_at TEXT,
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS group_members (
  id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'REGISTERED',
  user_id TEXT,
  role TEXT NOT NULL DEFAULT 'MEMBER',
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  created_by_uid TEXT,
  joined_at TEXT,
  claimed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_group_members_group_id ON group_members (group_id);

CREATE TABLE IF NOT EXISTS expenses (
  id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL,
  description TEXT NOT NULL,
  amount_paise INTEGER NOT NULL,
  paid_by_member_id TEXT NOT NULL,
  split_type TEXT NOT NULL DEFAULT 'EQUAL',
  participant_member_ids_json TEXT NOT NULL DEFAULT '[]',
  splits_json TEXT NOT NULL DEFAULT '{}',
  category TEXT,
  expense_date TEXT NOT NULL,
  notes TEXT,
  created_by_uid TEXT,
  updated_by_uid TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  sync_status TEXT NOT NULL DEFAULT 'SYNCED',
  created_at TEXT,
  updated_at TEXT,
  deleted_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_expenses_group_date ON expenses (group_id, expense_date);

CREATE TABLE IF NOT EXISTS settlements (
  id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL,
  from_member_id TEXT NOT NULL,
  to_member_id TEXT NOT NULL,
  amount_paise INTEGER NOT NULL,
  settlement_date TEXT NOT NULL,
  notes TEXT,
  created_by_uid TEXT,
  updated_by_uid TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT,
  updated_at TEXT,
  deleted_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_settlements_group_date ON settlements (group_id, settlement_date);

CREATE TABLE IF NOT EXISTS sync_queue (
  id TEXT PRIMARY KEY,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL UNIQUE,
  group_id TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING',
  retry_count INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at TEXT,
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS sync_meta (
  group_id TEXT PRIMARY KEY,
  last_expenses_sync_at TEXT,
  last_settlements_sync_at TEXT,
  last_members_sync_at TEXT
);
`;

const TABLES_TO_CLEAR = [
  'sync_queue',
  'sync_meta',
  'expenses',
  'settlements',
  'group_members',
  'groups',
];

/**
 * Initialize all LetSplit SQLite tables and indexes if they do not exist.
 * @param {object} [dbClient]
 */
function initDatabase(dbClient) {
  const db = getDatabase(dbClient);
  db.execSync(SCHEMA_SQL);
}

/**
 * Clear all locally cached data and queued sync items atomically.
 * Intended for user sign-out cleanup.
 * @param {object} [dbClient]
 */
function clearAllLocalData(dbClient) {
  const db = getDatabase(dbClient);
  db.withTransactionSync(() => {
    for (const table of TABLES_TO_CLEAR) {
      db.runSync(`DELETE FROM ${table}`);
    }
  });
}

module.exports = {
  SCHEMA_SQL,
  initDatabase,
  clearAllLocalData,
};
