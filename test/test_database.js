const assert = require('assert');
const { createSqliteDb } = require('../src/database/sqliteEngine');

/**
 * In-memory SQL-executing test double backed by shared pure-JS SQLite engine.
 */
function createInMemorySqliteDb() {
  return createSqliteDb();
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

runTest('sqliteClient.web persists snapshots across reloads, recovers from corrupt JSON/quota errors, and avoids persisting rolled-back transactions', () => {
  const store = new Map();
  const mockStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); },
  };
  const webClient = require('../src/database/sqliteClient.web');
  webClient.resetDatabaseClient();

  const db1 = webClient.getDatabase(null, { storage: mockStorage });
  initDatabase(db1);
  cacheRepository(db1).upsertGroups([
    { id: 'g1', name: 'Trip', currency: 'INR', status: 'ACTIVE', createdByUid: 'u1', memberUserIds: ['u1'] },
  ]);
  queueRepository(db1).enqueuePendingExpense({
    id: 'exp-1',
    groupId: 'g1',
    description: 'Tea',
    amountPaise: 5000,
    paidByMemberId: 'u1',
    splitType: 'EQUAL',
    participantMemberIds: ['u1'],
    splits: { u1: 5000 },
    expenseDate: '2026-12-03',
  });

  // Rolled-back transaction must not persist partial writes
  assert.throws(() => {
    db1.withTransactionSync(() => {
      db1.runSync(
        'INSERT INTO groups (id, name, currency, status) VALUES (?, ?, ?, ?)',
        ['g_abort', 'Aborted', 'INR', 'ACTIVE']
      );
      throw new Error('force rollback');
    });
  }, /force rollback/);

  // Simulate full browser reload into a fresh db instance using same storage
  webClient.resetDatabaseClient();
  const db2 = webClient.getDatabase(null, { storage: mockStorage });
  initDatabase(db2);
  const reloadedGroups = cacheRepository(db2).getGroups();
  assert.strictEqual(reloadedGroups.length, 1);
  assert.strictEqual(reloadedGroups[0].id, 'g1');
  assert.strictEqual(queueRepository(db2).getPendingQueueItems().length, 1);

  // Corrupted storage falls back cleanly without throwing
  webClient.resetDatabaseClient();
  mockStorage.setItem(`${webClient.STORAGE_KEY_PREFIX}${webClient.DEFAULT_DB_NAME}`, '{not-valid-json');
  const db3 = webClient.getDatabase(null, { storage: mockStorage });
  assert.doesNotThrow(() => initDatabase(db3));
  assert.strictEqual(cacheRepository(db3).getGroups().length, 0);

  // QuotaExceededError on write falls back to in-memory without failing
  webClient.resetDatabaseClient();
  const failingStorage = {
    getItem: () => null,
    setItem: () => { throw new Error('QuotaExceededError'); },
  };
  const db4 = webClient.getDatabase(null, { storage: failingStorage });
  initDatabase(db4);
  assert.doesNotThrow(() => {
    cacheRepository(db4).upsertGroups([
      { id: 'g_mem', name: 'Memory Only', currency: 'INR', status: 'ACTIVE', createdByUid: 'u1', memberUserIds: ['u1'] },
    ]);
  });
  assert.strictEqual(cacheRepository(db4).getGroups().length, 1);
  webClient.resetDatabaseClient();
});
