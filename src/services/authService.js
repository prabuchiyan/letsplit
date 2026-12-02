const { getFirebaseClients } = require('./firebase');
const { clearAllLocalData } = require('../database/init');
const { queueRepository } = require('../database/queueRepository');

class UnsyncedDataError extends Error {
  /**
   * Error thrown when logout is attempted while local pending/failed sync items exist.
   * @param {string} [message]
   * @param {{ pendingCount?: number, failedCount?: number }} [counts]
   */
  constructor(message, counts = {}) {
    const pendingCount = Number(counts.pendingCount || 0);
    const failedCount = Number(counts.failedCount || 0);
    super(
      message ||
        `Cannot log out with unsynced local changes (${pendingCount} pending, ${failedCount} failed).`
    );
    this.name = 'UnsyncedDataError';
    this.code = 'UNSYNCED_DATA';
    this.pendingCount = pendingCount;
    this.failedCount = failedCount;
  }
}

function assertNonEmptyString(value, fieldName) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`${fieldName} must be a non-empty string`);
  }
  return value.trim();
}

function normalizeAuthUser(user, fallbackEmail = '', fallbackDisplayName = '') {
  return {
    uid: user.uid,
    email: user.email || fallbackEmail,
    displayName: user.displayName || fallbackDisplayName,
  };
}

function isActiveRegisteredMember(memberData) {
  if (!memberData || typeof memberData !== 'object') {
    return false;
  }
  const type = memberData.type || 'REGISTERED';
  const status = memberData.status || 'ACTIVE';
  return type === 'REGISTERED' && status === 'ACTIVE';
}

/**
 * Create an Auth service with injectable Firebase and local DB dependencies.
 * @param {object} [deps]
 */
function createAuthService(deps = {}) {
  function resolveFirebase() {
    const clients =
      deps.auth !== undefined || deps.db !== undefined
        ? { auth: deps.auth || null, db: deps.db || null }
        : (deps.getClients || getFirebaseClients)();

    const firebaseAuth = deps.firebaseAuth || require('firebase/auth');
    const firebaseFirestore = deps.firebaseFirestore || require('firebase/firestore');

    return {
      auth: clients.auth,
      db: clients.db,
      createUserWithEmailAndPassword:
        deps.createUserWithEmailAndPassword || firebaseAuth.createUserWithEmailAndPassword,
      signInWithEmailAndPassword:
        deps.signInWithEmailAndPassword || firebaseAuth.signInWithEmailAndPassword,
      sendPasswordResetEmail:
        deps.sendPasswordResetEmail || firebaseAuth.sendPasswordResetEmail,
      updateProfile: deps.updateProfile || firebaseAuth.updateProfile,
      signOut: deps.signOut || firebaseAuth.signOut,
      doc: deps.doc || firebaseFirestore.doc,
      setDoc: deps.setDoc || firebaseFirestore.setDoc,
      updateDoc: deps.updateDoc || firebaseFirestore.updateDoc,
      getDoc: deps.getDoc || firebaseFirestore.getDoc,
      collection: deps.collection || firebaseFirestore.collection,
      query: deps.query || firebaseFirestore.query,
      where: deps.where || firebaseFirestore.where,
      getDocs: deps.getDocs || firebaseFirestore.getDocs,
      serverTimestamp: deps.serverTimestamp || firebaseFirestore.serverTimestamp,
    };
  }

  function resolveTimestamp(serverTimestampFn) {
    return typeof serverTimestampFn === 'function'
      ? serverTimestampFn()
      : new Date().toISOString();
  }

  async function registerUser({ email, password, displayName }) {
    const normalizedEmail = assertNonEmptyString(email, 'email');
    if (typeof password !== 'string' || password.length === 0) {
      throw new Error('password must be a non-empty string');
    }
    const trimmedName = assertNonEmptyString(displayName, 'displayName');

    const fb = resolveFirebase();
    if (!fb.auth || !fb.db) {
      throw new Error('Firebase is not configured.');
    }

    const credential = await fb.createUserWithEmailAndPassword(
      fb.auth,
      normalizedEmail,
      password
    );
    const user = credential.user;

    await fb.updateProfile(user, { displayName: trimmedName });

    const now = resolveTimestamp(fb.serverTimestamp);
    await fb.setDoc(
      fb.doc(fb.db, 'users', user.uid),
      {
        uid: user.uid,
        email: user.email || normalizedEmail,
        displayName: trimmedName,
        createdAt: now,
        updatedAt: now,
      },
      { merge: true }
    );

    return normalizeAuthUser(user, normalizedEmail, trimmedName);
  }

  async function loginUser({ email, password }) {
    const normalizedEmail = assertNonEmptyString(email, 'email');
    if (typeof password !== 'string' || password.length === 0) {
      throw new Error('password must be a non-empty string');
    }

    const fb = resolveFirebase();
    if (!fb.auth) {
      throw new Error('Firebase Auth is not configured.');
    }

    const credential = await fb.signInWithEmailAndPassword(
      fb.auth,
      normalizedEmail,
      password
    );
    return normalizeAuthUser(credential.user, normalizedEmail);
  }

  async function sendPasswordReset(email) {
    const normalizedEmail = assertNonEmptyString(email, 'email');
    const fb = resolveFirebase();
    if (!fb.auth) {
      throw new Error('Firebase Auth is not configured.');
    }
    await fb.sendPasswordResetEmail(fb.auth, normalizedEmail);
  }

  async function updateUserDisplayName(uid, newName, groupIds = []) {
    const targetUid = assertNonEmptyString(uid, 'uid');
    const trimmedName = assertNonEmptyString(newName, 'newName');

    const fb = resolveFirebase();
    if (!fb.auth || !fb.db) {
      throw new Error('Firebase is not configured.');
    }

    if (
      fb.auth.currentUser &&
      (!fb.auth.currentUser.uid || fb.auth.currentUser.uid === targetUid)
    ) {
      await fb.updateProfile(fb.auth.currentUser, { displayName: trimmedName });
    }

    const now = resolveTimestamp(fb.serverTimestamp);
    await fb.setDoc(
      fb.doc(fb.db, 'users', targetUid),
      {
        uid: targetUid,
        displayName: trimmedName,
        updatedAt: now,
      },
      { merge: true }
    );

    const uniqueGroupIds = Array.from(
      new Set(
        (Array.isArray(groupIds) ? groupIds : []).filter(
          (id) => typeof id === 'string' && id.trim().length > 0
        )
      )
    );

    const updatedGroupIds = [];
    for (const groupId of uniqueGroupIds) {
      const updatedDocIds = new Set();

      if (fb.getDocs && fb.query && fb.collection && fb.where) {
        const membersQuery = fb.query(
          fb.collection(fb.db, 'groups', groupId, 'members'),
          fb.where('userId', '==', targetUid)
        );
        const snapshot = await fb.getDocs(membersQuery);
        for (const memberSnap of snapshot.docs || []) {
          const data = memberSnap.data ? memberSnap.data() : {};
          if (isActiveRegisteredMember(data)) {
            await fb.updateDoc(memberSnap.ref, {
              displayName: trimmedName,
              updatedAt: now,
            });
            updatedDocIds.add(memberSnap.id);
          }
        }
      }

      if (!updatedDocIds.has(targetUid) && fb.getDoc) {
        const directRef = fb.doc(fb.db, 'groups', groupId, 'members', targetUid);
        const directSnap = await fb.getDoc(directRef);
        if (directSnap && directSnap.exists && directSnap.exists()) {
          const data = directSnap.data ? directSnap.data() : {};
          if (isActiveRegisteredMember(data)) {
            await fb.updateDoc(directRef, {
              displayName: trimmedName,
              updatedAt: now,
            });
            updatedDocIds.add(targetUid);
          }
        }
      }

      if (updatedDocIds.size > 0) {
        updatedGroupIds.push(groupId);
      }
    }

    return {
      uid: targetUid,
      displayName: trimmedName,
      updatedGroupIds,
    };
  }

  function checkLogoutSafety(queueRepo) {
    const resolvedRepo =
      queueRepo || (deps.createQueueRepository || queueRepository)();
    const counts = resolvedRepo.hasUnsyncedItems();
    const pendingCount = Number(counts?.pendingCount || 0);
    const failedCount = Number(counts?.failedCount || 0);

    return {
      canLogoutDirectly: pendingCount === 0 && failedCount === 0,
      pendingCount,
      failedCount,
    };
  }

  async function logoutUser({
    forceDiscard = false,
    queueRepo,
    dbClient,
    flushBeforeLogout,
  } = {}) {
    const resolvedRepo =
      queueRepo || (deps.createQueueRepository || queueRepository)(dbClient);
    let safety = checkLogoutSafety(resolvedRepo);

    if (!safety.canLogoutDirectly && typeof flushBeforeLogout === 'function') {
      try {
        await flushBeforeLogout();
      } catch (_err) {
        // Re-check queue state below; throws UnsyncedDataError unless forceDiscard is true.
      }
      safety = checkLogoutSafety(resolvedRepo);
    }

    if (!safety.canLogoutDirectly && !forceDiscard) {
      throw new UnsyncedDataError(undefined, safety);
    }

    const fb = resolveFirebase();
    if (!fb.auth) {
      throw new Error('Firebase Auth is not configured.');
    }

    await fb.signOut(fb.auth);
    (deps.clearAllLocalData || clearAllLocalData)(dbClient);

    return {
      signedOut: true,
      discardedUnsyncedCount: safety.pendingCount + safety.failedCount,
    };
  }

  return {
    registerUser,
    loginUser,
    sendPasswordReset,
    updateUserDisplayName,
    checkLogoutSafety,
    logoutUser,
  };
}

const defaultAuthService = createAuthService();

module.exports = {
  UnsyncedDataError,
  createAuthService,
  registerUser: defaultAuthService.registerUser,
  loginUser: defaultAuthService.loginUser,
  sendPasswordReset: defaultAuthService.sendPasswordReset,
  updateUserDisplayName: defaultAuthService.updateUserDisplayName,
  checkLogoutSafety: defaultAuthService.checkLogoutSafety,
  logoutUser: defaultAuthService.logoutUser,
};
