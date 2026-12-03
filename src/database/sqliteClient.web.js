const { createSqliteDb } = require('./sqliteEngine');

const DEFAULT_DB_NAME = 'letsplit.db';
const STORAGE_KEY_PREFIX = 'letsplit.sqlite.v1.';

let cachedDb = null;

function resolveStorage(explicitStorage) {
  if (explicitStorage !== undefined) {
    return explicitStorage;
  }
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
    if (typeof globalThis !== 'undefined' && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch (_err) {
    return null;
  }
  return null;
}

function readPersistedSnapshot(storage, storageKey) {
  if (!storage || typeof storage.getItem !== 'function') {
    return null;
  }
  try {
    const raw = storage.getItem(storageKey);
    if (typeof raw !== 'string' || raw.length === 0) {
      return null;
    }
    return JSON.parse(raw);
  } catch (_err) {
    // Ignore corrupted or inaccessible localStorage data and start with a clean DB.
    return null;
  }
}

function writePersistedSnapshot(storage, storageKey, db) {
  if (!storage || typeof storage.setItem !== 'function') {
    return;
  }
  try {
    storage.setItem(storageKey, JSON.stringify(db.exportSnapshot()));
  } catch (_err) {
    // Fall back silently to in-memory operation if quota is exceeded or storage is blocked.
  }
}

function validateDbClient(client) {
  const requiredMethods = ['execSync', 'runSync', 'getAllSync', 'withTransactionSync'];
  if (!client || typeof client !== 'object') {
    throw new Error('SQLite dbClient must be a non-null object');
  }
  for (const method of requiredMethods) {
    if (typeof client[method] !== 'function') {
      throw new Error(`SQLite dbClient is missing required method: ${method}`);
    }
  }
  return client;
}

/**
 * Web platform database client backed by the shared pure-JS SQLite engine and localStorage.
 * Keeps Android's expo-sqlite client untouched while enabling full browser persistence.
 */
function getDatabase(dbClient, options = {}) {
  if (dbClient !== undefined && dbClient !== null) {
    return validateDbClient(dbClient);
  }
  if (!cachedDb) {
    const storage = resolveStorage(options.storage);
    const storageKey = `${STORAGE_KEY_PREFIX}${DEFAULT_DB_NAME}`;
    const initialSnapshot = readPersistedSnapshot(storage, storageKey);
    let dbRef = null;
    dbRef = createSqliteDb({
      initialSnapshot,
      onMutate: () => {
        if (dbRef) {
          writePersistedSnapshot(storage, storageKey, dbRef);
        }
      },
    });
    cachedDb = validateDbClient(dbRef);
  }
  return cachedDb;
}

function resetDatabaseClient() {
  cachedDb = null;
}

function assertNonEmptyString(value, fieldName) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`${fieldName} must be a non-empty string`);
  }
  return value;
}

function assertPositivePaise(value, fieldName = 'amountPaise') {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${fieldName} must be a positive safe integer, received: ${String(value)}`);
  }
  return value;
}

function validateSplitsMap(splits) {
  if (splits === undefined || splits === null) {
    return {};
  }
  if (typeof splits !== 'object' || Array.isArray(splits)) {
    throw new Error('expense.splits must be a plain object');
  }
  for (const [memberId, sharePaise] of Object.entries(splits)) {
    if (typeof memberId !== 'string' || memberId.trim().length === 0) {
      throw new Error('expense.splits keys must be non-empty memberId strings');
    }
    if (!Number.isSafeInteger(sharePaise) || sharePaise < 0) {
      throw new Error(
        `expense.splits[${memberId}] must be a non-negative safe integer, received: ${String(sharePaise)}`
      );
    }
  }
  return splits;
}

function parseJsonColumn(jsonText, fallback) {
  if (jsonText === null || jsonText === undefined || jsonText === '') {
    return fallback;
  }
  return JSON.parse(jsonText);
}

module.exports = {
  DEFAULT_DB_NAME,
  STORAGE_KEY_PREFIX,
  getDatabase,
  resetDatabaseClient,
  assertNonEmptyString,
  assertPositivePaise,
  validateSplitsMap,
  parseJsonColumn,
};
