const {
  getDatabase,
  assertNonEmptyString,
  assertPositivePaise,
  validateSplitsMap,
  parseJsonColumn,
} = require('./sqliteClient');

const VALID_EXPENSE_SYNC_STATUSES = new Set(['SYNCED', 'PENDING', 'FAILED']);

function normalizeGroupBatchArgs(firstArg, secondArg, thirdArg) {
  if (typeof firstArg === 'string' && Array.isArray(secondArg)) {
    return {
      defaultGroupId: firstArg,
      items: secondArg,
      options: thirdArg && typeof thirdArg === 'object' ? thirdArg : {},
    };
  }
  return {
    defaultGroupId: null,
    items: firstArg,
    options: secondArg && typeof secondArg === 'object' ? secondArg : {},
  };
}

function mapGroupRow(row) {
  return {
    id: row.id,
    name: row.name,
    description: row.description ?? null,
    currency: row.currency || 'INR',
    status: row.status || 'ACTIVE',
    createdByUid: row.created_by_uid ?? null,
    memberUserIds: parseJsonColumn(row.member_user_ids_json, []),
    removedMemberIds: parseJsonColumn(row.removed_member_ids_json, []),
    lastJoinInviteHash: row.last_join_invite_hash ?? null,
    createdAt: row.created_at ?? null,
    updatedAt: row.updated_at ?? null,
  };
}

function mapMemberRow(row) {
  return {
    id: row.id,
    groupId: row.group_id,
    displayName: row.display_name,
    type: row.type || 'REGISTERED',
    userId: row.user_id ?? null,
    role: row.role || 'MEMBER',
    status: row.status || 'ACTIVE',
    createdByUid: row.created_by_uid ?? null,
    joinedAt: row.joined_at ?? null,
    claimedAt: row.claimed_at ?? null,
  };
}

function mapExpenseRow(row) {
  return {
    id: row.id,
    groupId: row.group_id,
    description: row.description,
    amountPaise: row.amount_paise,
    paidByMemberId: row.paid_by_member_id,
    splitType: row.split_type || 'EQUAL',
    participantMemberIds: parseJsonColumn(row.participant_member_ids_json, []),
    splits: parseJsonColumn(row.splits_json, {}),
    category: row.category ?? null,
    expenseDate: row.expense_date,
    notes: row.notes ?? null,
    createdByUid: row.created_by_uid ?? null,
    updatedByUid: row.updated_by_uid ?? null,
    version: row.version ?? 1,
    syncStatus: row.sync_status || 'SYNCED',
    createdAt: row.created_at ?? null,
    updatedAt: row.updated_at ?? null,
    deletedAt: row.deleted_at ?? null,
  };
}

function mapSettlementRow(row) {
  return {
    id: row.id,
    groupId: row.group_id,
    fromMemberId: row.from_member_id,
    toMemberId: row.to_member_id,
    amountPaise: row.amount_paise,
    settlementDate: row.settlement_date,
    notes: row.notes ?? null,
    createdByUid: row.created_by_uid ?? null,
    updatedByUid: row.updated_by_uid ?? null,
    version: row.version ?? 1,
    createdAt: row.created_at ?? null,
    updatedAt: row.updated_at ?? null,
    deletedAt: row.deleted_at ?? null,
  };
}

function mapSyncMetaRow(row) {
  return {
    groupId: row.group_id,
    lastExpensesSyncAt: row.last_expenses_sync_at ?? null,
    lastSettlementsSyncAt: row.last_settlements_sync_at ?? null,
    lastMembersSyncAt: row.last_members_sync_at ?? null,
  };
}

/**
 * Create a SQLite cache repository for groups, members, expenses, settlements, and sync metadata.
 * @param {object} [dbClient]
 */
function cacheRepository(dbClient) {
  const db = getDatabase(dbClient);

  function upsertGroups(groups) {
    if (!Array.isArray(groups)) {
      throw new Error('groups must be an array');
    }
    if (groups.length === 0) return;

    db.withTransactionSync(() => {
      for (const group of groups) {
        if (!group || typeof group !== 'object') {
          throw new Error('Each group item must be an object');
        }
        const id = assertNonEmptyString(group.id, 'group.id');
        const name = assertNonEmptyString(group.name, 'group.name');
        const memberUserIds = Array.isArray(group.memberUserIds) ? group.memberUserIds : [];
        const removedMemberIds = Array.isArray(group.removedMemberIds) ? group.removedMemberIds : [];

        db.runSync(
          `INSERT INTO groups (
            id, name, description, currency, status, created_by_uid,
            member_user_ids_json, removed_member_ids_json, last_join_invite_hash,
            created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            name = excluded.name,
            description = excluded.description,
            currency = excluded.currency,
            status = excluded.status,
            created_by_uid = excluded.created_by_uid,
            member_user_ids_json = excluded.member_user_ids_json,
            removed_member_ids_json = excluded.removed_member_ids_json,
            last_join_invite_hash = excluded.last_join_invite_hash,
            created_at = excluded.created_at,
            updated_at = excluded.updated_at`,
          [
            id,
            name,
            group.description ?? null,
            group.currency || 'INR',
            group.status || 'ACTIVE',
            group.createdByUid ?? null,
            JSON.stringify(memberUserIds),
            JSON.stringify(removedMemberIds),
            group.lastJoinInviteHash ?? null,
            group.createdAt ?? null,
            group.updatedAt ?? null,
          ]
        );
      }
    });
  }

  function upsertMembers(groupIdOrMembers, maybeMembers) {
    const { defaultGroupId, items: members } = normalizeGroupBatchArgs(
      groupIdOrMembers,
      maybeMembers
    );
    if (!Array.isArray(members)) {
      throw new Error('members must be an array');
    }
    if (members.length === 0) return;

    db.withTransactionSync(() => {
      for (const member of members) {
        if (!member || typeof member !== 'object') {
          throw new Error('Each member item must be an object');
        }
        const id = assertNonEmptyString(member.id ?? member.memberId, 'member.id');
        const groupId = assertNonEmptyString(member.groupId ?? defaultGroupId, 'member.groupId');
        const displayName = assertNonEmptyString(member.displayName, 'member.displayName');

        db.runSync(
          `INSERT INTO group_members (
            id, group_id, display_name, type, user_id, role, status,
            created_by_uid, joined_at, claimed_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            group_id = excluded.group_id,
            display_name = excluded.display_name,
            type = excluded.type,
            user_id = excluded.user_id,
            role = excluded.role,
            status = excluded.status,
            created_by_uid = excluded.created_by_uid,
            joined_at = excluded.joined_at,
            claimed_at = excluded.claimed_at`,
          [
            id,
            groupId,
            displayName,
            member.type || 'REGISTERED',
            member.userId ?? null,
            member.role || 'MEMBER',
            member.status || 'ACTIVE',
            member.createdByUid ?? null,
            member.joinedAt ?? null,
            member.claimedAt ?? null,
          ]
        );
      }
    });
  }

  function upsertExpenses(groupIdOrExpenses, maybeExpensesOrOptions, maybeOptions) {
    const { defaultGroupId, items: expenses, options } = normalizeGroupBatchArgs(
      groupIdOrExpenses,
      maybeExpensesOrOptions,
      maybeOptions
    );
    if (!Array.isArray(expenses)) {
      throw new Error('expenses must be an array');
    }
    if (expenses.length === 0) return;

    const overwritePending = Boolean(options && options.overwritePending);

    db.withTransactionSync(() => {
      for (const expense of expenses) {
        if (!expense || typeof expense !== 'object') {
          throw new Error('Each expense item must be an object');
        }
        const id = assertNonEmptyString(expense.id, 'expense.id');
        const groupId = assertNonEmptyString(expense.groupId ?? defaultGroupId, 'expense.groupId');
        const description = assertNonEmptyString(expense.description, 'expense.description');
        const amountPaise = assertPositivePaise(expense.amountPaise, 'expense.amountPaise');
        const paidByMemberId = assertNonEmptyString(
          expense.paidByMemberId,
          'expense.paidByMemberId'
        );
        const expenseDate = assertNonEmptyString(expense.expenseDate, 'expense.expenseDate');

        const splits = validateSplitsMap(expense.splits);

        const participantMemberIds = Array.isArray(expense.participantMemberIds)
          ? expense.participantMemberIds
          : Object.keys(splits);

        const syncStatus = expense.syncStatus || 'SYNCED';
        if (!VALID_EXPENSE_SYNC_STATUSES.has(syncStatus)) {
          throw new Error(`Invalid expense syncStatus: ${String(syncStatus)}`);
        }

        // Preserve unsynced local PENDING/FAILED rows against passive SYNCED cloud refreshes
        if (syncStatus === 'SYNCED' && !overwritePending) {
          const existingRows = db.getAllSync('SELECT sync_status FROM expenses WHERE id = ?', [id]);
          if (
            existingRows.length > 0 &&
            (existingRows[0].sync_status === 'PENDING' || existingRows[0].sync_status === 'FAILED')
          ) {
            continue;
          }
        }

        const version = Number.isSafeInteger(expense.version) ? expense.version : 1;

        db.runSync(
          `INSERT INTO expenses (
            id, group_id, description, amount_paise, paid_by_member_id,
            split_type, participant_member_ids_json, splits_json, category,
            expense_date, notes, created_by_uid, updated_by_uid, version,
            sync_status, created_at, updated_at, deleted_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            group_id = excluded.group_id,
            description = excluded.description,
            amount_paise = excluded.amount_paise,
            paid_by_member_id = excluded.paid_by_member_id,
            split_type = excluded.split_type,
            participant_member_ids_json = excluded.participant_member_ids_json,
            splits_json = excluded.splits_json,
            category = excluded.category,
            expense_date = excluded.expense_date,
            notes = excluded.notes,
            created_by_uid = excluded.created_by_uid,
            updated_by_uid = excluded.updated_by_uid,
            version = excluded.version,
            sync_status = excluded.sync_status,
            created_at = excluded.created_at,
            updated_at = excluded.updated_at,
            deleted_at = excluded.deleted_at`,
          [
            id,
            groupId,
            description,
            amountPaise,
            paidByMemberId,
            expense.splitType || 'EQUAL',
            JSON.stringify(participantMemberIds),
            JSON.stringify(splits),
            expense.category ?? null,
            expenseDate,
            expense.notes ?? null,
            expense.createdByUid ?? null,
            expense.updatedByUid ?? null,
            version,
            syncStatus,
            expense.createdAt ?? null,
            expense.updatedAt ?? null,
            expense.deletedAt ?? null,
          ]
        );
      }
    });
  }

  function upsertSettlements(groupIdOrSettlements, maybeSettlements) {
    const { defaultGroupId, items: settlements } = normalizeGroupBatchArgs(
      groupIdOrSettlements,
      maybeSettlements
    );
    if (!Array.isArray(settlements)) {
      throw new Error('settlements must be an array');
    }
    if (settlements.length === 0) return;

    db.withTransactionSync(() => {
      for (const settlement of settlements) {
        if (!settlement || typeof settlement !== 'object') {
          throw new Error('Each settlement item must be an object');
        }
        const id = assertNonEmptyString(settlement.id, 'settlement.id');
        const groupId = assertNonEmptyString(
          settlement.groupId ?? defaultGroupId,
          'settlement.groupId'
        );
        const fromMemberId = assertNonEmptyString(
          settlement.fromMemberId,
          'settlement.fromMemberId'
        );
        const toMemberId = assertNonEmptyString(settlement.toMemberId, 'settlement.toMemberId');
        const amountPaise = assertPositivePaise(settlement.amountPaise, 'settlement.amountPaise');
        const settlementDate = assertNonEmptyString(
          settlement.settlementDate,
          'settlement.settlementDate'
        );
        const version = Number.isSafeInteger(settlement.version) ? settlement.version : 1;

        db.runSync(
          `INSERT INTO settlements (
            id, group_id, from_member_id, to_member_id, amount_paise,
            settlement_date, notes, created_by_uid, updated_by_uid, version,
            created_at, updated_at, deleted_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            group_id = excluded.group_id,
            from_member_id = excluded.from_member_id,
            to_member_id = excluded.to_member_id,
            amount_paise = excluded.amount_paise,
            settlement_date = excluded.settlement_date,
            notes = excluded.notes,
            created_by_uid = excluded.created_by_uid,
            updated_by_uid = excluded.updated_by_uid,
            version = excluded.version,
            created_at = excluded.created_at,
            updated_at = excluded.updated_at,
            deleted_at = excluded.deleted_at`,
          [
            id,
            groupId,
            fromMemberId,
            toMemberId,
            amountPaise,
            settlementDate,
            settlement.notes ?? null,
            settlement.createdByUid ?? null,
            settlement.updatedByUid ?? null,
            version,
            settlement.createdAt ?? null,
            settlement.updatedAt ?? null,
            settlement.deletedAt ?? null,
          ]
        );
      }
    });
  }

  function getGroups() {
    const rows = db.getAllSync(
      'SELECT * FROM groups ORDER BY updated_at DESC, created_at DESC, id ASC'
    );
    return rows.map(mapGroupRow);
  }

  function getGroupMembers(groupId) {
    assertNonEmptyString(groupId, 'groupId');
    const rows = db.getAllSync(
      'SELECT * FROM group_members WHERE group_id = ? ORDER BY joined_at ASC, display_name ASC, id ASC',
      [groupId]
    );
    return rows.map(mapMemberRow);
  }

  function getExpensesPage(groupId, { limit = 20, offset = 0, category = null } = {}) {
    assertNonEmptyString(groupId, 'groupId');
    if (!Number.isSafeInteger(limit) || limit < 0) {
      throw new Error(`limit must be a non-negative integer, received: ${String(limit)}`);
    }
    if (!Number.isSafeInteger(offset) || offset < 0) {
      throw new Error(`offset must be a non-negative integer, received: ${String(offset)}`);
    }

    const hasCategory = typeof category === 'string' && category.trim().length > 0;
    const rows = hasCategory
      ? db.getAllSync(
          `SELECT * FROM expenses
           WHERE group_id = ? AND deleted_at IS NULL AND category = ?
           ORDER BY expense_date DESC, created_at DESC, id DESC
           LIMIT ? OFFSET ?`,
          [groupId, category, limit, offset]
        )
      : db.getAllSync(
          `SELECT * FROM expenses
           WHERE group_id = ? AND deleted_at IS NULL
           ORDER BY expense_date DESC, created_at DESC, id DESC
           LIMIT ? OFFSET ?`,
          [groupId, limit, offset]
        );

    return rows.map(mapExpenseRow);
  }

  function getAllActiveExpenses(groupId) {
    assertNonEmptyString(groupId, 'groupId');
    const rows = db.getAllSync(
      `SELECT * FROM expenses
       WHERE group_id = ? AND deleted_at IS NULL
       ORDER BY expense_date DESC, created_at DESC, id DESC`,
      [groupId]
    );
    return rows.map(mapExpenseRow);
  }

  function getAllActiveSettlements(groupId) {
    assertNonEmptyString(groupId, 'groupId');
    const rows = db.getAllSync(
      `SELECT * FROM settlements
       WHERE group_id = ? AND deleted_at IS NULL
       ORDER BY settlement_date DESC, created_at DESC, id DESC`,
      [groupId]
    );
    return rows.map(mapSettlementRow);
  }

  function getSyncMeta(groupId) {
    assertNonEmptyString(groupId, 'groupId');
    const rows = db.getAllSync('SELECT * FROM sync_meta WHERE group_id = ?', [groupId]);
    if (rows.length === 0) {
      return null;
    }
    return mapSyncMetaRow(rows[0]);
  }

  function setSyncMeta(groupId, meta = {}) {
    assertNonEmptyString(groupId, 'groupId');
    if (!meta || typeof meta !== 'object') {
      throw new Error('meta must be an object');
    }

    let next = null;
    db.withTransactionSync(() => {
      const existing = getSyncMeta(groupId);
      next = {
        groupId,
        lastExpensesSyncAt:
          meta.lastExpensesSyncAt !== undefined
            ? meta.lastExpensesSyncAt
            : existing
              ? existing.lastExpensesSyncAt
              : null,
        lastSettlementsSyncAt:
          meta.lastSettlementsSyncAt !== undefined
            ? meta.lastSettlementsSyncAt
            : existing
              ? existing.lastSettlementsSyncAt
              : null,
        lastMembersSyncAt:
          meta.lastMembersSyncAt !== undefined
            ? meta.lastMembersSyncAt
            : existing
              ? existing.lastMembersSyncAt
              : null,
      };

      db.runSync(
        `INSERT INTO sync_meta (
          group_id, last_expenses_sync_at, last_settlements_sync_at, last_members_sync_at
        ) VALUES (?, ?, ?, ?)
        ON CONFLICT(group_id) DO UPDATE SET
          last_expenses_sync_at = excluded.last_expenses_sync_at,
          last_settlements_sync_at = excluded.last_settlements_sync_at,
          last_members_sync_at = excluded.last_members_sync_at`,
        [
          next.groupId,
          next.lastExpensesSyncAt ?? null,
          next.lastSettlementsSyncAt ?? null,
          next.lastMembersSyncAt ?? null,
        ]
      );
    });
    return next;
  }

  function removeGroupCache(groupId, { forceClearQueue = false } = {}) {
    assertNonEmptyString(groupId, 'groupId');

    let result = null;
    db.withTransactionSync(() => {
      const unsyncedQueueRows = forceClearQueue
        ? []
        : db.getAllSync(
            "SELECT id FROM sync_queue WHERE group_id = ? AND status IN ('PENDING', 'SYNCING', 'FAILED')",
            [groupId]
          );

      db.runSync('DELETE FROM groups WHERE id = ?', [groupId]);
      db.runSync('DELETE FROM group_members WHERE group_id = ?', [groupId]);
      db.runSync('DELETE FROM settlements WHERE group_id = ?', [groupId]);
      db.runSync('DELETE FROM sync_meta WHERE group_id = ?', [groupId]);

      if (forceClearQueue || unsyncedQueueRows.length === 0) {
        db.runSync('DELETE FROM expenses WHERE group_id = ?', [groupId]);
        db.runSync('DELETE FROM sync_queue WHERE group_id = ?', [groupId]);
      } else {
        db.runSync('DELETE FROM expenses WHERE group_id = ? AND sync_status = ?', [
          groupId,
          'SYNCED',
        ]);
        db.runSync('DELETE FROM sync_queue WHERE group_id = ? AND status = ?', [
          groupId,
          'SYNCED',
        ]);
      }

      result = {
        groupId,
        removed: true,
        preservedQueueCount: unsyncedQueueRows.length,
      };
    });
    return result;
  }

  return {
    upsertGroups,
    upsertMembers,
    upsertExpenses,
    upsertSettlements,
    getGroups,
    getGroupMembers,
    getExpensesPage,
    getAllActiveExpenses,
    getAllActiveSettlements,
    getSyncMeta,
    setSyncMeta,
    removeGroupCache,
  };
}

module.exports = {
  cacheRepository,
};
