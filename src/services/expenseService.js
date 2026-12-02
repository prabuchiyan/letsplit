const { getFirebaseClients } = require('./firebase');
const { calculateEqualSplits, validateCustomSplits } = require('../calculations/splitCalculator');
const { cacheRepository } = require('../database/cacheRepository');
const { queueRepository } = require('../database/queueRepository');
const { generateUuidV4 } = require('../utils/cryptoUtils');
const { formatIsoDate } = require('../utils/dateUtils');
const { setGroupExpenses, upsertExpenseLocal } = require('../redux/slices/ledgerSlice');
const { setSyncStatus } = require('../redux/slices/syncSlice');

const VALID_SPLIT_TYPES = new Set(['EQUAL', 'CUSTOM']);

const EXPENSE_FIRESTORE_KEYS = [
  'doc',
  'collection',
  'getDoc',
  'runTransaction',
  'serverTimestamp',
  'Timestamp',
];

class ConflictError extends Error {
  /**
   * Error thrown when an optimistic-concurrency cloud update detects a version mismatch.
   * @param {string} [message]
   * @param {{ expectedVersion?: number, actualVersion?: number, cloudRecord?: object }} [details]
   */
  constructor(message, details = {}) {
    const { expectedVersion, actualVersion, cloudRecord } = details || {};
    super(
      message ||
        `Record was modified by another user (expected version ${String(expectedVersion)}, cloud version ${String(actualVersion)}). Reload and try again.`
    );
    this.name = 'ConflictError';
    this.code = 'VERSION_CONFLICT';
    this.expectedVersion = expectedVersion;
    this.actualVersion = actualVersion;
    if (cloudRecord !== undefined) {
      this.cloudRecord = cloudRecord;
    }
  }
}

class LockedRecordError extends Error {
  /**
   * Error thrown when financial fields or deletedAt are modified on a record referencing removed members.
   * @param {string} [message]
   * @param {{ removedMemberIds?: string[] }} [details]
   */
  constructor(message, details = {}) {
    const removedMemberIds = Array.isArray(details?.removedMemberIds)
      ? details.removedMemberIds
      : [];
    super(
      message ||
        `Financial fields and deletion are locked because this record references removed member(s): ${removedMemberIds.join(', ')}`
    );
    this.name = 'LockedRecordError';
    this.code = 'LOCKED_RECORD';
    this.removedMemberIds = removedMemberIds;
  }
}

class OfflineError extends Error {
  /**
   * Error thrown when an online-only operation is attempted while offline.
   * @param {string} [message]
   */
  constructor(message) {
    super(message || 'This operation requires an online connection and cannot run offline.');
    this.name = 'OfflineError';
    this.code = 'OFFLINE_REQUIRED';
  }
}

class ValidationError extends Error {
  /**
   * Error thrown on invalid financial, membership, or state input.
   * @param {string} [message]
   */
  constructor(message) {
    super(message || 'Validation failed');
    this.name = 'ValidationError';
    this.code = 'VALIDATION_ERROR';
  }
}

class PermissionError extends Error {
  /**
   * Error thrown when the current user lacks permission for the requested action.
   * @param {string} [message]
   */
  constructor(message) {
    super(message || 'You do not have permission to perform this action.');
    this.name = 'PermissionError';
    this.code = 'PERMISSION_DENIED';
  }
}

function assertNonEmptyString(value, fieldName) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new ValidationError(`${fieldName} must be a non-empty string`);
  }
  return value.trim();
}

function assertPositivePaise(value, fieldName = 'amountPaise') {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new ValidationError(
      `${fieldName} must be a positive safe integer, received: ${String(value)}`
    );
  }
  return value;
}

function normalizeTimestampValue(value) {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === 'string') {
    return value;
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return new Date(value).toISOString();
  }
  if (typeof value === 'object') {
    if (typeof value.toDate === 'function') {
      const date = value.toDate();
      return date instanceof Date && !Number.isNaN(date.getTime()) ? date.toISOString() : null;
    }
    if (typeof value.toMillis === 'function') {
      return new Date(value.toMillis()).toISOString();
    }
    if (typeof value.seconds === 'number') {
      const ms = value.seconds * 1000 + Math.floor((value.nanoseconds || 0) / 1e6);
      return new Date(ms).toISOString();
    }
  }
  return null;
}

function resolveCloudTimestamp(serverTimestampFn, fallbackIso) {
  return typeof serverTimestampFn === 'function' ? serverTimestampFn() : fallbackIso;
}

let expoSqliteUnavailableInNode = false;

function isExpoSqliteUnavailableInNode(err) {
  if (!err) return false;
  if (err instanceof SyntaxError || err.code === 'ERR_REQUIRE_ESM') {
    expoSqliteUnavailableInNode = true;
    return true;
  }
  if (err.code === 'MODULE_NOT_FOUND') return true;
  const msg = String(err.message || '');
  return msg.includes('NativeModules') || msg.includes('expo-sqlite');
}

function resolveFirebaseDeps(deps = {}, overrideFirestoreClient, fnKeys = EXPENSE_FIRESTORE_KEYS) {
  const fsClient = overrideFirestoreClient || deps.firestoreClient;
  let db = null;
  let auth = deps.auth || null;

  if (fsClient !== undefined && fsClient !== null) {
    db = Object.prototype.hasOwnProperty.call(fsClient, 'db') ? fsClient.db : fsClient;
    if (fsClient.auth !== undefined) {
      auth = fsClient.auth;
    }
  } else if (deps.db !== undefined || deps.auth !== undefined) {
    db = deps.db || null;
  } else {
    const clients = (deps.getClients || getFirebaseClients)();
    db = clients.db;
    auth = clients.auth;
  }

  let firebaseFirestore = deps.firebaseFirestore || null;
  const getFirestoreModule = () => {
    if (!firebaseFirestore) {
      // eslint-disable-next-line global-require
      firebaseFirestore = require('firebase/firestore');
    }
    return firebaseFirestore;
  };

  const resolved = { db, auth };
  for (const key of fnKeys) {
    if (deps[key] !== undefined) {
      resolved[key] = deps[key];
    } else if (fsClient && fsClient[key] !== undefined) {
      resolved[key] = fsClient[key];
    } else {
      resolved[key] = getFirestoreModule()[key];
    }
  }

  return resolved;
}

function resolveOptionalCacheRepo(deps = {}, overrideCacheRepo, overrideDbClient) {
  if (overrideCacheRepo) return overrideCacheRepo;
  if (deps.cacheRepo) return deps.cacheRepo;

  const effectiveDb = overrideDbClient !== undefined ? overrideDbClient : deps.dbClient;
  if (effectiveDb === null) {
    return null;
  }

  const createCache = deps.createCacheRepository || cacheRepository;
  if (effectiveDb !== undefined) {
    return createCache(effectiveDb);
  }
  if (expoSqliteUnavailableInNode && !deps.createCacheRepository) {
    return null;
  }

  try {
    return createCache();
  } catch (err) {
    if (isExpoSqliteUnavailableInNode(err)) {
      return null;
    }
    throw err;
  }
}

function resolveRequiredCacheRepo(deps = {}, overrideCacheRepo, overrideDbClient) {
  if (overrideCacheRepo) return overrideCacheRepo;
  if (deps.cacheRepo) return deps.cacheRepo;
  const effectiveDb = overrideDbClient !== undefined ? overrideDbClient : deps.dbClient;
  return (deps.createCacheRepository || cacheRepository)(effectiveDb);
}

function resolveRequiredQueueRepo(deps = {}, overrideQueueRepo, overrideDbClient) {
  if (overrideQueueRepo) return overrideQueueRepo;
  if (deps.queueRepo) return deps.queueRepo;
  const effectiveDb = overrideDbClient !== undefined ? overrideDbClient : deps.dbClient;
  return (deps.createQueueRepository || queueRepository)(effectiveDb);
}

function requireFirestoreTransaction(fb) {
  if (!fb.db) {
    throw new Error('Firebase Firestore is not configured.');
  }
  if (typeof fb.runTransaction !== 'function') {
    throw new Error('Firestore runTransaction is required.');
  }
  return fb.db;
}

function normalizeParticipantIds(participantMemberIds) {
  if (!Array.isArray(participantMemberIds) || participantMemberIds.length === 0) {
    throw new ValidationError('participantMemberIds must be a non-empty array');
  }
  const seen = new Set();
  const normalized = [];
  for (const rawId of participantMemberIds) {
    const memberId = assertNonEmptyString(rawId, 'participantMemberId');
    if (seen.has(memberId)) {
      throw new ValidationError(`Duplicate participantMemberId: ${memberId}`);
    }
    seen.add(memberId);
    normalized.push(memberId);
  }
  return normalized;
}

function assertMatchingSplitKeys(splits, participantMemberIds) {
  const splitKeys = Object.keys(splits);
  const participantSet = new Set(participantMemberIds);
  if (splitKeys.length !== participantSet.size) {
    throw new ValidationError('Expense splits keys must exactly match participantMemberIds');
  }
  for (const key of splitKeys) {
    if (!participantSet.has(key)) {
      throw new ValidationError(`Expense split contains non-participant memberId: ${key}`);
    }
  }
}

function shallowEqualMaps(mapA, mapB) {
  const a = mapA && typeof mapA === 'object' ? mapA : {};
  const b = mapB && typeof mapB === 'object' ? mapB : {};
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (!Object.prototype.hasOwnProperty.call(b, key) || a[key] !== b[key]) {
      return false;
    }
  }
  return true;
}

function arraysEqual(arrA, arrB) {
  if (!Array.isArray(arrA) || !Array.isArray(arrB)) return false;
  if (arrA.length !== arrB.length) return false;
  for (let i = 0; i < arrA.length; i += 1) {
    if (arrA[i] !== arrB[i]) return false;
  }
  return true;
}

function collectRemovedMemberSet(...lists) {
  const set = new Set();
  for (const list of lists) {
    if (Array.isArray(list)) {
      for (const id of list) {
        if (typeof id === 'string' && id.trim().length > 0) {
          set.add(id.trim());
        }
      }
    }
  }
  return set;
}

function findExpenseRemovedMemberRefs(expense, removedSet) {
  if (!expense || !removedSet || removedSet.size === 0) {
    return [];
  }
  const matched = new Set();
  if (typeof expense.paidByMemberId === 'string' && removedSet.has(expense.paidByMemberId)) {
    matched.add(expense.paidByMemberId);
  }
  if (Array.isArray(expense.participantMemberIds)) {
    for (const memberId of expense.participantMemberIds) {
      if (removedSet.has(memberId)) {
        matched.add(memberId);
      }
    }
  }
  if (expense.splits && typeof expense.splits === 'object') {
    for (const memberId of Object.keys(expense.splits)) {
      if (removedSet.has(memberId)) {
        matched.add(memberId);
      }
    }
  }
  return Array.from(matched);
}

function validateAndComputeSplits({ amountPaise, splitType, participantMemberIds, splits }) {
  if (!VALID_SPLIT_TYPES.has(splitType)) {
    throw new ValidationError(
      `splitType must be 'EQUAL' or 'CUSTOM', received: ${String(splitType)}`
    );
  }

  let expectedEqual = null;
  if (splitType === 'EQUAL') {
    try {
      expectedEqual = calculateEqualSplits(amountPaise, participantMemberIds);
    } catch (err) {
      throw new ValidationError(err.message);
    }
    if (splits === undefined || splits === null) {
      return expectedEqual;
    }
  }

  if (splits === undefined || splits === null) {
    throw new ValidationError('splits map is required for CUSTOM splitType');
  }

  let validated;
  try {
    validated = validateCustomSplits(amountPaise, splits);
  } catch (err) {
    throw new ValidationError(err.message);
  }
  assertMatchingSplitKeys(validated, participantMemberIds);

  if (splitType === 'EQUAL' && !shallowEqualMaps(validated, expectedEqual)) {
    throw new ValidationError(
      'Provided splits do not match deterministic equal split for participantMemberIds'
    );
  }

  return validated;
}

/**
 * Validate and normalize a new expense payload into canonical Firestore/SQLite fields.
 * @param {{ groupId: string, payload: object, currentUid: string, id?: string }} params
 * @returns {object}
 */
function buildValidatedExpenseBase({ groupId, payload, currentUid, id }) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new ValidationError('Expense payload must be a plain object');
  }

  const gid = assertNonEmptyString(groupId, 'groupId');
  const uid = assertNonEmptyString(currentUid, 'currentUid');
  const description = assertNonEmptyString(payload.description, 'description');
  const amountPaise = assertPositivePaise(payload.amountPaise, 'amountPaise');
  const paidByMemberId = assertNonEmptyString(payload.paidByMemberId, 'paidByMemberId');

  const rawSplitType =
    payload.splitType !== undefined && payload.splitType !== null
      ? payload.splitType
      : payload.splits !== undefined && payload.splits !== null
        ? 'CUSTOM'
        : 'EQUAL';

  const participantMemberIds = normalizeParticipantIds(payload.participantMemberIds);
  const splits = validateAndComputeSplits({
    amountPaise,
    splitType: rawSplitType,
    participantMemberIds,
    splits: payload.splits,
  });

  const expenseDate =
    payload.expenseDate !== undefined && payload.expenseDate !== null
      ? assertNonEmptyString(payload.expenseDate, 'expenseDate')
      : formatIsoDate();

  const category = typeof payload.category === 'string' ? payload.category.trim() : '';
  const notes = typeof payload.notes === 'string' ? payload.notes.trim() : '';

  const expenseId =
    typeof id === 'string' && id.trim().length > 0
      ? id.trim()
      : typeof payload.id === 'string' && payload.id.trim().length > 0
        ? payload.id.trim()
        : null;

  return {
    id: expenseId,
    groupId: gid,
    description,
    amountPaise,
    paidByMemberId,
    splitType: rawSplitType,
    participantMemberIds,
    splits,
    category,
    expenseDate,
    notes,
    createdByUid: uid,
    updatedByUid: uid,
    version: 1,
    deletedAt: null,
  };
}

/**
 * Create an Expense service with injectable Firestore, SQLite, clock, and UUID dependencies.
 * @param {object} [deps]
 */
function createExpenseService(deps = {}) {
  function getNowIso() {
    return typeof deps.nowIso === 'function' ? deps.nowIso() : new Date().toISOString();
  }

  function nextUuid() {
    return (deps.generateUuidV4 || generateUuidV4)();
  }

  async function createExpense({
    groupId,
    payload,
    currentUid,
    isOnline = true,
    dbClient,
    firestoreClient,
    cacheRepo: overrideCacheRepo,
    queueRepo: overrideQueueRepo,
    dispatch,
    groupRemovedMemberIds,
  }) {
    const base = buildValidatedExpenseBase({ groupId, payload, currentUid });
    const expenseId = base.id || nextUuid();
    const expenseCore = { ...base, id: expenseId };

    const preCheckRemovedSet = collectRemovedMemberSet(
      groupRemovedMemberIds,
      payload?.groupRemovedMemberIds
    );
    const preCheckRefs = findExpenseRemovedMemberRefs(expenseCore, preCheckRemovedSet);
    if (preCheckRefs.length > 0) {
      throw new ValidationError(
        `Cannot create expense referencing removed member(s): ${preCheckRefs.join(', ')}`
      );
    }

    const nowIso = getNowIso();

    if (isOnline === false) {
      const cacheRepo = resolveRequiredCacheRepo(deps, overrideCacheRepo, dbClient);
      const queueRepo = resolveRequiredQueueRepo(deps, overrideQueueRepo, dbClient);

      const localExpense = {
        ...expenseCore,
        syncStatus: 'PENDING',
        createdAt: nowIso,
        updatedAt: nowIso,
      };

      cacheRepo.upsertExpenses([localExpense]);
      queueRepo.enqueuePendingExpense(localExpense);

      if (typeof dispatch === 'function') {
        dispatch(upsertExpenseLocal({ groupId: expenseCore.groupId, expense: localExpense }));
        const counts = queueRepo.hasUnsyncedItems();
        dispatch(
          setSyncStatus({
            pendingCount: Number(counts.pendingCount || 0),
            failedCount: Number(counts.failedCount || 0),
          })
        );
      }

      return { expense: localExpense, syncStatus: 'PENDING' };
    }

    const fb = resolveFirebaseDeps(deps, firestoreClient, EXPENSE_FIRESTORE_KEYS);
    const db = requireFirestoreTransaction(fb);
    const cloudNow = resolveCloudTimestamp(fb.serverTimestamp, nowIso);

    await fb.runTransaction(db, async (transaction) => {
      const groupRef = fb.doc(db, 'groups', expenseCore.groupId);
      const expenseRef = fb.doc(db, 'groups', expenseCore.groupId, 'expenses', expenseId);

      const groupSnap = await transaction.get(groupRef);
      const existingSnap = await transaction.get(expenseRef);

      if (!groupSnap || typeof groupSnap.exists !== 'function' || !groupSnap.exists()) {
        throw new ValidationError(`Group not found: ${expenseCore.groupId}`);
      }

      const groupData = groupSnap.data ? groupSnap.data() : {};
      if (groupData.status !== 'ACTIVE') {
        throw new ValidationError('Cannot create expense in an archived group');
      }
      if (
        !Array.isArray(groupData.memberUserIds) ||
        !groupData.memberUserIds.includes(expenseCore.createdByUid)
      ) {
        throw new PermissionError('Only active group members can create expenses');
      }

      const cloudRemovedSet = collectRemovedMemberSet(
        groupRemovedMemberIds,
        payload?.groupRemovedMemberIds,
        groupData.removedMemberIds
      );
      const cloudRefs = findExpenseRemovedMemberRefs(expenseCore, cloudRemovedSet);
      if (cloudRefs.length > 0) {
        throw new ValidationError(
          `Cannot create expense referencing removed member(s): ${cloudRefs.join(', ')}`
        );
      }

      if (existingSnap && typeof existingSnap.exists === 'function' && existingSnap.exists()) {
        throw new ConflictError(`Expense already exists in cloud: ${expenseId}`, {
          expectedVersion: 0,
          actualVersion: existingSnap.data ? existingSnap.data()?.version : 1,
          cloudRecord: existingSnap.data ? existingSnap.data() : undefined,
        });
      }

      transaction.set(expenseRef, {
        ...expenseCore,
        createdAt: cloudNow,
        updatedAt: cloudNow,
      });
    });

    const syncedExpense = {
      ...expenseCore,
      syncStatus: 'SYNCED',
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const cacheRepo = resolveOptionalCacheRepo(deps, overrideCacheRepo, dbClient);
    if (cacheRepo) {
      cacheRepo.upsertExpenses([syncedExpense], { overwritePending: true });
    }

    if (typeof dispatch === 'function') {
      dispatch(upsertExpenseLocal({ groupId: syncedExpense.groupId, expense: syncedExpense }));
    }

    return { expense: syncedExpense, syncStatus: 'SYNCED' };
  }

  async function updateExpense({
    groupId,
    expenseId,
    updates,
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
      throw new OfflineError('Editing or deleting expenses requires an online connection.');
    }

    const gid = assertNonEmptyString(groupId, 'groupId');
    const eid = assertNonEmptyString(expenseId, 'expenseId');
    const uid = assertNonEmptyString(currentUid, 'currentUid');

    if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
      throw new ValidationError(
        `expectedVersion must be a positive integer, received: ${String(expectedVersion)}`
      );
    }
    if (!updates || typeof updates !== 'object' || Array.isArray(updates)) {
      throw new ValidationError('updates must be a plain object');
    }

    const fb = resolveFirebaseDeps(deps, firestoreClient, EXPENSE_FIRESTORE_KEYS);
    const db = requireFirestoreTransaction(fb);
    const nowIso = getNowIso();
    const cloudNow = resolveCloudTimestamp(fb.serverTimestamp, nowIso);

    const updatedLocal = await fb.runTransaction(db, async (transaction) => {
      const expenseRef = fb.doc(db, 'groups', gid, 'expenses', eid);
      const groupRef = fb.doc(db, 'groups', gid);

      const expenseSnap = await transaction.get(expenseRef);
      const groupSnap = await transaction.get(groupRef);

      if (!expenseSnap || typeof expenseSnap.exists !== 'function' || !expenseSnap.exists()) {
        throw new ValidationError(`Expense not found: ${eid}`);
      }

      const cloud = expenseSnap.data ? expenseSnap.data() : {};
      const groupExists = Boolean(
        groupSnap && typeof groupSnap.exists === 'function' && groupSnap.exists()
      );
      const groupData = groupExists && groupSnap.data ? groupSnap.data() : null;

      if (groupData) {
        if (groupData.status !== 'ACTIVE') {
          throw new ValidationError('Cannot modify expense in an archived group');
        }
        if (Array.isArray(groupData.memberUserIds) && !groupData.memberUserIds.includes(uid)) {
          throw new PermissionError('Only active group members can modify expenses');
        }
      }

      const effectiveIsAdmin =
        isAdmin !== undefined
          ? Boolean(isAdmin)
          : Boolean(groupData && Array.isArray(groupData.adminUserIds) && groupData.adminUserIds.includes(uid));

      if (cloud.createdByUid !== uid && !effectiveIsAdmin) {
        throw new PermissionError('Only the expense creator or a group admin can modify this expense');
      }

      const cloudVersion = Number.isSafeInteger(cloud.version) ? cloud.version : 1;
      if (cloudVersion !== expectedVersion) {
        throw new ConflictError(undefined, {
          expectedVersion,
          actualVersion: cloudVersion,
          cloudRecord: cloud,
        });
      }

      const cloudParticipants = Array.isArray(cloud.participantMemberIds)
        ? cloud.participantMemberIds
        : Object.keys(cloud.splits || {});
      const cloudSplits = cloud.splits && typeof cloud.splits === 'object' ? cloud.splits : {};
      const cloudSplitType = cloud.splitType || 'EQUAL';
      const cloudDeletedAt = normalizeTimestampValue(cloud.deletedAt);

      const nextDescription =
        updates.description !== undefined
          ? assertNonEmptyString(updates.description, 'description')
          : cloud.description;
      const nextCategory =
        updates.category !== undefined
          ? typeof updates.category === 'string'
            ? updates.category.trim()
            : ''
          : cloud.category ?? '';
      const nextNotes =
        updates.notes !== undefined
          ? typeof updates.notes === 'string'
            ? updates.notes.trim()
            : ''
          : cloud.notes ?? '';

      const nextAmountPaise =
        updates.amountPaise !== undefined
          ? assertPositivePaise(updates.amountPaise, 'amountPaise')
          : cloud.amountPaise;
      const nextPaidByMemberId =
        updates.paidByMemberId !== undefined
          ? assertNonEmptyString(updates.paidByMemberId, 'paidByMemberId')
          : cloud.paidByMemberId;
      const nextSplitType =
        updates.splitType !== undefined ? updates.splitType : cloudSplitType;
      const nextParticipantMemberIds =
        updates.participantMemberIds !== undefined
          ? normalizeParticipantIds(updates.participantMemberIds)
          : [...cloudParticipants];
      const nextExpenseDate =
        updates.expenseDate !== undefined
          ? assertNonEmptyString(updates.expenseDate, 'expenseDate')
          : cloud.expenseDate;
      const nextDeletedAt =
        updates.deletedAt !== undefined
          ? updates.deletedAt === null
            ? null
            : normalizeTimestampValue(updates.deletedAt) || updates.deletedAt
          : cloudDeletedAt;

      let nextSplits;
      if (updates.splits !== undefined) {
        nextSplits = validateAndComputeSplits({
          amountPaise: nextAmountPaise,
          splitType: nextSplitType,
          participantMemberIds: nextParticipantMemberIds,
          splits: updates.splits,
        });
      } else if (
        nextSplitType === 'EQUAL' &&
        (nextAmountPaise !== cloud.amountPaise ||
          !arraysEqual(nextParticipantMemberIds, cloudParticipants) ||
          nextSplitType !== cloudSplitType)
      ) {
        nextSplits = validateAndComputeSplits({
          amountPaise: nextAmountPaise,
          splitType: 'EQUAL',
          participantMemberIds: nextParticipantMemberIds,
          splits: undefined,
        });
      } else {
        nextSplits = validateAndComputeSplits({
          amountPaise: nextAmountPaise,
          splitType: nextSplitType,
          participantMemberIds: nextParticipantMemberIds,
          splits: cloudSplits,
        });
      }

      const financialOrDeleteChanged =
        nextAmountPaise !== cloud.amountPaise ||
        nextPaidByMemberId !== cloud.paidByMemberId ||
        nextSplitType !== cloudSplitType ||
        !arraysEqual(nextParticipantMemberIds, cloudParticipants) ||
        !shallowEqualMaps(nextSplits, cloudSplits) ||
        nextExpenseDate !== cloud.expenseDate ||
        nextDeletedAt !== cloudDeletedAt;

      const removedSet = collectRemovedMemberSet(
        groupRemovedMemberIds,
        groupData && groupData.removedMemberIds
      );
      const cloudRemovedRefs = findExpenseRemovedMemberRefs(cloud, removedSet);
      const nextRemovedRefs = findExpenseRemovedMemberRefs(
        {
          paidByMemberId: nextPaidByMemberId,
          participantMemberIds: nextParticipantMemberIds,
          splits: nextSplits,
        },
        removedSet
      );

      if (cloudRemovedRefs.length > 0 && financialOrDeleteChanged) {
        throw new LockedRecordError(undefined, { removedMemberIds: cloudRemovedRefs });
      }
      if (nextRemovedRefs.length > 0 && (financialOrDeleteChanged || cloudRemovedRefs.length === 0)) {
        throw new LockedRecordError(undefined, { removedMemberIds: nextRemovedRefs });
      }

      const nextVersion = expectedVersion + 1;
      const cloudPatch = {
        description: nextDescription,
        category: nextCategory,
        notes: nextNotes,
        updatedByUid: uid,
        updatedAt: cloudNow,
        version: nextVersion,
      };

      if (financialOrDeleteChanged) {
        cloudPatch.amountPaise = nextAmountPaise;
        cloudPatch.paidByMemberId = nextPaidByMemberId;
        cloudPatch.splitType = nextSplitType;
        cloudPatch.participantMemberIds = nextParticipantMemberIds;
        cloudPatch.splits = nextSplits;
        cloudPatch.expenseDate = nextExpenseDate;
        cloudPatch.deletedAt = nextDeletedAt === null ? null : cloudNow;
      }

      transaction.update(expenseRef, cloudPatch);

      return {
        id: cloud.id || eid,
        groupId: cloud.groupId || gid,
        description: nextDescription,
        amountPaise: nextAmountPaise,
        paidByMemberId: nextPaidByMemberId,
        splitType: nextSplitType,
        participantMemberIds: nextParticipantMemberIds,
        splits: nextSplits,
        category: nextCategory,
        expenseDate: nextExpenseDate,
        notes: nextNotes,
        createdByUid: cloud.createdByUid ?? null,
        updatedByUid: uid,
        version: nextVersion,
        syncStatus: 'SYNCED',
        createdAt: normalizeTimestampValue(cloud.createdAt) || nowIso,
        updatedAt: nowIso,
        deletedAt: nextDeletedAt,
      };
    });

    const cacheRepo = resolveOptionalCacheRepo(deps, overrideCacheRepo, dbClient);
    if (cacheRepo) {
      cacheRepo.upsertExpenses(gid, [updatedLocal], { overwritePending: true });
      if (typeof dispatch === 'function') {
        if (updatedLocal.deletedAt != null) {
          dispatch(setGroupExpenses({ groupId: gid, expenses: cacheRepo.getAllActiveExpenses(gid) }));
        } else {
          dispatch(upsertExpenseLocal({ groupId: gid, expense: updatedLocal }));
        }
      }
    } else if (typeof dispatch === 'function') {
      dispatch(upsertExpenseLocal({ groupId: gid, expense: updatedLocal }));
    }

    return updatedLocal;
  }

  async function softDeleteExpense({
    groupId,
    expenseId,
    expectedVersion,
    currentUid,
    isAdmin,
    groupRemovedMemberIds = [],
    isOnline = true,
    dbClient,
    firestoreClient,
    cacheRepo,
    dispatch,
  }) {
    const deletedAtIso = getNowIso();
    return updateExpense({
      groupId,
      expenseId,
      updates: { deletedAt: deletedAtIso },
      expectedVersion,
      currentUid,
      isAdmin,
      groupRemovedMemberIds,
      isOnline,
      dbClient,
      firestoreClient,
      cacheRepo,
      dispatch,
    });
  }

  return {
    createExpense,
    updateExpense,
    softDeleteExpense,
  };
}

const defaultExpenseService = createExpenseService();

module.exports = {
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
  resolveRequiredCacheRepo,
  resolveRequiredQueueRepo,
  requireFirestoreTransaction,
  collectRemovedMemberSet,
  findExpenseRemovedMemberRefs,
  buildValidatedExpenseBase,
  createExpenseService,
  createExpense: defaultExpenseService.createExpense,
  updateExpense: defaultExpenseService.updateExpense,
  softDeleteExpense: defaultExpenseService.softDeleteExpense,
};
