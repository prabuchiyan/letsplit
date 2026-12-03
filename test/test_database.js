const assert = require('assert');

/**
 * In-memory SQL-executing test double matching expo-sqlite 14.0.6 sync API:
 * execSync, runSync, getAllSync, withTransactionSync (with rollback on error).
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
        if (trimmed.length > 0) {
          statements.push(trimmed);
        }
        current = '';
      } else {
        current += ch;
      }
    }
    const tail = current.trim();
    if (tail.length > 0) {
      statements.push(tail);
    }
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
    if (current.trim().length > 0) {
      parts.push(current.trim());
    }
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
    if (!match) {
      throw new Error(`Unsupported CREATE TABLE syntax: ${stmt}`);
    }
    const ifNotExists = Boolean(match[1]);
    const tableName = match[2];
    if (tables.has(tableName)) {
      if (ifNotExists) return;
      throw new Error(`Table already exists: ${tableName}`);
    }

    const body = match[3];
    const defs = splitTopLevelComma(body);
    const columns = [];
    let primaryKey = null;
    const uniqueColumns = [];
    const notNullColumns = new Set();
    const defaults = {};

    for (const def of defs) {
      if (/^(PRIMARY\s+KEY|UNIQUE|CONSTRAINT|FOREIGN\s+KEY|CHECK)\b/i.test(def)) {
        const pkMatch = def.match(/^PRIMARY\s+KEY\s*\(([^)]+)\)/i);
        if (pkMatch) {
          primaryKey = pkMatch[1].trim();
        }
        continue;
      }
      const colMatch = def.match(/^([a-zA-Z_][a-zA-Z0-9_]*)\s+([\s\S]+)$/);
      if (!colMatch) {
        throw new Error(`Invalid column definition in ${tableName}: ${def}`);
      }
      const colName = colMatch[1];
      const colRest = colMatch[2];
      columns.push(colName);

      if (/\bPRIMARY\s+KEY\b/i.test(colRest)) {
        primaryKey = colName;
      }
      if (/\bUNIQUE\b/i.test(colRest)) {
        uniqueColumns.push(colName);
      }
      if (/\bNOT\s+NULL\b/i.test(colRest)) {
        notNullColumns.add(colName);
      }
      const defaultMatch = colRest.match(/\bDEFAULT\s+('(?:''|[^'])*'|-?\d+|NULL)/i);
      if (defaultMatch) {
        defaults[colName] = parseLiteral(defaultMatch[1]);
      }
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
    if (!match) {
      throw new Error(`Unsupported CREATE INDEX syntax: ${stmt}`);
    }
    const ifNotExists = Boolean(match[2]);
    const indexName = match[3];
    const tableName = match[4];
    const indexCols = match[5].split(',').map((c) => c.trim());

    if (!tables.has(tableName)) {
      throw new Error(`Cannot create index ${indexName} on missing table ${tableName}`);
    }
    if (indexes.has(indexName) && !ifNotExists) {
      throw new Error(`Index already exists: ${indexName}`);
    }
    indexes.set(indexName, {
      name: indexName,
      tableName,
      columns: indexCols,
      unique: Boolean(match[1]),
    });
  }

  function getTable(tableName) {
    const table = tables.get(tableName);
    if (!table) {
      throw new Error(`no such table: ${tableName}`);
    }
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
        const val = params[cursor];
        cursor += 1;
        matched = row[eqParamMatch[1]] === val;
      } else if (eqLiteralMatch) {
        const val = parseLiteral(eqLiteralMatch[2]);
        matched = row[eqLiteralMatch[1]] === val;
      } else if (inMatch) {
        const col = inMatch[1];
        const items = splitTopLevelComma(inMatch[2]).map((tok) => {
          if (tok === '?') {
            const v = params[cursor];
            cursor += 1;
            return v;
          }
          return parseLiteral(tok);
        });
        matched = items.includes(row[col]);
      } else {
        throw new Error(`Unsupported WHERE clause: ${clause}`);
      }

      if (!matched) {
        allMatch = false;
      }
    }

    return { match: allMatch, nextCursor: cursor };
  }

  function filterRows(table, whereStr, params, startCursor = 0) {
    if (!whereStr) {
      return { rows: table.rows.map((r) => ({ ...r })), nextCursor: startCursor };
    }
    const result = [];
    let endCursor = startCursor;
    for (const row of table.rows) {
      const { match, nextCursor } = evaluateWhereClause(whereStr, row, params, startCursor);
      endCursor = nextCursor;
      if (match) {
        result.push({ ...row });
      }
    }
    if (table.rows.length === 0) {
      // Advance cursor by counting '?' in whereStr
      const qCount = (whereStr.match(/\?/g) || []).length;
      endCursor = startCursor + qCount;
    }
    return { rows: result, nextCursor: endCursor };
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
    if (!match) {
      throw new Error(`Unsupported INSERT syntax: ${stmt}`);
    }

    const tableName = match[1];
    const table = getTable(tableName);
    const cols = match[2].split(',').map((c) => c.trim());
    const valTokens = splitTopLevelComma(match[3]);
    const conflictCol = match[4] ? match[4].trim() : null;
    const updateSetClause = match[5] ? match[5].trim() : null;

    if (cols.length !== valTokens.length) {
      throw new Error(`Column/value count mismatch in INSERT into ${tableName}`);
    }

    let cursor = 0;
    const newRow = {};
    for (const col of table.columns) {
      newRow[col] = Object.prototype.hasOwnProperty.call(table.defaults, col)
        ? table.defaults[col]
        : null;
    }

    for (let i = 0; i < cols.length; i += 1) {
      const col = cols[i];
      if (!table.columns.includes(col)) {
        throw new Error(`Unknown column ${col} in table ${tableName}`);
      }
      const tok = valTokens[i];
      if (tok === '?') {
        const v = params[cursor];
        cursor += 1;
        newRow[col] = v === undefined ? null : v;
      } else {
        newRow[col] = parseLiteral(tok);
      }
    }

    if (conflictCol) {
      const conflictVal = newRow[conflictCol];
      const existingIdx = table.rows.findIndex((r) => r[conflictCol] === conflictVal);
      if (existingIdx >= 0) {
        const existingRow = table.rows[existingIdx];
        const updatedRow = { ...existingRow };
        const assignments = splitTopLevelComma(updateSetClause);
        for (const assign of assignments) {
          const eqIdx = assign.indexOf('=');
          const targetCol = assign.slice(0, eqIdx).trim();
          const expr = assign.slice(eqIdx + 1).trim();
          if (/^excluded\.([a-zA-Z_][a-zA-Z0-9_]*)$/i.test(expr)) {
            const srcCol = expr.split('.')[1];
            updatedRow[targetCol] = newRow[srcCol];
          } else if (expr === '?') {
            updatedRow[targetCol] = params[cursor];
            cursor += 1;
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
    if (!match) {
      throw new Error(`Unsupported UPDATE syntax: ${stmt}`);
    }
    const tableName = match[1];
    const table = getTable(tableName);
    const setClause = match[2];
    const whereClause = match[3] || null;

    const assignments = splitTopLevelComma(setClause);
    let cursor = 0;
    const updates = [];
    for (const assign of assignments) {
      const eqIdx = assign.indexOf('=');
      const targetCol = assign.slice(0, eqIdx).trim();
      const expr = assign.slice(eqIdx + 1).trim();
      if (!table.columns.includes(targetCol)) {
        throw new Error(`Unknown column ${targetCol} in ${tableName}`);
      }
      if (expr === '?') {
        const val = params[cursor];
        cursor += 1;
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
      const { match: isMatch } = evaluateWhereClause(whereClause, row, params, cursor);
      if (isMatch) {
        const candidate = { ...row };
        for (const u of updates) {
          if (u.type === 'increment') {
            candidate[u.col] = Number(candidate[u.col] || 0) + u.delta;
          } else {
            candidate[u.col] = u.val;
          }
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
    if (!match) {
      throw new Error(`Unsupported DELETE syntax: ${stmt}`);
    }
    const tableName = match[1];
    const table = getTable(tableName);
    const whereClause = match[2] || null;
    if (!whereClause) {
      const count = table.rows.length;
      table.rows = [];
      return { changes: count, lastInsertRowId: 0 };
    }

    const kept = [];
    let deleted = 0;
    for (const row of table.rows) {
      const { match: isMatch } = evaluateWhereClause(whereClause, row, params, 0);
      if (isMatch) {
        deleted += 1;
      } else {
        kept.push(row);
      }
    }
    table.rows = kept;
    return { changes: deleted, lastInsertRowId: 0 };
  }

  function executeSelect(stmt, params) {
    const match = stmt.match(
      /^SELECT\s+([\s\S]+?)\s+FROM\s+([a-zA-Z_][a-zA-Z0-9_]*)(?:\s+WHERE\s+([\s\S]+?))?(?:\s+ORDER\s+BY\s+([\s\S]+?))?(?:\s+LIMIT\s+(\?|\d+)(?:\s+OFFSET\s+(\?|\d+))?)?$/i
    );
    if (!match) {
      throw new Error(`Unsupported SELECT syntax: ${stmt}`);
    }

    const selectExpr = match[1].trim();
    const tableName = match[2];
    const whereClause = match[3] || null;
    const orderByClause = match[4] || null;
    const limitToken = match[5] || null;
    const offsetToken = match[6] || null;

    const table = getTable(tableName);
    const { rows: filtered, nextCursor } = filterRows(table, whereClause, params, 0);
    let cursor = nextCursor;

    const countMatch = selectExpr.match(/^COUNT\(\*\)(?:\s+AS\s+([a-zA-Z_][a-zA-Z0-9_]*))?$/i);
    if (countMatch) {
      const alias = countMatch[1] || 'COUNT(*)';
      return [{ [alias]: filtered.length }];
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
      if (limitToken === '?') {
        limit = Number(params[cursor]);
        cursor += 1;
      } else {
        limit = Number(limitToken);
      }
    }
    if (offsetToken !== null) {
      if (offsetToken === '?') {
        offset = Number(params[cursor]);
        cursor += 1;
      } else {
        offset = Number(offsetToken);
      }
    }

    if (limit !== null) {
      resultRows = resultRows.slice(offset, offset + limit);
    }

    if (selectExpr === '*') {
      return resultRows;
    }

    const selectedCols = selectExpr.split(',').map((c) => c.trim());
    return resultRows.map((row) => {
      const projected = {};
      for (const col of selectedCols) {
        projected[col] = row[col];
      }
      return projected;
    });
  }

  return {
    execSync(sql) {
      const stmts = splitSqlStatements(sql);
      for (const raw of stmts) {
        const stmt = raw.trim();
        if (/^CREATE\s+TABLE\b/i.test(stmt)) {
          executeCreateTable(stmt);
        } else if (/^CREATE\s+(UNIQUE\s+)?INDEX\b/i.test(stmt)) {
          executeCreateIndex(stmt);
        } else if (/^PRAGMA\b/i.test(stmt)) {
          // ignore PRAGMA in memory double
        } else if (/^DELETE\b/i.test(stmt)) {
          executeDelete(stmt, []);
        } else {
          throw new Error(`Unsupported execSync statement: ${stmt}`);
        }
      }
    },

    runSync(sql, params = []) {
      const stmt = sql.trim().replace(/;$/, '');
      const normalizedParams = Array.isArray(params) ? params : [];
      if (/^INSERT\b/i.test(stmt)) {
        return executeInsert(stmt, normalizedParams);
      }
      if (/^UPDATE\b/i.test(stmt)) {
        return executeUpdate(stmt, normalizedParams);
      }
      if (/^DELETE\b/i.test(stmt)) {
        return executeDelete(stmt, normalizedParams);
      }
      throw new Error(`Unsupported runSync statement: ${stmt}`);
    },

    getAllSync(sql, params = []) {
      const stmt = sql.trim().replace(/;$/, '');
      const normalizedParams = Array.isArray(params) ? params : [];
      if (/^SELECT\b/i.test(stmt)) {
        return executeSelect(stmt, normalizedParams);
      }
      throw new Error(`Unsupported getAllSync statement: ${stmt}`);
    },

    withTransactionSync(callback) {
      if (txDepth > 0) {
        throw new Error('cannot start a transaction within a transaction');
      }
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

    // Test inspection helpers
    _tables: tables,
    _indexes: indexes,
    _getTxDepth: () => txDepth,
  };
}

const { initDatabase, clearAllLocalData } = require('../src/database/init');
const { cacheRepository } = require('../src/database/cacheRepository');
const { queueRepository } = require('../src/database/queueRepository');

function runTest(name, fn) {
  try {
    fn();
    console.log(`PASS: ${name}`);
  } catch (err) {
    console.error(`FAIL: ${name}`);
    throw err;
  }
}

runTest('database modules import cleanly in Node without expo-sqlite when mock dbClient is injected', () => {
  const db = createInMemorySqliteDb();
  initDatabase(db);
  assert.strictEqual(db._tables.has('groups'), true);
  assert.strictEqual(db._tables.has('group_members'), true);
  assert.strictEqual(db._tables.has('expenses'), true);
  assert.strictEqual(db._tables.has('settlements'), true);
  assert.strictEqual(db._tables.has('sync_queue'), true);
  assert.strictEqual(db._tables.has('sync_meta'), true);

  const indexList = Array.from(db._indexes.values());
  assert.strictEqual(
    indexList.some((idx) => idx.tableName === 'group_members' && idx.columns.includes('group_id')),
    true
  );
  assert.strictEqual(
    indexList.some(
      (idx) =>
        idx.tableName === 'expenses' &&
        idx.columns[0] === 'group_id' &&
        idx.columns[1] === 'expense_date'
    ),
    true
  );
  assert.strictEqual(
    indexList.some(
      (idx) =>
        idx.tableName === 'settlements' &&
        idx.columns[0] === 'group_id' &&
        idx.columns[1] === 'settlement_date'
    ),
    true
  );
});

runTest('cacheRepository upserts and maps groups and group_members to camelCase', () => {
  const db = createInMemorySqliteDb();
  initDatabase(db);
  const cache = cacheRepository(db);

  cache.upsertGroups([
    {
      id: 'grp_1',
      name: 'Goa Trip',
      description: 'Beach weekend',
      currency: 'INR',
      status: 'ACTIVE',
      createdByUid: 'uid_a',
      memberUserIds: ['uid_a', 'uid_b'],
      removedMemberIds: ['mem_old'],
      lastJoinInviteHash: 'abc123hash',
      createdAt: '2026-12-01T10:00:00Z',
      updatedAt: '2026-12-01T11:00:00Z',
    },
  ]);

  const groups = cache.getGroups();
  assert.strictEqual(groups.length, 1);
  assert.deepStrictEqual(groups[0].memberUserIds, ['uid_a', 'uid_b']);
  assert.deepStrictEqual(groups[0].removedMemberIds, ['mem_old']);
  assert.strictEqual(groups[0].lastJoinInviteHash, 'abc123hash');
  assert.strictEqual(groups[0].createdByUid, 'uid_a');

  cache.upsertMembers([
    {
      id: 'mem_1',
      groupId: 'grp_1',
      displayName: 'Aarav',
      type: 'REGISTERED',
      userId: 'uid_a',
      role: 'ADMIN',
      status: 'ACTIVE',
      createdByUid: 'uid_a',
      joinedAt: '2026-12-01T10:00:00Z',
      claimedAt: null,
    },
    {
      id: 'mem_2',
      groupId: 'grp_1',
      displayName: 'Guest Sam',
      type: 'GUEST',
      userId: null,
      role: 'MEMBER',
      status: 'ACTIVE',
      createdByUid: 'uid_a',
      joinedAt: '2026-12-01T10:05:00Z',
      claimedAt: null,
    },
  ]);

  const members = cache.getGroupMembers('grp_1');
  assert.strictEqual(members.length, 2);
  assert.strictEqual(members[0].displayName, 'Aarav');
  assert.strictEqual(members[1].type, 'GUEST');
  assert.strictEqual(members[1].userId, null);
});

runTest('upsertExpenses stores splits_json, sync_status = PENDING, and validates integer amountPaise', () => {
  const db = createInMemorySqliteDb();
  initDatabase(db);
  const cache = cacheRepository(db);

  assert.throws(
    () =>
      cache.upsertExpenses([
        {
          id: 'exp_bad',
          groupId: 'grp_1',
          description: 'Invalid float',
          amountPaise: 12.5,
          paidByMemberId: 'mem_1',
          splits: { mem_1: 12.5 },
          expenseDate: '2026-12-01',
        },
      ]),
    /amountPaise/i
  );

  assert.throws(
    () =>
      cache.upsertExpenses([
        {
          id: 'exp_zero',
          groupId: 'grp_1',
          description: 'Zero',
          amountPaise: 0,
          paidByMemberId: 'mem_1',
          splits: { mem_1: 0 },
          expenseDate: '2026-12-01',
        },
      ]),
    /amountPaise/i
  );

  cache.upsertExpenses([
    {
      id: 'exp_1',
      groupId: 'grp_1',
      description: 'Dinner',
      amountPaise: 125050,
      paidByMemberId: 'mem_1',
      splitType: 'EXACT',
      participantMemberIds: ['mem_1', 'mem_2'],
      splits: { mem_1: 62525, mem_2: 62525 },
      category: 'Food',
      expenseDate: '2026-12-01',
      notes: 'Beach shack',
      createdByUid: 'uid_a',
      updatedByUid: 'uid_a',
      version: 1,
      syncStatus: 'PENDING',
      createdAt: '2026-12-01T20:00:00Z',
      updatedAt: '2026-12-01T20:00:00Z',
      deletedAt: null,
    },
  ]);

  const rawRows = db.getAllSync('SELECT * FROM expenses WHERE id = ?', ['exp_1']);
  assert.strictEqual(rawRows.length, 1);
  assert.strictEqual(rawRows[0].splits_json, JSON.stringify({ mem_1: 62525, mem_2: 62525 }));
  assert.strictEqual(rawRows[0].sync_status, 'PENDING');

  // Passive cloud refresh does not clobber local PENDING edit unless overwritePending: true
  cache.upsertExpenses([
    {
      id: 'exp_1',
      groupId: 'grp_1',
      description: 'Stale Cloud Dinner',
      amountPaise: 100000,
      paidByMemberId: 'mem_1',
      splits: { mem_1: 50000, mem_2: 50000 },
      expenseDate: '2026-12-01',
      syncStatus: 'SYNCED',
    },
  ]);

  let active = cache.getAllActiveExpenses('grp_1');
  assert.strictEqual(active[0].description, 'Dinner');
  assert.strictEqual(active[0].syncStatus, 'PENDING');
  assert.deepStrictEqual(active[0].splits, { mem_1: 62525, mem_2: 62525 });

  // Authoritative overwrite replaces when overwritePending: true
  cache.upsertExpenses(
    [
      {
        id: 'exp_1',
        groupId: 'grp_1',
        description: 'Cloud Dinner Authoritative',
        amountPaise: 125050,
        paidByMemberId: 'mem_1',
        splits: { mem_1: 62525, mem_2: 62525 },
        expenseDate: '2026-12-01',
        syncStatus: 'SYNCED',
      },
    ],
    { overwritePending: true }
  );

  active = cache.getAllActiveExpenses('grp_1');
  assert.strictEqual(active[0].description, 'Cloud Dinner Authoritative');
  assert.strictEqual(active[0].syncStatus, 'SYNCED');
});

runTest('getExpensesPage paginates deterministically and filters deleted and category rows', () => {
  const db = createInMemorySqliteDb();
  initDatabase(db);
  const cache = cacheRepository(db);

  cache.upsertExpenses([
    {
      id: 'exp_a',
      groupId: 'grp_1',
      description: 'A',
      amountPaise: 1000,
      paidByMemberId: 'mem_1',
      splits: { mem_1: 1000 },
      category: 'Food',
      expenseDate: '2026-12-01',
      createdAt: '2026-12-01T08:00:00Z',
    },
    {
      id: 'exp_b',
      groupId: 'grp_1',
      description: 'B',
      amountPaise: 2000,
      paidByMemberId: 'mem_1',
      splits: { mem_1: 2000 },
      category: 'Travel',
      expenseDate: '2026-12-02',
      createdAt: '2026-12-02T08:00:00Z',
    },
    {
      id: 'exp_c',
      groupId: 'grp_1',
      description: 'C',
      amountPaise: 3000,
      paidByMemberId: 'mem_1',
      splits: { mem_1: 3000 },
      category: 'Food',
      expenseDate: '2026-12-02',
      createdAt: '2026-12-02T09:00:00Z',
    },
    {
      id: 'exp_d',
      groupId: 'grp_1',
      description: 'D',
      amountPaise: 4000,
      paidByMemberId: 'mem_1',
      splits: { mem_1: 4000 },
      category: 'Food',
      expenseDate: '2026-12-03',
      createdAt: '2026-12-03T08:00:00Z',
    },
    {
      id: 'exp_e',
      groupId: 'grp_1',
      description: 'E',
      amountPaise: 5000,
      paidByMemberId: 'mem_1',
      splits: { mem_1: 5000 },
      category: 'Food',
      expenseDate: '2026-12-04',
      createdAt: '2026-12-04T08:00:00Z',
    },
    {
      id: 'exp_deleted',
      groupId: 'grp_1',
      description: 'Deleted',
      amountPaise: 9999,
      paidByMemberId: 'mem_1',
      splits: { mem_1: 9999 },
      category: 'Food',
      expenseDate: '2026-12-05',
      createdAt: '2026-12-05T08:00:00Z',
      deletedAt: '2026-12-05T09:00:00Z',
    },
  ]);

  // Expected active order: exp_e, exp_d, exp_c, exp_b, exp_a
  const page1 = cache.getExpensesPage('grp_1', { limit: 2, offset: 0 });
  assert.deepStrictEqual(
    page1.map((e) => e.id),
    ['exp_e', 'exp_d']
  );

  const page2 = cache.getExpensesPage('grp_1', { limit: 2, offset: 2 });
  assert.deepStrictEqual(
    page2.map((e) => e.id),
    ['exp_c', 'exp_b']
  );

  const foodPage = cache.getExpensesPage('grp_1', { limit: 2, offset: 1, category: 'Food' });
  assert.deepStrictEqual(
    foodPage.map((e) => e.id),
    ['exp_d', 'exp_c']
  );
});

runTest('settlements and sync_meta upserts and reads work cleanly', () => {
  const db = createInMemorySqliteDb();
  initDatabase(db);
  const cache = cacheRepository(db);

  assert.throws(
    () =>
      cache.upsertSettlements([
        {
          id: 'set_bad',
          groupId: 'grp_1',
          fromMemberId: 'mem_2',
          toMemberId: 'mem_1',
          amountPaise: -500,
          settlementDate: '2026-12-02',
        },
      ]),
    /amountPaise/i
  );

  cache.upsertSettlements([
    {
      id: 'set_1',
      groupId: 'grp_1',
      fromMemberId: 'mem_2',
      toMemberId: 'mem_1',
      amountPaise: 50000,
      settlementDate: '2026-12-02',
      notes: 'UPI',
      createdByUid: 'uid_b',
      updatedByUid: 'uid_b',
      version: 1,
      createdAt: '2026-12-02T10:00:00Z',
      updatedAt: '2026-12-02T10:00:00Z',
      deletedAt: null,
    },
    {
      id: 'set_del',
      groupId: 'grp_1',
      fromMemberId: 'mem_2',
      toMemberId: 'mem_1',
      amountPaise: 10000,
      settlementDate: '2026-12-02',
      deletedAt: '2026-12-02T11:00:00Z',
    },
  ]);

  const activeSettlements = cache.getAllActiveSettlements('grp_1');
  assert.strictEqual(activeSettlements.length, 1);
  assert.strictEqual(activeSettlements[0].id, 'set_1');
  assert.strictEqual(activeSettlements[0].amountPaise, 50000);

  assert.strictEqual(cache.getSyncMeta('grp_1'), null);
  const meta1 = cache.setSyncMeta('grp_1', {
    lastExpensesSyncAt: '2026-12-02T12:00:00Z',
    lastSettlementsSyncAt: '2026-12-02T12:05:00Z',
  });
  assert.strictEqual(meta1.groupId, 'grp_1');
  assert.strictEqual(meta1.lastExpensesSyncAt, '2026-12-02T12:00:00Z');
  let meta = cache.getSyncMeta('grp_1');
  assert.strictEqual(meta.groupId, 'grp_1');
  assert.strictEqual(meta.lastExpensesSyncAt, '2026-12-02T12:00:00Z');
  assert.strictEqual(meta.lastSettlementsSyncAt, '2026-12-02T12:05:00Z');

  // Partial update preserves previous timestamps
  const meta2 = cache.setSyncMeta('grp_1', { lastMembersSyncAt: '2026-12-02T12:10:00Z' });
  assert.strictEqual(meta2.lastMembersSyncAt, '2026-12-02T12:10:00Z');
  meta = cache.getSyncMeta('grp_1');
  assert.strictEqual(meta.lastExpensesSyncAt, '2026-12-02T12:00:00Z');
  assert.strictEqual(meta.lastMembersSyncAt, '2026-12-02T12:10:00Z');
});

runTest('upsertExpenses and enqueuePendingExpense reject float or negative splits values', () => {
  const db = createInMemorySqliteDb();
  initDatabase(db);
  const cache = cacheRepository(db);
  const queue = queueRepository(db);

  assert.throws(
    () =>
      cache.upsertExpenses([
        {
          id: 'exp_float_split',
          groupId: 'grp_1',
          description: 'Float Split',
          amountPaise: 100,
          paidByMemberId: 'mem_1',
          splits: { mem_1: 50.5, mem_2: 49.5 },
          expenseDate: '2026-12-02',
        },
      ]),
    /splits\[mem_1\]/
  );

  assert.throws(
    () =>
      cache.upsertExpenses([
        {
          id: 'exp_neg_split',
          groupId: 'grp_1',
          description: 'Negative Split',
          amountPaise: 100,
          paidByMemberId: 'mem_1',
          splits: { mem_1: -10 },
          expenseDate: '2026-12-02',
        },
      ]),
    /splits\[mem_1\]/
  );

  assert.throws(
    () =>
      queue.enqueuePendingExpense({
        id: 'exp_q_float_split',
        groupId: 'grp_1',
        amountPaise: 100,
        splits: { mem_1: 50.5 },
      }),
    /splits\[mem_1\]/
  );
});

runTest('queueRepository handles idempotent enqueue, counts, FAILED/SYNCED transitions, and transaction sync', () => {
  const db = createInMemorySqliteDb();
  initDatabase(db);
  const cache = cacheRepository(db);
  const queue = queueRepository(db);

  assert.throws(
    () =>
      queue.enqueuePendingExpense({
        id: 'exp_bad_q',
        groupId: 'grp_1',
        amountPaise: 10.5,
      }),
    /amountPaise/i
  );

  cache.upsertExpenses([
    {
      id: 'exp_q1',
      groupId: 'grp_1',
      description: 'Cab',
      amountPaise: 45000,
      paidByMemberId: 'mem_1',
      splits: { mem_1: 22500, mem_2: 22500 },
      expenseDate: '2026-12-02',
      syncStatus: 'PENDING',
    },
    {
      id: 'exp_q2',
      groupId: 'grp_1',
      description: 'Coffee',
      amountPaise: 15000,
      paidByMemberId: 'mem_2',
      splits: { mem_1: 7500, mem_2: 7500 },
      expenseDate: '2026-12-02',
      syncStatus: 'PENDING',
    },
  ]);

  const item1 = queue.enqueuePendingExpense({
    id: 'exp_q1',
    groupId: 'grp_1',
    description: 'Cab',
    amountPaise: 45000,
    paidByMemberId: 'mem_1',
    splits: { mem_1: 22500, mem_2: 22500 },
    expenseDate: '2026-12-02',
  });

  // Re-enqueuing same expenseId updates in place without duplicate queue rows
  const item1Updated = queue.enqueuePendingExpense({
    id: 'exp_q1',
    groupId: 'grp_1',
    description: 'Cab Updated',
    amountPaise: 48000,
    paidByMemberId: 'mem_1',
    splits: { mem_1: 24000, mem_2: 24000 },
    expenseDate: '2026-12-02',
  });

  assert.strictEqual(item1Updated.id, item1.id);
  assert.strictEqual(item1Updated.payload.description, 'Cab Updated');
  assert.strictEqual(item1Updated.payload.amountPaise, 48000);

  const item2 = queue.enqueuePendingExpense({
    id: 'exp_q2',
    groupId: 'grp_1',
    description: 'Coffee',
    amountPaise: 15000,
    paidByMemberId: 'mem_2',
    splits: { mem_1: 7500, mem_2: 7500 },
    expenseDate: '2026-12-02',
  });

  let pending = queue.getPendingQueueItems();
  assert.strictEqual(pending.length, 2);
  assert.deepStrictEqual(queue.hasUnsyncedItems(), { pendingCount: 2, failedCount: 0 });

  queue.markQueueItemStatus(item1.id, 'FAILED', 'Network timeout');
  assert.deepStrictEqual(queue.hasUnsyncedItems(), { pendingCount: 1, failedCount: 1 });

  const failedRowInExpenses = db.getAllSync('SELECT sync_status FROM expenses WHERE id = ?', [
    'exp_q1',
  ]);
  assert.strictEqual(failedRowInExpenses[0].sync_status, 'FAILED');

  const queueRow = db.getAllSync('SELECT retry_count, last_error, status FROM sync_queue WHERE id = ?', [
    item1.id,
  ]);
  assert.strictEqual(queueRow[0].status, 'FAILED');
  assert.strictEqual(queueRow[0].retry_count, 1);
  assert.strictEqual(queueRow[0].last_error, 'Network timeout');

  // Pending list excludes FAILED by default, includes with option
  assert.strictEqual(queue.getPendingQueueItems().length, 1);
  assert.strictEqual(queue.getPendingQueueItems({ includeFailed: true }).length, 2);

  // Re-enqueuing a FAILED item preserves FAILED status, retryCount, and lastError
  const reEnqueuedFailed = queue.enqueuePendingExpense({
    id: 'exp_q1',
    groupId: 'grp_1',
    description: 'Cab Retry Payload',
    amountPaise: 48000,
    paidByMemberId: 'mem_1',
    splits: { mem_1: 24000, mem_2: 24000 },
    expenseDate: '2026-12-02',
  });
  assert.strictEqual(reEnqueuedFailed.status, 'FAILED');
  assert.strictEqual(reEnqueuedFailed.retryCount, 1);
  assert.strictEqual(reEnqueuedFailed.lastError, 'Network timeout');
  assert.strictEqual(
    db.getAllSync('SELECT sync_status FROM expenses WHERE id = ?', ['exp_q1'])[0].sync_status,
    'FAILED'
  );

  // markQueueItemStatus normalizes Error instances to message string and returns updated item
  const failedFromError = queue.markQueueItemStatus(item2.id, 'FAILED', new Error('Firestore 503'));
  assert.strictEqual(failedFromError.status, 'FAILED');
  assert.strictEqual(failedFromError.retryCount, 1);
  assert.strictEqual(failedFromError.lastError, 'Firestore 503');

  queue.markExpenseSynced('exp_q1');
  const syncedItem2 = queue.markQueueItemStatus(item2.id, 'SYNCED');
  assert.strictEqual(syncedItem2.status, 'SYNCED');
  assert.strictEqual(syncedItem2.lastError, null);

  // Re-enqueuing an already SYNCED item preserves SYNCED status and does not regress
  const reEnqueuedSynced = queue.enqueuePendingExpense({
    id: 'exp_q1',
    groupId: 'grp_1',
    description: 'Accidental Re-enqueue',
    amountPaise: 48000,
  });
  assert.strictEqual(reEnqueuedSynced.status, 'SYNCED');
  assert.strictEqual(
    db.getAllSync('SELECT sync_status FROM expenses WHERE id = ?', ['exp_q1'])[0].sync_status,
    'SYNCED'
  );

  assert.deepStrictEqual(queue.hasUnsyncedItems(), { pendingCount: 0, failedCount: 0 });
  const expQ1 = cache.getAllActiveExpenses('grp_1').find((e) => e.id === 'exp_q1');
  const expQ2 = cache.getAllActiveExpenses('grp_1').find((e) => e.id === 'exp_q2');
  assert.strictEqual(expQ1.syncStatus, 'SYNCED');
  assert.strictEqual(expQ2.syncStatus, 'SYNCED');

  assert.throws(() => queue.markQueueItemStatus(item1.id, 'BOGUS'), /Invalid sync queue status/);
  assert.throws(() => queue.markQueueItemStatus('missing_queue_id', 'FAILED'), /not found/);
});

runTest('cacheRepository supports (groupId, items) overload for members, expenses, and settlements', () => {
  const db = createInMemorySqliteDb();
  initDatabase(db);
  const cache = cacheRepository(db);

  cache.upsertMembers('grp_overload', [{ id: 'mem_o1', displayName: 'Neha' }]);
  cache.upsertExpenses('grp_overload', [
    {
      id: 'exp_o1',
      description: 'Tea',
      amountPaise: 2500,
      paidByMemberId: 'mem_o1',
      splits: { mem_o1: 2500 },
      expenseDate: '2026-12-02',
    },
  ]);
  cache.upsertSettlements('grp_overload', [
    {
      id: 'set_o1',
      fromMemberId: 'mem_o2',
      toMemberId: 'mem_o1',
      amountPaise: 1000,
      settlementDate: '2026-12-02',
    },
  ]);

  assert.strictEqual(cache.getGroupMembers('grp_overload')[0].groupId, 'grp_overload');
  assert.strictEqual(cache.getAllActiveExpenses('grp_overload')[0].groupId, 'grp_overload');
  assert.strictEqual(cache.getAllActiveSettlements('grp_overload')[0].groupId, 'grp_overload');
});

runTest('withTransactionSync returns undefined, rejects nested transactions, rolls back on error, and clearAllLocalData clears all tables', () => {
  const db = createInMemorySqliteDb();
  initDatabase(db);
  const cache = cacheRepository(db);
  const queue = queueRepository(db);

  const txReturn = db.withTransactionSync(() => 'should-not-leak');
  assert.strictEqual(txReturn, undefined);

  assert.throws(() => {
    db.withTransactionSync(() => {
      db.withTransactionSync(() => {});
    });
  }, /within a transaction/i);

  cache.upsertGroups([{ id: 'grp_1', name: 'Test Group' }]);
  assert.throws(() => {
    db.withTransactionSync(() => {
      db.runSync(
        'INSERT INTO groups (id, name) VALUES (?, ?)',
        ['grp_2', 'Rolled Back']
      );
      throw new Error('Simulated failure');
    });
  }, /Simulated failure/);

  assert.deepStrictEqual(
    cache.getGroups().map((g) => g.id),
    ['grp_1']
  );

  cache.upsertMembers([{ id: 'mem_1', groupId: 'grp_1', displayName: 'Aarav' }]);
  cache.upsertExpenses([
    {
      id: 'exp_1',
      groupId: 'grp_1',
      description: 'Snack',
      amountPaise: 5000,
      paidByMemberId: 'mem_1',
      splits: { mem_1: 5000 },
      expenseDate: '2026-12-02',
    },
  ]);
  cache.upsertSettlements([
    {
      id: 'set_1',
      groupId: 'grp_1',
      fromMemberId: 'mem_1',
      toMemberId: 'mem_2',
      amountPaise: 2000,
      settlementDate: '2026-12-02',
    },
  ]);
  queue.enqueuePendingExpense({
    id: 'exp_1',
    groupId: 'grp_1',
    amountPaise: 5000,
  });
  cache.setSyncMeta('grp_1', { lastExpensesSyncAt: '2026-12-02T12:00:00Z' });

  clearAllLocalData(db);

  assert.strictEqual(db.getAllSync('SELECT COUNT(*) AS count FROM groups')[0].count, 0);
  assert.strictEqual(db.getAllSync('SELECT COUNT(*) AS count FROM group_members')[0].count, 0);
  assert.strictEqual(db.getAllSync('SELECT COUNT(*) AS count FROM expenses')[0].count, 0);
  assert.strictEqual(db.getAllSync('SELECT COUNT(*) AS count FROM settlements')[0].count, 0);
  assert.strictEqual(db.getAllSync('SELECT COUNT(*) AS count FROM sync_queue')[0].count, 0);
  assert.strictEqual(db.getAllSync('SELECT COUNT(*) AS count FROM sync_meta')[0].count, 0);
});

runTest('queueRepository.discardOfflineExpense deletes FAILED/PENDING items from sync_queue and expenses and refuses SYNCED', () => {
  const db = createInMemorySqliteDb();
  initDatabase(db);
  const cache = cacheRepository(db);
  const queue = queueRepository(db);

  cache.upsertGroups([{ id: 'grp_d1', name: 'Discard Group' }]);
  cache.upsertExpenses([
    {
      id: 'exp_synced',
      groupId: 'grp_d1',
      description: 'Already Synced',
      amountPaise: 10000,
      paidByMemberId: 'mem_1',
      splits: { mem_1: 10000 },
      expenseDate: '2026-12-02',
      syncStatus: 'SYNCED',
    },
    {
      id: 'exp_failed',
      groupId: 'grp_d1',
      description: 'Failed Offline',
      amountPaise: 25000,
      paidByMemberId: 'mem_1',
      splits: { mem_1: 25000 },
      expenseDate: '2026-12-02',
      syncStatus: 'PENDING',
    },
    {
      id: 'exp_pending',
      groupId: 'grp_d1',
      description: 'Stuck Pending',
      amountPaise: 15000,
      paidByMemberId: 'mem_1',
      splits: { mem_1: 15000 },
      expenseDate: '2026-12-02',
      syncStatus: 'PENDING',
    },
  ]);

  const qFailed = queue.enqueuePendingExpense({
    id: 'exp_failed',
    groupId: 'grp_d1',
    description: 'Failed Offline',
    amountPaise: 25000,
  });
  queue.enqueuePendingExpense({
    id: 'exp_pending',
    groupId: 'grp_d1',
    description: 'Stuck Pending',
    amountPaise: 15000,
  });
  queue.markQueueItemStatus(qFailed.id, 'FAILED', 'Group archived');

  assert.deepStrictEqual(queue.hasUnsyncedItems(), { pendingCount: 1, failedCount: 1 });

  // Refuses SYNCED expenses
  assert.throws(() => queue.discardOfflineExpense('exp_synced'), /already synced/i);
  assert.throws(() => queue.discardOfflineExpense('missing_exp'), /not found/i);

  // Discards FAILED expense via discardFailedExpense alias
  const resFailed = queue.discardFailedExpense('exp_failed');
  assert.deepStrictEqual(resFailed, {
    expenseId: 'exp_failed',
    groupId: 'grp_d1',
    discarded: true,
  });
  assert.strictEqual(queue.getQueueItemForExpense('exp_failed'), null);
  assert.deepStrictEqual(queue.hasUnsyncedItems(), { pendingCount: 1, failedCount: 0 });
  assert.deepStrictEqual(
    cache.getAllActiveExpenses('grp_d1').map((e) => e.id).sort(),
    ['exp_pending', 'exp_synced']
  );

  // Discards PENDING expense
  const resPending = queue.discardOfflineExpense('exp_pending');
  assert.deepStrictEqual(resPending, {
    expenseId: 'exp_pending',
    groupId: 'grp_d1',
    discarded: true,
  });
  assert.strictEqual(queue.getQueueItemForExpense('exp_pending'), null);
  assert.deepStrictEqual(queue.hasUnsyncedItems(), { pendingCount: 0, failedCount: 0 });
  assert.deepStrictEqual(
    cache.getAllActiveExpenses('grp_d1').map((e) => e.id),
    ['exp_synced']
  );
});

runTest('cacheRepository.removeGroupCache prunes group data cleanly and preserves unsynced items unless forceClearQueue=true', () => {
  const db = createInMemorySqliteDb();
  initDatabase(db);
  const cache = cacheRepository(db);
  const queue = queueRepository(db);

  cache.upsertGroups([
    { id: 'grp_a', name: 'Group A' },
    { id: 'grp_b', name: 'Group B' },
  ]);
  cache.upsertMembers('grp_a', [{ id: 'm_a1', displayName: 'Alice' }]);
  cache.upsertMembers('grp_b', [{ id: 'm_b1', displayName: 'Bob' }]);
  cache.upsertExpenses('grp_a', [
    {
      id: 'exp_a_synced',
      description: 'Synced A',
      amountPaise: 5000,
      paidByMemberId: 'm_a1',
      splits: { m_a1: 5000 },
      expenseDate: '2026-12-02',
      syncStatus: 'SYNCED',
    },
    {
      id: 'exp_a_failed',
      description: 'Failed A',
      amountPaise: 8000,
      paidByMemberId: 'm_a1',
      splits: { m_a1: 8000 },
      expenseDate: '2026-12-02',
      syncStatus: 'PENDING',
    },
  ]);
  cache.upsertExpenses('grp_b', [
    {
      id: 'exp_b_1',
      description: 'Keep B',
      amountPaise: 9000,
      paidByMemberId: 'm_b1',
      splits: { m_b1: 9000 },
      expenseDate: '2026-12-02',
      syncStatus: 'SYNCED',
    },
  ]);
  cache.upsertSettlements('grp_a', [
    {
      id: 'set_a_1',
      fromMemberId: 'm_a1',
      toMemberId: 'm_a2',
      amountPaise: 1000,
      settlementDate: '2026-12-02',
    },
  ]);
  cache.setSyncMeta('grp_a', { lastExpensesSyncAt: '2026-12-02T10:00:00Z' });
  cache.setSyncMeta('grp_b', { lastExpensesSyncAt: '2026-12-02T10:00:00Z' });

  const qFail = queue.enqueuePendingExpense({
    id: 'exp_a_failed',
    groupId: 'grp_a',
    description: 'Failed A',
    amountPaise: 8000,
  });
  queue.markQueueItemStatus(qFail.id, 'FAILED', 'Removed from group');

  // Default forceClearQueue=false preserves FAILED expense + queue row
  const partialRes = cache.removeGroupCache('grp_a');
  assert.deepStrictEqual(partialRes, {
    groupId: 'grp_a',
    removed: true,
    preservedQueueCount: 1,
  });
  assert.deepStrictEqual(
    cache.getGroups().map((g) => g.id),
    ['grp_b']
  );
  assert.strictEqual(cache.getGroupMembers('grp_a').length, 0);
  assert.strictEqual(cache.getAllActiveSettlements('grp_a').length, 0);
  assert.strictEqual(cache.getSyncMeta('grp_a'), null);
  assert.deepStrictEqual(
    cache.getAllActiveExpenses('grp_a').map((e) => e.id),
    ['exp_a_failed']
  );
  assert.strictEqual(queue.hasUnsyncedItems().failedCount, 1);

  // forceClearQueue=true wipes remaining unsynced rows for grp_a without touching grp_b
  const fullRes = cache.removeGroupCache('grp_a', { forceClearQueue: true });
  assert.deepStrictEqual(fullRes, {
    groupId: 'grp_a',
    removed: true,
    preservedQueueCount: 0,
  });
  assert.strictEqual(cache.getAllActiveExpenses('grp_a').length, 0);
  assert.deepStrictEqual(queue.hasUnsyncedItems(), { pendingCount: 0, failedCount: 0 });
  assert.strictEqual(cache.getAllActiveExpenses('grp_b').length, 1);
  assert.strictEqual(cache.getGroupMembers('grp_b').length, 1);
  assert.notStrictEqual(cache.getSyncMeta('grp_b'), null);
});
