const assert = require('assert');

const { initDatabase } = require('../src/database/init');
const { cacheRepository } = require('../src/database/cacheRepository');
const { queueRepository } = require('../src/database/queueRepository');
const { createAppStore } = require('../src/redux/store');

const {
  ConflictError,
  LockedRecordError,
  OfflineError,
  ValidationError,
  PermissionError,
  createExpenseService,
  createExpense,
  updateExpense,
  softDeleteExpense,
} = require('../src/services/expenseService');
const {
  createSettlementService,
  recordSettlement,
  softDeleteSettlement,
} = require('../src/services/settlementService');
const {
  createSyncService,
  flushOfflineQueue,
  startGroupDeltaSync,
  detachGroupSyncListeners,
} = require('../src/services/syncService');
const {
  createExportService,
  exportGroupCsv,
  exportGroupJsonBackup,
} = require('../src/services/exportService');

/**
 * In-memory SQLite double matching expo-sqlite ~14.0.6 sync API for Task 7 integration tests.
 */
function createInMemorySqliteDb() {
  const tables = new Map();
  const indexes = new Map();
  let txDepth = 0;

  function cloneTablesState() {
    const snapshot = new Map();
    for (const [name, table] of tables.entries()) {
      snapshot.set(name, {
        columns: [...table.columns],
        primaryKey: table.primaryKey,
        uniqueColumns: [...table.uniqueColumns],
        notNullColumns: new Set(table.notNullColumns),
        defaults: { ...table.defaults },
        rows: table.rows.map((r) => ({ ...r })),
      });
    }
    return snapshot;
  }

  function restoreTablesState(snapshot) {
    tables.clear();
    for (const [name, table] of snapshot.entries()) {
      tables.set(name, table);
    }
  }

  function splitSqlStatements(sql) {
    const statements = [];
    let current = '';
    let inSingleQuote = false;
    for (let i = 0; i < sql.length; i += 1) {
      const ch = sql[i];
      if (ch === "'" && sql[i - 1] !== '\\') {
        inSingleQuote = !inSingleQuote;
      }
      if (ch === ';' && !inSingleQuote) {
        const trimmed = current.trim();
        if (trimmed.length > 0) statements.push(trimmed);
        current = '';
      } else {
        current += ch;
      }
    }
    const tail = current.trim();
    if (tail.length > 0) statements.push(tail);
    return statements;
  }

  function splitTopLevelComma(str) {
    const parts = [];
    let current = '';
    let depth = 0;
    let inSingleQuote = false;
    for (let i = 0; i < str.length; i += 1) {
      const ch = str[i];
      if (ch === "'" && str[i - 1] !== '\\') {
        inSingleQuote = !inSingleQuote;
      } else if (!inSingleQuote) {
        if (ch === '(') depth += 1;
        else if (ch === ')') depth -= 1;
      }
      if (ch === ',' && depth === 0 && !inSingleQuote) {
        parts.push(current.trim());
        current = '';
      } else {
        current += ch;
      }
    }
    if (current.trim().length > 0) parts.push(current.trim());
    return parts;
  }

  function parseLiteral(token) {
    const trimmed = token.trim();
    if (/^NULL$/i.test(trimmed)) return null;
    if (/^'.*'$/.test(trimmed)) return trimmed.slice(1, -1).replace(/''/g, "'");
    if (/^-?\d+$/.test(trimmed)) return Number(trimmed);
    return trimmed;
  }

  function executeCreateTable(stmt) {
    const match = stmt.match(
      /^CREATE\s+TABLE\s+(IF\s+NOT\s+EXISTS\s+)?([a-zA-Z_][a-zA-Z0-9_]*)\s*\(([\s\S]+)\)$/i
    );
    if (!match) throw new Error(`Unsupported CREATE TABLE syntax: ${stmt}`);
    const ifNotExists = Boolean(match[1]);
    const tableName = match[2];
    if (tables.has(tableName)) {
      if (ifNotExists) return;
      throw new Error(`Table already exists: ${tableName}`);
    }

    const defs = splitTopLevelComma(match[3]);
    const columns = [];
    let primaryKey = null;
    const uniqueColumns = [];
    const notNullColumns = new Set();
    const defaults = {};

    for (const def of defs) {
      if (/^(PRIMARY\s+KEY|UNIQUE|CONSTRAINT|FOREIGN\s+KEY|CHECK)\b/i.test(def)) {
        const pkMatch = def.match(/^PRIMARY\s+KEY\s*\(([^)]+)\)/i);
        if (pkMatch) primaryKey = pkMatch[1].trim();
        continue;
      }
      const colMatch = def.match(/^([a-zA-Z_][a-zA-Z0-9_]*)\s+([\s\S]+)$/);
      if (!colMatch) throw new Error(`Invalid column definition: ${def}`);
      const colName = colMatch[1];
      const colRest = colMatch[2];
      columns.push(colName);
      if (/\bPRIMARY\s+KEY\b/i.test(colRest)) primaryKey = colName;
      if (/\bUNIQUE\b/i.test(colRest)) uniqueColumns.push(colName);
      if (/\bNOT\s+NULL\b/i.test(colRest)) notNullColumns.add(colName);
      const defaultMatch = colRest.match(/\bDEFAULT\s+('(?:''|[^'])*'|-?\d+|NULL)/i);
      if (defaultMatch) defaults[colName] = parseLiteral(defaultMatch[1]);
    }

    tables.set(tableName, {
      columns,
      primaryKey,
      uniqueColumns,
      notNullColumns,
      defaults,
      rows: [],
    });
  }

  function executeCreateIndex(stmt) {
    const match = stmt.match(
      /^CREATE\s+(UNIQUE\s+)?INDEX\s+(IF\s+NOT\s+EXISTS\s+)?([a-zA-Z_][a-zA-Z0-9_]*)\s+ON\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*\(([^)]+)\)$/i
    );
    if (!match) throw new Error(`Unsupported CREATE INDEX syntax: ${stmt}`);
    indexes.set(match[3], {
      name: match[3],
      tableName: match[4],
      columns: match[5].split(',').map((c) => c.trim()),
    });
  }

  function getTable(tableName) {
    const table = tables.get(tableName);
    if (!table) throw new Error(`no such table: ${tableName}`);
    return table;
  }

  function evaluateWhereClause(whereStr, row, params, paramCursor) {
    if (!whereStr) return { match: true, nextCursor: paramCursor };
    const clauses = whereStr.split(/\s+AND\s+/i);
    let cursor = paramCursor;
    let allMatch = true;

    for (const rawClause of clauses) {
      const clause = rawClause.trim();
      let matched = false;
      const isNullMatch = clause.match(/^([a-zA-Z_][a-zA-Z0-9_]*)\s+IS\s+NULL$/i);
      const isNotNullMatch = clause.match(/^([a-zA-Z_][a-zA-Z0-9_]*)\s+IS\s+NOT\s+NULL$/i);
      const eqParamMatch = clause.match(/^([a-zA-Z_][a-zA-Z0-9_]*)\s*=\s*\?$/);
      const eqLiteralMatch = clause.match(
        /^([a-zA-Z_][a-zA-Z0-9_]*)\s*=\s*('(?:''|[^'])*'|-?\d+)$/
      );
      const inMatch = clause.match(/^([a-zA-Z_][a-zA-Z0-9_]*)\s+IN\s*\(([^)]+)\)$/i);

      if (isNullMatch) {
        matched = row[isNullMatch[1]] === null || row[isNullMatch[1]] === undefined;
      } else if (isNotNullMatch) {
        matched = row[isNotNullMatch[1]] !== null && row[isNotNullMatch[1]] !== undefined;
      } else if (eqParamMatch) {
        const val = params[cursor++];
        matched = row[eqParamMatch[1]] === val;
      } else if (eqLiteralMatch) {
        matched = row[eqLiteralMatch[1]] === parseLiteral(eqLiteralMatch[2]);
      } else if (inMatch) {
        const col = inMatch[1];
        const items = splitTopLevelComma(inMatch[2]).map((tok) =>
          tok === '?' ? params[cursor++] : parseLiteral(tok)
        );
        matched = items.includes(row[col]);
      } else {
        throw new Error(`Unsupported WHERE clause: ${clause}`);
      }
      if (!matched) allMatch = false;
    }
    return { match: allMatch, nextCursor: cursor };
  }

  function validateRowConstraints(table, candidateRow, ignoreRowRef = null) {
    for (const col of table.notNullColumns) {
      if (candidateRow[col] === null || candidateRow[col] === undefined) {
        throw new Error(`NOT NULL constraint failed: ${col}`);
      }
    }
    const uniqueCols = [];
    if (table.primaryKey) uniqueCols.push(table.primaryKey);
    for (const u of table.uniqueColumns) {
      if (!uniqueCols.includes(u)) uniqueCols.push(u);
    }
    for (const uCol of uniqueCols) {
      const val = candidateRow[uCol];
      if (val === null || val === undefined) continue;
      for (const existing of table.rows) {
        if (existing === ignoreRowRef) continue;
        if (existing[uCol] === val) {
          throw new Error(`UNIQUE constraint failed: ${uCol}`);
        }
      }
    }
  }

  function executeInsert(stmt, params) {
    const match = stmt.match(
      /^INSERT\s+INTO\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*\(([^)]+)\)\s*VALUES\s*\(([^)]+)\)(?:\s+ON\s+CONFLICT\s*\(([^)]+)\)\s+DO\s+UPDATE\s+SET\s+([\s\S]+))?$/i
    );
    if (!match) throw new Error(`Unsupported INSERT syntax: ${stmt}`);
    const tableName = match[1];
    const table = getTable(tableName);
    const cols = match[2].split(',').map((c) => c.trim());
    const valTokens = splitTopLevelComma(match[3]);
    const conflictCol = match[4] ? match[4].trim() : null;
    const updateSetClause = match[5] ? match[5].trim() : null;

    let cursor = 0;
    const newRow = {};
    for (const col of table.columns) {
      newRow[col] = Object.prototype.hasOwnProperty.call(table.defaults, col)
        ? table.defaults[col]
        : null;
    }
    for (let i = 0; i < cols.length; i += 1) {
      const col = cols[i];
      const tok = valTokens[i];
      if (tok === '?') {
        const v = params[cursor++];
        newRow[col] = v === undefined ? null : v;
      } else {
        newRow[col] = parseLiteral(tok);
      }
    }

    if (conflictCol) {
      const existingIdx = table.rows.findIndex((r) => r[conflictCol] === newRow[conflictCol]);
      if (existingIdx >= 0) {
        const existingRow = table.rows[existingIdx];
        const updatedRow = { ...existingRow };
        for (const assign of splitTopLevelComma(updateSetClause)) {
          const eqIdx = assign.indexOf('=');
          const targetCol = assign.slice(0, eqIdx).trim();
          const expr = assign.slice(eqIdx + 1).trim();
          if (/^excluded\.([a-zA-Z_][a-zA-Z0-9_]*)$/i.test(expr)) {
            updatedRow[targetCol] = newRow[expr.split('.')[1]];
          } else if (expr === '?') {
            updatedRow[targetCol] = params[cursor++];
          } else {
            updatedRow[targetCol] = parseLiteral(expr);
          }
        }
        validateRowConstraints(table, updatedRow, existingRow);
        table.rows[existingIdx] = updatedRow;
        return { changes: 1, lastInsertRowId: existingIdx + 1 };
      }
    }

    validateRowConstraints(table, newRow);
    table.rows.push(newRow);
    return { changes: 1, lastInsertRowId: table.rows.length };
  }

  function executeUpdate(stmt, params) {
    const match = stmt.match(
      /^UPDATE\s+([a-zA-Z_][a-zA-Z0-9_]*)\s+SET\s+([\s\S]+?)(?:\s+WHERE\s+([\s\S]+))?$/i
    );
    if (!match) throw new Error(`Unsupported UPDATE syntax: ${stmt}`);
    const table = getTable(match[1]);
    const assignments = splitTopLevelComma(match[2]);
    let cursor = 0;
    const updates = [];
    for (const assign of assignments) {
      const eqIdx = assign.indexOf('=');
      const targetCol = assign.slice(0, eqIdx).trim();
      const expr = assign.slice(eqIdx + 1).trim();
      if (expr === '?') {
        const val = params[cursor++];
        updates.push({ col: targetCol, type: 'value', val: val === undefined ? null : val });
      } else if (new RegExp(`^${targetCol}\\s*\\+\\s*1$`, 'i').test(expr)) {
        updates.push({ col: targetCol, type: 'increment', delta: 1 });
      } else {
        updates.push({ col: targetCol, type: 'value', val: parseLiteral(expr) });
      }
    }

    let changes = 0;
    for (let i = 0; i < table.rows.length; i += 1) {
      const row = table.rows[i];
      const { match: isMatch } = evaluateWhereClause(match[3] || null, row, params, cursor);
      if (isMatch) {
        const candidate = { ...row };
        for (const u of updates) {
          candidate[u.col] =
            u.type === 'increment' ? Number(candidate[u.col] || 0) + u.delta : u.val;
        }
        validateRowConstraints(table, candidate, row);
        table.rows[i] = candidate;
        changes += 1;
      }
    }
    return { changes, lastInsertRowId: 0 };
  }

  function executeDelete(stmt, params) {
    const match = stmt.match(
      /^DELETE\s+FROM\s+([a-zA-Z_][a-zA-Z0-9_]*)(?:\s+WHERE\s+([\s\S]+))?$/i
    );
    if (!match) throw new Error(`Unsupported DELETE syntax: ${stmt}`);
    const table = getTable(match[1]);
    if (!match[2]) {
      const count = table.rows.length;
      table.rows = [];
      return { changes: count, lastInsertRowId: 0 };
    }
    const kept = [];
    let deleted = 0;
    for (const row of table.rows) {
      if (evaluateWhereClause(match[2], row, params, 0).match) deleted += 1;
      else kept.push(row);
    }
    table.rows = kept;
    return { changes: deleted, lastInsertRowId: 0 };
  }

  function executeSelect(stmt, params) {
    const match = stmt.match(
      /^SELECT\s+([\s\S]+?)\s+FROM\s+([a-zA-Z_][a-zA-Z0-9_]*)(?:\s+WHERE\s+([\s\S]+?))?(?:\s+ORDER\s+BY\s+([\s\S]+?))?(?:\s+LIMIT\s+(\?|\d+)(?:\s+OFFSET\s+(\?|\d+))?)?$/i
    );
    if (!match) throw new Error(`Unsupported SELECT syntax: ${stmt}`);
    const selectExpr = match[1].trim();
    const table = getTable(match[2]);
    const whereClause = match[3] || null;
    const orderByClause = match[4] || null;
    const limitToken = match[5] || null;
    const offsetToken = match[6] || null;

    let cursor = 0;
    let filtered = [];
    if (!whereClause) {
      filtered = table.rows.map((r) => ({ ...r }));
    } else {
      for (const row of table.rows) {
        const res = evaluateWhereClause(whereClause, row, params, 0);
        cursor = res.nextCursor;
        if (res.match) filtered.push({ ...row });
      }
      if (table.rows.length === 0) {
        cursor = (whereClause.match(/\?/g) || []).length;
      }
    }

    const countMatch = selectExpr.match(/^COUNT\(\*\)(?:\s+AS\s+([a-zA-Z_][a-zA-Z0-9_]*))?$/i);
    if (countMatch) {
      return [{ [countMatch[1] || 'COUNT(*)']: filtered.length }];
    }

    let resultRows = filtered;
    if (orderByClause) {
      const orderSpecs = orderByClause.split(',').map((part) => {
        const [col, dirRaw] = part.trim().split(/\s+/);
        return { col, desc: /^DESC$/i.test(dirRaw || 'ASC') };
      });
      resultRows = [...resultRows].sort((a, b) => {
        for (const { col, desc } of orderSpecs) {
          const av = a[col];
          const bv = b[col];
          if (av === bv) continue;
          if (av === null || av === undefined) return desc ? 1 : -1;
          if (bv === null || bv === undefined) return desc ? -1 : 1;
          if (av < bv) return desc ? 1 : -1;
          if (av > bv) return desc ? -1 : 1;
        }
        return 0;
      });
    }

    let limit = null;
    let offset = 0;
    if (limitToken !== null) {
      limit = limitToken === '?' ? Number(params[cursor++]) : Number(limitToken);
    }
    if (offsetToken !== null) {
      offset = offsetToken === '?' ? Number(params[cursor++]) : Number(offsetToken);
    }
    if (limit !== null) {
      resultRows = resultRows.slice(offset, offset + limit);
    }
    if (selectExpr === '*') return resultRows;

    const selectedCols = selectExpr.split(',').map((c) => c.trim());
    return resultRows.map((row) => {
      const projected = {};
      for (const col of selectedCols) projected[col] = row[col];
      return projected;
    });
  }

  return {
    execSync(sql) {
      for (const raw of splitSqlStatements(sql)) {
        const stmt = raw.trim();
        if (/^CREATE\s+TABLE\b/i.test(stmt)) executeCreateTable(stmt);
        else if (/^CREATE\s+(UNIQUE\s+)?INDEX\b/i.test(stmt)) executeCreateIndex(stmt);
        else if (/^PRAGMA\b/i.test(stmt)) continue;
        else if (/^DELETE\b/i.test(stmt)) executeDelete(stmt, []);
        else throw new Error(`Unsupported execSync: ${stmt}`);
      }
    },
    runSync(sql, params = []) {
      const stmt = sql.trim().replace(/;$/, '');
      const normalizedParams = Array.isArray(params) ? params : [];
      if (/^INSERT\b/i.test(stmt)) return executeInsert(stmt, normalizedParams);
      if (/^UPDATE\b/i.test(stmt)) return executeUpdate(stmt, normalizedParams);
      if (/^DELETE\b/i.test(stmt)) return executeDelete(stmt, normalizedParams);
      throw new Error(`Unsupported runSync: ${stmt}`);
    },
    getAllSync(sql, params = []) {
      const stmt = sql.trim().replace(/;$/, '');
      const normalizedParams = Array.isArray(params) ? params : [];
      if (/^SELECT\b/i.test(stmt)) return executeSelect(stmt, normalizedParams);
      throw new Error(`Unsupported getAllSync: ${stmt}`);
    },
    withTransactionSync(callback) {
      if (txDepth > 0) throw new Error('cannot start a transaction within a transaction');
      const snapshot = cloneTablesState();
      txDepth += 1;
      try {
        callback();
      } catch (err) {
        restoreTablesState(snapshot);
        throw err;
      } finally {
        txDepth -= 1;
      }
    },
  };
}

function cloneValue(value) {
  if (value === null || value === undefined || typeof value !== 'object') return value;
  if (value instanceof Date) return new Date(value.getTime());
  if (Array.isArray(value)) return value.map(cloneValue);
  if (typeof value.toMillis === 'function' && typeof value.seconds === 'number') return value;
  if (value.__sentinel) return value;
  const out = {};
  for (const [k, v] of Object.entries(value)) out[k] = cloneValue(v);
  return out;
}

/**
 * In-memory Firestore test double supporting runTransaction, query/where, and live onSnapshot listeners.
 */
function createMockFirestore() {
  const store = {
    groups: new Map(),
    members: new Map(),
    expenses: new Map(),
    settlements: new Map(),
  };

  let timestampSeq = 0;
  let setCallCount = 0;
  let updateCallCount = 0;
  let transactionCount = 0;
  const queriedConstraintsLog = [];
  const listeners = new Set();
  const activeListenerIds = new Set();
  let nextListenerId = 0;
  let forcedTransactionError = null;

  function resolveCollectionStore(segments) {
    if (segments.length === 2 && segments[0] === 'groups') {
      return { map: store.groups, key: segments[1], collectionName: 'groups' };
    }
    if (segments.length === 4 && segments[0] === 'groups' && segments[2] === 'members') {
      return { map: store.members, key: `${segments[1]}/${segments[3]}`, collectionName: 'members' };
    }
    if (segments.length === 4 && segments[0] === 'groups' && segments[2] === 'expenses') {
      return { map: store.expenses, key: `${segments[1]}/${segments[3]}`, collectionName: 'expenses' };
    }
    if (segments.length === 4 && segments[0] === 'groups' && segments[2] === 'settlements') {
      return {
        map: store.settlements,
        key: `${segments[1]}/${segments[3]}`,
        collectionName: 'settlements',
      };
    }
    throw new Error(`Unsupported doc path: ${segments.join('/')}`);
  }

  function applyFieldValue(currentValue, incomingValue) {
    if (incomingValue && typeof incomingValue === 'object') {
      if (
        incomingValue.__sentinel === 'serverTimestamp' ||
        incomingValue._methodName === 'serverTimestamp'
      ) {
        timestampSeq += 1;
        return `2026-12-02T12:00:${String(timestampSeq).padStart(2, '0')}Z`;
      }
    }
    return cloneValue(incomingValue);
  }

  function compareCursorValues(docVal, op, targetVal) {
    const toComparable = (v) => {
      if (v === null || v === undefined) return v;
      if (typeof v === 'object' && typeof v.seconds === 'number') {
        return BigInt(v.seconds) * 1000000000n + BigInt(v.nanoseconds || 0);
      }
      if (typeof v === 'object' && typeof v.toMillis === 'function') {
        return BigInt(v.toMillis()) * 1000000n;
      }
      if (typeof v === 'string' && !Number.isNaN(Date.parse(v))) {
        return BigInt(Date.parse(v)) * 1000000n;
      }
      return v;
    };
    const left = toComparable(docVal);
    const right = toComparable(targetVal);
    if (op === '>') return left > right;
    if (op === '>=') return left >= right;
    if (op === '<') return left < right;
    if (op === '==') return docVal === targetVal;
    if (op === 'array-contains') return Array.isArray(docVal) && docVal.includes(targetVal);
    throw new Error(`Unsupported where operator in mock: ${op}`);
  }

  function evaluateTarget(target) {
    const colRef = target.colRef || target;
    const constraints = target.constraints || [];
    const segments = colRef.segments;

    let entries = [];
    if (segments.length === 1 && segments[0] === 'groups') {
      for (const [id, data] of store.groups.entries()) {
        entries.push({
          id,
          ref: { path: `groups/${id}`, segments: ['groups', id] },
          data: cloneValue(data),
        });
      }
    } else if (segments.length === 3 && segments[0] === 'groups') {
      const groupId = segments[1];
      const sub = segments[2];
      const map = store[sub];
      if (!map) throw new Error(`Unsupported subcollection: ${segments.join('/')}`);
      for (const [key, data] of map.entries()) {
        if (key.startsWith(`${groupId}/`)) {
          const id = key.slice(groupId.length + 1);
          entries.push({
            id,
            ref: { path: `groups/${groupId}/${sub}/${id}`, segments: ['groups', groupId, sub, id] },
            data: cloneValue(data),
          });
        }
      }
    } else {
      throw new Error(`Unsupported collection path: ${segments.join('/')}`);
    }

    for (const c of constraints) {
      if (c.type === 'where') {
        entries = entries.filter((entry) => compareCursorValues(entry.data[c.field], c.op, c.value));
      }
    }

    return {
      docs: entries.map((e) => ({
        id: e.id,
        ref: e.ref,
        exists: () => true,
        data: () => cloneValue(e.data),
      })),
    };
  }

  function notifyListeners() {
    for (const listener of [...listeners]) {
      if (!activeListenerIds.has(listener.id)) continue;
      listener.onNext(evaluateTarget(listener.target));
    }
  }

  function applySet(docRef, data) {
    setCallCount += 1;
    const { map, key } = resolveCollectionStore(docRef.segments);
    const next = {};
    for (const [field, val] of Object.entries(data)) {
      next[field] = applyFieldValue(undefined, val);
    }
    map.set(key, next);
  }

  function applyUpdate(docRef, data) {
    updateCallCount += 1;
    const { map, key } = resolveCollectionStore(docRef.segments);
    const prev = map.get(key);
    if (!prev) throw new Error(`Missing document for update: ${docRef.path}`);
    const next = { ...prev };
    for (const [field, val] of Object.entries(data)) {
      next[field] = applyFieldValue(prev[field], val);
    }
    map.set(key, next);
  }

  const db = { __mockDb: true };

  const firestoreClient = {
    db,
    doc(_db, ...segments) {
      return { path: segments.join('/'), segments };
    },
    collection(_db, ...segments) {
      return { path: segments.join('/'), segments };
    },
    where(field, op, value) {
      return { type: 'where', field, op, value };
    },
    orderBy(field, direction = 'asc') {
      return { type: 'orderBy', field, direction };
    },
    query(colRef, ...constraints) {
      return { colRef, constraints };
    },
    serverTimestamp() {
      return { __sentinel: 'serverTimestamp' };
    },
    Timestamp: {
      fromDate(date) {
        return {
          seconds: Math.floor(date.getTime() / 1000),
          nanoseconds: (date.getTime() % 1000) * 1e6,
          toMillis: () => date.getTime(),
          toDate: () => new Date(date.getTime()),
        };
      },
    },
    async getDoc(docRef) {
      const { map, key } = resolveCollectionStore(docRef.segments);
      const data = map.get(key);
      return {
        id: docRef.segments[docRef.segments.length - 1],
        ref: docRef,
        exists: () => Boolean(data),
        data: () => (data ? cloneValue(data) : undefined),
      };
    },
    async getDocs(target) {
      const colRef = target.colRef || target;
      queriedConstraintsLog.push({
        path: colRef.path,
        constraints: target.constraints || [],
      });
      return evaluateTarget(target);
    },
    async setDoc(docRef, data) {
      applySet(docRef, data);
      notifyListeners();
    },
    async updateDoc(docRef, data) {
      applyUpdate(docRef, data);
      notifyListeners();
    },
    async runTransaction(_db, updateFn) {
      transactionCount += 1;
      if (forcedTransactionError) {
        const err = forcedTransactionError;
        throw err;
      }
      const snapshot = {
        groups: new Map([...store.groups.entries()].map(([k, v]) => [k, cloneValue(v)])),
        members: new Map([...store.members.entries()].map(([k, v]) => [k, cloneValue(v)])),
        expenses: new Map([...store.expenses.entries()].map(([k, v]) => [k, cloneValue(v)])),
        settlements: new Map([...store.settlements.entries()].map(([k, v]) => [k, cloneValue(v)])),
      };
      const pendingOps = [];
      let writeStarted = false;

      const transaction = {
        async get(docRef) {
          if (writeStarted) {
            throw new Error('Firestore transactions require all reads before writes');
          }
          return firestoreClient.getDoc(docRef);
        },
        set(docRef, data) {
          writeStarted = true;
          pendingOps.push({ type: 'set', docRef, data });
        },
        update(docRef, data) {
          writeStarted = true;
          pendingOps.push({ type: 'update', docRef, data });
        },
      };

      try {
        const result = await updateFn(transaction);
        for (const op of pendingOps) {
          if (op.type === 'set') applySet(op.docRef, op.data);
          else if (op.type === 'update') applyUpdate(op.docRef, op.data);
        }
        notifyListeners();
        return result;
      } catch (err) {
        store.groups = snapshot.groups;
        store.members = snapshot.members;
        store.expenses = snapshot.expenses;
        store.settlements = snapshot.settlements;
        throw err;
      }
    },
    onSnapshot(target, onNext, onError) {
      const colRef = target.colRef || target;
      queriedConstraintsLog.push({
        path: colRef.path,
        constraints: target.constraints || [],
      });
      const id = ++nextListenerId;
      const listener = { id, target, onNext, onError };
      listeners.add(listener);
      activeListenerIds.add(id);
      onNext(evaluateTarget(target));
      return () => {
        activeListenerIds.delete(id);
        listeners.delete(listener);
      };
    },
  };

  return {
    store,
    firestoreClient,
    stats: () => ({
      setCallCount,
      updateCallCount,
      transactionCount,
      activeListenerCount: activeListenerIds.size,
      queriedConstraintsLog: [...queriedConstraintsLog],
    }),
    setForcedTransactionError(err) {
      forcedTransactionError = err;
    },
    triggerSnapshotNotify: notifyListeners,
  };
}

function seedActiveGroup(store, groupId = 'grp_1', overrides = {}) {
  const group = {
    id: groupId,
    name: 'Goa Trip',
    description: 'Trip expenses',
    currency: 'INR',
    status: 'ACTIVE',
    createdByUid: 'uid_alice',
    memberUserIds: ['uid_alice', 'uid_bob'],
    adminUserIds: ['uid_alice'],
    removedMemberIds: [],
    createdAt: '2026-12-01T10:00:00Z',
    updatedAt: '2026-12-01T10:00:00Z',
    ...overrides,
  };
  store.groups.set(groupId, group);
  store.members.set(`${groupId}/uid_alice`, {
    id: 'uid_alice',
    groupId,
    displayName: 'Alice',
    type: 'REGISTERED',
    userId: 'uid_alice',
    role: 'ADMIN',
    status: 'ACTIVE',
    joinedAt: '2026-12-01T10:00:00Z',
    updatedAt: '2026-12-01T10:00:00Z',
  });
  store.members.set(`${groupId}/uid_bob`, {
    id: 'uid_bob',
    groupId,
    displayName: 'Bob',
    type: 'REGISTERED',
    userId: 'uid_bob',
    role: 'MEMBER',
    status: 'ACTIVE',
    joinedAt: '2026-12-01T10:01:00Z',
    updatedAt: '2026-12-01T10:01:00Z',
  });
  store.members.set(`${groupId}/guest_charlie`, {
    id: 'guest_charlie',
    groupId,
    displayName: 'Charlie (Guest)',
    type: 'GUEST',
    userId: null,
    role: 'MEMBER',
    status: 'ACTIVE',
    joinedAt: '2026-12-01T10:02:00Z',
    updatedAt: '2026-12-01T10:02:00Z',
  });
  return group;
}

async function runTest(name, fn) {
  try {
    await fn();
    console.log(`PASS: ${name}`);
  } catch (err) {
    console.error(`FAIL: ${name}`);
    throw err;
  }
}

async function main() {
  await runTest('createExpense validates inputs, splits equally/customly, and writes online via transaction + SQLite + Redux', async () => {
    const db = createInMemorySqliteDb();
    initDatabase(db);
    const cache = cacheRepository(db);
    const { store, firestoreClient, stats } = createMockFirestore();
    seedActiveGroup(store, 'grp_1');

    const reduxStore = createAppStore();
    const expenseSvc = createExpenseService({
      firestoreClient,
      dbClient: db,
      generateUuidV4: () => '11111111-1111-4111-8111-111111111111',
    });

    // Reject float amountPaise
    await assert.rejects(
      () =>
        expenseSvc.createExpense({
          groupId: 'grp_1',
          currentUid: 'uid_alice',
          isOnline: true,
          payload: {
            description: 'Bad Float',
            amountPaise: 12.5,
            paidByMemberId: 'uid_alice',
            splitType: 'EQUAL',
            participantMemberIds: ['uid_alice', 'uid_bob'],
          },
        }),
      ValidationError
    );

    // Reject custom split sum mismatch
    await assert.rejects(
      () =>
        expenseSvc.createExpense({
          groupId: 'grp_1',
          currentUid: 'uid_alice',
          isOnline: true,
          payload: {
            description: 'Mismatch',
            amountPaise: 1000,
            paidByMemberId: 'uid_alice',
            splitType: 'CUSTOM',
            participantMemberIds: ['uid_alice', 'uid_bob'],
            splits: { uid_alice: 600, uid_bob: 399 },
          },
        }),
      ValidationError
    );

    // Reject splits keys not matching participantMemberIds
    await assert.rejects(
      () =>
        expenseSvc.createExpense({
          groupId: 'grp_1',
          currentUid: 'uid_alice',
          isOnline: true,
          payload: {
            description: 'Key Mismatch',
            amountPaise: 1000,
            paidByMemberId: 'uid_alice',
            splitType: 'CUSTOM',
            participantMemberIds: ['uid_alice', 'uid_bob', 'guest_charlie'],
            splits: { uid_alice: 500, uid_bob: 500 },
          },
        }),
      ValidationError
    );

    // Reject removed member before writing
    await assert.rejects(
      () =>
        expenseSvc.createExpense({
          groupId: 'grp_1',
          currentUid: 'uid_alice',
          isOnline: true,
          payload: {
            description: 'Removed Payer',
            amountPaise: 1000,
            paidByMemberId: 'guest_charlie',
            splitType: 'EQUAL',
            participantMemberIds: ['uid_alice', 'uid_bob'],
            groupRemovedMemberIds: ['guest_charlie'],
          },
        }),
      /removed/i
    );
    assert.strictEqual(stats().setCallCount, 0);

    // Valid online EQUAL expense (10000 paise among 3 sorted members: guest_charlie=3334, uid_alice=3333, uid_bob=3333)
    const created = await expenseSvc.createExpense({
      groupId: 'grp_1',
      currentUid: 'uid_alice',
      isOnline: true,
      dispatch: reduxStore.dispatch,
      payload: {
        description: 'Beach Shack Dinner',
        amountPaise: 10000,
        paidByMemberId: 'uid_alice',
        splitType: 'EQUAL',
        participantMemberIds: ['uid_bob', 'uid_alice', 'guest_charlie'],
        category: 'Food',
        expenseDate: '2026-12-02',
        notes: 'Paid via UPI',
      },
    });

    assert.strictEqual(created.syncStatus, 'SYNCED');
    assert.strictEqual(created.expense.id, '11111111-1111-4111-8111-111111111111');
    assert.strictEqual(created.expense.version, 1);
    assert.strictEqual(created.expense.deletedAt, null);
    assert.deepStrictEqual(created.expense.splits, {
      guest_charlie: 3334,
      uid_alice: 3333,
      uid_bob: 3333,
    });

    const cloudDoc = store.expenses.get('grp_1/11111111-1111-4111-8111-111111111111');
    assert.ok(cloudDoc);
    assert.strictEqual(cloudDoc.version, 1);
    assert.strictEqual(cloudDoc.createdByUid, 'uid_alice');
    assert.strictEqual(cloudDoc.updatedByUid, 'uid_alice');

    const localCached = cache.getAllActiveExpenses('grp_1');
    assert.strictEqual(localCached.length, 1);
    assert.strictEqual(localCached[0].syncStatus, 'SYNCED');

    assert.strictEqual(reduxStore.getState().ledger.expensesByGroupId.grp_1.length, 1);

    // Duplicate ID online create fails because !existingDoc.exists() is enforced
    await assert.rejects(
      () =>
        expenseSvc.createExpense({
          groupId: 'grp_1',
          currentUid: 'uid_alice',
          isOnline: true,
          payload: {
            id: '11111111-1111-4111-8111-111111111111',
            description: 'Duplicate Create',
            amountPaise: 5000,
            paidByMemberId: 'uid_alice',
            splitType: 'EQUAL',
            participantMemberIds: ['uid_alice', 'uid_bob'],
            expenseDate: '2026-12-02',
          },
        }),
      Error
    );
  });

  await runTest('offline expense creation saves PENDING + sync_queue and flushOfflineQueue is idempotent on duplicate retries', async () => {
    const db = createInMemorySqliteDb();
    initDatabase(db);
    const cache = cacheRepository(db);
    const queue = queueRepository(db);
    const { store, firestoreClient, stats } = createMockFirestore();
    seedActiveGroup(store, 'grp_1');

    const reduxStore = createAppStore();
    const expenseSvc = createExpenseService({
      firestoreClient,
      dbClient: db,
      generateUuidV4: () => '22222222-2222-4222-8222-222222222222',
    });
    const syncSvc = createSyncService({ firestoreClient, dbClient: db });

    // Create offline expense
    const offlineResult = await expenseSvc.createExpense({
      groupId: 'grp_1',
      currentUid: 'uid_bob',
      isOnline: false,
      dispatch: reduxStore.dispatch,
      payload: {
        description: 'Offline Ferry Ticket',
        amountPaise: 60000,
        paidByMemberId: 'uid_bob',
        splitType: 'EQUAL',
        participantMemberIds: ['uid_alice', 'uid_bob'],
        category: 'Travel',
        expenseDate: '2026-12-02',
      },
    });

    assert.strictEqual(offlineResult.syncStatus, 'PENDING');
    assert.strictEqual(offlineResult.expense.id, '22222222-2222-4222-8222-222222222222');
    // Must not touch Firestore while offline
    assert.strictEqual(stats().transactionCount, 0);
    assert.strictEqual(store.expenses.size, 0);

    // Must immediately reflect in SQLite, sync_queue, and Redux
    assert.deepStrictEqual(queue.hasUnsyncedItems(), { pendingCount: 1, failedCount: 0 });
    assert.strictEqual(cache.getAllActiveExpenses('grp_1')[0].syncStatus, 'PENDING');
    assert.strictEqual(reduxStore.getState().sync.pendingCount, 1);

    // Simulate partial network drop case: doc already written to cloud before client received ack
    store.expenses.set('grp_1/22222222-2222-4222-8222-222222222222', {
      id: '22222222-2222-4222-8222-222222222222',
      groupId: 'grp_1',
      description: 'Offline Ferry Ticket',
      amountPaise: 60000,
      paidByMemberId: 'uid_bob',
      splitType: 'EQUAL',
      participantMemberIds: ['uid_alice', 'uid_bob'],
      splits: { uid_alice: 30000, uid_bob: 30000 },
      category: 'Travel',
      expenseDate: '2026-12-02',
      notes: '',
      createdByUid: 'uid_bob',
      updatedByUid: 'uid_bob',
      version: 1,
      deletedAt: null,
    });

    const setsBefore = stats().setCallCount;
    const flush1 = await syncSvc.flushOfflineQueue({
      dbClient: db,
      firestoreClient,
      dispatch: reduxStore.dispatch,
    });
    assert.strictEqual(stats().setCallCount, setsBefore, 'Must NOT call set() when existingDoc.exists() is true');
    assert.strictEqual(store.expenses.size, 1);
    assert.strictEqual(flush1.failedCount, 0);
    assert.deepStrictEqual(queue.hasUnsyncedItems(), { pendingCount: 0, failedCount: 0 });
    assert.strictEqual(cache.getAllActiveExpenses('grp_1')[0].syncStatus, 'SYNCED');
    assert.strictEqual(reduxStore.getState().sync.pendingCount, 0);

    // Calling flushOfflineQueue a second time is a safe no-op
    const flush2 = await syncSvc.flushOfflineQueue({
      dbClient: db,
      firestoreClient,
      dispatch: reduxStore.dispatch,
    });
    assert.strictEqual(flush2.processedCount, 0);
    assert.strictEqual(store.expenses.size, 1);

    // Fresh offline expense actually writes once to Firestore on flush
    const svc2 = createExpenseService({
      firestoreClient,
      dbClient: db,
      generateUuidV4: () => '33333333-3333-4333-8333-333333333333',
    });
    await svc2.createExpense({
      groupId: 'grp_1',
      currentUid: 'uid_alice',
      isOnline: false,
      payload: {
        description: 'Scooter Rental',
        amountPaise: 80000,
        paidByMemberId: 'uid_alice',
        splitType: 'EQUAL',
        participantMemberIds: ['uid_alice', 'uid_bob'],
        expenseDate: '2026-12-02',
      },
    });
    const flush3 = await syncSvc.flushOfflineQueue({ dbClient: db, firestoreClient });
    assert.strictEqual(flush3.syncedCount, 1);
    assert.strictEqual(store.expenses.size, 2);
    assert.strictEqual(
      store.expenses.get('grp_1/33333333-3333-4333-8333-333333333333').version,
      1
    );
  });

  await runTest('flushOfflineQueue against ARCHIVED group or permission-denied marks item FAILED and preserves local record', async () => {
    const db = createInMemorySqliteDb();
    initDatabase(db);
    const cache = cacheRepository(db);
    const queue = queueRepository(db);
    const { store, firestoreClient, setForcedTransactionError } = createMockFirestore();
    seedActiveGroup(store, 'grp_arch', { status: 'ARCHIVED' });
    seedActiveGroup(store, 'grp_perm');

    const reduxStore = createAppStore();
    let seq = 0;
    const ids = [
      '44444444-4444-4444-8444-444444444444',
      '55555555-5555-4555-8555-555555555555',
    ];
    const expenseSvc = createExpenseService({
      firestoreClient,
      dbClient: db,
      generateUuidV4: () => ids[seq++],
    });
    const syncSvc = createSyncService({ firestoreClient, dbClient: db });

    await expenseSvc.createExpense({
      groupId: 'grp_arch',
      currentUid: 'uid_alice',
      isOnline: false,
      payload: {
        description: 'Offline Archived Expense',
        amountPaise: 25000,
        paidByMemberId: 'uid_alice',
        splitType: 'EQUAL',
        participantMemberIds: ['uid_alice', 'uid_bob'],
        expenseDate: '2026-12-02',
      },
    });

    const archivedFlush = await syncSvc.flushOfflineQueue({
      dbClient: db,
      firestoreClient,
      dispatch: reduxStore.dispatch,
    });
    assert.strictEqual(archivedFlush.failedCount, 1);
    assert.deepStrictEqual(queue.hasUnsyncedItems(), { pendingCount: 0, failedCount: 1 });
    assert.strictEqual(reduxStore.getState().sync.failedCount, 1);

    // Local expense record must be preserved with FAILED status
    const localArchived = cache.getAllActiveExpenses('grp_arch');
    assert.strictEqual(localArchived.length, 1);
    assert.strictEqual(localArchived[0].description, 'Offline Archived Expense');
    assert.strictEqual(localArchived[0].syncStatus, 'FAILED');
    const failedItems = queue.getPendingQueueItems({ includeFailed: true });
    assert.strictEqual(failedItems.length, 1);
    assert.match(failedItems[0].lastError, /archived/i);

    // Now test permission-denied from Firestore transaction
    await expenseSvc.createExpense({
      groupId: 'grp_perm',
      currentUid: 'uid_alice',
      isOnline: false,
      payload: {
        description: 'Offline Permission Denied Expense',
        amountPaise: 15000,
        paidByMemberId: 'uid_alice',
        splitType: 'EQUAL',
        participantMemberIds: ['uid_alice', 'uid_bob'],
        expenseDate: '2026-12-02',
      },
    });

    const permErr = new Error('Missing or insufficient permissions');
    permErr.code = 'permission-denied';
    setForcedTransactionError(permErr);

    const permFlush = await syncSvc.flushOfflineQueue({
      dbClient: db,
      firestoreClient,
      dispatch: reduxStore.dispatch,
    });
    setForcedTransactionError(null);

    assert.strictEqual(permFlush.failedCount, 1);
    assert.deepStrictEqual(queue.hasUnsyncedItems(), { pendingCount: 0, failedCount: 2 });
    const localPerm = cache.getAllActiveExpenses('grp_perm');
    assert.strictEqual(localPerm.length, 1);
    assert.strictEqual(localPerm[0].syncStatus, 'FAILED');

    const permQueueItem = queue
      .getPendingQueueItems({ includeFailed: true })
      .find((i) => i.entityId === ids[1]);
    assert.match(permQueueItem.lastError, /permissions/i);

    // Retry with includeFailed: true after unarchiving grp_arch
    store.groups.get('grp_arch').status = 'ACTIVE';
    const retryFlush = await syncSvc.flushOfflineQueue({
      dbClient: db,
      firestoreClient,
      includeFailed: true,
      dispatch: reduxStore.dispatch,
    });
    assert.strictEqual(retryFlush.syncedCount, 2);
    assert.deepStrictEqual(queue.hasUnsyncedItems(), { pendingCount: 0, failedCount: 0 });
    assert.strictEqual(cache.getAllActiveExpenses('grp_arch')[0].syncStatus, 'SYNCED');
    assert.strictEqual(cache.getAllActiveExpenses('grp_perm')[0].syncStatus, 'SYNCED');
  });

  await runTest('updateExpense and softDeleteExpense enforce optimistic ConflictError, permissions, and offline guard', async () => {
    const db = createInMemorySqliteDb();
    initDatabase(db);
    const cache = cacheRepository(db);
    const { store, firestoreClient } = createMockFirestore();
    seedActiveGroup(store, 'grp_1');

    const reduxStore = createAppStore();
    const expenseSvc = createExpenseService({
      firestoreClient,
      dbClient: db,
      generateUuidV4: () => '66666666-6666-4666-8666-666666666666',
    });

    await expenseSvc.createExpense({
      groupId: 'grp_1',
      currentUid: 'uid_bob',
      isOnline: true,
      dispatch: reduxStore.dispatch,
      payload: {
        description: 'Breakfast',
        amountPaise: 20000,
        paidByMemberId: 'uid_bob',
        splitType: 'EQUAL',
        participantMemberIds: ['uid_alice', 'uid_bob'],
        expenseDate: '2026-12-02',
      },
    });

    // Offline edit rejected
    await assert.rejects(
      () =>
        expenseSvc.updateExpense({
          groupId: 'grp_1',
          expenseId: '66666666-6666-4666-8666-666666666666',
          updates: { description: 'Offline Edit' },
          expectedVersion: 1,
          currentUid: 'uid_bob',
          isAdmin: false,
          groupRemovedMemberIds: [],
          isOnline: false,
        }),
      OfflineError
    );

    // Non-creator non-admin rejected
    await assert.rejects(
      () =>
        expenseSvc.updateExpense({
          groupId: 'grp_1',
          expenseId: '66666666-6666-4666-8666-666666666666',
          updates: { description: 'Unauthorized Edit' },
          expectedVersion: 1,
          currentUid: 'uid_charlie',
          isAdmin: false,
          groupRemovedMemberIds: [],
        }),
      PermissionError
    );

    // Admin (Alice) updates Bob's expense -> version bumps to 2
    const updatedV2 = await expenseSvc.updateExpense({
      groupId: 'grp_1',
      expenseId: '66666666-6666-4666-8666-666666666666',
      updates: { amountPaise: 30000, description: 'Brunch' },
      expectedVersion: 1,
      currentUid: 'uid_alice',
      isAdmin: true,
      groupRemovedMemberIds: [],
      dispatch: reduxStore.dispatch,
    });
    assert.strictEqual(updatedV2.version, 2);
    assert.strictEqual(updatedV2.amountPaise, 30000);
    assert.deepStrictEqual(updatedV2.splits, { uid_alice: 15000, uid_bob: 15000 });
    assert.strictEqual(updatedV2.updatedByUid, 'uid_alice');

    // Stale expectedVersion=1 throws ConflictError
    await assert.rejects(
      () =>
        expenseSvc.updateExpense({
          groupId: 'grp_1',
          expenseId: '66666666-6666-4666-8666-666666666666',
          updates: { description: 'Stale Write' },
          expectedVersion: 1,
          currentUid: 'uid_bob',
          isAdmin: false,
          groupRemovedMemberIds: [],
        }),
      (err) =>
        err instanceof ConflictError &&
        err.expectedVersion === 1 &&
        err.actualVersion === 2
    );

    // Stale softDeleteExpense throws ConflictError
    await assert.rejects(
      () =>
        expenseSvc.softDeleteExpense({
          groupId: 'grp_1',
          expenseId: '66666666-6666-4666-8666-666666666666',
          expectedVersion: 1,
          currentUid: 'uid_bob',
          isAdmin: false,
          groupRemovedMemberIds: [],
        }),
      ConflictError
    );

    // Valid softDeleteExpense with expectedVersion=2 succeeds -> version=3, deletedAt set
    const deletedV3 = await expenseSvc.softDeleteExpense({
      groupId: 'grp_1',
      expenseId: '66666666-6666-4666-8666-666666666666',
      expectedVersion: 2,
      currentUid: 'uid_bob',
      isAdmin: false,
      groupRemovedMemberIds: [],
      dispatch: reduxStore.dispatch,
    });
    assert.strictEqual(deletedV3.version, 3);
    assert.notStrictEqual(deletedV3.deletedAt, null);
    assert.strictEqual(cache.getAllActiveExpenses('grp_1').length, 0);
  });

  await runTest('removedMemberIds financial lock blocks financial edits and softDeleteExpense while allowing metadata-only edits', async () => {
    const db = createInMemorySqliteDb();
    initDatabase(db);
    const cache = cacheRepository(db);
    const { store, firestoreClient } = createMockFirestore();
    seedActiveGroup(store, 'grp_1');

    const reduxStore = createAppStore();
    const expenseSvc = createExpenseService({
      firestoreClient,
      dbClient: db,
      generateUuidV4: () => '77777777-7777-4777-8777-777777777777',
    });

    await expenseSvc.createExpense({
      groupId: 'grp_1',
      currentUid: 'uid_alice',
      isOnline: true,
      dispatch: reduxStore.dispatch,
      payload: {
        description: 'Kayaking',
        amountPaise: 90000,
        paidByMemberId: 'uid_alice',
        splitType: 'EQUAL',
        participantMemberIds: ['uid_alice', 'uid_bob', 'guest_charlie'],
        category: 'Activities',
        expenseDate: '2026-12-01',
        notes: 'Initial note',
      },
    });

    // Simulate guest_charlie removed later
    const removedIds = ['guest_charlie'];
    store.groups.get('grp_1').removedMemberIds = removedIds;

    // 1. Changing amountPaise throws LockedRecordError
    await assert.rejects(
      () =>
        expenseSvc.updateExpense({
          groupId: 'grp_1',
          expenseId: '77777777-7777-4777-8777-777777777777',
          updates: { amountPaise: 95000 },
          expectedVersion: 1,
          currentUid: 'uid_alice',
          isAdmin: true,
          groupRemovedMemberIds: removedIds,
        }),
      LockedRecordError
    );

    // 2. Changing paidByMemberId throws LockedRecordError
    await assert.rejects(
      () =>
        expenseSvc.updateExpense({
          groupId: 'grp_1',
          expenseId: '77777777-7777-4777-8777-777777777777',
          updates: { paidByMemberId: 'uid_bob' },
          expectedVersion: 1,
          currentUid: 'uid_alice',
          isAdmin: true,
          groupRemovedMemberIds: removedIds,
        }),
      LockedRecordError
    );

    // 3. Changing splits throws LockedRecordError
    await assert.rejects(
      () =>
        expenseSvc.updateExpense({
          groupId: 'grp_1',
          expenseId: '77777777-7777-4777-8777-777777777777',
          updates: {
            splitType: 'CUSTOM',
            splits: { uid_alice: 40000, uid_bob: 30000, guest_charlie: 20000 },
          },
          expectedVersion: 1,
          currentUid: 'uid_alice',
          isAdmin: true,
          groupRemovedMemberIds: removedIds,
        }),
      LockedRecordError
    );

    // 4. Changing participantMemberIds throws LockedRecordError
    await assert.rejects(
      () =>
        expenseSvc.updateExpense({
          groupId: 'grp_1',
          expenseId: '77777777-7777-4777-8777-777777777777',
          updates: {
            participantMemberIds: ['uid_alice', 'uid_bob'],
          },
          expectedVersion: 1,
          currentUid: 'uid_alice',
          isAdmin: true,
          groupRemovedMemberIds: removedIds,
        }),
      LockedRecordError
    );

    // 5. Changing expenseDate throws LockedRecordError
    await assert.rejects(
      () =>
        expenseSvc.updateExpense({
          groupId: 'grp_1',
          expenseId: '77777777-7777-4777-8777-777777777777',
          updates: { expenseDate: '2026-12-03' },
          expectedVersion: 1,
          currentUid: 'uid_alice',
          isAdmin: true,
          groupRemovedMemberIds: removedIds,
        }),
      LockedRecordError
    );

    // 6. softDeleteExpense (deletedAt) throws LockedRecordError
    await assert.rejects(
      () =>
        expenseSvc.softDeleteExpense({
          groupId: 'grp_1',
          expenseId: '77777777-7777-4777-8777-777777777777',
          expectedVersion: 1,
          currentUid: 'uid_alice',
          isAdmin: true,
          groupRemovedMemberIds: removedIds,
        }),
      LockedRecordError
    );

    // 7. Metadata-only edit (description, category, notes) SUCCEEDS
    const metadataUpdated = await expenseSvc.updateExpense({
      groupId: 'grp_1',
      expenseId: '77777777-7777-4777-8777-777777777777',
      updates: {
        description: 'Sea Kayaking Tour',
        category: 'Adventure',
        notes: 'Updated receipt note',
      },
      expectedVersion: 1,
      currentUid: 'uid_alice',
      isAdmin: true,
      groupRemovedMemberIds: removedIds,
      dispatch: reduxStore.dispatch,
    });

    assert.strictEqual(metadataUpdated.version, 2);
    assert.strictEqual(metadataUpdated.description, 'Sea Kayaking Tour');
    assert.strictEqual(metadataUpdated.category, 'Adventure');
    assert.strictEqual(metadataUpdated.notes, 'Updated receipt note');
    assert.strictEqual(metadataUpdated.amountPaise, 90000);
    assert.strictEqual(metadataUpdated.deletedAt, null);

    const cached = cache.getAllActiveExpenses('grp_1')[0];
    assert.strictEqual(cached.description, 'Sea Kayaking Tour');
    assert.strictEqual(cached.version, 2);
  });

  await runTest('settlementService enforces online-only, validation, version conflicts, and removedMemberIds lock', async () => {
    const db = createInMemorySqliteDb();
    initDatabase(db);
    const cache = cacheRepository(db);
    const { store, firestoreClient } = createMockFirestore();
    seedActiveGroup(store, 'grp_1');

    const reduxStore = createAppStore();
    const settlementSvc = createSettlementService({
      firestoreClient,
      dbClient: db,
      generateUuidV4: () => '88888888-8888-4888-8888-888888888888',
    });

    // Offline rejected
    await assert.rejects(
      () =>
        settlementSvc.recordSettlement({
          groupId: 'grp_1',
          currentUid: 'uid_bob',
          isOnline: false,
          payload: {
            fromMemberId: 'uid_bob',
            toMemberId: 'uid_alice',
            amountPaise: 50000,
            settlementDate: '2026-12-02',
          },
        }),
      OfflineError
    );

    // Same from/to rejected
    await assert.rejects(
      () =>
        settlementSvc.recordSettlement({
          groupId: 'grp_1',
          currentUid: 'uid_bob',
          isOnline: true,
          payload: {
            fromMemberId: 'uid_bob',
            toMemberId: 'uid_bob',
            amountPaise: 50000,
            settlementDate: '2026-12-02',
          },
        }),
      ValidationError
    );

    // Non-positive amountPaise rejected
    await assert.rejects(
      () =>
        settlementSvc.recordSettlement({
          groupId: 'grp_1',
          currentUid: 'uid_bob',
          isOnline: true,
          payload: {
            fromMemberId: 'uid_bob',
            toMemberId: 'uid_alice',
            amountPaise: 0,
            settlementDate: '2026-12-02',
          },
        }),
      ValidationError
    );

    // Missing group rejected with ValidationError
    await assert.rejects(
      () =>
        settlementSvc.recordSettlement({
          groupId: 'grp_missing',
          currentUid: 'uid_bob',
          isOnline: true,
          payload: {
            fromMemberId: 'uid_bob',
            toMemberId: 'uid_alice',
            amountPaise: 50000,
            settlementDate: '2026-12-02',
          },
        }),
      (err) => err instanceof ValidationError && /Group not found/i.test(err.message)
    );

    // Valid settlement
    const recorded = await settlementSvc.recordSettlement({
      groupId: 'grp_1',
      currentUid: 'uid_bob',
      isOnline: true,
      dispatch: reduxStore.dispatch,
      payload: {
        fromMemberId: 'uid_bob',
        toMemberId: 'uid_alice',
        amountPaise: 50000,
        settlementDate: '2026-12-02',
        notes: 'GPay',
      },
    });
    assert.strictEqual(recorded.id, '88888888-8888-4888-8888-888888888888');
    assert.strictEqual(recorded.version, 1);
    assert.strictEqual(cache.getAllActiveSettlements('grp_1').length, 1);
    assert.strictEqual(reduxStore.getState().ledger.settlementsByGroupId.grp_1.length, 1);

    // Offline soft-delete rejected
    await assert.rejects(
      () =>
        settlementSvc.softDeleteSettlement({
          groupId: 'grp_1',
          settlementId: recorded.id,
          expectedVersion: 1,
          currentUid: 'uid_bob',
          isAdmin: false,
          groupRemovedMemberIds: [],
          isOnline: false,
        }),
      OfflineError
    );

    // Locked if referencing removed member
    await assert.rejects(
      () =>
        settlementSvc.softDeleteSettlement({
          groupId: 'grp_1',
          settlementId: recorded.id,
          expectedVersion: 1,
          currentUid: 'uid_alice',
          isAdmin: true,
          groupRemovedMemberIds: ['uid_bob'],
        }),
      LockedRecordError
    );

    // Stale expectedVersion rejected
    await assert.rejects(
      () =>
        settlementSvc.softDeleteSettlement({
          groupId: 'grp_1',
          settlementId: recorded.id,
          expectedVersion: 99,
          currentUid: 'uid_alice',
          isAdmin: true,
          groupRemovedMemberIds: [],
        }),
      ConflictError
    );

    // Valid softDeleteSettlement
    const deletedSettlement = await settlementSvc.softDeleteSettlement({
      groupId: 'grp_1',
      settlementId: recorded.id,
      expectedVersion: 1,
      currentUid: 'uid_alice',
      isAdmin: true,
      groupRemovedMemberIds: [],
      dispatch: reduxStore.dispatch,
    });
    assert.strictEqual(deletedSettlement.version, 2);
    assert.notStrictEqual(deletedSettlement.deletedAt, null);
    assert.strictEqual(cache.getAllActiveSettlements('grp_1').length, 0);
  });

  await runTest('startGroupDeltaSync performs real-time group/member sync, updatedAt delta sync, preserves PENDING local expenses, and unsubscribes cleanly', async () => {
    const db = createInMemorySqliteDb();
    initDatabase(db);
    const cache = cacheRepository(db);
    const { store, firestoreClient, stats, triggerSnapshotNotify } = createMockFirestore();
    seedActiveGroup(store, 'grp_1');

    // Seed cloud expense and settlement
    store.expenses.set('grp_1/exp_cloud_1', {
      id: 'exp_cloud_1',
      groupId: 'grp_1',
      description: 'Hotel Booking',
      amountPaise: 200000,
      paidByMemberId: 'uid_alice',
      splitType: 'EQUAL',
      participantMemberIds: ['uid_alice', 'uid_bob'],
      splits: { uid_alice: 100000, uid_bob: 100000 },
      category: 'Stay',
      expenseDate: '2026-12-01',
      notes: '',
      createdByUid: 'uid_alice',
      updatedByUid: 'uid_alice',
      version: 1,
      createdAt: '2026-12-01T10:00:00Z',
      updatedAt: '2026-12-01T10:30:00Z',
      deletedAt: null,
    });
    store.settlements.set('grp_1/set_cloud_1', {
      id: 'set_cloud_1',
      groupId: 'grp_1',
      fromMemberId: 'uid_bob',
      toMemberId: 'uid_alice',
      amountPaise: 50000,
      settlementDate: '2026-12-01',
      notes: 'Advance',
      createdByUid: 'uid_bob',
      updatedByUid: 'uid_bob',
      version: 1,
      createdAt: '2026-12-01T11:00:00Z',
      updatedAt: '2026-12-01T11:15:00Z',
      deletedAt: null,
    });

    // Also seed a local offline PENDING expense in SQLite BEFORE sync starts
    cache.upsertExpenses([
      {
        id: 'exp_local_pending',
        groupId: 'grp_1',
        description: 'Local Pending Snacks',
        amountPaise: 5000,
        paidByMemberId: 'uid_bob',
        splitType: 'EQUAL',
        participantMemberIds: ['uid_alice', 'uid_bob'],
        splits: { uid_alice: 2500, uid_bob: 2500 },
        expenseDate: '2026-12-02',
        syncStatus: 'PENDING',
        createdAt: '2026-12-02T09:00:00Z',
        updatedAt: '2026-12-02T09:00:00Z',
      },
    ]);

    const reduxStore = createAppStore();
    const syncSvc = createSyncService({ firestoreClient, dbClient: db });

    const unsub1 = syncSvc.startGroupDeltaSync({
      uid: 'uid_alice',
      dbClient: db,
      dispatch: reduxStore.dispatch,
      firestoreClient,
    });

    assert.strictEqual(reduxStore.getState().groups.items.length, 1);
    assert.strictEqual(reduxStore.getState().groups.membersByGroupId.grp_1.length, 3);
    assert.strictEqual(reduxStore.getState().ledger.settlementsByGroupId.grp_1.length, 1);

    // Both cloud synced AND local PENDING expenses must be present!
    const reduxExpenses1 = reduxStore.getState().ledger.expensesByGroupId.grp_1;
    assert.strictEqual(reduxExpenses1.length, 2);
    assert.strictEqual(
      reduxExpenses1.find((e) => e.id === 'exp_local_pending').syncStatus,
      'PENDING'
    );
    assert.strictEqual(
      reduxExpenses1.find((e) => e.id === 'exp_cloud_1').syncStatus,
      'SYNCED'
    );

    const meta1 = cache.getSyncMeta('grp_1');
    assert.strictEqual(meta1.lastExpensesSyncAt, '2026-12-01T10:30:00Z');
    assert.strictEqual(meta1.lastSettlementsSyncAt, '2026-12-01T11:15:00Z');

    // Unsubscribe and verify listener cleanup
    assert.ok(stats().activeListenerCount >= 4);
    unsub1();
    assert.strictEqual(stats().activeListenerCount, 0);

    // Re-start sync: must issue incremental where('updatedAt', '>=', Timestamp.fromDate(...)) queries
    const logLenBefore = stats().queriedConstraintsLog.length;
    store.expenses.set('grp_1/exp_cloud_1', {
      ...store.expenses.get('grp_1/exp_cloud_1'),
      deletedAt: '2026-12-02T12:00:00Z',
      updatedAt: '2026-12-02T12:00:00Z',
      version: 2,
    });

    const unsub2 = syncSvc.startGroupDeltaSync({
      uid: 'uid_alice',
      dbClient: db,
      dispatch: reduxStore.dispatch,
      firestoreClient,
    });

    const newQueries = stats().queriedConstraintsLog.slice(logLenBefore);
    const expQuery = newQueries.find((q) => q.path === 'groups/grp_1/expenses');
    assert.ok(expQuery);
    const expWhere = expQuery.constraints.find(
      (c) => c.type === 'where' && c.field === 'updatedAt' && c.op === '>='
    );
    assert.ok(
      expWhere,
      'Second sync session must query expenses incrementally with updatedAt >= Timestamp cursor'
    );
    assert.strictEqual(
      typeof expWhere.value.toMillis,
      'function',
      'Delta sync cursor must use Timestamp.fromDate(...)'
    );

    // Soft-deleted cloud expense removed from active Redux list while local PENDING stays intact!
    const reduxExpenses2 = reduxStore.getState().ledger.expensesByGroupId.grp_1;
    assert.deepStrictEqual(
      reduxExpenses2.map((e) => e.id),
      ['exp_local_pending']
    );
    assert.strictEqual(cache.getSyncMeta('grp_1').lastExpensesSyncAt, '2026-12-02T12:00:00Z');

    // Removing uid_alice from group unsubscribes group sub-listeners cleanly
    store.groups.get('grp_1').memberUserIds = ['uid_bob'];
    triggerSnapshotNotify();
    assert.strictEqual(reduxStore.getState().groups.items.length, 0);
    assert.strictEqual(stats().activeListenerCount, 1);

    unsub2();
    assert.strictEqual(stats().activeListenerCount, 0);
  });

  await runTest('exportService writes CSV reports and structured JSON backup and invokes sharing', async () => {
    const writtenFiles = [];
    const sharedCalls = [];

    const mockFileSystem = {
      cacheDirectory: 'file:///mock-cache/',
      documentDirectory: 'file:///mock-docs/',
      EncodingType: { UTF8: 'utf8' },
      async writeAsStringAsync(uri, content, options) {
        writtenFiles.push({ uri, content, options });
      },
    };
    const mockSharing = {
      async isAvailableAsync() {
        return true;
      },
      async shareAsync(uri, options) {
        sharedCalls.push({ uri, options });
      },
    };

    const exportSvc = createExportService({
      fileSystem: mockFileSystem,
      sharing: mockSharing,
      now: () => Date.UTC(2026, 11, 2, 10, 30, 0),
    });

    const group = { id: 'grp_1', name: 'Goa Trip!', currency: 'INR' };
    const members = [
      { id: 'm1', displayName: 'Alice', type: 'REGISTERED', status: 'ACTIVE' },
      { id: 'm2', displayName: 'Bob', type: 'REGISTERED', status: 'ACTIVE' },
    ];
    const membersById = { m1: members[0], m2: members[1] };
    const expenses = [
      {
        id: 'e1',
        description: '=SUM(A1)',
        category: 'Food',
        amountPaise: 125050,
        paidByMemberId: 'm1',
        splitType: 'EQUAL',
        splits: { m1: 62525, m2: 62525 },
        expenseDate: '2026-12-02',
        notes: 'Line1\nLine2',
        deletedAt: null,
      },
    ];
    const settlements = [
      {
        id: 's1',
        fromMemberId: 'm2',
        toMemberId: 'm1',
        amountPaise: 50000,
        settlementDate: '2026-12-02',
        notes: 'Cash',
        deletedAt: null,
      },
    ];
    const summaryByMember = [
      {
        memberId: 'm1',
        displayName: 'Alice',
        type: 'REGISTERED',
        status: 'ACTIVE',
        paidPaise: 125050,
        sharePaise: 62525,
        sentPaise: 0,
        receivedPaise: 50000,
        netBalancePaise: 12525,
      },
      {
        memberId: 'm2',
        displayName: 'Bob',
        type: 'REGISTERED',
        status: 'ACTIVE',
        paidPaise: 0,
        sharePaise: 62525,
        sentPaise: 50000,
        receivedPaise: 0,
        netBalancePaise: -12525,
      },
    ];

    const csvOut = await exportSvc.exportGroupCsv({
      group,
      membersById,
      expenses,
      settlements,
      summaryByMember,
      reportType: 'expenses',
    });

    assert.strictEqual(writtenFiles.length, 1);
    assert.match(writtenFiles[0].uri, /^file:\/\/\/mock-cache\/.*\.csv$/);
    assert.strictEqual(writtenFiles[0].options.encoding, 'utf8');
    assert.ok(writtenFiles[0].content.includes("'=SUM(A1)"));
    assert.ok(writtenFiles[0].content.includes('1250.50'));
    assert.strictEqual(sharedCalls.length, 1);
    assert.strictEqual(sharedCalls[0].options.mimeType, 'text/csv');
    assert.strictEqual(csvOut.shared, true);

    // Test balances CSV without sharing
    await exportSvc.exportGroupCsv({
      group,
      membersById,
      expenses,
      settlements,
      summaryByMember,
      reportType: 'balances',
      share: false,
    });
    assert.strictEqual(writtenFiles.length, 2);
    assert.strictEqual(sharedCalls.length, 1);
    assert.ok(writtenFiles[1].content.includes('125.25'));

    // Reject unknown reportType
    await assert.rejects(
      () =>
        exportSvc.exportGroupCsv({
          group,
          membersById,
          expenses,
          settlements,
          summaryByMember,
          reportType: 'invalid_report',
        }),
      Error
    );

    // JSON backup
    const jsonOut = await exportSvc.exportGroupJsonBackup({
      group,
      members,
      expenses,
      settlements,
      summaryByMember,
    });
    assert.strictEqual(writtenFiles.length, 3);
    assert.match(writtenFiles[2].uri, /^file:\/\/\/mock-cache\/.*\.json$/);
    assert.strictEqual(sharedCalls.length, 2);
    assert.strictEqual(sharedCalls[1].options.mimeType, 'application/json');

    const parsed = JSON.parse(writtenFiles[2].content);
    assert.strictEqual(parsed.group.id, 'grp_1');
    assert.strictEqual(parsed.expenses[0].amountPaise, 125050);
    assert.strictEqual(parsed.summary.totalExpensesPaise, 125050);
    assert.strictEqual(parsed.summary.totalExpensesInr, '1250.50');
    assert.strictEqual(parsed.summary.members[0].netBalancePaise, 12525);
    assert.strictEqual(parsed.summary.members[0].netBalanceInr, '125.25');
    assert.strictEqual(jsonOut.backup.summary.totalExpensesPaise, 125050);

    // Verify shares, settlements, and auto-computed balances CSV reports via default exportGroupCsv
    await exportGroupCsv({
      group,
      membersById,
      expenses,
      settlements,
      reportType: 'shares',
      share: false,
      fileSystem: mockFileSystem,
      sharing: mockSharing,
    });
    await exportGroupCsv({
      group,
      membersById,
      expenses,
      settlements,
      reportType: 'settlements',
      share: false,
      fileSystem: mockFileSystem,
      sharing: mockSharing,
    });
    await exportGroupCsv({
      group,
      members,
      membersById,
      expenses,
      settlements,
      reportType: 'balances',
      share: false,
      fileSystem: mockFileSystem,
      sharing: mockSharing,
    });
    assert.strictEqual(writtenFiles.length, 6);
    assert.ok(writtenFiles[3].content.includes('share_inr'));
    assert.ok(writtenFiles[4].content.includes('settlement_id'));
    assert.ok(writtenFiles[5].content.includes('balance_status'));

    // Reject cleanly when Sharing.isAvailableAsync() returns false
    const unavailableSharing = {
      async isAvailableAsync() {
        return false;
      },
      async shareAsync() {
        throw new Error('should not be called');
      },
    };
    await assert.rejects(
      () =>
        exportGroupJsonBackup({
          group,
          members,
          expenses,
          settlements,
          fileSystem: mockFileSystem,
          sharing: unavailableSharing,
        }),
      /not available/i
    );
  });

  await runTest('default service exports, removed-member sync failure, inferred admin, and onError listener handling work cleanly', async () => {
    const db = createInMemorySqliteDb();
    initDatabase(db);
    const cache = cacheRepository(db);
    const queue = queueRepository(db);
    const { store, firestoreClient } = createMockFirestore();
    seedActiveGroup(store, 'grp_1');

    // Online create via default export with dbClient: null (must skip expo-sqlite cleanly without warning)
    const onlineNoDb = await createExpense({
      groupId: 'grp_1',
      currentUid: 'uid_alice',
      isOnline: true,
      dbClient: null,
      firestoreClient,
      payload: {
        id: '99999999-9999-4999-8999-999999999999',
        description: 'No SQLite Test',
        amountPaise: 2000,
        paidByMemberId: 'uid_alice',
        splitType: 'EQUAL',
        participantMemberIds: ['uid_alice', 'uid_bob'],
        expenseDate: '2026-12-02',
      },
    });
    assert.strictEqual(onlineNoDb.syncStatus, 'SYNCED');

    // Update via default export omitting isAdmin (infers admin from group.adminUserIds)
    const adminInferredUpdate = await updateExpense({
      groupId: 'grp_1',
      expenseId: '99999999-9999-4999-8999-999999999999',
      updates: { description: 'Inferred Admin Update' },
      expectedVersion: 1,
      currentUid: 'uid_alice',
      dbClient: null,
      firestoreClient,
    });
    assert.strictEqual(adminInferredUpdate.version, 2);

    // Introducing a removed member into a previously unlocked expense throws LockedRecordError
    store.groups.get('grp_1').removedMemberIds = ['guest_charlie'];
    await assert.rejects(
      () =>
        updateExpense({
          groupId: 'grp_1',
          expenseId: '99999999-9999-4999-8999-999999999999',
          updates: {
            participantMemberIds: ['uid_alice', 'guest_charlie'],
            splits: { uid_alice: 1000, guest_charlie: 1000 },
          },
          expectedVersion: 2,
          currentUid: 'uid_alice',
          dbClient: null,
          firestoreClient,
        }),
      LockedRecordError
    );

    // Soft-delete via default export with dbClient: null
    const softDeleted = await softDeleteExpense({
      groupId: 'grp_1',
      expenseId: '99999999-9999-4999-8999-999999999999',
      expectedVersion: 2,
      currentUid: 'uid_alice',
      dbClient: null,
      firestoreClient,
    });
    assert.strictEqual(softDeleted.version, 3);

    // Default settlement exports with dbClient: null
    const st = await recordSettlement({
      groupId: 'grp_1',
      currentUid: 'uid_bob',
      dbClient: null,
      firestoreClient,
      fromMemberId: 'uid_bob',
      toMemberId: 'uid_alice',
      amountPaise: 1000,
      settlementDate: '2026-12-02',
    });
    const stDel = await softDeleteSettlement({
      groupId: 'grp_1',
      settlementId: st.id,
      expectedVersion: 1,
      currentUid: 'uid_bob',
      dbClient: null,
      firestoreClient,
    });
    assert.strictEqual(stDel.version, 2);

    // Offline expense referencing a member removed on cloud before flush marks FAILED cleanly
    store.groups.get('grp_1').removedMemberIds = [];
    await createExpense({
      groupId: 'grp_1',
      currentUid: 'uid_alice',
      isOnline: false,
      dbClient: db,
      payload: {
        id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        description: 'Offline With Guest',
        amountPaise: 3000,
        paidByMemberId: 'uid_alice',
        splitType: 'EQUAL',
        participantMemberIds: ['uid_alice', 'guest_charlie'],
        expenseDate: '2026-12-02',
      },
    });
    store.groups.get('grp_1').removedMemberIds = ['guest_charlie'];
    const flushRemoved = await flushOfflineQueue({ dbClient: db, firestoreClient });
    assert.strictEqual(flushRemoved.failedCount, 1);
    assert.strictEqual(
      cache.getAllActiveExpenses('grp_1').find((e) => e.id === 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')
        .syncStatus,
      'FAILED'
    );
    assert.match(
      queue.getPendingQueueItems({ includeFailed: true })[0].lastError,
      /removed member/i
    );

    // startGroupDeltaSync forwards snapshot errors to onError and Redux sync slice
    const reduxStore = createAppStore();
    const seenErrors = [];
    const failingFirestore = {
      ...firestoreClient,
      onSnapshot(_target, _onNext, onErr) {
        onErr(new Error('Simulated snapshot failure'));
        return () => {};
      },
    };
    const unsubErr = startGroupDeltaSync({
      uid: 'uid_alice',
      dbClient: db,
      dispatch: reduxStore.dispatch,
      firestoreClient: failingFirestore,
      onError: (e) => seenErrors.push(e.message),
    });
    assert.deepStrictEqual(seenErrors, ['Simulated snapshot failure']);
    assert.strictEqual(reduxStore.getState().sync.status, 'ERROR');
    assert.strictEqual(reduxStore.getState().sync.lastError, 'Simulated snapshot failure');
    unsubErr();
  });

  await runTest('startGroupDeltaSync uses Timestamp.fromDate(>=) cursor and captures concurrent updates sharing the exact lastSyncAt millisecond', async () => {
    const db = createInMemorySqliteDb();
    initDatabase(db);
    const cache = cacheRepository(db);
    const { store, firestoreClient, stats } = createMockFirestore();
    seedActiveGroup(store, 'grp_ts');

    const baseSeconds = Math.floor(Date.UTC(2026, 11, 2, 14, 0, 0) / 1000);
    const makeTs = (seconds, nanoseconds) => ({
      seconds,
      nanoseconds,
      toMillis: () => seconds * 1000 + Math.floor(nanoseconds / 1e6),
      toDate: () => new Date(seconds * 1000 + Math.floor(nanoseconds / 1e6)),
    });

    // Initial cloud expense & settlement using Timestamp objects with sub-ms nanoseconds
    store.expenses.set('grp_ts/exp_ts_1', {
      id: 'exp_ts_1',
      groupId: 'grp_ts',
      description: 'Lunch Timestamp 1',
      amountPaise: 10000,
      paidByMemberId: 'uid_alice',
      splitType: 'EQUAL',
      participantMemberIds: ['uid_alice', 'uid_bob'],
      splits: { uid_alice: 5000, uid_bob: 5000 },
      expenseDate: '2026-12-02',
      createdByUid: 'uid_alice',
      updatedByUid: 'uid_alice',
      version: 1,
      createdAt: makeTs(baseSeconds, 500900000),
      updatedAt: makeTs(baseSeconds, 500900000),
      deletedAt: null,
    });
    store.settlements.set('grp_ts/set_ts_1', {
      id: 'set_ts_1',
      groupId: 'grp_ts',
      fromMemberId: 'uid_bob',
      toMemberId: 'uid_alice',
      amountPaise: 4000,
      settlementDate: '2026-12-02',
      createdByUid: 'uid_bob',
      updatedByUid: 'uid_bob',
      version: 1,
      createdAt: makeTs(baseSeconds, 750400000),
      updatedAt: makeTs(baseSeconds, 750400000),
      deletedAt: null,
    });

    const reduxStore = createAppStore();
    const unsub1 = startGroupDeltaSync({
      uid: 'uid_alice',
      dbClient: db,
      dispatch: reduxStore.dispatch,
      firestoreClient,
    });
    unsub1();

    const meta = cache.getSyncMeta('grp_ts');
    assert.strictEqual(meta.lastExpensesSyncAt, new Date(baseSeconds * 1000 + 500).toISOString());
    assert.strictEqual(meta.lastSettlementsSyncAt, new Date(baseSeconds * 1000 + 750).toISOString());

    // Add a concurrent expense & settlement sharing the EXACT same millisecond as lastSyncAt
    // (even with lower sub-ms nanoseconds for exp_ts_2, plus exact same ms for set_ts_2)
    store.expenses.set('grp_ts/exp_ts_2', {
      id: 'exp_ts_2',
      groupId: 'grp_ts',
      description: 'Same-Millisecond Concurrent Expense',
      amountPaise: 6000,
      paidByMemberId: 'uid_bob',
      splitType: 'EQUAL',
      participantMemberIds: ['uid_alice', 'uid_bob'],
      splits: { uid_alice: 3000, uid_bob: 3000 },
      expenseDate: '2026-12-02',
      createdByUid: 'uid_bob',
      updatedByUid: 'uid_bob',
      version: 1,
      createdAt: makeTs(baseSeconds, 500100000),
      updatedAt: makeTs(baseSeconds, 500100000),
      deletedAt: null,
    });
    store.settlements.set('grp_ts/set_ts_2', {
      id: 'set_ts_2',
      groupId: 'grp_ts',
      fromMemberId: 'uid_bob',
      toMemberId: 'uid_alice',
      amountPaise: 2000,
      settlementDate: '2026-12-02',
      createdByUid: 'uid_bob',
      updatedByUid: 'uid_bob',
      version: 1,
      createdAt: makeTs(baseSeconds, 750000000),
      updatedAt: makeTs(baseSeconds, 750000000),
      deletedAt: null,
    });

    const logStart = stats().queriedConstraintsLog.length;
    const unsub2 = startGroupDeltaSync({
      uid: 'uid_alice',
      dbClient: db,
      dispatch: reduxStore.dispatch,
      firestoreClient,
    });

    const queries = stats().queriedConstraintsLog.slice(logStart);
    const expQ = queries.find((q) => q.path === 'groups/grp_ts/expenses');
    const setQ = queries.find((q) => q.path === 'groups/grp_ts/settlements');
    const expConstraint = expQ.constraints.find((c) => c.type === 'where' && c.field === 'updatedAt');
    const setConstraint = setQ.constraints.find((c) => c.type === 'where' && c.field === 'updatedAt');

    assert.strictEqual(expConstraint.op, '>=');
    assert.strictEqual(setConstraint.op, '>=');
    assert.strictEqual(expConstraint.value.toMillis(), baseSeconds * 1000 + 500);
    assert.strictEqual(setConstraint.value.toMillis(), baseSeconds * 1000 + 750);

    // Both same-millisecond concurrent records must be captured in SQLite and Redux!
    const syncedExpenseIds = cache.getAllActiveExpenses('grp_ts').map((e) => e.id).sort();
    const syncedSettlementIds = cache.getAllActiveSettlements('grp_ts').map((s) => s.id).sort();
    assert.deepStrictEqual(syncedExpenseIds, ['exp_ts_1', 'exp_ts_2']);
    assert.deepStrictEqual(syncedSettlementIds, ['set_ts_1', 'set_ts_2']);
    assert.strictEqual(reduxStore.getState().ledger.expensesByGroupId.grp_ts.length, 2);
    assert.strictEqual(reduxStore.getState().ledger.settlementsByGroupId.grp_ts.length, 2);
    unsub2();
  });

  await runTest('startGroupDeltaSync prunes stale groups from SQLite and Redux on removal/leave/deletion without resurrecting on reboot', async () => {
    const db = createInMemorySqliteDb();
    initDatabase(db);
    const cache = cacheRepository(db);
    const { store, firestoreClient, triggerSnapshotNotify } = createMockFirestore();

    seedActiveGroup(store, 'grp_keep');
    seedActiveGroup(store, 'grp_leave', { name: 'Leaving Soon' });
    store.expenses.set('grp_leave/exp_l1', {
      id: 'exp_l1',
      groupId: 'grp_leave',
      description: 'Old Expense',
      amountPaise: 4000,
      paidByMemberId: 'uid_alice',
      splitType: 'EQUAL',
      participantMemberIds: ['uid_alice', 'uid_bob'],
      splits: { uid_alice: 2000, uid_bob: 2000 },
      expenseDate: '2026-12-02',
      createdByUid: 'uid_alice',
      updatedByUid: 'uid_alice',
      version: 1,
      createdAt: '2026-12-02T10:00:00Z',
      updatedAt: '2026-12-02T10:00:00Z',
      deletedAt: null,
    });
    store.settlements.set('grp_leave/set_l1', {
      id: 'set_l1',
      groupId: 'grp_leave',
      fromMemberId: 'uid_bob',
      toMemberId: 'uid_alice',
      amountPaise: 2000,
      settlementDate: '2026-12-02',
      createdByUid: 'uid_bob',
      updatedByUid: 'uid_bob',
      version: 1,
      createdAt: '2026-12-02T10:05:00Z',
      updatedAt: '2026-12-02T10:05:00Z',
      deletedAt: null,
    });

    const reduxStore = createAppStore();
    const unsub1 = startGroupDeltaSync({
      uid: 'uid_bob',
      dbClient: db,
      dispatch: reduxStore.dispatch,
      firestoreClient,
    });

    assert.deepStrictEqual(
      cache.getGroups().map((g) => g.id).sort(),
      ['grp_keep', 'grp_leave']
    );
    assert.strictEqual(reduxStore.getState().ledger.expensesByGroupId.grp_leave.length, 1);
    assert.strictEqual(reduxStore.getState().ledger.settlementsByGroupId.grp_leave.length, 1);

    // Simulate Bob leaving / being removed from grp_leave on Firestore
    store.groups.get('grp_leave').memberUserIds = ['uid_alice'];
    triggerSnapshotNotify();

    assert.deepStrictEqual(
      cache.getGroups().map((g) => g.id),
      ['grp_keep']
    );
    assert.strictEqual(cache.getGroupMembers('grp_leave').length, 0);
    assert.strictEqual(cache.getAllActiveExpenses('grp_leave').length, 0);
    assert.strictEqual(cache.getAllActiveSettlements('grp_leave').length, 0);
    assert.strictEqual(cache.getSyncMeta('grp_leave'), null);

    // Redux state (including ledgerSlice via removeGroup extraReducer) is pruned too
    assert.deepStrictEqual(
      reduxStore.getState().groups.items.map((g) => g.id),
      ['grp_keep']
    );
    assert.strictEqual(reduxStore.getState().groups.membersByGroupId.grp_leave, undefined);
    assert.strictEqual(reduxStore.getState().ledger.expensesByGroupId.grp_leave, undefined);
    assert.strictEqual(reduxStore.getState().ledger.settlementsByGroupId.grp_leave, undefined);
    unsub1();

    // Reboot simulation: fresh Redux store hydrating from SQLite must NOT resurrect grp_leave
    const rebootStore = createAppStore();
    const unsub2 = startGroupDeltaSync({
      uid: 'uid_bob',
      dbClient: db,
      dispatch: rebootStore.dispatch,
      firestoreClient,
    });
    assert.deepStrictEqual(
      rebootStore.getState().groups.items.map((g) => g.id),
      ['grp_keep']
    );
    assert.strictEqual(rebootStore.getState().ledger.expensesByGroupId.grp_leave, undefined);
    unsub2();
  });

  await runTest('exportService defers Blob URL revocation on success and revokes synchronously if DOM/click throws', async () => {
    let clicked = 0;
    let removed = 0;
    let revokedUrl = null;
    let appendedNode = null;
    const scheduledRevokes = [];
    const fakeAnchor = {
      style: {},
      click: () => { clicked += 1; },
      remove: () => { removed += 1; },
    };
    const fakeDom = {
      documentObj: {
        body: {
          appendChild: (node) => { appendedNode = node; },
          removeChild: () => { removed += 1; },
        },
        createElement: () => fakeAnchor,
      },
      BlobCtor: function FakeBlob(parts, opts) { this.parts = parts; this.opts = opts; },
      urlApi: {
        createObjectURL: () => 'blob:letsplit-test-1',
        revokeObjectURL: (u) => { revokedUrl = u; },
      },
      scheduleRevoke: (fn, delayMs) => {
        scheduledRevokes.push({ fn, delayMs });
      },
    };

    const webExport = createExportService({ webDom: fakeDom });
    const csvRes = await webExport.exportGroupCsv({
      group: { id: 'g1', name: 'Goa Trip', currency: 'INR' },
      members: [{ id: 'm1', displayName: 'Alice' }],
      expenses: [{ id: 'e1', description: 'Dinner', amountPaise: 10000, paidByMemberId: 'm1', expenseDate: '2026-12-03', splits: { m1: 10000 } }],
      reportType: 'expenses',
    });
    assert.strictEqual(clicked, 1);
    assert.strictEqual(removed >= 1, true);
    assert.strictEqual(revokedUrl, null, 'Must not synchronously revoke Blob URL before browser download starts');
    assert.strictEqual(scheduledRevokes.length, 1);
    assert.ok(scheduledRevokes[0].delayMs >= 500);
    scheduledRevokes[0].fn();
    assert.strictEqual(revokedUrl, 'blob:letsplit-test-1');
    assert.ok(appendedNode && appendedNode.download && appendedNode.download.endsWith('.csv'));
    assert.strictEqual(csvRes.downloaded, true);

    // Revoke runs synchronously without deferring if appendChild throws before click
    revokedUrl = null;
    scheduledRevokes.length = 0;
    const origAppend = fakeDom.documentObj.body.appendChild;
    fakeDom.documentObj.body.appendChild = () => { throw new Error('dom attach failed'); };
    await assert.rejects(
      () => createExportService({ webDom: fakeDom }).exportGroupJsonBackup({ group: { id: 'g1', name: 'Goa' } }),
      /dom attach failed/
    );
    assert.strictEqual(revokedUrl, 'blob:letsplit-test-1');
    assert.strictEqual(scheduledRevokes.length, 0);
    fakeDom.documentObj.body.appendChild = origAppend;

    // Revoke runs synchronously without deferring if click throws
    revokedUrl = null;
    fakeAnchor.click = () => { throw new Error('blocked'); };
    await assert.rejects(
      () => createExportService({ webDom: fakeDom }).exportGroupJsonBackup({ group: { id: 'g1', name: 'Goa' } }),
      /blocked/
    );
    assert.strictEqual(revokedUrl, 'blob:letsplit-test-1');
    assert.strictEqual(scheduledRevokes.length, 0);
  });

  await runTest('startGroupDeltaSync defers subcollection listeners during hasPendingWrites, protects local new groups from stale/fromCache overwrites, recovers from listener errors, and detaches cleanly', async () => {
    const db = createInMemorySqliteDb();
    initDatabase(db);
    const cache = cacheRepository(db);
    const { upsertGroup, setGroupMembers } = require('../src/redux/slices/groupsSlice');
    const { Timestamp } = require('./test_sync_and_conflicts.js').__unused || {
      Timestamp: {
        fromDate(date) {
          return {
            seconds: Math.floor(date.getTime() / 1000),
            nanoseconds: (date.getTime() % 1000) * 1e6,
            toMillis: () => date.getTime(),
            toDate: () => new Date(date.getTime()),
          };
        },
      },
    };

    const listenersByPath = new Map();
    const unsubscribedPaths = [];

    function makeDocSnap(id, path, data, metadata = { hasPendingWrites: false, fromCache: false }) {
      return {
        id,
        ref: { path, segments: path.split('/') },
        metadata,
        exists: () => true,
        data: () => ({ ...data }),
      };
    }

    const harnessFirestore = {
      db: { __mock: true },
      Timestamp,
      collection(_db, ...segments) {
        return { path: segments.join('/'), segments };
      },
      where(field, op, value) {
        return { type: 'where', field, op, value };
      },
      query(colRef, ...constraints) {
        return { colRef, constraints };
      },
      onSnapshot(target, onNext, onError) {
        const colRef = target.colRef || target;
        const entry = { path: colRef.path, onNext, onError, active: true };
        if (!listenersByPath.has(colRef.path)) listenersByPath.set(colRef.path, []);
        listenersByPath.get(colRef.path).push(entry);
        // Emit empty initial snapshot immediately for subcollections so initial attach behaves like Firestore cache/stream
        if (colRef.path !== 'groups') {
          onNext({ docs: [], metadata: { hasPendingWrites: false, fromCache: false } });
        }
        return () => {
          entry.active = false;
          unsubscribedPaths.push(colRef.path);
        };
      },
    };

    const reduxStore = createAppStore();
    const unsub = startGroupDeltaSync({
      uid: 'uid_alice',
      dbClient: db,
      dispatch: reduxStore.dispatch,
      firestoreClient: harnessFirestore,
    });

    const groupsListener = listenersByPath.get('groups')[0];

    // 1. Emit latency-compensated pending write for newly created group grp_pending
    const pendingGroupData = {
      id: 'grp_pending',
      name: 'Test Group Pending',
      currency: 'INR',
      status: 'ACTIVE',
      memberUserIds: ['uid_alice'],
      adminUserIds: ['uid_alice'],
      removedMemberIds: [],
      createdAt: '2026-12-05T11:23:00Z',
      updatedAt: '2026-12-05T11:23:00Z',
    };
    groupsListener.onNext({
      docs: [
        makeDocSnap('grp_pending', 'groups/grp_pending', pendingGroupData, {
          hasPendingWrites: true,
          fromCache: true,
        }),
      ],
      metadata: { hasPendingWrites: true, fromCache: true },
    });

    assert.strictEqual(
      reduxStore.getState().groups.items.some((g) => g.id === 'grp_pending'),
      true,
      'Group with pending write should still be visible in Redux'
    );
    assert.strictEqual(
      listenersByPath.has('groups/grp_pending/members'),
      false,
      'Must NOT attach subcollection listeners while group doc hasPendingWrites is true'
    );
    assert.strictEqual(
      listenersByPath.has('groups/grp_pending/expenses'),
      false,
      'Must NOT attach expenses listener while group doc hasPendingWrites is true'
    );

    // 2. Server confirms grp_pending (hasPendingWrites: false) -> subcollection listeners attach!
    groupsListener.onNext({
      docs: [
        makeDocSnap('grp_pending', 'groups/grp_pending', pendingGroupData, {
          hasPendingWrites: false,
          fromCache: false,
        }),
      ],
      metadata: { hasPendingWrites: false, fromCache: false },
    });
    assert.strictEqual(listenersByPath.has('groups/grp_pending/members'), true);
    assert.strictEqual(listenersByPath.has('groups/grp_pending/expenses'), true);
    assert.strictEqual(listenersByPath.has('groups/grp_pending/settlements'), true);

    // 3. Simulate CreateGroupScreen writing grp_local_new to Redux & SQLite before query sees it
    const localNewGroup = {
      id: 'grp_local_new',
      name: 'Brand New Group',
      currency: 'INR',
      status: 'ACTIVE',
      memberUserIds: ['uid_alice'],
      adminUserIds: ['uid_alice'],
      removedMemberIds: [],
      createdAt: '2026-12-05T11:29:00Z',
      updatedAt: '2026-12-05T11:29:00Z',
    };
    cache.upsertGroups([localNewGroup]);
    reduxStore.dispatch(upsertGroup(localNewGroup));
    reduxStore.dispatch(
      setGroupMembers({
        groupId: 'grp_local_new',
        members: [{ id: 'uid_alice', groupId: 'grp_local_new', userId: 'uid_alice', role: 'ADMIN', status: 'ACTIVE' }],
      })
    );

    // Empty fromCache snapshot must NOT wipe grp_pending or grp_local_new!
    groupsListener.onNext({
      docs: [],
      metadata: { hasPendingWrites: false, fromCache: true },
    });
    assert.deepStrictEqual(
      reduxStore.getState().groups.items.map((g) => g.id).sort(),
      ['grp_local_new', 'grp_pending']
    );

    // Server snapshot containing only grp_pending (before query reflects grp_local_new) must NOT wipe grp_local_new!
    groupsListener.onNext({
      docs: [
        makeDocSnap('grp_pending', 'groups/grp_pending', pendingGroupData, {
          hasPendingWrites: false,
          fromCache: false,
        }),
      ],
      metadata: { hasPendingWrites: false, fromCache: false },
    });
    assert.strictEqual(
      reduxStore.getState().groups.items.some((g) => g.id === 'grp_local_new'),
      true,
      'Unconfirmed newly created local group must not be wiped by stale groupsQuery snapshot'
    );

    // 4. Listener error triggers ERROR, and clean snapshot recovery clears back to IDLE + null lastError
    const expListener = listenersByPath.get('groups/grp_pending/expenses')[0];
    expListener.onError(new Error('Missing or insufficient permissions.'));
    assert.strictEqual(reduxStore.getState().sync.status, 'ERROR');
    assert.strictEqual(reduxStore.getState().sync.lastError, 'Missing or insufficient permissions.');

    expListener.onNext({ docs: [], metadata: { hasPendingWrites: false, fromCache: false } });
    assert.strictEqual(reduxStore.getState().sync.status, 'IDLE');
    assert.strictEqual(reduxStore.getState().sync.lastError, null);

    // 5. detachGroupSyncListeners immediately unsubscribes grp_pending subcollection listeners before deleteDoc,
    // and its returned restore callback re-attaches them if delete/leave fails!
    assert.strictEqual(typeof detachGroupSyncListeners, 'function');
    const restoreDetached = detachGroupSyncListeners('grp_pending');
    const pendingSubs = [
      ...listenersByPath.get('groups/grp_pending/members'),
      ...listenersByPath.get('groups/grp_pending/expenses'),
      ...listenersByPath.get('groups/grp_pending/settlements'),
    ];
    assert.strictEqual(pendingSubs.every((entry) => entry.active === false), true);
    assert.strictEqual(typeof restoreDetached, 'function');
    restoreDetached();
    assert.strictEqual(listenersByPath.get('groups/grp_pending/members').slice(-1)[0].active, true);
    assert.strictEqual(listenersByPath.get('groups/grp_pending/expenses').slice(-1)[0].active, true);
    assert.strictEqual(listenersByPath.get('groups/grp_pending/settlements').slice(-1)[0].active, true);

    unsub();

    // Verify supportsListenOptions passes { includeMetadataChanges: true } on groupsQuery
    let observedListenOptions = null;
    const optionsMockFs = {
      db: { __mock: true },
      supportsListenOptions: true,
      collection: harnessFirestore.collection,
      where: harnessFirestore.where,
      query: harnessFirestore.query,
      onSnapshot(target, maybeOptions, onNext, _onError) {
        const colRef = target.colRef || target;
        if (colRef.path === 'groups') {
          observedListenOptions = maybeOptions;
          onNext({ docs: [], metadata: { hasPendingWrites: false, fromCache: false } });
        }
        return () => {};
      },
    };
    const unsubOpts = startGroupDeltaSync({
      uid: 'uid_alice',
      dbClient: db,
      dispatch: reduxStore.dispatch,
      firestoreClient: optionsMockFs,
    });
    assert.deepStrictEqual(observedListenOptions, { includeMetadataChanges: true });
    unsubOpts();
  });

  console.log('\nAll sync, conflict, settlement, and export tests passed!');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
