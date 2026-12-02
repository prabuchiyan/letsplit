const { getFirebaseClients } = require('./firebase');
const { generateInviteCode, sha256Hex } = require('../utils/cryptoUtils');

const DEFAULT_EXPIRES_IN_DAYS = 7;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

const FIRESTORE_FN_KEYS = [
  'doc',
  'collection',
  'getDoc',
  'getDocs',
  'writeBatch',
  'query',
  'orderBy',
  'arrayUnion',
  'increment',
  'serverTimestamp',
  'Timestamp',
];

function assertNonEmptyString(value, fieldName) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`${fieldName} must be a non-empty string`);
  }
  return value.trim();
}

function normalizeInviteCode(rawCode) {
  return assertNonEmptyString(rawCode, 'rawCode').toUpperCase();
}

function resolveTimestamp(serverTimestampFn) {
  return typeof serverTimestampFn === 'function'
    ? serverTimestampFn()
    : new Date().toISOString();
}

function toEpochMillis(value) {
  if (value === null || value === undefined) {
    return NaN;
  }
  if (typeof value === 'number') {
    return value;
  }
  if (value instanceof Date) {
    return value.getTime();
  }
  if (typeof value === 'object') {
    if (typeof value.toMillis === 'function') {
      return value.toMillis();
    }
    if (typeof value.toDate === 'function') {
      return value.toDate().getTime();
    }
    if (typeof value.seconds === 'number') {
      return value.seconds * 1000 + Math.floor((value.nanoseconds || 0) / 1e6);
    }
  }
  if (typeof value === 'string') {
    return Date.parse(value);
  }
  return NaN;
}

/**
 * Create an Invite service with injectable Firestore, clock, and crypto dependencies.
 * @param {object} [deps]
 */
function createInviteService(deps = {}) {
  function resolveFirebase() {
    const clients =
      deps.db !== undefined || deps.auth !== undefined
        ? { db: deps.db || null, auth: deps.auth || null }
        : (deps.getClients || getFirebaseClients)();

    const firebaseFirestore = deps.firebaseFirestore || require('firebase/firestore');
    const resolved = { db: clients.db, auth: clients.auth };
    for (const key of FIRESTORE_FN_KEYS) {
      resolved[key] = deps[key] !== undefined ? deps[key] : firebaseFirestore[key];
    }
    return resolved;
  }

  function requireDb(fb) {
    if (!fb.db) {
      throw new Error('Firebase Firestore is not configured.');
    }
    return fb.db;
  }

  function getNowMs() {
    return typeof deps.now === 'function' ? deps.now() : Date.now();
  }

  async function readExistingDoc(fb, ref) {
    if (typeof fb.getDoc !== 'function') {
      return null;
    }
    const snap = await fb.getDoc(ref);
    if (!snap || typeof snap.exists !== 'function' || !snap.exists()) {
      return null;
    }
    return snap.data ? snap.data() : null;
  }

  async function createGroupInvite({
    groupId,
    groupName,
    adminUid,
    label = '',
    claimMemberId = null,
    maxUses = 1,
    expiresInDays = DEFAULT_EXPIRES_IN_DAYS,
  }) {
    const gid = assertNonEmptyString(groupId, 'groupId');
    const uid = assertNonEmptyString(adminUid, 'adminUid');

    const fb = resolveFirebase();
    const db = requireDb(fb);

    const groupData = await readExistingDoc(fb, fb.doc(db, 'groups', gid));
    if (groupData && groupData.status === 'ARCHIVED') {
      throw new Error('Cannot create invites for an archived group');
    }

    const resolvedGroupName =
      typeof groupName === 'string' && groupName.trim().length > 0
        ? groupName.trim()
        : groupData && typeof groupData.name === 'string' && groupData.name.trim().length > 0
          ? groupData.name.trim()
          : assertNonEmptyString(groupName, 'groupName');

    const normalizedClaimMemberId =
      typeof claimMemberId === 'string' && claimMemberId.trim().length > 0
        ? claimMemberId.trim()
        : null;

    if (normalizedClaimMemberId !== null) {
      const targetMember = await readExistingDoc(
        fb,
        fb.doc(db, 'groups', gid, 'members', normalizedClaimMemberId)
      );
      if (typeof fb.getDoc === 'function' && !targetMember) {
        throw new Error('Guest member not found');
      }
      if (targetMember && (targetMember.type !== 'GUEST' || targetMember.status !== 'ACTIVE')) {
        throw new Error('Guest-claim invite must target an active GUEST member');
      }
    }

    const days = expiresInDays === undefined || expiresInDays === null
      ? DEFAULT_EXPIRES_IN_DAYS
      : Number(expiresInDays);
    if (!Number.isFinite(days) || days <= 0) {
      throw new Error('expiresInDays must be a positive number');
    }

    // Force single-use for guest-claim invites so one account claims a guest identity.
    let resolvedMaxUses;
    if (normalizedClaimMemberId !== null) {
      resolvedMaxUses = 1;
    } else {
      const candidateMaxUses = maxUses === undefined || maxUses === null ? 1 : maxUses;
      if (!Number.isSafeInteger(candidateMaxUses) || candidateMaxUses <= 0) {
        throw new Error('maxUses must be a positive integer');
      }
      resolvedMaxUses = candidateMaxUses;
    }

    const rawCode = normalizeInviteCode((deps.generateInviteCode || generateInviteCode)());
    const codeHash = (deps.sha256Hex || sha256Hex)(rawCode);

    const expiresDate = new Date(getNowMs() + days * MS_PER_DAY);
    const expiresAt =
      fb.Timestamp && typeof fb.Timestamp.fromDate === 'function'
        ? fb.Timestamp.fromDate(expiresDate)
        : expiresDate.toISOString();

    const now = resolveTimestamp(fb.serverTimestamp);
    const normalizedLabel = typeof label === 'string' ? label.trim() : '';

    const topLevelInvite = {
      codeHash,
      groupId: gid,
      groupName: resolvedGroupName,
      claimMemberId: normalizedClaimMemberId,
      createdByUid: uid,
      expiresAt,
      maxUses: resolvedMaxUses,
      usedCount: 0,
      revokedAt: null,
      lastRedeemedByUid: null,
      lastRedeemedAt: null,
      createdAt: now,
    };

    const groupInvite = {
      codeHash,
      groupId: gid,
      label: normalizedLabel,
      claimMemberId: normalizedClaimMemberId,
      createdByUid: uid,
      expiresAt,
      maxUses: resolvedMaxUses,
      usedCount: 0,
      revokedAt: null,
      createdAt: now,
    };

    const batch = fb.writeBatch(db);
    batch.set(fb.doc(db, 'invites', codeHash), topLevelInvite);
    batch.set(fb.doc(db, 'groups', gid, 'invites', codeHash), groupInvite);
    await batch.commit();

    return {
      rawCode,
      codeHash,
      invite: groupInvite,
    };
  }

  async function listGroupInvites(groupId) {
    const gid = assertNonEmptyString(groupId, 'groupId');
    const fb = resolveFirebase();
    const db = requireDb(fb);

    const colRef = fb.collection(db, 'groups', gid, 'invites');
    const queryRef =
      typeof fb.query === 'function' && typeof fb.orderBy === 'function'
        ? fb.query(colRef, fb.orderBy('createdAt', 'desc'))
        : colRef;

    const snapshot = await fb.getDocs(queryRef);
    return (snapshot.docs || []).map((docSnap) => {
      const data = docSnap.data ? docSnap.data() : {};
      return {
        codeHash: data.codeHash || docSnap.id,
        ...data,
      };
    });
  }

  async function revokeGroupInvite({ groupId, codeHash }) {
    const gid = assertNonEmptyString(groupId, 'groupId');
    const hash = assertNonEmptyString(codeHash, 'codeHash');

    const fb = resolveFirebase();
    const db = requireDb(fb);
    const now = resolveTimestamp(fb.serverTimestamp);

    const batch = fb.writeBatch(db);
    batch.update(fb.doc(db, 'invites', hash), { revokedAt: now });
    batch.update(fb.doc(db, 'groups', gid, 'invites', hash), { revokedAt: now });
    await batch.commit();

    return { groupId: gid, codeHash: hash, revokedAt: now };
  }

  async function redeemInviteCode({ rawCode, userUid, userDisplayName }) {
    const normalizedCode = normalizeInviteCode(rawCode);
    const uid = assertNonEmptyString(userUid, 'userUid');
    const displayName = assertNonEmptyString(userDisplayName, 'userDisplayName');

    const fb = resolveFirebase();
    const db = requireDb(fb);
    const codeHash = (deps.sha256Hex || sha256Hex)(normalizedCode);

    const inviteRef = fb.doc(db, 'invites', codeHash);
    const inviteData = await readExistingDoc(fb, inviteRef);
    if (!inviteData) {
      throw new Error('Invite code is invalid or not found');
    }
    if (inviteData.revokedAt != null) {
      throw new Error('This invite code has been revoked');
    }

    const expiresMs = toEpochMillis(inviteData.expiresAt);
    if (!Number.isFinite(expiresMs) || expiresMs <= getNowMs()) {
      throw new Error('This invite code has expired');
    }

    const usedCount = Number(inviteData.usedCount || 0);
    const maxUses = Number(inviteData.maxUses || 0);
    if (!Number.isFinite(maxUses) || usedCount >= maxUses) {
      throw new Error('This invite code has reached its maximum uses');
    }

    const gid = assertNonEmptyString(inviteData.groupId, 'invite.groupId');
    const groupRef = fb.doc(db, 'groups', gid);
    const groupData = await readExistingDoc(fb, groupRef);
    if (!groupData) {
      throw new Error('Target group no longer exists');
    }
    if (groupData.status !== 'ACTIVE') {
      throw new Error('Cannot join an archived group');
    }
    if (Array.isArray(groupData.memberUserIds) && groupData.memberUserIds.includes(uid)) {
      throw new Error('You are already a member of this group');
    }

    const claimMemberId =
      typeof inviteData.claimMemberId === 'string' && inviteData.claimMemberId.trim().length > 0
        ? inviteData.claimMemberId.trim()
        : null;

    const now = resolveTimestamp(fb.serverTimestamp);
    const groupInviteRef = fb.doc(db, 'groups', gid, 'invites', codeHash);
    const usedCountUpdate =
      typeof fb.increment === 'function' ? fb.increment(1) : usedCount + 1;

    const batch = fb.writeBatch(db);
    batch.update(inviteRef, {
      usedCount: usedCountUpdate,
      lastRedeemedByUid: uid,
      lastRedeemedAt: now,
    });
    batch.update(groupInviteRef, {
      usedCount: usedCountUpdate,
    });
    batch.update(groupRef, {
      memberUserIds: fb.arrayUnion(uid),
      lastJoinInviteHash: codeHash,
      updatedAt: now,
    });

    let memberId;
    let claimedGuest;
    if (claimMemberId !== null) {
      const guestRef = fb.doc(db, 'groups', gid, 'members', claimMemberId);
      const guestData = await readExistingDoc(fb, guestRef);
      if (!guestData) {
        throw new Error('Guest member to claim no longer exists');
      }
      if (
        guestData.type !== 'GUEST' ||
        guestData.status !== 'ACTIVE' ||
        guestData.userId != null
      ) {
        throw new Error('Guest member is no longer claimable');
      }

      batch.update(guestRef, {
        type: 'REGISTERED',
        userId: uid,
        displayName,
        claimedAt: now,
        updatedAt: now,
      });
      memberId = claimMemberId;
      claimedGuest = true;
    } else {
      const memberRef = fb.doc(db, 'groups', gid, 'members', uid);
      const existingMember = await readExistingDoc(fb, memberRef);
      if (existingMember) {
        if (existingMember.status === 'ACTIVE') {
          throw new Error('You are already a member of this group');
        }
        throw new Error('Previously removed members cannot rejoin with a standard invite');
      }

      batch.set(memberRef, {
        id: uid,
        groupId: gid,
        displayName,
        type: 'REGISTERED',
        userId: uid,
        role: 'MEMBER',
        status: 'ACTIVE',
        createdByUid: uid,
        joinedAt: now,
        claimedAt: null,
        updatedAt: now,
      });
      memberId = uid;
      claimedGuest = false;
    }

    await batch.commit();
    return {
      groupId: gid,
      memberId,
      claimedGuest,
    };
  }

  return {
    normalizeInviteCode,
    createGroupInvite,
    listGroupInvites,
    revokeGroupInvite,
    redeemInviteCode,
  };
}

const defaultInviteService = createInviteService();

module.exports = {
  createInviteService,
  normalizeInviteCode: defaultInviteService.normalizeInviteCode,
  createGroupInvite: defaultInviteService.createGroupInvite,
  listGroupInvites: defaultInviteService.listGroupInvites,
  revokeGroupInvite: defaultInviteService.revokeGroupInvite,
  redeemInviteCode: defaultInviteService.redeemInviteCode,
};
