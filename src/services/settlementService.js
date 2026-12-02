const {
  ConflictError,
  LockedRecordError,
  OfflineError,
  ValidationError,
  PermissionError,
  EXPENSE_FIRESTORE_KEYS,
  assertNonEmptyString,
  assertPositivePaise,
  normalizeTimestampValue,
  resolveCloudTimestamp,
  resolveFirebaseDeps,
  resolveOptionalCacheRepo,
  requireFirestoreTransaction,
  collectRemovedMemberSet,
} = require('./expenseService');
const { generateUuidV4 } = require('../utils/cryptoUtils');
const { formatIsoDate } = require('../utils/dateUtils');
const {
  setGroupSettlements,
  upsertSettlementLocal,
} = require('../redux/slices/ledgerSlice');

function findSettlementRemovedMemberRefs(settlement, removedSet) {
  if (!settlement || !removedSet || removedSet.size === 0) {
    return [];
  }
  const matched = [];
  if (typeof settlement.fromMemberId === 'string' && removedSet.has(settlement.fromMemberId)) {
    matched.push(settlement.fromMemberId);
  }
  if (
    typeof settlement.toMemberId === 'string' &&
    settlement.toMemberId !== settlement.fromMemberId &&
    removedSet.has(settlement.toMemberId)
  ) {
    matched.push(settlement.toMemberId);
  }
  return matched;
}

/**
 * Create a Settlement service with injectable Firestore, SQLite, clock, and UUID dependencies.
 * Settlements are strictly online-only ledger records.
 * @param {object} [deps]
 */
function createSettlementService(deps = {}) {
  function getNowIso() {
    return typeof deps.nowIso === 'function' ? deps.nowIso() : new Date().toISOString();
  }

  function nextUuid() {
    return (deps.generateUuidV4 || generateUuidV4)();
  }

  async function recordSettlement(params = {}) {
    const {
      groupId,
      payload,
      currentUid,
      isOnline = true,
      dbClient,
      firestoreClient,
      cacheRepo: overrideCacheRepo,
      dispatch,
      groupRemovedMemberIds,
    } = params || {};

    if (isOnline === false) {
      throw new OfflineError('Recording a settlement requires an online connection.');
    }

    const input = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : params;
    const gid = assertNonEmptyString(groupId ?? input.groupId, 'groupId');
    const uid = assertNonEmptyString(currentUid, 'currentUid');
    const fromMemberId = assertNonEmptyString(input.fromMemberId, 'fromMemberId');
    const toMemberId = assertNonEmptyString(input.toMemberId, 'toMemberId');

    if (fromMemberId === toMemberId) {
      throw new ValidationError('fromMemberId and toMemberId must be different members');
    }

    const amountPaise = assertPositivePaise(input.amountPaise, 'amountPaise');
    const settlementDate =
      input.settlementDate !== undefined && input.settlementDate !== null
        ? assertNonEmptyString(input.settlementDate, 'settlementDate')
        : formatIsoDate();
    const notes = typeof input.notes === 'string' ? input.notes.trim() : '';

    const settlementId =
      typeof input.id === 'string' && input.id.trim().length > 0 ? input.id.trim() : nextUuid();

    const preCheckRemovedSet = collectRemovedMemberSet(
      groupRemovedMemberIds,
      input.groupRemovedMemberIds
    );
    const preCheckRefs = findSettlementRemovedMemberRefs(
      { fromMemberId, toMemberId },
      preCheckRemovedSet
    );
    if (preCheckRefs.length > 0) {
      throw new ValidationError(
        `Cannot record settlement referencing removed member(s): ${preCheckRefs.join(', ')}`
      );
    }

    const fb = resolveFirebaseDeps(deps, firestoreClient, EXPENSE_FIRESTORE_KEYS);
    const db = requireFirestoreTransaction(fb);
    const nowIso = getNowIso();
    const cloudNow = resolveCloudTimestamp(fb.serverTimestamp, nowIso);

    const core = {
      id: settlementId,
      groupId: gid,
      fromMemberId,
      toMemberId,
      amountPaise,
      settlementDate,
      notes,
      createdByUid: uid,
      updatedByUid: uid,
      version: 1,
      deletedAt: null,
    };

    await fb.runTransaction(db, async (transaction) => {
      const groupRef = fb.doc(db, 'groups', gid);
      const settlementRef = fb.doc(db, 'groups', gid, 'settlements', settlementId);

      const groupSnap = await transaction.get(groupRef);
      const existingSnap = await transaction.get(settlementRef);

      if (!groupSnap || typeof groupSnap.exists !== 'function' || !groupSnap.exists()) {
        throw new ValidationError(`Group not found: ${gid}`);
      }

      const groupData = groupSnap.data ? groupSnap.data() : {};
      if (groupData.status !== 'ACTIVE') {
        throw new ValidationError('Cannot record settlement in an archived group');
      }
      if (Array.isArray(groupData.memberUserIds) && !groupData.memberUserIds.includes(uid)) {
        throw new PermissionError('Only active group members can record settlements');
      }
      const cloudRemovedSet = collectRemovedMemberSet(
        groupRemovedMemberIds,
        input.groupRemovedMemberIds,
        groupData.removedMemberIds
      );
      const cloudRefs = findSettlementRemovedMemberRefs(
        { fromMemberId, toMemberId },
        cloudRemovedSet
      );
      if (cloudRefs.length > 0) {
        throw new ValidationError(
          `Cannot record settlement referencing removed member(s): ${cloudRefs.join(', ')}`
        );
      }

      if (existingSnap && typeof existingSnap.exists === 'function' && existingSnap.exists()) {
        throw new ConflictError(`Settlement already exists in cloud: ${settlementId}`, {
          expectedVersion: 0,
          actualVersion: existingSnap.data ? existingSnap.data()?.version : 1,
          cloudRecord: existingSnap.data ? existingSnap.data() : undefined,
        });
      }

      transaction.set(settlementRef, {
        ...core,
        createdAt: cloudNow,
        updatedAt: cloudNow,
      });
    });

    const localSettlement = {
      ...core,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const cacheRepo = resolveOptionalCacheRepo(deps, overrideCacheRepo, dbClient);
    if (cacheRepo) {
      cacheRepo.upsertSettlements(gid, [localSettlement]);
    }
    if (typeof dispatch === 'function') {
      dispatch(upsertSettlementLocal({ groupId: gid, settlement: localSettlement }));
    }

    return localSettlement;
  }

  async function softDeleteSettlement({
    groupId,
    settlementId,
    expectedVersion,
    currentUid,
    isAdmin,
    groupRemovedMemberIds = [],
    isOnline = true,
    dbClient,
    firestoreClient,
    cacheRepo: overrideCacheRepo,
    dispatch,
  }) {
    if (isOnline === false) {
      throw new OfflineError('Deleting a settlement requires an online connection.');
    }

    const gid = assertNonEmptyString(groupId, 'groupId');
    const sid = assertNonEmptyString(settlementId, 'settlementId');
    const uid = assertNonEmptyString(currentUid, 'currentUid');

    if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
      throw new ValidationError(
        `expectedVersion must be a positive integer, received: ${String(expectedVersion)}`
      );
    }

    const fb = resolveFirebaseDeps(deps, firestoreClient, EXPENSE_FIRESTORE_KEYS);
    const db = requireFirestoreTransaction(fb);
    const nowIso = getNowIso();
    const cloudNow = resolveCloudTimestamp(fb.serverTimestamp, nowIso);

    const updatedLocal = await fb.runTransaction(db, async (transaction) => {
      const settlementRef = fb.doc(db, 'groups', gid, 'settlements', sid);
      const groupRef = fb.doc(db, 'groups', gid);

      const settlementSnap = await transaction.get(settlementRef);
      const groupSnap = await transaction.get(groupRef);

      if (!settlementSnap || typeof settlementSnap.exists !== 'function' || !settlementSnap.exists()) {
        throw new ValidationError(`Settlement not found: ${sid}`);
      }

      const cloud = settlementSnap.data ? settlementSnap.data() : {};
      const groupData =
        groupSnap && typeof groupSnap.exists === 'function' && groupSnap.exists() && groupSnap.data
          ? groupSnap.data()
          : null;

      if (groupData) {
        if (groupData.status !== 'ACTIVE') {
          throw new ValidationError('Cannot delete settlement in an archived group');
        }
        if (Array.isArray(groupData.memberUserIds) && !groupData.memberUserIds.includes(uid)) {
          throw new PermissionError('Only active group members can delete settlements');
        }
      }

      const effectiveIsAdmin =
        isAdmin !== undefined
          ? Boolean(isAdmin)
          : Boolean(groupData && Array.isArray(groupData.adminUserIds) && groupData.adminUserIds.includes(uid));

      if (cloud.createdByUid !== uid && !effectiveIsAdmin) {
        throw new PermissionError('Only the settlement creator or a group admin can delete this settlement');
      }

      const cloudVersion = Number.isSafeInteger(cloud.version) ? cloud.version : 1;
      if (cloudVersion !== expectedVersion) {
        throw new ConflictError(undefined, {
          expectedVersion,
          actualVersion: cloudVersion,
          cloudRecord: cloud,
        });
      }

      const removedSet = collectRemovedMemberSet(
        groupRemovedMemberIds,
        groupData && groupData.removedMemberIds
      );
      const removedRefs = findSettlementRemovedMemberRefs(cloud, removedSet);
      if (removedRefs.length > 0) {
        throw new LockedRecordError(undefined, { removedMemberIds: removedRefs });
      }

      const nextVersion = expectedVersion + 1;
      transaction.update(settlementRef, {
        deletedAt: cloudNow,
        updatedByUid: uid,
        updatedAt: cloudNow,
        version: nextVersion,
      });

      return {
        id: cloud.id || sid,
        groupId: cloud.groupId || gid,
        fromMemberId: cloud.fromMemberId,
        toMemberId: cloud.toMemberId,
        amountPaise: cloud.amountPaise,
        settlementDate: cloud.settlementDate,
        notes: cloud.notes ?? '',
        createdByUid: cloud.createdByUid ?? null,
        updatedByUid: uid,
        version: nextVersion,
        createdAt: normalizeTimestampValue(cloud.createdAt) || nowIso,
        updatedAt: nowIso,
        deletedAt: nowIso,
      };
    });

    const cacheRepo = resolveOptionalCacheRepo(deps, overrideCacheRepo, dbClient);
    if (cacheRepo) {
      cacheRepo.upsertSettlements(gid, [updatedLocal]);
      if (typeof dispatch === 'function') {
        dispatch(
          setGroupSettlements({
            groupId: gid,
            settlements: cacheRepo.getAllActiveSettlements(gid),
          })
        );
      }
    } else if (typeof dispatch === 'function') {
      dispatch(upsertSettlementLocal({ groupId: gid, settlement: updatedLocal }));
    }

    return updatedLocal;
  }

  return {
    recordSettlement,
    softDeleteSettlement,
  };
}

const defaultSettlementService = createSettlementService();

module.exports = {
  ConflictError,
  LockedRecordError,
  OfflineError,
  ValidationError,
  PermissionError,
  createSettlementService,
  recordSettlement: defaultSettlementService.recordSettlement,
  softDeleteSettlement: defaultSettlementService.softDeleteSettlement,
};
