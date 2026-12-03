const { generateUuidV4 } = require('../utils/cryptoUtils');
const {
  getDatabase,
  assertNonEmptyString,
  assertPositivePaise,
  validateSplitsMap,
  parseJsonColumn,
} = require('./sqliteClient');

const VALID_QUEUE_STATUSES = new Set(['PENDING', 'SYNCING', 'SYNCED', 'FAILED']);
const EXPENSE_STATUS_BY_QUEUE_STATUS = {
  PENDING: 'PENDING',
  SYNCING: 'PENDING',
  SYNCED: 'SYNCED',
  FAILED: 'FAILED',
};

function normalizeLastError(lastError) {
  if (lastError === null || lastError === undefined) {
    return null;
  }
  if (lastError instanceof Error) {
    return lastError.message || lastError.name || 'Unknown error';
  }
  return String(lastError);
}

function mapQueueRow(row) {
  return {
    id: row.id,
    entityType: row.entity_type,
    entityId: row.entity_id,
    groupId: row.group_id,
    payload: parseJsonColumn(row.payload_json, null),
    status: row.status,
    retryCount: row.retry_count ?? 0,
    lastError: row.last_error ?? null,
    createdAt: row.created_at ?? null,
    updatedAt: row.updated_at ?? null,
  };
}

/**
 * Create a SQLite offline sync queue repository.
 * @param {object} [dbClient]
 */
function queueRepository(dbClient) {
  const db = getDatabase(dbClient);

  function enqueuePendingExpense(expensePayload) {
    if (!expensePayload || typeof expensePayload !== 'object' || Array.isArray(expensePayload)) {
      throw new Error('expensePayload must be a plain object');
    }

    const expenseId = assertNonEmptyString(
      expensePayload.id ?? expensePayload.expenseId,
      'expensePayload.id'
    );
    const groupId = assertNonEmptyString(expensePayload.groupId, 'expensePayload.groupId');
    assertPositivePaise(expensePayload.amountPaise, 'expensePayload.amountPaise');
    if (expensePayload.splits !== undefined && expensePayload.splits !== null) {
      validateSplitsMap(expensePayload.splits);
    }

    const normalizedPayload = { ...expensePayload, id: expenseId };
    const nowIso = new Date().toISOString();
    const queueId = generateUuidV4();

    let result = null;
    db.withTransactionSync(() => {
      const existingRows = db.getAllSync('SELECT * FROM sync_queue WHERE entity_id = ?', [
        expenseId,
      ]);

      if (existingRows.length === 0) {
        db.runSync(
          `INSERT INTO sync_queue (
            id, entity_type, entity_id, group_id, payload_json,
            status, retry_count, last_error, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            queueId,
            'EXPENSE',
            expenseId,
            groupId,
            JSON.stringify(normalizedPayload),
            'PENDING',
            0,
            null,
            nowIso,
            nowIso,
          ]
        );
        db.runSync('UPDATE expenses SET sync_status = ? WHERE id = ?', ['PENDING', expenseId]);
      } else {
        const existing = existingRows[0];
        if (existing.status === 'SYNCED') {
          result = mapQueueRow(existing);
          return;
        }
        // Preserve retry_count, last_error, and non-PENDING status (e.g. FAILED/SYNCING)
        db.runSync(
          `UPDATE sync_queue
           SET payload_json = ?, group_id = ?, updated_at = ?
           WHERE entity_id = ?`,
          [JSON.stringify(normalizedPayload), groupId, nowIso, expenseId]
        );
        if (existing.status === 'PENDING') {
          db.runSync('UPDATE expenses SET sync_status = ? WHERE id = ?', ['PENDING', expenseId]);
        }
      }

      const rows = db.getAllSync('SELECT * FROM sync_queue WHERE entity_id = ?', [expenseId]);
      result = mapQueueRow(rows[0]);
    });
    return result;
  }

  function getPendingQueueItems({ includeFailed = false } = {}) {
    const rows = includeFailed
      ? db.getAllSync(
          "SELECT * FROM sync_queue WHERE status IN ('PENDING', 'FAILED') ORDER BY created_at ASC, id ASC"
        )
      : db.getAllSync(
          "SELECT * FROM sync_queue WHERE status = 'PENDING' ORDER BY created_at ASC, id ASC"
        );
    return rows.map(mapQueueRow);
  }

  function hasUnsyncedItems() {
    const pendingRows = db.getAllSync(
      "SELECT COUNT(*) AS count FROM sync_queue WHERE status IN ('PENDING', 'SYNCING')"
    );
    const failedRows = db.getAllSync(
      "SELECT COUNT(*) AS count FROM sync_queue WHERE status = 'FAILED'"
    );
    return {
      pendingCount: Number(pendingRows[0]?.count || 0),
      failedCount: Number(failedRows[0]?.count || 0),
    };
  }

  function markQueueItemStatus(id, status, lastError = null) {
    assertNonEmptyString(id, 'id');
    if (!VALID_QUEUE_STATUSES.has(status)) {
      throw new Error(`Invalid sync queue status: ${String(status)}`);
    }

    let result = null;
    db.withTransactionSync(() => {
      const existingRows = db.getAllSync('SELECT * FROM sync_queue WHERE id = ?', [id]);
      if (existingRows.length === 0) {
        throw new Error(`Sync queue item not found: ${id}`);
      }
      const existing = existingRows[0];
      const nextRetryCount =
        status === 'FAILED' ? Number(existing.retry_count || 0) + 1 : Number(existing.retry_count || 0);
      const nextLastError = status === 'SYNCED' ? null : normalizeLastError(lastError);
      const nowIso = new Date().toISOString();

      db.runSync(
        `UPDATE sync_queue
         SET status = ?, retry_count = ?, last_error = ?, updated_at = ?
         WHERE id = ?`,
        [status, nextRetryCount, nextLastError, nowIso, id]
      );

      if (existing.entity_type === 'EXPENSE') {
        db.runSync('UPDATE expenses SET sync_status = ? WHERE id = ?', [
          EXPENSE_STATUS_BY_QUEUE_STATUS[status],
          existing.entity_id,
        ]);
      }

      const updatedRows = db.getAllSync('SELECT * FROM sync_queue WHERE id = ?', [id]);
      result = mapQueueRow(updatedRows[0]);
    });
    return result;
  }

  function getQueueItemForExpense(expenseId) {
    assertNonEmptyString(expenseId, 'expenseId');
    const rows = db.getAllSync(
      'SELECT * FROM sync_queue WHERE entity_type = ? AND entity_id = ?',
      ['EXPENSE', expenseId]
    );
    return rows.length > 0 ? mapQueueRow(rows[0]) : null;
  }

  function markExpenseSynced(expenseId) {
    assertNonEmptyString(expenseId, 'expenseId');
    const nowIso = new Date().toISOString();

    db.withTransactionSync(() => {
      db.runSync(
        `UPDATE sync_queue
         SET status = ?, last_error = ?, updated_at = ?
         WHERE entity_type = ? AND entity_id = ?`,
        ['SYNCED', null, nowIso, 'EXPENSE', expenseId]
      );
      db.runSync('UPDATE expenses SET sync_status = ? WHERE id = ?', ['SYNCED', expenseId]);
    });
  }

  function discardOfflineExpense(expenseId) {
    assertNonEmptyString(expenseId, 'expenseId');

    let result = null;
    db.withTransactionSync(() => {
      const expenseRows = db.getAllSync(
        'SELECT id, group_id, sync_status FROM expenses WHERE id = ?',
        [expenseId]
      );
      if (expenseRows.length === 0) {
        throw new Error(`Offline expense not found: ${expenseId}`);
      }

      const expense = expenseRows[0];
      if (expense.sync_status !== 'FAILED' && expense.sync_status !== 'PENDING') {
        throw new Error(
          `Cannot discard already synced expense ${expenseId} (sync_status: ${expense.sync_status})`
        );
      }

      const queueRows = db.getAllSync(
        'SELECT id, group_id, status FROM sync_queue WHERE entity_type = ? AND entity_id = ?',
        ['EXPENSE', expenseId]
      );
      if (queueRows.some((row) => row.status === 'SYNCED')) {
        throw new Error(`Cannot discard already synced expense ${expenseId}`);
      }

      db.runSync('DELETE FROM sync_queue WHERE entity_type = ? AND entity_id = ?', [
        'EXPENSE',
        expenseId,
      ]);
      db.runSync('DELETE FROM expenses WHERE id = ?', [expenseId]);

      result = {
        expenseId,
        groupId: expense.group_id || (queueRows[0] && queueRows[0].group_id) || null,
        discarded: true,
      };
    });
    return result;
  }

  return {
    enqueuePendingExpense,
    getPendingQueueItems,
    getQueueItemForExpense,
    hasUnsyncedItems,
    markQueueItemStatus,
    markExpenseSynced,
    discardOfflineExpense,
    discardFailedExpense: discardOfflineExpense,
  };
}

module.exports = {
  queueRepository,
};
