/**
 * Pure-JS synchronous SQL-executing database engine matching expo-sqlite 14.0.6 sync API:
 * execSync, runSync, getAllSync, withTransactionSync (with rollback on error), plus
 * snapshot export/import and post-commit mutation callbacks for web localStorage persistence.
 */
function createSqliteDb({ initialSnapshot = null, onMutate = null } = {}) {
  const tables = new Map();
  const indexes = new Map();
  let txDepth = 0;

  function notifyMutate() {
    if (txDepth === 0 && typeof onMutate === 'function') {
      onMutate();
    }
  }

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

  function exportSnapshot() {
    const serializedTables = {};
    for (const [name, table] of tables.entries()) {
      serializedTables[name] = {
        columns: [...table.columns],
        primaryKey: table.primaryKey,
        uniqueColumns: [...table.uniqueColumns],
        notNullColumns: Array.from(table.notNullColumns),
        defaults: { ...table.defaults },
        rows: table.rows.map((r) => ({ ...r })),
      };
    }

    const serializedIndexes = {};
    for (const [name, idx] of indexes.entries()) {
      serializedIndexes[name] = {
        name: idx.name,
        tableName: idx.tableName,
        columns: [...idx.columns],
        unique: Boolean(idx.unique),
      };
    }

    return {
      version: 1,
      tables: serializedTables,
      indexes: serializedIndexes,
    };
  }

  function importSnapshot(snapshot) {
    if (!snapshot || typeof snapshot !== 'object' || typeof snapshot.tables !== 'object' || !snapshot.tables) {
      return false;
    }

    const nextTables = new Map();
    for (const [name, tbl] of Object.entries(snapshot.tables)) {
      if (!tbl || typeof tbl !== 'object' || !Array.isArray(tbl.columns) || !Array.isArray(tbl.rows)) {
        return false;
      }
      nextTables.set(name, {
        columns: [...tbl.columns],
        primaryKey: typeof tbl.primaryKey === 'string' ? tbl.primaryKey : null,
        uniqueColumns: Array.isArray(tbl.uniqueColumns) ? [...tbl.uniqueColumns] : [],
        notNullColumns: new Set(Array.isArray(tbl.notNullColumns) ? tbl.notNullColumns : []),
        defaults: tbl.defaults && typeof tbl.defaults === 'object' ? { ...tbl.defaults } : {},
        rows: tbl.rows.filter((r) => r && typeof r === 'object').map((r) => ({ ...r })),
      });
    }

    const nextIndexes = new Map();
    if (snapshot.indexes && typeof snapshot.indexes === 'object') {
      for (const [name, idx] of Object.entries(snapshot.indexes)) {
        if (idx && typeof idx === 'object' && typeof idx.tableName === 'string' && Array.isArray(idx.columns)) {
          nextIndexes.set(name, {
            name: typeof idx.name === 'string' ? idx.name : name,
            tableName: idx.tableName,
            columns: [...idx.columns],
            unique: Boolean(idx.unique),
          });
        }
      }
    }

    tables.clear();
    for (const [name, tbl] of nextTables.entries()) {
      tables.set(name, tbl);
    }
    indexes.clear();
    for (const [name, idx] of nextIndexes.entries()) {
      indexes.set(name, idx);
    }
    return true;
  }

  if (initialSnapshot) {
    importSnapshot(initialSnapshot);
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
      if (ch === "'" && sqlCharAtPrev(str, i) !== '\\') {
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

  function sqlCharAtPrev(str, idx) {
    return idx > 0 ? str[idx - 1] : '';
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
      let mutated = false;
      for (const raw of stmts) {
        const stmt = raw.trim();
        if (/^CREATE\s+TABLE\b/i.test(stmt)) {
          executeCreateTable(stmt);
          mutated = true;
        } else if (/^CREATE\s+(UNIQUE\s+)?INDEX\b/i.test(stmt)) {
          executeCreateIndex(stmt);
          mutated = true;
        } else if (/^PRAGMA\b/i.test(stmt)) {
          // ignore PRAGMA in JS SQLite engine
        } else if (/^DELETE\b/i.test(stmt)) {
          executeDelete(stmt, []);
          mutated = true;
        } else {
          throw new Error(`Unsupported execSync statement: ${stmt}`);
        }
      }
      if (mutated) {
        notifyMutate();
      }
    },

    runSync(sql, params = []) {
      const stmt = sql.trim().replace(/;$/, '');
      const normalizedParams = Array.isArray(params) ? params : [];
      let res;
      if (/^INSERT\b/i.test(stmt)) {
        res = executeInsert(stmt, normalizedParams);
      } else if (/^UPDATE\b/i.test(stmt)) {
        res = executeUpdate(stmt, normalizedParams);
      } else if (/^DELETE\b/i.test(stmt)) {
        res = executeDelete(stmt, normalizedParams);
      } else {
        throw new Error(`Unsupported runSync statement: ${stmt}`);
      }
      notifyMutate();
      return res;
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
      let committed = false;
      try {
        callback();
        committed = true;
      } catch (err) {
        restoreTablesState(snapshot);
        throw err;
      } finally {
        txDepth -= 1;
        if (committed) {
          notifyMutate();
        }
      }
    },

    exportSnapshot,
    importSnapshot,
    _tables: tables,
    _indexes: indexes,
    _getTxDepth: () => txDepth,
  };
}

module.exports = {
  createSqliteDb,
};
