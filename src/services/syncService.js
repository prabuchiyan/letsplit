const {
  assertNonEmptyString,
  normalizeTimestampValue,
  resolveCloudTimestamp,
  resolveFirebaseDeps,
  resolveRequiredCacheRepo,
  resolveRequiredQueueRepo,
  requireFirestoreTransaction,
  collectRemovedMemberSet,
  findExpenseRemovedMemberRefs,
  buildValidatedExpenseBase,
} = require('./expenseService');
const {
  setGroups,
  upsertGroup,
  removeGroup,
  setGroupMembers,
} = require('../redux/slices/groupsSlice');
const { setGroupExpenses, setGroupSettlements } = require('../redux/slices/ledgerSlice');
const { setSyncStatus } = require('../redux/slices/syncSlice');

const SYNC_FIRESTORE_KEYS = [
  'doc',
  'collection',
  'getDoc',
  'getDocs',
  'runTransaction',
  'onSnapshot',
  'query',
  'where',
  'serverTimestamp',
  'Timestamp',
];

function toEpochMs(value) {
  const iso = normalizeTimestampValue(value);
  if (!iso) return NaN;
  return Date.parse(iso);
}

function pickLaterTimestamp(currentMaxIso, candidateRaw) {
  const candidateIso = normalizeTimestampValue(candidateRaw);
  if (!candidateIso) return currentMaxIso || null;
  if (!currentMaxIso) return candidateIso;

  const currentMs = Date.parse(currentMaxIso);
  const candidateMs = Date.parse(candidateIso);
  if (Number.isFinite(currentMs) && Number.isFinite(candidateMs)) {
    return candidateMs >= currentMs ? candidateIso : currentMaxIso;
  }
  return candidateIso > currentMaxIso ? candidateIso : currentMaxIso;
}

function findMaxUpdatedAt(items, initialMax = null) {
  let maxIso = initialMax;
  for (const item of items) {
    maxIso = pickLaterTimestamp(maxIso, item && item.updatedAt);
  }
  return maxIso;
}

function normalizeGroupDoc(docSnap) {
  const data = docSnap && typeof docSnap.data === 'function' ? docSnap.data() : {};
  return {
    id: data.id || docSnap.id,
    name: data.name || 'Unnamed Group',
    description: data.description ?? '',
    currency: data.currency || 'INR',
    status: data.status || 'ACTIVE',
    createdByUid: data.createdByUid ?? null,
    memberUserIds: Array.isArray(data.memberUserIds) ? [...data.memberUserIds] : [],
    adminUserIds: Array.isArray(data.adminUserIds) ? [...data.adminUserIds] : [],
    removedMemberIds: Array.isArray(data.removedMemberIds) ? [...data.removedMemberIds] : [],
    lastJoinInviteHash: data.lastJoinInviteHash ?? null,
    createdAt: normalizeTimestampValue(data.createdAt),
    updatedAt: normalizeTimestampValue(data.updatedAt),
  };
}

function normalizeMemberDoc(docSnap, groupId) {
  const data = docSnap && typeof docSnap.data === 'function' ? docSnap.data() : {};
  return {
    id: data.id || docSnap.id,
    groupId: data.groupId || groupId,
    displayName: data.displayName || docSnap.id,
    type: data.type || 'REGISTERED',
    userId: data.userId ?? null,
    role: data.role || 'MEMBER',
    status: data.status || 'ACTIVE',
    createdByUid: data.createdByUid ?? null,
    joinedAt: normalizeTimestampValue(data.joinedAt),
    claimedAt: normalizeTimestampValue(data.claimedAt),
    updatedAt: normalizeTimestampValue(data.updatedAt),
  };
}

function normalizeExpenseDoc(docSnap, groupId) {
  const data = docSnap && typeof docSnap.data === 'function' ? docSnap.data() : {};
  const splits = data.splits && typeof data.splits === 'object' ? { ...data.splits } : {};
  const participantMemberIds = Array.isArray(data.participantMemberIds)
    ? [...data.participantMemberIds]
    : Object.keys(splits);
  return {
    id: data.id || docSnap.id,
    groupId: data.groupId || groupId,
    description: data.description || '',
    amountPaise: data.amountPaise,
    paidByMemberId: data.paidByMemberId,
    splitType: data.splitType || 'EQUAL',
    participantMemberIds,
    splits,
    category: data.category ?? '',
    expenseDate: data.expenseDate,
    notes: data.notes ?? '',
    createdByUid: data.createdByUid ?? null,
    updatedByUid: data.updatedByUid ?? null,
    version: Number.isSafeInteger(data.version) ? data.version : 1,
    syncStatus: 'SYNCED',
    createdAt: normalizeTimestampValue(data.createdAt),
    updatedAt: normalizeTimestampValue(data.updatedAt),
    deletedAt: normalizeTimestampValue(data.deletedAt),
  };
}

function normalizeSettlementDoc(docSnap, groupId) {
  const data = docSnap && typeof docSnap.data === 'function' ? docSnap.data() : {};
  return {
    id: data.id || docSnap.id,
    groupId: data.groupId || groupId,
    fromMemberId: data.fromMemberId,
    toMemberId: data.toMemberId,
    amountPaise: data.amountPaise,
    settlementDate: data.settlementDate,
    notes: data.notes ?? '',
    createdByUid: data.createdByUid ?? null,
    updatedByUid: data.updatedByUid ?? null,
    version: Number.isSafeInteger(data.version) ? data.version : 1,
    createdAt: normalizeTimestampValue(data.createdAt),
    updatedAt: normalizeTimestampValue(data.updatedAt),
    deletedAt: normalizeTimestampValue(data.deletedAt),
  };
}

function safeCallUnsubscribe(fn) {
  if (typeof fn === 'function') {
    fn();
  }
}

const activeGroupDetachCallbacks = new Map();

function registerGroupDetachHandler(groupId, fn) {
  if (typeof groupId !== 'string' || !groupId || typeof fn !== 'function') {
    return () => {};
  }
  let callbacks = activeGroupDetachCallbacks.get(groupId);
  if (!callbacks) {
    callbacks = new Set();
    activeGroupDetachCallbacks.set(groupId, callbacks);
  }
  callbacks.add(fn);
  return () => {
    const existing = activeGroupDetachCallbacks.get(groupId);
    if (!existing) return;
    existing.delete(fn);
    if (existing.size === 0) {
      activeGroupDetachCallbacks.delete(groupId);
    }
  };
}

/**
 * Unsubscribe any active subcollection listeners for a group (e.g. before delete or leave)
 * so deleting the parent group doc does not race into subcollection PERMISSION_DENIED errors.
 * @param {string} groupId
 */
function detachGroupSyncListeners(groupId) {
  if (typeof groupId !== 'string' || !groupId) return () => {};
  const callbacks = activeGroupDetachCallbacks.get(groupId);
  if (!callbacks) return () => {};
  const restoreFns = [];
  for (const fn of Array.from(callbacks)) {
    try {
      const restore = fn();
      if (typeof restore === 'function') {
        restoreFns.push(restore);
      }
    } catch (_err) {
      // Ignore unsubscribe cleanup failures during leave/delete transitions.
    }
  }
  return function restoreDetachedListeners() {
    for (const restore of restoreFns) {
      try {
        restore();
      } catch (_err) {
        // Ignore rollback errors if sync service already unsubscribed.
      }
    }
  };
}

/**
 * Create a Sync service managing idempotent offline queue flushing and Firestore delta listeners.
 * @param {object} [deps]
 */
function createSyncService(deps = {}) {
  function getNowIso() {
    return typeof deps.nowIso === 'function' ? deps.nowIso() : new Date().toISOString();
  }

  function dispatchQueueCounts(dispatch, queueRepo, extra = {}) {
    if (typeof dispatch !== 'function') return;
    const counts = queueRepo.hasUnsyncedItems();
    dispatch(
      setSyncStatus({
        pendingCount: Number(counts.pendingCount || 0),
        failedCount: Number(counts.failedCount || 0),
        ...extra,
      })
    );
  }

  async function flushOfflineQueue({
    dbClient,
    firestoreClient,
    includeFailed = false,
    dispatch,
    currentUid,
    cacheRepo: overrideCacheRepo,
    queueRepo: overrideQueueRepo,
  } = {}) {
    const cacheRepo = resolveRequiredCacheRepo(deps, overrideCacheRepo, dbClient);
    const queueRepo = resolveRequiredQueueRepo(deps, overrideQueueRepo, dbClient);
    const fb = resolveFirebaseDeps(deps, firestoreClient, SYNC_FIRESTORE_KEYS);
    const db = requireFirestoreTransaction(fb);

    const items = queueRepo.getPendingQueueItems({ includeFailed });
    const initialCounts = queueRepo.hasUnsyncedItems();

    if (typeof dispatch === 'function' && items.length > 0) {
      dispatch(
        setSyncStatus({
          status: 'SYNCING',
          pendingCount: Number(initialCounts.pendingCount || 0),
          failedCount: Number(initialCounts.failedCount || 0),
          lastError: null,
        })
      );
    }

    let syncedCount = 0;
    let alreadySyncedCount = 0;
    let failedCount = 0;
    let lastErrorMessage = null;
    const results = [];

    for (const item of items) {
      const expenseId = item.entityId || (item.payload && item.payload.id);
      const groupId = item.groupId || (item.payload && item.payload.groupId);

      if (item.entityType !== 'EXPENSE' || !expenseId || !groupId) {
        const unsupportedErr = `Unsupported or malformed sync queue item: ${String(item.id)}`;
        queueRepo.markQueueItemStatus(item.id, 'FAILED', unsupportedErr);
        failedCount += 1;
        lastErrorMessage = unsupportedErr;
        results.push({ queueId: item.id, expenseId, groupId, status: 'FAILED', error: unsupportedErr });
        continue;
      }

      queueRepo.markQueueItemStatus(item.id, 'SYNCING', item.lastError ?? null);

      try {
        const nowIso = getNowIso();
        const cloudNow = resolveCloudTimestamp(fb.serverTimestamp, nowIso);

        const txOutcome = await fb.runTransaction(db, async (transaction) => {
          const expenseRef = fb.doc(db, 'groups', groupId, 'expenses', expenseId);
          const groupRef = fb.doc(db, 'groups', groupId);

          const existingSnap = await transaction.get(expenseRef);
          const groupSnap = await transaction.get(groupRef);

          if (existingSnap && typeof existingSnap.exists === 'function' && existingSnap.exists()) {
            return { deduplicated: true };
          }

          if (!groupSnap || typeof groupSnap.exists !== 'function' || !groupSnap.exists()) {
            throw new Error(`Target group no longer exists: ${groupId}`);
          }

          const groupData = groupSnap.data ? groupSnap.data() : {};
          if (groupData.status !== 'ACTIVE') {
            throw new Error(`Group ${groupId} is ${groupData.status || 'ARCHIVED'} and read-only`);
          }

          const actorUid =
            (item.payload && item.payload.createdByUid) ||
            currentUid ||
            (fb.auth && fb.auth.currentUser && fb.auth.currentUser.uid) ||
            null;

          if (
            !actorUid ||
            !Array.isArray(groupData.memberUserIds) ||
            !groupData.memberUserIds.includes(actorUid)
          ) {
            throw new Error('permission-denied: User is no longer an active member of this group');
          }

          const rawPayload =
            item.payload &&
            !item.payload.participantMemberIds &&
            item.payload.splits &&
            typeof item.payload.splits === 'object'
              ? { ...item.payload, participantMemberIds: Object.keys(item.payload.splits) }
              : item.payload;

          const expenseCore = buildValidatedExpenseBase({
            groupId,
            payload: rawPayload,
            currentUid: actorUid,
            id: expenseId,
          });

          const removedRefs = findExpenseRemovedMemberRefs(
            expenseCore,
            collectRemovedMemberSet(groupData.removedMemberIds)
          );
          if (removedRefs.length > 0) {
            throw new Error(
              `Expense references removed member(s): ${removedRefs.join(', ')}`
            );
          }

          transaction.set(expenseRef, {
            ...expenseCore,
            createdAt: cloudNow,
            updatedAt: cloudNow,
          });

          return { deduplicated: false };
        });

        queueRepo.markExpenseSynced(expenseId);
        syncedCount += 1;
        if (txOutcome && txOutcome.deduplicated) {
          alreadySyncedCount += 1;
        }

        if (typeof dispatch === 'function') {
          dispatch(
            setGroupExpenses({
              groupId,
              expenses: cacheRepo.getAllActiveExpenses(groupId),
            })
          );
        }

        results.push({
          queueId: item.id,
          expenseId,
          groupId,
          status: 'SYNCED',
          deduplicated: Boolean(txOutcome && txOutcome.deduplicated),
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        queueRepo.markQueueItemStatus(item.id, 'FAILED', message);
        failedCount += 1;
        lastErrorMessage = message;

        if (typeof dispatch === 'function') {
          dispatch(
            setGroupExpenses({
              groupId,
              expenses: cacheRepo.getAllActiveExpenses(groupId),
            })
          );
        }

        results.push({
          queueId: item.id,
          expenseId,
          groupId,
          status: 'FAILED',
          error: message,
        });
      }
    }

    const finalCounts = queueRepo.hasUnsyncedItems();
    const finalStatus = Number(finalCounts.failedCount || 0) > 0 ? 'ERROR' : 'IDLE';
    if (typeof dispatch === 'function') {
      dispatch(
        setSyncStatus({
          status: finalStatus,
          pendingCount: Number(finalCounts.pendingCount || 0),
          failedCount: Number(finalCounts.failedCount || 0),
          lastSyncedAt:
            syncedCount > 0 || (items.length === 0 && Number(finalCounts.failedCount || 0) === 0)
              ? getNowIso()
              : undefined,
          lastError: lastErrorMessage,
        })
      );
    }

    return {
      processedCount: items.length,
      syncedCount,
      alreadySyncedCount,
      failedCount,
      pendingCount: Number(finalCounts.pendingCount || 0),
      totalFailedCount: Number(finalCounts.failedCount || 0),
      results,
    };
  }

  function startGroupDeltaSync({
    uid,
    dbClient,
    dispatch,
    firestoreClient,
    onError,
    cacheRepo: overrideCacheRepo,
    queueRepo: overrideQueueRepo,
  }) {
    const targetUid = assertNonEmptyString(uid, 'uid');
    const cacheRepo = resolveRequiredCacheRepo(deps, overrideCacheRepo, dbClient);
    const queueRepo = resolveRequiredQueueRepo(deps, overrideQueueRepo, dbClient);
    const fb = resolveFirebaseDeps(deps, firestoreClient, SYNC_FIRESTORE_KEYS);

    if (!fb.db) {
      throw new Error('Firebase Firestore is not configured.');
    }
    if (typeof fb.onSnapshot !== 'function') {
      throw new Error('Firestore onSnapshot is required.');
    }

    let isUnsubscribed = false;
    const groupSubscriptions = new Map();
    const activeErrorListeners = new Set();
    const cachedGroupsAtStart = cacheRepo.getGroups();
    const serverSeenGroupIds = new Set(
      cachedGroupsAtStart.map((g) => g && g.id).filter(Boolean)
    );

    function buildUpdatedAtCursor(isoCursor) {
      if (fb.Timestamp && typeof fb.Timestamp.fromDate === 'function') {
        const ms = toEpochMs(isoCursor);
        if (Number.isFinite(ms)) {
          return fb.Timestamp.fromDate(new Date(ms));
        }
      }
      return isoCursor;
    }

    function markListenerHealthy(listenerKey, { touchLastSyncedAt = false } = {}) {
      if (isUnsubscribed) return;
      const hadError = activeErrorListeners.delete(listenerKey);
      if (typeof dispatch !== 'function') return;
      const counts = queueRepo.hasUnsyncedItems();
      const extra = {};
      if (touchLastSyncedAt) {
        extra.lastSyncedAt = getNowIso();
      }
      if (hadError && activeErrorListeners.size === 0 && Number(counts.failedCount || 0) === 0) {
        extra.status = 'IDLE';
        extra.lastError = null;
      }
      dispatchQueueCounts(dispatch, queueRepo, extra);
    }

    function makeListenerErrorHandler(listenerKey) {
      return (err) => {
        if (isUnsubscribed) return;
        activeErrorListeners.add(listenerKey);
        const message = err instanceof Error ? err.message : String(err);
        dispatchQueueCounts(dispatch, queueRepo, {
          status: 'ERROR',
          lastError: message,
        });
        if (typeof onError === 'function') {
          onError(err);
        }
      };
    }

    function cleanupGroupSubscription(groupId) {
      const sub = groupSubscriptions.get(groupId);
      if (sub) {
        safeCallUnsubscribe(sub.unregisterDetach);
        safeCallUnsubscribe(sub.unsubMembers);
        safeCallUnsubscribe(sub.unsubExpenses);
        safeCallUnsubscribe(sub.unsubSettlements);
        groupSubscriptions.delete(groupId);
      }
      const deletedMembersErr = activeErrorListeners.delete(`members:${groupId}`);
      const deletedExpensesErr = activeErrorListeners.delete(`expenses:${groupId}`);
      const deletedSettlementsErr = activeErrorListeners.delete(`settlements:${groupId}`);
      const removedErrors = deletedMembersErr || deletedExpensesErr || deletedSettlementsErr;
      if (removedErrors && activeErrorListeners.size === 0 && typeof dispatch === 'function') {
        const counts = queueRepo.hasUnsyncedItems();
        if (Number(counts.failedCount || 0) === 0) {
          dispatchQueueCounts(dispatch, queueRepo, {
            status: 'IDLE',
            lastError: null,
          });
        }
      }
    }

    function subscribeToGroup(groupId) {
      if (isUnsubscribed || groupSubscriptions.has(groupId)) return;
      const meta = cacheRepo.getSyncMeta(groupId);
      const sub = {
        unsubMembers: null,
        unsubExpenses: null,
        unsubSettlements: null,
        unregisterDetach: null,
      };
      sub.unregisterDetach = registerGroupDetachHandler(groupId, () => {
        cleanupGroupSubscription(groupId);
        return () => {
          if (!isUnsubscribed && !groupSubscriptions.has(groupId)) {
            subscribeToGroup(groupId);
          }
        };
      });
      groupSubscriptions.set(groupId, sub);

      const membersCol = fb.collection(fb.db, 'groups', groupId, 'members');
      sub.unsubMembers = fb.onSnapshot(
        membersCol,
        (memberSnap) => {
          if (isUnsubscribed) return;
          const members = (memberSnap.docs || []).map((d) => normalizeMemberDoc(d, groupId));
          if (members.length > 0) {
            cacheRepo.upsertMembers(groupId, members);
          }
          const latestMeta = cacheRepo.getSyncMeta(groupId);
          const maxUpdatedAt = findMaxUpdatedAt(
            members,
            latestMeta && latestMeta.lastMembersSyncAt
          );
          if (maxUpdatedAt || members.length > 0) {
            cacheRepo.setSyncMeta(groupId, {
              lastMembersSyncAt: maxUpdatedAt || getNowIso(),
            });
          }
          if (typeof dispatch === 'function') {
            dispatch(
              setGroupMembers({
                groupId,
                members: cacheRepo.getGroupMembers(groupId),
              })
            );
          }
          markListenerHealthy(`members:${groupId}`);
        },
        makeListenerErrorHandler(`members:${groupId}`)
      );

      if (isUnsubscribed || !groupSubscriptions.has(groupId)) return;

      const expensesCol = fb.collection(fb.db, 'groups', groupId, 'expenses');
      const expensesTarget =
        meta && meta.lastExpensesSyncAt
          ? fb.query(
              expensesCol,
              fb.where('updatedAt', '>=', buildUpdatedAtCursor(meta.lastExpensesSyncAt))
            )
          : expensesCol;

      sub.unsubExpenses = fb.onSnapshot(
        expensesTarget,
        (expenseSnap) => {
          if (isUnsubscribed) return;
          const expenses = (expenseSnap.docs || []).map((d) => normalizeExpenseDoc(d, groupId));
          if (expenses.length > 0) {
            cacheRepo.upsertExpenses(groupId, expenses);
            const latestMeta = cacheRepo.getSyncMeta(groupId);
            const maxUpdatedAt = findMaxUpdatedAt(
              expenses,
              latestMeta && latestMeta.lastExpensesSyncAt
            );
            if (maxUpdatedAt) {
              cacheRepo.setSyncMeta(groupId, { lastExpensesSyncAt: maxUpdatedAt });
            }
          }
          if (typeof dispatch === 'function') {
            dispatch(
              setGroupExpenses({
                groupId,
                expenses: cacheRepo.getAllActiveExpenses(groupId),
              })
            );
          }
          markListenerHealthy(`expenses:${groupId}`, { touchLastSyncedAt: true });
        },
        makeListenerErrorHandler(`expenses:${groupId}`)
      );

      if (isUnsubscribed || !groupSubscriptions.has(groupId)) return;

      const settlementsCol = fb.collection(fb.db, 'groups', groupId, 'settlements');
      const settlementsTarget =
        meta && meta.lastSettlementsSyncAt
          ? fb.query(
              settlementsCol,
              fb.where('updatedAt', '>=', buildUpdatedAtCursor(meta.lastSettlementsSyncAt))
            )
          : settlementsCol;

      sub.unsubSettlements = fb.onSnapshot(
        settlementsTarget,
        (settlementSnap) => {
          if (isUnsubscribed) return;
          const settlements = (settlementSnap.docs || []).map((d) =>
            normalizeSettlementDoc(d, groupId)
          );
          if (settlements.length > 0) {
            cacheRepo.upsertSettlements(groupId, settlements);
            const latestMeta = cacheRepo.getSyncMeta(groupId);
            const maxUpdatedAt = findMaxUpdatedAt(
              settlements,
              latestMeta && latestMeta.lastSettlementsSyncAt
            );
            if (maxUpdatedAt) {
              cacheRepo.setSyncMeta(groupId, { lastSettlementsSyncAt: maxUpdatedAt });
            }
          }
          if (typeof dispatch === 'function') {
            dispatch(
              setGroupSettlements({
                groupId,
                settlements: cacheRepo.getAllActiveSettlements(groupId),
              })
            );
          }
          markListenerHealthy(`settlements:${groupId}`, { touchLastSyncedAt: true });
        },
        makeListenerErrorHandler(`settlements:${groupId}`)
      );
    }

    // Hydrate cached offline data into Redux immediately before first snapshot resolves
    if (typeof dispatch === 'function') {
      dispatch(setGroups(cachedGroupsAtStart));
      for (const grp of cachedGroupsAtStart) {
        dispatch(setGroupMembers({ groupId: grp.id, members: cacheRepo.getGroupMembers(grp.id) }));
        dispatch(
          setGroupExpenses({ groupId: grp.id, expenses: cacheRepo.getAllActiveExpenses(grp.id) })
        );
        dispatch(
          setGroupSettlements({
            groupId: grp.id,
            settlements: cacheRepo.getAllActiveSettlements(grp.id),
          })
        );
      }
      dispatchQueueCounts(dispatch, queueRepo);
    }

    const groupsQuery = fb.query(
      fb.collection(fb.db, 'groups'),
      fb.where('memberUserIds', 'array-contains', targetUid)
    );

    const handleGroupsSnapshot = (groupSnap) => {
        if (isUnsubscribed) return;
        const rawDocs = groupSnap.docs || [];
        const isFromCache = Boolean(groupSnap.metadata && groupSnap.metadata.fromCache);
        const pendingGroupIds = new Set();
        const groups = rawDocs
          .map((docSnap) => {
            const normalized = normalizeGroupDoc(docSnap);
            if (docSnap && docSnap.metadata && docSnap.metadata.hasPendingWrites) {
              pendingGroupIds.add(normalized.id);
            }
            return normalized;
          })
          .sort((a, b) => {
            const ua = a.updatedAt || '';
            const ub = b.updatedAt || '';
            if (ua !== ub) return ub < ua ? -1 : 1;
            return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
          });

        const previousCachedGroups = cacheRepo.getGroups();

        // Ignore empty fromCache snapshots when cached groups already exist locally.
        if (isFromCache && groups.length === 0 && previousCachedGroups.length > 0) {
          markListenerHealthy('groups');
          return;
        }

        if (groups.length > 0) {
          cacheRepo.upsertGroups(groups);
          if (typeof dispatch === 'function') {
            for (const grp of groups) {
              dispatch(upsertGroup(grp));
            }
          }
        }

        const joinedIds = new Set(groups.map((g) => g.id));
        if (!isFromCache) {
          for (const grp of groups) {
            if (!pendingGroupIds.has(grp.id)) {
              serverSeenGroupIds.add(grp.id);
            }
          }

          const unsyncedItems = queueRepo.getPendingQueueItems({ includeFailed: true });

          for (const cachedGroup of previousCachedGroups) {
            const staleGroupId = cachedGroup && cachedGroup.id;
            if (!staleGroupId || joinedIds.has(staleGroupId)) {
              continue;
            }
            // Only prune groups previously confirmed/hydrated from synced storage; do not drop
            // brand-new locally created groups while the server groupsQuery catches up.
            if (!serverSeenGroupIds.has(staleGroupId)) {
              continue;
            }
            serverSeenGroupIds.delete(staleGroupId);
            cleanupGroupSubscription(staleGroupId);
            if (unsyncedItems.every((q) => q.groupId !== staleGroupId)) {
              cacheRepo.removeGroupCache(staleGroupId);
              if (typeof dispatch === 'function') {
                dispatch(removeGroup(staleGroupId));
              }
            }
          }

          for (const existingGroupId of Array.from(groupSubscriptions.keys())) {
            if (!joinedIds.has(existingGroupId)) {
              cleanupGroupSubscription(existingGroupId);
            }
          }
        }

        for (const grp of groups) {
          if (isUnsubscribed) break;
          // Defer subcollection listeners until parent group document commits on server
          // so security rules isGroupMember(groupId) does not reject with permission-denied.
          if (pendingGroupIds.has(grp.id)) {
            continue;
          }
          if (!groupSubscriptions.has(grp.id)) {
            subscribeToGroup(grp.id);
          }
        }

        markListenerHealthy('groups');
    };

    const handleGroupsError = makeListenerErrorHandler('groups');
    const injectedFsClient = firestoreClient || (deps && deps.firestoreClient);
    const hasCustomOnSnapshot = Boolean(injectedFsClient || (deps && deps.onSnapshot));
    const supportsListenOptions = Boolean(
      !hasCustomOnSnapshot || (injectedFsClient && injectedFsClient.supportsListenOptions)
    );
    const unsubGroups = supportsListenOptions
      ? fb.onSnapshot(
          groupsQuery,
          { includeMetadataChanges: true },
          handleGroupsSnapshot,
          handleGroupsError
        )
      : fb.onSnapshot(groupsQuery, handleGroupsSnapshot, handleGroupsError);

    return function unsubscribe() {
      if (isUnsubscribed) return;
      isUnsubscribed = true;
      safeCallUnsubscribe(unsubGroups);
      for (const groupId of Array.from(groupSubscriptions.keys())) {
        cleanupGroupSubscription(groupId);
      }
    };
  }

  return {
    flushOfflineQueue,
    startGroupDeltaSync,
  };
}

const defaultSyncService = createSyncService();

module.exports = {
  createSyncService,
  flushOfflineQueue: defaultSyncService.flushOfflineQueue,
  startGroupDeltaSync: defaultSyncService.startGroupDeltaSync,
  detachGroupSyncListeners,
};
