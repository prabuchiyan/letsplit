const assert = require('assert');
const fs = require('fs');
const path = require('path');

const { sha256Hex } = require('../src/utils/cryptoUtils');
const { createGroupService } = require('../src/services/groupService');
const { createInviteService } = require('../src/services/inviteService');

function cloneValue(value) {
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  if (value instanceof Date) {
    return new Date(value.getTime());
  }
  if (Array.isArray(value)) {
    return value.map(cloneValue);
  }
  if (typeof value.toMillis === 'function' && typeof value.seconds === 'number') {
    return value;
  }
  if (value.__sentinel) {
    return value;
  }
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = cloneValue(v);
  }
  return out;
}

function createPermissionDeniedError(message = 'Missing or insufficient permissions.') {
  const err = new Error(message);
  err.code = 'permission-denied';
  return err;
}

function createMockFirestore({ actingUid = null } = {}) {
  const store = {
    groups: new Map(),
    members: new Map(),
    invites: new Map(),
    groupInvites: new Map(),
    expenses: new Map(),
    settlements: new Map(),
  };

  let currentActingUid = actingUid;
  const readLog = [];
  let timestampSeq = 0;

  function resolveCollectionStore(segments) {
    if (segments.length === 2 && segments[0] === 'groups') {
      return { map: store.groups, key: segments[1] };
    }
    if (segments.length === 4 && segments[0] === 'groups' && segments[2] === 'members') {
      return { map: store.members, key: `${segments[1]}/${segments[3]}` };
    }
    if (segments.length === 2 && segments[0] === 'invites') {
      return { map: store.invites, key: segments[1] };
    }
    if (segments.length === 4 && segments[0] === 'groups' && segments[2] === 'invites') {
      return { map: store.groupInvites, key: `${segments[1]}/${segments[3]}` };
    }
    if (segments.length === 4 && segments[0] === 'groups' && segments[2] === 'expenses') {
      return { map: store.expenses, key: `${segments[1]}/${segments[3]}` };
    }
    if (segments.length === 4 && segments[0] === 'groups' && segments[2] === 'settlements') {
      return { map: store.settlements, key: `${segments[1]}/${segments[3]}` };
    }
    throw new Error(`Unsupported document path: ${segments.join('/')}`);
  }

  function applyFieldValue(currentValue, incomingValue) {
    if (incomingValue && typeof incomingValue === 'object') {
      if (incomingValue.__sentinel === 'serverTimestamp' || incomingValue._methodName === 'serverTimestamp') {
        timestampSeq += 1;
        return `2026-12-02T12:00:${String(timestampSeq).padStart(2, '0')}Z`;
      }
      if (incomingValue.__sentinel === 'increment' || incomingValue._methodName === 'increment') {
        const delta = incomingValue.delta ?? incomingValue._operand ?? 1;
        return Number(currentValue || 0) + delta;
      }
      if (incomingValue.__sentinel === 'arrayUnion' || incomingValue._methodName === 'arrayUnion') {
        const items = incomingValue.items ?? incomingValue._elements ?? [];
        const base = Array.isArray(currentValue) ? [...currentValue] : [];
        for (const item of items) {
          if (!base.includes(item)) {
            base.push(item);
          }
        }
        return base;
      }
      if (incomingValue.__sentinel === 'arrayRemove' || incomingValue._methodName === 'arrayRemove') {
        const items = incomingValue.items ?? incomingValue._elements ?? [];
        const base = Array.isArray(currentValue) ? [...currentValue] : [];
        return base.filter((entry) => !items.includes(entry));
      }
    }
    return cloneValue(incomingValue);
  }

  function applySet(docRef, data) {
    const { map, key } = resolveCollectionStore(docRef.segments);
    const next = {};
    for (const [field, val] of Object.entries(data)) {
      next[field] = applyFieldValue(undefined, val);
    }
    map.set(key, next);
  }

  function applyUpdate(docRef, data) {
    const { map, key } = resolveCollectionStore(docRef.segments);
    const prev = map.get(key);
    if (!prev) {
      throw new Error(`Document does not exist for update: ${docRef.path}`);
    }
    const next = { ...prev };
    for (const [field, val] of Object.entries(data)) {
      next[field] = applyFieldValue(prev[field], val);
    }
    map.set(key, next);
  }

  function applyDelete(docRef) {
    const { map, key } = resolveCollectionStore(docRef.segments);
    map.delete(key);
  }

  const db = { __mockDb: true };

  const firestoreDeps = {
    db,
    doc(_db, ...segments) {
      return { path: segments.join('/'), segments };
    },
    collection(_db, ...segments) {
      return { path: segments.join('/'), segments };
    },
    where(field, op, value) {
      return { type: 'where', field, op, value };
    },
    orderBy(field, direction = 'asc') {
      return { type: 'orderBy', field, direction };
    },
    query(colRef, ...constraints) {
      return { colRef, constraints };
    },
    async getDoc(docRef) {
      readLog.push(docRef.path);
      if (currentActingUid) {
        if (docRef.segments.length === 2 && docRef.segments[0] === 'groups') {
          const group = store.groups.get(docRef.segments[1]);
          if (
            !group ||
            !Array.isArray(group.memberUserIds) ||
            !group.memberUserIds.includes(currentActingUid)
          ) {
            throw createPermissionDeniedError(
              `permission-denied: Cannot read ${docRef.path} before joining`
            );
          }
        } else if (
          docRef.segments.length === 4 &&
          docRef.segments[0] === 'groups' &&
          docRef.segments[2] === 'members'
        ) {
          const group = store.groups.get(docRef.segments[1]);
          if (
            !group ||
            !Array.isArray(group.memberUserIds) ||
            !group.memberUserIds.includes(currentActingUid)
          ) {
            throw createPermissionDeniedError(
              `permission-denied: Cannot read ${docRef.path} before joining`
            );
          }
        }
      }
      const { map, key } = resolveCollectionStore(docRef.segments);
      const data = map.get(key);
      return {
        id: docRef.segments[docRef.segments.length - 1],
        ref: docRef,
        exists: () => Boolean(data),
        data: () => (data ? cloneValue(data) : undefined),
      };
    },
    async getDocs(target) {
      const colRef = target.colRef || target;
      const constraints = target.constraints || [];
      const segments = colRef.segments;

      let entries = [];
      if (segments.length === 3 && segments[0] === 'groups' && segments[2] === 'members') {
        const groupId = segments[1];
        for (const [key, data] of store.members.entries()) {
          if (key.startsWith(`${groupId}/`)) {
            const id = key.split('/')[1];
            entries.push({ id, ref: { path: `groups/${groupId}/members/${id}`, segments: ['groups', groupId, 'members', id] }, data: cloneValue(data) });
          }
        }
      } else if (segments.length === 3 && segments[0] === 'groups' && segments[2] === 'invites') {
        const groupId = segments[1];
        for (const [key, data] of store.groupInvites.entries()) {
          if (key.startsWith(`${groupId}/`)) {
            const id = key.split('/')[1];
            entries.push({ id, ref: { path: `groups/${groupId}/invites/${id}`, segments: ['groups', groupId, 'invites', id] }, data: cloneValue(data) });
          }
        }
      } else {
        throw new Error(`Unsupported collection query in mock: ${segments.join('/')}`);
      }

      for (const c of constraints) {
        if (c.type === 'where' && c.op === '==') {
          entries = entries.filter((item) => item.data[c.field] === c.value);
        }
      }
      for (const c of constraints) {
        if (c.type === 'orderBy') {
          const dir = c.direction === 'desc' ? -1 : 1;
          entries.sort((a, b) => {
            const av = String(a.data[c.field] || '');
            const bv = String(b.data[c.field] || '');
            return av < bv ? -1 * dir : av > bv ? 1 * dir : 0;
          });
        }
      }

      return {
        docs: entries.map((e) => ({
          id: e.id,
          ref: e.ref,
          data: () => cloneValue(e.data),
        })),
      };
    },
    async setDoc(docRef, data) {
      applySet(docRef, data);
    },
    async updateDoc(docRef, data) {
      applyUpdate(docRef, data);
    },
    async deleteDoc(docRef) {
      applyDelete(docRef);
    },
    writeBatch() {
      const ops = [];
      return {
        set(docRef, data) {
          ops.push({ type: 'set', docRef, data });
        },
        update(docRef, data) {
          ops.push({ type: 'update', docRef, data });
        },
        delete(docRef) {
          ops.push({ type: 'delete', docRef });
        },
        async commit() {
          const snapshot = {
            groups: new Map([...store.groups.entries()].map(([k, v]) => [k, cloneValue(v)])),
            members: new Map([...store.members.entries()].map(([k, v]) => [k, cloneValue(v)])),
            invites: new Map([...store.invites.entries()].map(([k, v]) => [k, cloneValue(v)])),
            groupInvites: new Map([...store.groupInvites.entries()].map(([k, v]) => [k, cloneValue(v)])),
          };
          try {
            // Simulate Firestore Rules enforcement on atomic invite-join batches
            const joinGroupOp = ops.find(
              (op) =>
                op.type === 'update' &&
                op.docRef.segments.length === 2 &&
                op.docRef.segments[0] === 'groups' &&
                op.data &&
                op.data.lastJoinInviteHash !== undefined
            );
            if (joinGroupOp) {
              const gid = joinGroupOp.docRef.segments[1];
              const prevGroup = snapshot.groups.get(gid);
              const inviteOp = ops.find(
                (op) =>
                  op.type === 'update' &&
                  op.docRef.segments.length === 2 &&
                  op.docRef.segments[0] === 'invites'
              );
              const joiningUid = inviteOp && inviteOp.data ? inviteOp.data.lastRedeemedByUid : null;
              if (!prevGroup || prevGroup.status !== 'ACTIVE') {
                throw createPermissionDeniedError('permission-denied: group is not ACTIVE');
              }
              if (
                joiningUid &&
                Array.isArray(prevGroup.memberUserIds) &&
                prevGroup.memberUserIds.includes(joiningUid)
              ) {
                throw createPermissionDeniedError('permission-denied: already a member');
              }

              const memberOp = ops.find(
                (op) =>
                  op.docRef.segments.length === 4 &&
                  op.docRef.segments[0] === 'groups' &&
                  op.docRef.segments[2] === 'members'
              );
              if (memberOp) {
                const memberKey = `${gid}/${memberOp.docRef.segments[3]}`;
                const existingMember = snapshot.members.get(memberKey);
                if (memberOp.type === 'update') {
                  if (
                    !existingMember ||
                    existingMember.type !== 'GUEST' ||
                    existingMember.status !== 'ACTIVE' ||
                    existingMember.userId != null
                  ) {
                    throw createPermissionDeniedError('permission-denied: guest is not claimable');
                  }
                } else if (memberOp.type === 'set' && existingMember) {
                  throw createPermissionDeniedError(
                    'permission-denied: existing or removed member doc cannot rejoin'
                  );
                }
              }
            }

            for (const op of ops) {
              if (op.type === 'set') applySet(op.docRef, op.data);
              else if (op.type === 'update') applyUpdate(op.docRef, op.data);
              else if (op.type === 'delete') applyDelete(op.docRef);
            }
          } catch (err) {
            store.groups = snapshot.groups;
            store.members = snapshot.members;
            store.invites = snapshot.invites;
            store.groupInvites = snapshot.groupInvites;
            throw err;
          }
        },
      };
    },
    arrayUnion(...items) {
      return { __sentinel: 'arrayUnion', items };
    },
    arrayRemove(...items) {
      return { __sentinel: 'arrayRemove', items };
    },
    increment(delta) {
      return { __sentinel: 'increment', delta };
    },
    serverTimestamp() {
      return { __sentinel: 'serverTimestamp' };
    },
    Timestamp: {
      fromDate(date) {
        return {
          seconds: Math.floor(date.getTime() / 1000),
          nanoseconds: (date.getTime() % 1000) * 1e6,
          toMillis: () => date.getTime(),
          toDate: () => new Date(date.getTime()),
        };
      },
    },
  };

  return {
    store,
    firestoreDeps,
    setActingUid(uid) {
      currentActingUid = uid;
    },
    getReadLog() {
      return [...readLog];
    },
    clearReadLog() {
      readLog.length = 0;
    },
  };
}

function serializeStoreForLeakCheck(store) {
  const dump = {};
  for (const [name, map] of Object.entries(store)) {
    dump[name] = Object.fromEntries(map.entries());
  }
  return JSON.stringify(dump);
}

async function runTest(name, fn) {
  try {
    await fn();
    console.log(`PASS: ${name}`);
  } catch (err) {
    console.error(`FAIL: ${name}`);
    throw err;
  }
}

async function main() {
  await runTest('createGroup atomically creates group and creator ADMIN member doc', async () => {
    const { store, firestoreDeps } = createMockFirestore();
    const groupSvc = createGroupService({
      ...firestoreDeps,
      generateUuidV4: () => 'grp_uuid_1',
    });

    const { group, adminMember } = await groupSvc.createGroup({
      name: '  Goa Trip  ',
      description: '  December beach expenses ',
      creatorUid: 'uid_alice',
      creatorDisplayName: '  Alice  ',
    });

    assert.strictEqual(group.id, 'grp_uuid_1');
    assert.strictEqual(group.name, 'Goa Trip');
    assert.strictEqual(group.description, 'December beach expenses');
    assert.strictEqual(group.currency, 'INR');
    assert.strictEqual(group.status, 'ACTIVE');
    assert.strictEqual(group.createdByUid, 'uid_alice');
    assert.deepStrictEqual(group.memberUserIds, ['uid_alice']);
    assert.deepStrictEqual(group.adminUserIds, ['uid_alice']);
    assert.deepStrictEqual(group.removedMemberIds, []);
    assert.strictEqual(group.lastJoinInviteHash, null);
    assert.strictEqual(group.lastPromotedMemberId, null);

    assert.strictEqual(adminMember.id, 'uid_alice');
    assert.strictEqual(adminMember.groupId, 'grp_uuid_1');
    assert.strictEqual(adminMember.displayName, 'Alice');
    assert.strictEqual(adminMember.type, 'REGISTERED');
    assert.strictEqual(adminMember.userId, 'uid_alice');
    assert.strictEqual(adminMember.role, 'ADMIN');
    assert.strictEqual(adminMember.status, 'ACTIVE');
    assert.strictEqual(adminMember.claimedAt, null);

    assert.ok(store.groups.has('grp_uuid_1'));
    assert.ok(store.members.has('grp_uuid_1/uid_alice'));

    await assert.rejects(
      () =>
        groupSvc.createGroup({
          name: '   ',
          description: '',
          creatorUid: 'uid_alice',
          creatorDisplayName: 'Alice',
        }),
      Error
    );
  });

  await runTest('addGuestMember creates GUEST member and rejects when group is ARCHIVED', async () => {
    const { store, firestoreDeps } = createMockFirestore();
    let uuidSeq = 0;
    const groupSvc = createGroupService({
      ...firestoreDeps,
      generateUuidV4: () => `uuid_${++uuidSeq}`,
    });

    const { group } = await groupSvc.createGroup({
      name: 'Flatmates',
      description: '',
      creatorUid: 'uid_alice',
      creatorDisplayName: 'Alice',
    });

    const guest = await groupSvc.addGuestMember({
      groupId: group.id,
      displayName: '  Riya Guest ',
      adminUid: 'uid_alice',
    });

    assert.strictEqual(guest.id, 'uuid_2');
    assert.strictEqual(guest.groupId, group.id);
    assert.strictEqual(guest.displayName, 'Riya Guest');
    assert.strictEqual(guest.type, 'GUEST');
    assert.strictEqual(guest.userId, null);
    assert.strictEqual(guest.role, 'MEMBER');
    assert.strictEqual(guest.status, 'ACTIVE');
    assert.strictEqual(guest.createdByUid, 'uid_alice');
    assert.strictEqual(store.members.get(`${group.id}/${guest.id}`).type, 'GUEST');

    await groupSvc.setGroupArchiveStatus({ groupId: group.id, status: 'ARCHIVED' });
    await assert.rejects(
      () =>
        groupSvc.addGuestMember({
          groupId: group.id,
          displayName: 'Another Guest',
          adminUid: 'uid_alice',
        }),
      /archived/i
    );
  });

  await runTest('createGroupInvite never stores rawCode anywhere and forces maxUses=1 when claimMemberId is set', async () => {
    const { store, firestoreDeps } = createMockFirestore();
    const groupSvc = createGroupService({
      ...firestoreDeps,
      generateUuidV4: () => 'grp_1',
    });
    const inviteSvc = createInviteService({
      ...firestoreDeps,
      generateInviteCode: () => 'ABCD2345',
      now: () => Date.UTC(2026, 11, 2, 0, 0, 0),
    });

    await groupSvc.createGroup({
      name: 'Office Lunch',
      description: '',
      creatorUid: 'uid_alice',
      creatorDisplayName: 'Alice',
    });

    store.members.set('grp_1/guest_1', {
      id: 'guest_1',
      groupId: 'grp_1',
      displayName: 'Guest Bob',
      type: 'GUEST',
      userId: null,
      role: 'MEMBER',
      status: 'ACTIVE',
      createdByUid: 'uid_alice',
    });

    const created = await inviteSvc.createGroupInvite({
      groupId: 'grp_1',
      groupName: 'Office Lunch',
      adminUid: 'uid_alice',
      label: 'For Bob',
      claimMemberId: 'guest_1',
      maxUses: 10, // must be forced to 1
      expiresInDays: 7,
    });

    const expectedHash = sha256Hex('ABCD2345');
    assert.strictEqual(created.rawCode, 'ABCD2345');
    assert.strictEqual(created.codeHash, expectedHash);

    const topDoc = store.invites.get(expectedHash);
    const mirrorDoc = store.groupInvites.get(`grp_1/${expectedHash}`);
    assert.ok(topDoc);
    assert.ok(mirrorDoc);
    assert.strictEqual(topDoc.codeHash, expectedHash);
    assert.strictEqual(topDoc.maxUses, 1);
    assert.strictEqual(topDoc.usedCount, 0);
    assert.strictEqual(topDoc.claimMemberId, 'guest_1');
    assert.strictEqual(mirrorDoc.maxUses, 1);
    assert.strictEqual(mirrorDoc.label, 'For Bob');
    assert.strictEqual(mirrorDoc.claimMemberId, 'guest_1');

    // Never store rawCode anywhere in Firestore
    const serialized = serializeStoreForLeakCheck(store);
    assert.strictEqual(serialized.includes('ABCD2345'), false);
    assert.strictEqual(Object.prototype.hasOwnProperty.call(topDoc, 'rawCode'), false);
    assert.strictEqual(Object.prototype.hasOwnProperty.call(mirrorDoc, 'rawCode'), false);

    // Reject claiming a REGISTERED member
    await assert.rejects(
      () =>
        inviteSvc.createGroupInvite({
          groupId: 'grp_1',
          groupName: 'Office Lunch',
          adminUid: 'uid_alice',
          label: 'Invalid Claim',
          claimMemberId: 'uid_alice',
          maxUses: 1,
          expiresInDays: 7,
        }),
      /guest/i
    );

    // Reject claiming a non-existent memberId
    await assert.rejects(
      () =>
        inviteSvc.createGroupInvite({
          groupId: 'grp_1',
          groupName: 'Office Lunch',
          adminUid: 'uid_alice',
          label: 'Missing Guest Claim',
          claimMemberId: 'does_not_exist',
          maxUses: 1,
          expiresInDays: 7,
        }),
      (err) => err.message === 'Guest member not found'
    );
  });

  await runTest('listGroupInvites and revokeGroupInvite update both invite collections', async () => {
    const { store, firestoreDeps } = createMockFirestore();
    const groupSvc = createGroupService({
      ...firestoreDeps,
      generateUuidV4: () => 'grp_list',
    });
    let seq = 0;
    const codes = ['CODE2345', 'CODE6789'];
    const inviteSvc = createInviteService({
      ...firestoreDeps,
      generateInviteCode: () => codes[seq++],
      now: () => Date.UTC(2026, 11, 2, 0, 0, 0),
    });

    await groupSvc.createGroup({
      name: 'Trip',
      description: '',
      creatorUid: 'uid_alice',
      creatorDisplayName: 'Alice',
    });

    const first = await inviteSvc.createGroupInvite({
      groupId: 'grp_list',
      groupName: 'Trip',
      adminUid: 'uid_alice',
      label: 'First',
      claimMemberId: null,
      maxUses: 3,
      expiresInDays: 7,
    });
    const second = await inviteSvc.createGroupInvite({
      groupId: 'grp_list',
      groupName: 'Trip',
      adminUid: 'uid_alice',
      label: 'Second',
      claimMemberId: null,
      maxUses: 2,
      expiresInDays: 5,
    });

    const listed = await inviteSvc.listGroupInvites('grp_list');
    assert.strictEqual(listed.length, 2);

    await inviteSvc.revokeGroupInvite({ groupId: 'grp_list', codeHash: first.codeHash });
    assert.notStrictEqual(store.invites.get(first.codeHash).revokedAt, null);
    assert.notStrictEqual(store.groupInvites.get(`grp_list/${first.codeHash}`).revokedAt, null);
    assert.strictEqual(store.invites.get(second.codeHash).revokedAt, null);
  });

  await runTest('redeemInviteCode handles normalization, validation errors, regular join, and guest claiming', async () => {
    const { store, firestoreDeps } = createMockFirestore();
    let nowMs = Date.UTC(2026, 11, 2, 10, 0, 0);
    let nextCode = 'JOIN2345';
    let uuidSeq = 0;

    const groupSvc = createGroupService({
      ...firestoreDeps,
      generateUuidV4: () => `gen_${++uuidSeq}`,
    });
    const inviteSvc = createInviteService({
      ...firestoreDeps,
      generateInviteCode: () => nextCode,
      now: () => nowMs,
    });

    const { group } = await groupSvc.createGroup({
      name: 'Goa 2026',
      description: '',
      creatorUid: 'uid_alice',
      creatorDisplayName: 'Alice',
    });

    // General invite (maxUses = 2)
    const generalInvite = await inviteSvc.createGroupInvite({
      groupId: group.id,
      groupName: group.name,
      adminUid: 'uid_alice',
      label: 'General',
      claimMemberId: null,
      maxUses: 2,
      expiresInDays: 7,
    });

    // Reject unknown code
    await assert.rejects(
      () =>
        inviteSvc.redeemInviteCode({
          rawCode: 'ZZZZ9999',
          userUid: 'uid_bob',
          userDisplayName: 'Bob',
        }),
      /invalid|not found/i
    );

    // Reject already-a-member (Alice)
    await assert.rejects(
      () =>
        inviteSvc.redeemInviteCode({
          rawCode: 'join2345',
          userUid: 'uid_alice',
          userDisplayName: 'Alice',
        }),
      /already/i
    );

    // Bob redeems with whitespace and lowercase
    const bobJoin = await inviteSvc.redeemInviteCode({
      rawCode: '  join2345 \n',
      userUid: 'uid_bob',
      userDisplayName: '  Bob  ',
    });
    assert.deepStrictEqual(bobJoin, {
      groupId: group.id,
      memberId: 'uid_bob',
      claimedGuest: false,
    });
    assert.strictEqual(store.invites.get(generalInvite.codeHash).usedCount, 1);
    assert.strictEqual(store.groupInvites.get(`${group.id}/${generalInvite.codeHash}`).usedCount, 1);
    assert.strictEqual(store.invites.get(generalInvite.codeHash).lastRedeemedByUid, 'uid_bob');
    assert.deepStrictEqual(store.groups.get(group.id).memberUserIds, ['uid_alice', 'uid_bob']);
    assert.strictEqual(store.groups.get(group.id).lastJoinInviteHash, generalInvite.codeHash);
    assert.strictEqual(store.members.get(`${group.id}/uid_bob`).role, 'MEMBER');
    assert.strictEqual(store.members.get(`${group.id}/uid_bob`).type, 'REGISTERED');

    // Charlie redeems second slot -> hits maxUses = 2
    await inviteSvc.redeemInviteCode({
      rawCode: 'JOIN2345',
      userUid: 'uid_charlie',
      userDisplayName: 'Charlie',
    });
    assert.strictEqual(store.invites.get(generalInvite.codeHash).usedCount, 2);

    // 4th user rejected (maxed-out)
    await assert.rejects(
      () =>
        inviteSvc.redeemInviteCode({
          rawCode: 'JOIN2345',
          userUid: 'uid_dave',
          userDisplayName: 'Dave',
        }),
      /max/i
    );

    // Revoked invite rejected
    nextCode = 'REVK2345';
    const revocable = await inviteSvc.createGroupInvite({
      groupId: group.id,
      groupName: group.name,
      adminUid: 'uid_alice',
      label: 'Revoke Me',
      claimMemberId: null,
      maxUses: 5,
      expiresInDays: 7,
    });
    await inviteSvc.revokeGroupInvite({ groupId: group.id, codeHash: revocable.codeHash });
    await assert.rejects(
      () =>
        inviteSvc.redeemInviteCode({
          rawCode: 'REVK2345',
          userUid: 'uid_dave',
          userDisplayName: 'Dave',
        }),
      /revoked/i
    );

    // Expired invite rejected
    nextCode = 'EXPD2345';
    await inviteSvc.createGroupInvite({
      groupId: group.id,
      groupName: group.name,
      adminUid: 'uid_alice',
      label: 'Short Lived',
      claimMemberId: null,
      maxUses: 5,
      expiresInDays: 1,
    });
    nowMs += 2 * 24 * 60 * 60 * 1000; // Advance 2 days past expiry
    await assert.rejects(
      () =>
        inviteSvc.redeemInviteCode({
          rawCode: 'EXPD2345',
          userUid: 'uid_dave',
          userDisplayName: 'Dave',
        }),
      /expired/i
    );

    // Guest-claim invite preserves memberId and converts GUEST -> REGISTERED
    const guest = await groupSvc.addGuestMember({
      groupId: group.id,
      displayName: 'Guest Dave',
      adminUid: 'uid_alice',
    });
    nextCode = 'GUST2345';
    const guestInvite = await inviteSvc.createGroupInvite({
      groupId: group.id,
      groupName: group.name,
      adminUid: 'uid_alice',
      label: 'Claim Dave',
      claimMemberId: guest.id,
      maxUses: 5, // forced to 1
      expiresInDays: 7,
    });

    const daveJoin = await inviteSvc.redeemInviteCode({
      rawCode: 'gust2345',
      userUid: 'uid_dave',
      userDisplayName: 'Dave Real',
    });
    assert.deepStrictEqual(daveJoin, {
      groupId: group.id,
      memberId: guest.id,
      claimedGuest: true,
    });
    const claimedDoc = store.members.get(`${group.id}/${guest.id}`);
    assert.strictEqual(claimedDoc.id, guest.id);
    assert.strictEqual(claimedDoc.type, 'REGISTERED');
    assert.strictEqual(claimedDoc.userId, 'uid_dave');
    assert.strictEqual(claimedDoc.displayName, 'Dave Real');
    assert.notStrictEqual(claimedDoc.claimedAt, null);
    assert.ok(store.groups.get(group.id).memberUserIds.includes('uid_dave'));
    assert.strictEqual(store.groups.get(group.id).lastJoinInviteHash, guestInvite.codeHash);

    // Second redemption of guest claim fails
    await assert.rejects(
      () =>
        inviteSvc.redeemInviteCode({
          rawCode: 'GUST2345',
          userUid: 'uid_eve',
          userDisplayName: 'Eve',
        }),
      /max/i
    );
  });

  await runTest('removeMember and leaveGroupVoluntarily enforce ₹0 balance guard, role checks, and claimed-guest IDs', async () => {
    const { store, firestoreDeps } = createMockFirestore();
    let uuidSeq = 0;
    const groupSvc = createGroupService({
      ...firestoreDeps,
      generateUuidV4: () => `id_${++uuidSeq}`,
    });

    const { group } = await groupSvc.createGroup({
      name: 'Flat',
      description: '',
      creatorUid: 'uid_alice',
      creatorDisplayName: 'Alice',
    });

    // Seed registered Bob, claimed guest Charlie, and guest Riya
    store.groups.get(group.id).memberUserIds.push('uid_bob', 'uid_charlie');
    store.members.set(`${group.id}/uid_bob`, {
      id: 'uid_bob',
      groupId: group.id,
      displayName: 'Bob',
      type: 'REGISTERED',
      userId: 'uid_bob',
      role: 'MEMBER',
      status: 'ACTIVE',
    });
    store.members.set(`${group.id}/guest_charlie_uuid`, {
      id: 'guest_charlie_uuid',
      groupId: group.id,
      displayName: 'Charlie',
      type: 'REGISTERED',
      userId: 'uid_charlie',
      role: 'MEMBER',
      status: 'ACTIVE',
      claimedAt: '2026-12-01T00:00:00Z',
    });
    const riyaGuest = await groupSvc.addGuestMember({
      groupId: group.id,
      displayName: 'Riya',
      adminUid: 'uid_alice',
    });

    // Non-zero balance throws exact guard message
    await assert.rejects(
      () =>
        groupSvc.removeMember({
          groupId: group.id,
          targetMemberId: 'uid_bob',
          memberNetBalancePaise: 500,
        }),
      (err) => err.message === 'Member must settle ₹0 balance before leaving/removal'
    );
    await assert.rejects(
      () =>
        groupSvc.leaveGroupVoluntarily({
          groupId: group.id,
          memberId: 'uid_bob',
          uid: 'uid_bob',
          memberNetBalancePaise: -100,
        }),
      (err) => err.message === 'Member must settle ₹0 balance before leaving/removal'
    );

    // Admin cannot leave via leaveGroupVoluntarily even at ₹0
    await assert.rejects(
      () =>
        groupSvc.leaveGroupVoluntarily({
          groupId: group.id,
          memberId: 'uid_alice',
          uid: 'uid_alice',
          memberNetBalancePaise: 0,
        }),
      /admin/i
    );

    // Admin cannot remove self via removeMember if sole admin
    await assert.rejects(
      () =>
        groupSvc.removeMember({
          groupId: group.id,
          targetMemberId: 'uid_alice',
          memberNetBalancePaise: 0,
          actingUid: 'uid_alice',
        }),
      /sole admin/i
    );

    // Removing guest adds to removedMemberIds without altering memberUserIds
    await groupSvc.removeMember({
      groupId: group.id,
      targetMemberId: riyaGuest.id,
      memberNetBalancePaise: 0,
      actingUid: 'uid_alice',
    });
    assert.strictEqual(store.members.get(`${group.id}/${riyaGuest.id}`).status, 'REMOVED');
    assert.ok(store.groups.get(group.id).removedMemberIds.includes(riyaGuest.id));
    assert.deepStrictEqual(store.groups.get(group.id).memberUserIds, ['uid_alice', 'uid_bob', 'uid_charlie']);

    // Removing claimed-guest REGISTERED member removes userId from memberUserIds and adds memberId to removedMemberIds
    await groupSvc.removeMember({
      groupId: group.id,
      targetMemberId: 'guest_charlie_uuid',
      memberNetBalancePaise: 0,
      actingUid: 'uid_alice',
    });
    assert.strictEqual(store.members.get(`${group.id}/guest_charlie_uuid`).status, 'REMOVED');
    assert.strictEqual(store.groups.get(group.id).memberUserIds.includes('uid_charlie'), false);
    assert.ok(store.groups.get(group.id).removedMemberIds.includes('guest_charlie_uuid'));

    // Voluntary non-admin leave at ₹0
    await groupSvc.leaveGroupVoluntarily({
      groupId: group.id,
      memberId: 'uid_bob',
      uid: 'uid_bob',
      memberNetBalancePaise: 0,
    });
    assert.strictEqual(store.members.get(`${group.id}/uid_bob`).status, 'REMOVED');
    assert.deepStrictEqual(store.groups.get(group.id).memberUserIds, ['uid_alice']);
    assert.ok(store.groups.get(group.id).removedMemberIds.includes('uid_bob'));
  });

  await runTest('promoteMemberToAdmin, setGroupArchiveStatus, and deleteGroupAsSoleAdmin enforce all preconditions', async () => {
    const { store, firestoreDeps } = createMockFirestore();
    let uuidSeq = 0;
    const groupSvc = createGroupService({
      ...firestoreDeps,
      generateUuidV4: () => `g_${++uuidSeq}`,
    });

    const { group } = await groupSvc.createGroup({
      name: 'Solo Check',
      description: '',
      creatorUid: 'uid_alice',
      creatorDisplayName: 'Alice',
    });

    store.groups.get(group.id).memberUserIds.push('uid_bob');
    store.members.set(`${group.id}/uid_bob`, {
      id: 'uid_bob',
      groupId: group.id,
      displayName: 'Bob',
      type: 'REGISTERED',
      userId: 'uid_bob',
      role: 'MEMBER',
      status: 'ACTIVE',
    });
    const guest = await groupSvc.addGuestMember({
      groupId: group.id,
      displayName: 'Guest',
      adminUid: 'uid_alice',
    });

    // Cannot promote GUEST
    await assert.rejects(
      () => groupSvc.promoteMemberToAdmin({ groupId: group.id, targetMemberId: guest.id }),
      /registered/i
    );

    // Promote Bob -> ADMIN (updates both member role and group adminUserIds)
    await groupSvc.promoteMemberToAdmin({ groupId: group.id, targetMemberId: 'uid_bob' });
    assert.strictEqual(store.members.get(`${group.id}/uid_bob`).role, 'ADMIN');
    assert.deepStrictEqual(store.groups.get(group.id).adminUserIds, ['uid_alice', 'uid_bob']);

    // Cannot delete group when other active registered users exist
    await assert.rejects(
      () => groupSvc.deleteGroupAsSoleAdmin({ groupId: group.id, allMembersZeroBalance: true }),
      /other active|sole/i
    );

    // Remove promoted ADMIN Bob at ₹0 balance -> removes uid_bob from both memberUserIds and adminUserIds
    await groupSvc.removeMember({
      groupId: group.id,
      targetMemberId: 'uid_bob',
      memberNetBalancePaise: 0,
      actingUid: 'uid_alice',
    });
    assert.deepStrictEqual(store.groups.get(group.id).memberUserIds, ['uid_alice']);
    assert.deepStrictEqual(store.groups.get(group.id).adminUserIds, ['uid_alice']);

    // Cannot delete group when any member has non-zero balance
    await assert.rejects(
      () => groupSvc.deleteGroupAsSoleAdmin({ groupId: group.id, allMembersZeroBalance: false }),
      /balance|zero/i
    );

    // Archive & unarchive toggle
    await groupSvc.setGroupArchiveStatus({ groupId: group.id, status: 'ARCHIVED' });
    assert.strictEqual(store.groups.get(group.id).status, 'ARCHIVED');
    await assert.rejects(
      () => groupSvc.setGroupArchiveStatus({ groupId: group.id, status: 'INVALID' }),
      Error
    );
    await groupSvc.setGroupArchiveStatus({ groupId: group.id, status: 'ACTIVE' });
    assert.strictEqual(store.groups.get(group.id).status, 'ACTIVE');

    // Delete succeeds when sole registered member and allMembersZeroBalance === true
    await groupSvc.deleteGroupAsSoleAdmin({ groupId: group.id, allMembersZeroBalance: true });
    assert.strictEqual(store.groups.has(group.id), false);
  });

  await runTest('default firebase/firestore sentinels, archived invite rejection, and balanceEngine fallback work cleanly', async () => {
    const { store, firestoreDeps } = createMockFirestore();
    const {
      arrayUnion: _au,
      arrayRemove: _ar,
      increment: _inc,
      serverTimestamp: _st,
      Timestamp: _ts,
      ...depsWithoutSentinels
    } = firestoreDeps;

    const groupSvc = createGroupService({
      ...depsWithoutSentinels,
      generateUuidV4: () => 'grp_real_sentinels',
    });
    const inviteSvc = createInviteService({
      ...depsWithoutSentinels,
      generateInviteCode: () => 'REAL2345',
    });

    const { group } = await groupSvc.createGroup({
      name: 'Sentinel Test',
      description: '',
      creatorUid: 'uid_alice',
      creatorDisplayName: 'Alice',
    });

    const inv = await inviteSvc.createGroupInvite({
      groupId: group.id,
      groupName: group.name,
      adminUid: 'uid_alice',
      label: 'Real Timestamp',
      claimMemberId: null,
      maxUses: 2,
      expiresInDays: 3,
    });
    assert.strictEqual(typeof store.invites.get(inv.codeHash).expiresAt.toMillis, 'function');

    await inviteSvc.redeemInviteCode({
      rawCode: inv.rawCode,
      userUid: 'uid_bob',
      userDisplayName: 'Bob',
    });
    assert.strictEqual(store.invites.get(inv.codeHash).usedCount, 1);
    assert.deepStrictEqual(store.groups.get(group.id).memberUserIds, ['uid_alice', 'uid_bob']);

    // Cannot remove sole admin even without passing actingUid when Bob is only MEMBER
    await assert.rejects(
      () =>
        groupSvc.removeMember({
          groupId: group.id,
          targetMemberId: 'uid_alice',
          memberNetBalancePaise: 0,
        }),
      /sole admin/i
    );

    // balanceEngine integration check: Bob has unsettled ₹50 balance -> leave throws
    await assert.rejects(
      () =>
        groupSvc.leaveGroupVoluntarily({
          groupId: group.id,
          memberId: 'uid_bob',
          uid: 'uid_bob',
          members: [
            { id: 'uid_alice', displayName: 'Alice' },
            { id: 'uid_bob', displayName: 'Bob' },
          ],
          expenses: [
            {
              amountPaise: 10000,
              paidByMemberId: 'uid_alice',
              splits: { uid_alice: 5000, uid_bob: 5000 },
              deletedAt: null,
            },
          ],
          settlements: [],
        }),
      (err) => err.message === 'Member must settle ₹0 balance before leaving/removal'
    );

    // Settling Bob's ₹50 -> balanceEngine yields 0 -> leave succeeds
    await groupSvc.leaveGroupVoluntarily({
      groupId: group.id,
      memberId: 'uid_bob',
      uid: 'uid_bob',
      members: [
        { id: 'uid_alice', displayName: 'Alice' },
        { id: 'uid_bob', displayName: 'Bob' },
      ],
      expenses: [
        {
          amountPaise: 10000,
          paidByMemberId: 'uid_alice',
          splits: { uid_alice: 5000, uid_bob: 5000 },
          deletedAt: null,
        },
      ],
      settlements: [
        {
          fromMemberId: 'uid_bob',
          toMemberId: 'uid_alice',
          amountPaise: 5000,
          deletedAt: null,
        },
      ],
    });
    assert.strictEqual(store.members.get(`${group.id}/uid_bob`).status, 'REMOVED');

    // Archived group blocks invite redemption
    await groupSvc.setGroupArchiveStatus({ groupId: group.id, status: 'ARCHIVED' });
    await assert.rejects(
      () =>
        inviteSvc.redeemInviteCode({
          rawCode: inv.rawCode,
          userUid: 'uid_charlie',
          userDisplayName: 'Charlie',
        }),
      /archived/i
    );
  });

  await runTest('claimed guest promoted via promoteMemberToAdmin updates adminUserIds and survives creator removal', async () => {
    const { store, firestoreDeps } = createMockFirestore();
    let uuidSeq = 0;
    const groupSvc = createGroupService({
      ...firestoreDeps,
      generateUuidV4: () => `cg_${++uuidSeq}`,
    });
    const inviteSvc = createInviteService({
      ...firestoreDeps,
      generateInviteCode: () => 'CLAIM999',
      now: () => Date.UTC(2026, 11, 2, 10, 0, 0),
    });

    const { group } = await groupSvc.createGroup({
      name: 'Claimed Admin Trip',
      description: '',
      creatorUid: 'uid_alice',
      creatorDisplayName: 'Alice',
    });
    const guest = await groupSvc.addGuestMember({
      groupId: group.id,
      displayName: 'Guest Bob',
      adminUid: 'uid_alice',
    });
    const claimInvite = await inviteSvc.createGroupInvite({
      groupId: group.id,
      groupName: group.name,
      adminUid: 'uid_alice',
      label: 'Bob Claim',
      claimMemberId: guest.id,
      maxUses: 1,
      expiresInDays: 7,
    });

    const redeemed = await inviteSvc.redeemInviteCode({
      rawCode: claimInvite.rawCode,
      userUid: 'uid_bob',
      userDisplayName: 'Bob Real',
    });
    assert.strictEqual(redeemed.memberId, guest.id);
    assert.notStrictEqual(redeemed.memberId, 'uid_bob');
    assert.deepStrictEqual(store.groups.get(group.id).adminUserIds, ['uid_alice']);

    // Add Charlie so voluntary leave can also verify adminUserIds remains untouched
    store.groups.get(group.id).memberUserIds.push('uid_charlie');
    store.members.set(`${group.id}/uid_charlie`, {
      id: 'uid_charlie',
      groupId: group.id,
      displayName: 'Charlie',
      type: 'REGISTERED',
      userId: 'uid_charlie',
      role: 'MEMBER',
      status: 'ACTIVE',
    });
    await groupSvc.leaveGroupVoluntarily({
      groupId: group.id,
      memberId: 'uid_charlie',
      uid: 'uid_charlie',
      memberNetBalancePaise: 0,
    });
    assert.deepStrictEqual(store.groups.get(group.id).adminUserIds, ['uid_alice']);

    // Promote claimed-guest Bob (memberId != uid_bob) to ADMIN
    await groupSvc.promoteMemberToAdmin({
      groupId: group.id,
      targetMemberId: guest.id,
    });
    assert.strictEqual(store.members.get(`${group.id}/${guest.id}`).role, 'ADMIN');
    assert.deepStrictEqual(store.groups.get(group.id).adminUserIds, ['uid_alice', 'uid_bob']);
    assert.strictEqual(store.groups.get(group.id).lastPromotedMemberId, guest.id);

    // Original creator Alice can now be removed at ₹0 because uid_bob is an active ADMIN in adminUserIds
    await groupSvc.removeMember({
      groupId: group.id,
      targetMemberId: 'uid_alice',
      memberNetBalancePaise: 0,
      actingUid: 'uid_bob',
    });
    assert.deepStrictEqual(store.groups.get(group.id).memberUserIds, ['uid_bob']);
    assert.deepStrictEqual(store.groups.get(group.id).adminUserIds, ['uid_bob']);

    // Claimed-guest Bob is now sole admin and cannot remove self
    await assert.rejects(
      () =>
        groupSvc.removeMember({
          groupId: group.id,
          targetMemberId: guest.id,
          memberNetBalancePaise: 0,
          actingUid: 'uid_bob',
        }),
      /sole admin/i
    );
  });

  await runTest('leaveGroupVoluntarily works for claimed-guest member (including after prior standard leave) and ARCHIVED guards block mutations', async () => {
    const { store, firestoreDeps } = createMockFirestore();
    let uuidSeq = 0;
    let codeSeq = 0;
    const codes = ['INV12345', 'INV67890'];
    const groupSvc = createGroupService({
      ...firestoreDeps,
      generateUuidV4: () => `arch_${++uuidSeq}`,
    });
    const inviteSvc = createInviteService({
      ...firestoreDeps,
      generateInviteCode: () => codes[codeSeq++],
      now: () => Date.UTC(2026, 11, 2, 10, 0, 0),
    });

    const { group } = await groupSvc.createGroup({
      name: 'Claimed Leave & Archive Test',
      description: '',
      creatorUid: 'uid_alice',
      creatorDisplayName: 'Alice',
    });

    // Bob joins normally, leaves, then later claims a guest (memberId != uid_bob) and leaves again
    const generalInv = await inviteSvc.createGroupInvite({
      groupId: group.id,
      groupName: group.name,
      adminUid: 'uid_alice',
      label: 'General',
      claimMemberId: null,
      maxUses: 3,
      expiresInDays: 7,
    });
    await inviteSvc.redeemInviteCode({
      rawCode: generalInv.rawCode,
      userUid: 'uid_bob',
      userDisplayName: 'Bob',
    });
    await groupSvc.leaveGroupVoluntarily({
      groupId: group.id,
      memberId: 'uid_bob',
      uid: 'uid_bob',
      memberNetBalancePaise: 0,
    });
    assert.strictEqual(store.members.get(`${group.id}/uid_bob`).status, 'REMOVED');

    const guestBob = await groupSvc.addGuestMember({
      groupId: group.id,
      displayName: 'Bob Guest Slot',
      adminUid: 'uid_alice',
    });
    const claimInv = await inviteSvc.createGroupInvite({
      groupId: group.id,
      groupName: group.name,
      adminUid: 'uid_alice',
      label: 'Claim Bob',
      claimMemberId: guestBob.id,
      maxUses: 1,
      expiresInDays: 7,
    });
    const claimed = await inviteSvc.redeemInviteCode({
      rawCode: claimInv.rawCode,
      userUid: 'uid_bob',
      userDisplayName: 'Bob Reclaimed',
    });
    assert.strictEqual(claimed.memberId, guestBob.id);
    assert.notStrictEqual(claimed.memberId, 'uid_bob');

    // Voluntary leave on claimed guest (memberId != uid_bob) works cleanly
    await groupSvc.leaveGroupVoluntarily({
      groupId: group.id,
      memberId: guestBob.id,
      uid: 'uid_bob',
      memberNetBalancePaise: 0,
    });
    assert.strictEqual(store.members.get(`${group.id}/${guestBob.id}`).status, 'REMOVED');
    assert.deepStrictEqual(store.groups.get(group.id).memberUserIds, ['uid_alice']);
    assert.ok(store.groups.get(group.id).removedMemberIds.includes(guestBob.id));
    assert.deepStrictEqual(store.groups.get(group.id).adminUserIds, ['uid_alice']);

    // Add active registered Charlie and guest Dave, then archive group to verify ARCHIVED guards
    store.groups.get(group.id).memberUserIds.push('uid_charlie');
    store.members.set(`${group.id}/uid_charlie`, {
      id: 'uid_charlie',
      groupId: group.id,
      displayName: 'Charlie',
      type: 'REGISTERED',
      userId: 'uid_charlie',
      role: 'MEMBER',
      status: 'ACTIVE',
    });
    const guestDave = await groupSvc.addGuestMember({
      groupId: group.id,
      displayName: 'Dave Guest',
      adminUid: 'uid_alice',
    });

    await groupSvc.setGroupArchiveStatus({ groupId: group.id, status: 'ARCHIVED' });

    await assert.rejects(
      () =>
        inviteSvc.createGroupInvite({
          groupId: group.id,
          groupName: group.name,
          adminUid: 'uid_alice',
          label: 'Blocked',
          claimMemberId: null,
          maxUses: 1,
          expiresInDays: 7,
        }),
      /archived/i
    );
    await assert.rejects(
      () =>
        groupSvc.removeMember({
          groupId: group.id,
          targetMemberId: guestDave.id,
          memberNetBalancePaise: 0,
          actingUid: 'uid_alice',
        }),
      /archived/i
    );
    await assert.rejects(
      () =>
        groupSvc.leaveGroupVoluntarily({
          groupId: group.id,
          memberId: 'uid_charlie',
          uid: 'uid_charlie',
          memberNetBalancePaise: 0,
        }),
      /archived/i
    );
    await assert.rejects(
      () =>
        groupSvc.promoteMemberToAdmin({
          groupId: group.id,
          targetMemberId: 'uid_charlie',
        }),
      /archived/i
    );
  });

  await runTest('firestore.rules and firestore.indexes.json exist and contain required policies and indexes', async () => {
    const rootDir = path.join(__dirname, '..');
    const rulesPath = path.join(rootDir, 'firestore.rules');
    const indexesPath = path.join(rootDir, 'firestore.indexes.json');

    assert.ok(fs.existsSync(rulesPath), 'firestore.rules must exist');
    assert.ok(fs.existsSync(indexesPath), 'firestore.indexes.json must exist');

    const rules = fs.readFileSync(rulesPath, 'utf8');
    assert.ok(rules.includes("rules_version = '2';"));
    assert.ok(rules.includes('request.auth != null'));
    assert.ok(rules.includes('match /users/{uid}'));
    assert.ok(rules.includes('function isGroupMember(groupId)'));
    assert.ok(rules.includes('function isGroupAdmin(groupId)'));
    assert.ok(rules.includes('d.adminUserIds == [request.auth.uid]'));
    assert.ok(rules.includes('request.auth.uid in groupData(groupId).adminUserIds'));
    assert.ok(rules.includes('next.memberUserIds.hasAll(next.adminUserIds)'));
    assert.ok(rules.includes('listValue.toSet().size() == listValue.size()'));
    assert.ok(rules.includes('isUniqueList(next.memberUserIds)'));
    assert.ok(rules.includes('isUniqueList(next.removedMemberIds)'));
    assert.ok(rules.includes('expData.splits.keys().hasAny(g.removedMemberIds)'));
    assert.ok(rules.includes('splits.keys().toSet() =='));
    assert.ok(rules.includes('!expenseReferencesRemovedMember(groupId, request.resource.data)'));
    assert.ok(rules.includes('!settlementReferencesRemovedMember(groupId, request.resource.data)'));
    assert.ok(rules.includes('isValidInviteClaimTarget('));
    assert.ok(rules.includes('lastPromotedMemberId'));
    assert.ok(rules.includes('.removeAll('));
    assert.ok(rules.includes('function isGroupActive(groupId)'));
    assert.ok(rules.includes('allow list: if false;'));
    assert.ok(rules.includes('getAfter('));
    assert.ok(rules.includes('match /groups/{groupId}'));
    assert.ok(rules.includes('match /invites/{codeHash}'));
    assert.ok(rules.includes('match /members/{memberId}'));
    assert.ok(rules.includes('match /expenses/{expenseId}'));
    assert.ok(rules.includes('match /settlements/{settlementId}'));
    assert.ok(rules.includes('version == resource.data.version + 1'));
    assert.ok(rules.includes('removedMemberIds'));
    assert.ok(rules.includes('hasAny('));
    assert.ok(rules.includes('deletedAt == resource.data.deletedAt'));

    const indexes = JSON.parse(fs.readFileSync(indexesPath, 'utf8'));
    assert.ok(Array.isArray(indexes.indexes) && indexes.indexes.length >= 4);
    for (const idx of indexes.indexes) {
      assert.strictEqual(idx.queryScope, 'COLLECTION');
      assert.ok(Array.isArray(idx.fields) && idx.fields.length >= 2);
    }
  });

  await runTest('redeemInviteCode avoids forbidden pre-join group/member reads under strict Firestore read isolation', async () => {
    const {
      store,
      firestoreDeps,
      setActingUid,
      getReadLog,
      clearReadLog,
    } = createMockFirestore();
    let uuidSeq = 0;
    let codeSeq = 0;
    const codes = ['READ1111', 'READ2222', 'READ3333'];

    const groupSvc = createGroupService({
      ...firestoreDeps,
      generateUuidV4: () => `iso_${++uuidSeq}`,
    });
    const inviteSvc = createInviteService({
      ...firestoreDeps,
      generateInviteCode: () => codes[codeSeq++],
      now: () => Date.UTC(2026, 11, 2, 10, 0, 0),
    });

    const { group } = await groupSvc.createGroup({
      name: 'Read Isolated Group',
      description: '',
      creatorUid: 'uid_alice',
      creatorDisplayName: 'Alice',
    });

    const generalInv = await inviteSvc.createGroupInvite({
      groupId: group.id,
      groupName: group.name,
      adminUid: 'uid_alice',
      label: 'Standard',
      claimMemberId: null,
      maxUses: 3,
      expiresInDays: 7,
    });
    const guest = await groupSvc.addGuestMember({
      groupId: group.id,
      displayName: 'Guest Priya',
      adminUid: 'uid_alice',
    });
    const claimInv = await inviteSvc.createGroupInvite({
      groupId: group.id,
      groupName: group.name,
      adminUid: 'uid_alice',
      label: 'Claim Priya',
      claimMemberId: guest.id,
      maxUses: 1,
      expiresInDays: 7,
    });

    // Enforce pre-join read isolation for uid_bob (not yet in memberUserIds)
    setActingUid('uid_bob');
    await assert.rejects(
      () => firestoreDeps.getDoc(firestoreDeps.doc(firestoreDeps.db, 'groups', group.id)),
      (err) => err.code === 'permission-denied'
    );
    await assert.rejects(
      () =>
        firestoreDeps.getDoc(
          firestoreDeps.doc(firestoreDeps.db, 'groups', group.id, 'members', guest.id)
        ),
      (err) => err.code === 'permission-denied'
    );

    clearReadLog();
    const standardJoin = await inviteSvc.redeemInviteCode({
      rawCode: generalInv.rawCode,
      userUid: 'uid_bob',
      userDisplayName: 'Bob',
      joinedGroupIds: [],
    });
    assert.deepStrictEqual(standardJoin, {
      groupId: group.id,
      memberId: 'uid_bob',
      claimedGuest: false,
    });
    assert.deepStrictEqual(getReadLog(), [`invites/${generalInv.codeHash}`]);

    // Enforce pre-join read isolation for uid_priya claiming guest slot
    setActingUid('uid_priya');
    clearReadLog();
    const guestJoin = await inviteSvc.redeemInviteCode({
      rawCode: claimInv.rawCode,
      userUid: 'uid_priya',
      userDisplayName: 'Priya Real',
      joinedGroupIds: [],
    });
    assert.deepStrictEqual(guestJoin, {
      groupId: group.id,
      memberId: guest.id,
      claimedGuest: true,
    });
    assert.deepStrictEqual(getReadLog(), [`invites/${claimInv.codeHash}`]);
    assert.strictEqual(store.members.get(`${group.id}/${guest.id}`).userId, 'uid_priya');

    // Caller-supplied joinedGroupIds fast-fails before committing
    await assert.rejects(
      () =>
        inviteSvc.redeemInviteCode({
          rawCode: generalInv.rawCode,
          userUid: 'uid_bob',
          userDisplayName: 'Bob',
          joinedGroupIds: [group.id],
        }),
      (err) => err.message === 'You are already a member of this group'
    );

    // Previously removed standard member cannot rejoin via standard invite (rules deny overwrite)
    setActingUid('uid_alice');
    await groupSvc.leaveGroupVoluntarily({
      groupId: group.id,
      memberId: 'uid_bob',
      uid: 'uid_bob',
      memberNetBalancePaise: 0,
    });
    setActingUid('uid_bob');
    await assert.rejects(
      () =>
        inviteSvc.redeemInviteCode({
          rawCode: generalInv.rawCode,
          userUid: 'uid_bob',
          userDisplayName: 'Bob',
          joinedGroupIds: [],
        }),
      /previously be a member/i
    );

    // Archived group rejection via batch.commit permission-denied translates cleanly
    setActingUid('uid_alice');
    const extraInv = await inviteSvc.createGroupInvite({
      groupId: group.id,
      groupName: group.name,
      adminUid: 'uid_alice',
      label: 'Before Archive',
      claimMemberId: null,
      maxUses: 2,
      expiresInDays: 7,
    });
    await groupSvc.setGroupArchiveStatus({ groupId: group.id, status: 'ARCHIVED' });
    setActingUid('uid_eve');
    await assert.rejects(
      () =>
        inviteSvc.redeemInviteCode({
          rawCode: extraInv.rawCode,
          userUid: 'uid_eve',
          userDisplayName: 'Eve',
          joinedGroupIds: [],
        }),
      /Unable to join group.*archived/i
    );

    // Non-permission errors (e.g., unavailable) propagate unchanged
    const offlineInviteSvc = createInviteService({
      ...firestoreDeps,
      now: () => Date.UTC(2026, 11, 2, 10, 0, 0),
      writeBatch() {
        return {
          update() {},
          set() {},
          delete() {},
          async commit() {
            const err = new Error('Firestore backend unavailable');
            err.code = 'unavailable';
            throw err;
          },
        };
      },
    });
    await assert.rejects(
      () =>
        offlineInviteSvc.redeemInviteCode({
          rawCode: extraInv.rawCode,
          userUid: 'uid_eve',
          userDisplayName: 'Eve',
          joinedGroupIds: [],
        }),
      (err) => err.code === 'unavailable'
    );
  });

  console.log('\nAll groups and invites tests passed!');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
