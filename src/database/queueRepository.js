const { generateUuidV4 } = require('../utils/cryptoUtils');
const {
  getDatabase,
  assertNonEmptyString,
  assertPositivePaise,
  parseJsonColumn,
} = require('./sqliteClient');

const VALID_QUEUE_STATUSES = new Set(['PENDING', 'SYNCING', 'SYNCED', 'FAILED']);
const EXPENSE_STATUS_BY_QUEUE_STATUS = {
  PENDING: 'PENDING',
  SYNCING: 'PENDING',
  SYNCED: 'SYNCED',
  FAILED: 'FAILED',
};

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

    const normalizedPayload = { ...expensePayload, id: expenseId };
    const nowIso = new Date().toISOString();
    const queueId = generateUuidV4();

    return db.withTransactionSync(() => {
      db.runSync(
        `INSERT INTO sync_queue (
          id, entity_type, entity_id, group_id, payload_json,
          status, retry_count, last_error, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(entity_id) DO UPDATE SET
          payload_json = excluded.payload_json,
          group_id = excluded.group_id,
          status = excluded.status,
          retry_count = excluded.retry_count,
          last_error = excluded.last_error,
          updated_at = excluded.updated_at`,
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

      const rows = db.getAllSync('SELECT * FROM sync_queue WHERE entity_id = ?', [expenseId]);
      return mapQueueRow(rows[0]);
    });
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

    return db.withTransactionSync(() => {
      const existingRows = db.getAllSync('SELECT * FROM sync_queue WHERE id = ?', [id]);
      if (existingRows.length === 0) {
        throw new Error(`Sync queue item not found: ${id}`);
      }
      const existing = existingRows[0];
      const nextRetryCount =
        status === 'FAILED' ? Number(existing.retry_count || 0) + 1 : Number(existing.retry_count || 0);
      const nextLastError = status === 'SYNCED' ? null : (lastError ?? null);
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
      return mapQueueRow(updatedRows[0]);
    });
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

  return {
    enqueuePendingExpense,
    getPendingQueueItems,
    hasUnsyncedItems,
    markQueueItemStatus,
    markExpenseSynced,
  };
}

module.exports = {
  queueRepository,
};
