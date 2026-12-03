const DEFAULT_DB_NAME = 'letsplit.db';

let cachedDb = null;

/**
 * Validate that a SQLite database client implements the expo-sqlite ~14.0.6 sync methods.
 * @param {unknown} client
 * @returns {object}
 */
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
 * Return the injected dbClient if provided, otherwise lazily load expo-sqlite and open letsplit.db.
 * Lazy-requiring expo-sqlite lets pure Node unit tests import database modules without Expo native runtime.
 * @param {object} [dbClient]
 * @returns {object}
 */
function getDatabase(dbClient) {
  if (dbClient !== undefined && dbClient !== null) {
    return validateDbClient(dbClient);
  }
  if (!cachedDb) {
    // eslint-disable-next-line global-require
    const SQLite = require('expo-sqlite');
    cachedDb = validateDbClient(SQLite.openDatabaseSync(DEFAULT_DB_NAME));
  }
  return cachedDb;
}

/**
 * Reset the cached singleton database connection (primarily for tests).
 */
function resetDatabaseClient() {
  cachedDb = null;
}

/**
 * Assert that a value is a non-empty string.
 * @param {unknown} value
 * @param {string} fieldName
 * @returns {string}
 */
function assertNonEmptyString(value, fieldName) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`${fieldName} must be a non-empty string`);
  }
  return value;
}

/**
 * Assert that an amount in paise is a positive safe integer (> 0).
 * @param {unknown} value
 * @param {string} [fieldName='amountPaise']
 * @returns {number}
 */
function assertPositivePaise(value, fieldName = 'amountPaise') {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${fieldName} must be a positive safe integer, received: ${String(value)}`);
  }
  return value;
}

/**
 * Validate that an expense splits map (if provided) is a plain object mapping
 * non-empty memberId keys to non-negative safe integer paise values.
 * @param {unknown} splits
 * @returns {Record<string, number>}
 */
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

/**
 * Parse a JSON column string with a fallback for null/empty values.
 * @template T
 * @param {string | null | undefined} jsonText
 * @param {T} fallback
 * @returns {T}
 */
function parseJsonColumn(jsonText, fallback) {
  if (jsonText === null || jsonText === undefined || jsonText === '') {
    return fallback;
  }
  return JSON.parse(jsonText);
}

module.exports = {
  DEFAULT_DB_NAME,
  getDatabase,
  resetDatabaseClient,
  assertNonEmptyString,
  assertPositivePaise,
  validateSplitsMap,
  parseJsonColumn,
};
