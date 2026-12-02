const { getFirebaseClients } = require('./firebase');
const { generateUuidV4 } = require('../utils/cryptoUtils');
const { calculateGroupBalances } = require('../calculations/balanceEngine');

const FIRESTORE_FN_KEYS = [
  'doc',
  'collection',
  'getDoc',
  'getDocs',
  'setDoc',
  'updateDoc',
  'deleteDoc',
  'writeBatch',
  'query',
  'where',
  'arrayUnion',
  'arrayRemove',
  'serverTimestamp',
];

function assertNonEmptyString(value, fieldName) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`${fieldName} must be a non-empty string`);
  }
  return value.trim();
}

function resolveTimestamp(serverTimestampFn) {
  return typeof serverTimestampFn === 'function'
    ? serverTimestampFn()
    : new Date().toISOString();
}

function resolveNetBalancePaise({ memberId, memberNetBalancePaise, members, expenses, settlements }) {
  if (memberNetBalancePaise !== undefined) {
    if (!Number.isSafeInteger(memberNetBalancePaise)) {
      throw new Error('memberNetBalancePaise must be a safe integer');
    }
    return memberNetBalancePaise;
  }
  if (members !== undefined || expenses !== undefined || settlements !== undefined) {
    const { memberBalances } = calculateGroupBalances({ members, expenses, settlements });
    return memberBalances[memberId] ?? 0;
  }
  throw new Error('memberNetBalancePaise is required to verify ₹0 balance before leaving/removal');
}

function resolveAllMembersZeroBalance({ allMembersZeroBalance, members, expenses, settlements }) {
  if (allMembersZeroBalance !== undefined) {
    return allMembersZeroBalance === true;
  }
  if (members !== undefined || expenses !== undefined || settlements !== undefined) {
    const { memberBalances } = calculateGroupBalances({ members, expenses, settlements });
    return Object.values(memberBalances).every((balance) => balance === 0);
  }
  return false;
}

/**
 * Create a Group service with injectable Firestore and ID dependencies.
 * @param {object} [deps]
 */
function createGroupService(deps = {}) {
  function resolveFirebase() {
    const clients =
      deps.db !== undefined || deps.auth !== undefined
        ? { db: deps.db || null, auth: deps.auth || null }
        : (deps.getClients || getFirebaseClients)();

    const firebaseFirestore = deps.firebaseFirestore || require('firebase/firestore');
    const resolved = { db: clients.db, auth: clients.auth };
    for (const key of FIRESTORE_FN_KEYS) {
      resolved[key] = deps[key] || firebaseFirestore[key];
    }
    return resolved;
  }

  function requireDb(fb) {
    if (!fb.db) {
      throw new Error('Firebase Firestore is not configured.');
    }
    return fb.db;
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

  async function createGroup({ name, description = '', creatorUid, creatorDisplayName }) {
    const trimmedName = assertNonEmptyString(name, 'name');
    const uid = assertNonEmptyString(creatorUid, 'creatorUid');
    const trimmedDisplayName = assertNonEmptyString(creatorDisplayName, 'creatorDisplayName');
    const normalizedDescription =
      typeof description === 'string' ? description.trim() : '';

    const fb = resolveFirebase();
    const db = requireDb(fb);
    const groupId = (deps.generateUuidV4 || generateUuidV4)();
    const now = resolveTimestamp(fb.serverTimestamp);

    const group = {
      id: groupId,
      name: trimmedName,
      description: normalizedDescription,
      currency: 'INR',
      status: 'ACTIVE',
      createdByUid: uid,
      memberUserIds: [uid],
      adminUserIds: [uid],
      removedMemberIds: [],
      lastJoinInviteHash: null,
      lastPromotedMemberId: null,
      createdAt: now,
      updatedAt: now,
    };

    const adminMember = {
      id: uid,
      groupId,
      displayName: trimmedDisplayName,
      type: 'REGISTERED',
      userId: uid,
      role: 'ADMIN',
      status: 'ACTIVE',
      createdByUid: uid,
      joinedAt: now,
      claimedAt: null,
      updatedAt: now,
    };

    const batch = fb.writeBatch(db);
    batch.set(fb.doc(db, 'groups', groupId), group);
    batch.set(fb.doc(db, 'groups', groupId, 'members', uid), adminMember);
    await batch.commit();

    return { group, adminMember };
  }

  async function addGuestMember({ groupId, displayName, adminUid }) {
    const gid = assertNonEmptyString(groupId, 'groupId');
    const trimmedName = assertNonEmptyString(displayName, 'displayName');
    const uid = assertNonEmptyString(adminUid, 'adminUid');

    const fb = resolveFirebase();
    const db = requireDb(fb);

    const groupData = await readExistingDoc(fb, fb.doc(db, 'groups', gid));
    if (groupData && groupData.status === 'ARCHIVED') {
      throw new Error('Cannot add guest member to an archived group');
    }

    const memberId = (deps.generateUuidV4 || generateUuidV4)();
    const now = resolveTimestamp(fb.serverTimestamp);

    const member = {
      id: memberId,
      groupId: gid,
      displayName: trimmedName,
      type: 'GUEST',
      userId: null,
      role: 'MEMBER',
      status: 'ACTIVE',
      createdByUid: uid,
      joinedAt: now,
      claimedAt: null,
      updatedAt: now,
    };

    await fb.setDoc(fb.doc(db, 'groups', gid, 'members', memberId), member);
    return member;
  }

  async function hasAnotherActiveAdmin(fb, db, groupId, excludeMemberId) {
    if (typeof fb.getDocs !== 'function' || typeof fb.collection !== 'function') {
      return false;
    }
    const membersCol = fb.collection(db, 'groups', groupId, 'members');
    const target =
      typeof fb.query === 'function' && typeof fb.where === 'function'
        ? fb.query(membersCol, fb.where('status', '==', 'ACTIVE'))
        : membersCol;
    const snap = await fb.getDocs(target);
    for (const docSnap of snap.docs || []) {
      const data = docSnap.data ? docSnap.data() : {};
      if (docSnap.id !== excludeMemberId && data.status === 'ACTIVE' && data.role === 'ADMIN') {
        return true;
      }
    }
    return false;
  }

  async function removeMember({
    groupId,
    targetMemberId,
    memberNetBalancePaise,
    actingUid,
    members,
    expenses,
    settlements,
  }) {
    const gid = assertNonEmptyString(groupId, 'groupId');
    const mid = assertNonEmptyString(targetMemberId, 'targetMemberId');

    const balance = resolveNetBalancePaise({
      memberId: mid,
      memberNetBalancePaise,
      members,
      expenses,
      settlements,
    });
    if (balance !== 0) {
      throw new Error('Member must settle ₹0 balance before leaving/removal');
    }

    const fb = resolveFirebase();
    const db = requireDb(fb);
    const groupRef = fb.doc(db, 'groups', gid);
    const memberRef = fb.doc(db, 'groups', gid, 'members', mid);

    const groupData = await readExistingDoc(fb, groupRef);
    if (groupData && groupData.status === 'ARCHIVED') {
      throw new Error('Cannot remove member from an archived group');
    }

    const memberData = await readExistingDoc(fb, memberRef);
    if (!memberData) {
      throw new Error(`Member not found: ${mid}`);
    }
    if (memberData.status === 'REMOVED') {
      throw new Error('Member has already been removed');
    }

    const effectiveActingUid =
      (typeof actingUid === 'string' && actingUid.trim()) ||
      (fb.auth && fb.auth.currentUser && fb.auth.currentUser.uid) ||
      null;

    if (memberData.role === 'ADMIN') {
      const isSelfRemoval =
        effectiveActingUid && memberData.userId === effectiveActingUid;
      const isSoleRegistered =
        groupData && Array.isArray(groupData.memberUserIds) && groupData.memberUserIds.length <= 1;
      const hasAdminList = groupData && Array.isArray(groupData.adminUserIds);
      const hasOtherAdminInGroup = hasAdminList
        ? groupData.adminUserIds.some((id) => id !== memberData.userId)
        : true;
      const canQueryMembers =
        typeof fb.getDocs === 'function' && typeof fb.collection === 'function';
      const anotherAdminInMembers = canQueryMembers
        ? await hasAnotherActiveAdmin(fb, db, gid, mid)
        : !(isSoleRegistered || isSelfRemoval);
      const anotherAdminExists = hasAdminList
        ? hasOtherAdminInGroup && anotherAdminInMembers
        : anotherAdminInMembers;
      if (!anotherAdminExists) {
        throw new Error(
          'Sole admin cannot remove themselves; promote another admin or delete the group'
        );
      }
    }

    const now = resolveTimestamp(fb.serverTimestamp);
    const batch = fb.writeBatch(db);
    batch.update(memberRef, {
      status: 'REMOVED',
      updatedAt: now,
    });

    const groupUpdates = {
      removedMemberIds: fb.arrayUnion(mid),
      updatedAt: now,
    };
    if (memberData.type === 'REGISTERED' && typeof memberData.userId === 'string' && memberData.userId) {
      groupUpdates.memberUserIds = fb.arrayRemove(memberData.userId);
      if (memberData.role === 'ADMIN') {
        groupUpdates.adminUserIds = fb.arrayRemove(memberData.userId);
      }
    }
    batch.update(groupRef, groupUpdates);
    await batch.commit();

    return { groupId: gid, memberId: mid, status: 'REMOVED' };
  }

  async function leaveGroupVoluntarily({
    groupId,
    memberId,
    uid,
    memberNetBalancePaise,
    members,
    expenses,
    settlements,
  }) {
    const gid = assertNonEmptyString(groupId, 'groupId');
    const userUid = assertNonEmptyString(uid, 'uid');
    const mid =
      memberId !== undefined && memberId !== null
        ? assertNonEmptyString(memberId, 'memberId')
        : userUid;

    const balance = resolveNetBalancePaise({
      memberId: mid,
      memberNetBalancePaise,
      members,
      expenses,
      settlements,
    });
    if (balance !== 0) {
      throw new Error('Member must settle ₹0 balance before leaving/removal');
    }

    const fb = resolveFirebase();
    const db = requireDb(fb);
    const groupRef = fb.doc(db, 'groups', gid);
    const memberRef = fb.doc(db, 'groups', gid, 'members', mid);

    const groupData = await readExistingDoc(fb, groupRef);
    if (groupData && groupData.status === 'ARCHIVED') {
      throw new Error('Cannot leave an archived group');
    }

    const memberData = await readExistingDoc(fb, memberRef);
    if (!memberData) {
      throw new Error(`Member not found: ${mid}`);
    }
    if (memberData.status === 'REMOVED') {
      throw new Error('Member has already left or been removed');
    }
    if (memberData.type !== 'REGISTERED' || memberData.userId !== userUid) {
      throw new Error('Only the owning registered member can voluntarily leave');
    }
    if (memberData.role === 'ADMIN') {
      throw new Error('Group admins cannot leave voluntarily; promote another admin or delete the group');
    }

    const now = resolveTimestamp(fb.serverTimestamp);
    const batch = fb.writeBatch(db);
    batch.update(memberRef, {
      status: 'REMOVED',
      updatedAt: now,
    });
    batch.update(groupRef, {
      memberUserIds: fb.arrayRemove(userUid),
      removedMemberIds: fb.arrayUnion(mid),
      updatedAt: now,
    });
    await batch.commit();

    return { groupId: gid, memberId: mid, uid: userUid, status: 'REMOVED' };
  }

  async function promoteMemberToAdmin({ groupId, targetMemberId }) {
    const gid = assertNonEmptyString(groupId, 'groupId');
    const mid = assertNonEmptyString(targetMemberId, 'targetMemberId');

    const fb = resolveFirebase();
    const db = requireDb(fb);
    const groupRef = fb.doc(db, 'groups', gid);
    const memberRef = fb.doc(db, 'groups', gid, 'members', mid);

    const groupData = await readExistingDoc(fb, groupRef);
    if (groupData && groupData.status === 'ARCHIVED') {
      throw new Error('Cannot promote member in an archived group');
    }

    const memberData = await readExistingDoc(fb, memberRef);
    if (!memberData) {
      throw new Error(`Member not found: ${mid}`);
    }
    if (memberData.status !== 'ACTIVE') {
      throw new Error('Only active members can be promoted to admin');
    }
    if (
      memberData.type !== 'REGISTERED' ||
      typeof memberData.userId !== 'string' ||
      memberData.userId.trim().length === 0
    ) {
      throw new Error('Only registered members can be promoted to admin');
    }

    const targetUid = memberData.userId.trim();
    if (
      memberData.role === 'ADMIN' &&
      Array.isArray(groupData?.adminUserIds) &&
      groupData.adminUserIds.includes(targetUid)
    ) {
      return { groupId: gid, memberId: mid, userId: targetUid, role: 'ADMIN' };
    }

    const now = resolveTimestamp(fb.serverTimestamp);
    const batch = fb.writeBatch(db);
    batch.update(memberRef, {
      role: 'ADMIN',
      updatedAt: now,
    });
    batch.update(groupRef, {
      adminUserIds: fb.arrayUnion(targetUid),
      lastPromotedMemberId: mid,
      updatedAt: now,
    });
    await batch.commit();

    return { groupId: gid, memberId: mid, userId: targetUid, role: 'ADMIN' };
  }

  async function setGroupArchiveStatus({ groupId, status }) {
    const gid = assertNonEmptyString(groupId, 'groupId');
    if (status !== 'ACTIVE' && status !== 'ARCHIVED') {
      throw new Error(`Group status must be 'ACTIVE' or 'ARCHIVED', received: ${String(status)}`);
    }

    const fb = resolveFirebase();
    const db = requireDb(fb);
    const now = resolveTimestamp(fb.serverTimestamp);

    await fb.updateDoc(fb.doc(db, 'groups', gid), {
      status,
      updatedAt: now,
    });

    return { groupId: gid, status };
  }

  async function deleteGroupAsSoleAdmin({
    groupId,
    allMembersZeroBalance,
    actingUid,
    members,
    expenses,
    settlements,
  }) {
    const gid = assertNonEmptyString(groupId, 'groupId');
    const isZeroBalance = resolveAllMembersZeroBalance({
      allMembersZeroBalance,
      members,
      expenses,
      settlements,
    });
    if (!isZeroBalance) {
      throw new Error('All group members must have ₹0 balance before deleting the group');
    }

    const fb = resolveFirebase();
    const db = requireDb(fb);
    const groupRef = fb.doc(db, 'groups', gid);
    const groupData = await readExistingDoc(fb, groupRef);
    if (!groupData) {
      throw new Error(`Group not found: ${gid}`);
    }

    const activeRegisteredIds = Array.isArray(groupData.memberUserIds)
      ? groupData.memberUserIds
      : [];
    if (activeRegisteredIds.length > 1) {
      throw new Error('Cannot delete group while other active registered members exist');
    }

    const effectiveActingUid =
      (typeof actingUid === 'string' && actingUid.trim()) ||
      (fb.auth && fb.auth.currentUser && fb.auth.currentUser.uid) ||
      null;
    if (
      effectiveActingUid &&
      activeRegisteredIds.length === 1 &&
      activeRegisteredIds[0] !== effectiveActingUid
    ) {
      throw new Error('Only the sole active registered admin may delete this group');
    }

    await fb.deleteDoc(groupRef);
    return { groupId: gid, deleted: true };
  }

  return {
    createGroup,
    addGuestMember,
    removeMember,
    leaveGroupVoluntarily,
    promoteMemberToAdmin,
    setGroupArchiveStatus,
    deleteGroupAsSoleAdmin,
  };
}

const defaultGroupService = createGroupService();

module.exports = {
  createGroupService,
  createGroup: defaultGroupService.createGroup,
  addGuestMember: defaultGroupService.addGuestMember,
  removeMember: defaultGroupService.removeMember,
  leaveGroupVoluntarily: defaultGroupService.leaveGroupVoluntarily,
  promoteMemberToAdmin: defaultGroupService.promoteMemberToAdmin,
  setGroupArchiveStatus: defaultGroupService.setGroupArchiveStatus,
  deleteGroupAsSoleAdmin: defaultGroupService.deleteGroupAsSoleAdmin,
};
