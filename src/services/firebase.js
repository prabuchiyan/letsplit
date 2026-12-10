const REQUIRED_CONFIG_KEYS = ['apiKey', 'projectId', 'appId'];

let cachedClients = null;

function trimEnv(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Read Firebase web/RN SDK configuration from Expo public environment variables.
 * Uses static process.env.EXPO_PUBLIC_* reads so babel-preset-expo inlines them in release builds.
 * @returns {{
 *   apiKey: string,
 *   authDomain: string,
 *   projectId: string,
 *   storageBucket: string,
 *   messagingSenderId: string,
 *   appId: string,
 * }}
 */
function getFirebaseConfig() {
  return {
    apiKey: trimEnv(process.env.EXPO_PUBLIC_FIREBASE_API_KEY),
    authDomain: trimEnv(process.env.EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN),
    projectId: trimEnv(process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID),
    storageBucket: trimEnv(process.env.EXPO_PUBLIC_FIREBASE_STORAGE_BUCKET),
    messagingSenderId: trimEnv(process.env.EXPO_PUBLIC_FIREBASE_MESSAGING_SENDER_ID),
    appId: trimEnv(process.env.EXPO_PUBLIC_FIREBASE_APP_ID),
  };
}

/**
 * Check whether required Firebase configuration keys are present and non-empty.
 * @param {ReturnType<typeof getFirebaseConfig>} [config]
 * @returns {boolean}
 */
function isFirebaseConfigured(config = getFirebaseConfig()) {
  if (!config || typeof config !== 'object') {
    return false;
  }
  return REQUIRED_CONFIG_KEYS.every(
    (key) => typeof config[key] === 'string' && config[key].trim().length > 0
  );
}

/**
 * Lazily initialize and return Firebase { app, auth, db } clients.
 * Returns { app: null, auth: null, db: null } when Firebase env keys are missing,
 * ensuring pure Node unit tests can require this module without a .env file.
 * @param {object} [deps] Optional module overrides for unit testing.
 * @returns {{ app: object | null, auth: object | null, db: object | null }}
 */
function getFirebaseClients(deps) {
  const config = getFirebaseConfig();
  if (!isFirebaseConfigured(config)) {
    return { app: null, auth: null, db: null };
  }

  const { initializeApp, getApps, getApp } =
    (deps && deps.firebaseApp) || require('firebase/app');
  if (cachedClients && getApps().length > 0) {
    return cachedClients;
  }

  const {
    initializeAuth,
    getAuth,
    getReactNativePersistence,
  } = (deps && deps.firebaseAuth) || require('firebase/auth');
  const {
    initializeFirestore,
    getFirestore,
    memoryLocalCache,
  } = (deps && deps.firebaseFirestore) || require('firebase/firestore');

  const app = getApps().length === 0 ? initializeApp(config) : getApp();

  let auth;
  if (typeof getReactNativePersistence === 'function') {
    try {
      const AsyncStorageModule =
        (deps && deps.asyncStorage) ||
        require('@react-native-async-storage/async-storage');
      const AsyncStorage = AsyncStorageModule.default || AsyncStorageModule;
      const authOptions = { persistence: getReactNativePersistence(AsyncStorage) };
      auth = initializeAuth(app, authOptions);
    } catch (err) {
      if (err && err.code === 'auth/already-initialized') {
        auth = getAuth(app);
      } else {
        throw err;
      }
    }
  } else if (typeof getAuth === 'function') {
    auth = getAuth(app);
  } else {
    try {
      auth = initializeAuth(app);
    } catch (err) {
      if (err && err.code === 'auth/already-initialized' && typeof getAuth === 'function') {
        auth = getAuth(app);
      } else {
        throw err;
      }
    }
  }

  let db;
  try {
    db = initializeFirestore(app, { localCache: memoryLocalCache() });
  } catch (_err) {
    db = getFirestore(app);
  }

  cachedClients = { app, auth, db };
  return cachedClients;
}

/**
 * Clear cached client references (primarily for unit tests).
 */
function resetFirebaseClients() {
  cachedClients = null;
}

const exported = {
  getFirebaseConfig,
  isFirebaseConfigured,
  getFirebaseClients,
  resetFirebaseClients,
};

Object.defineProperties(exported, {
  app: {
    enumerable: true,
    get() {
      return getFirebaseClients().app;
    },
  },
  auth: {
    enumerable: true,
    get() {
      return getFirebaseClients().auth;
    },
  },
  db: {
    enumerable: true,
    get() {
      return getFirebaseClients().db;
    },
  },
});

module.exports = exported;
