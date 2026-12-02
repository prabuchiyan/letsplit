require('react-native-gesture-handler');

const React = require('react');
const { View, Text, ActivityIndicator, StyleSheet } = require('react-native');
const { StatusBar } = require('expo-status-bar');
const SplashScreen = require('expo-splash-screen');
const { useFonts } = require('expo-font');
const { GestureHandlerRootView } = require('react-native-gesture-handler');
const { SafeAreaProvider } = require('react-native-safe-area-context');
const { Provider, useDispatch, useSelector } = require('react-redux');
const { PaperProvider, MD3DarkTheme, configureFonts } = require('react-native-paper');
const { onAuthStateChanged } = require('firebase/auth');

const { DARK_THEME, TYPOGRAPHY } = require('./src/theme/tokens');
const { ThemeProvider } = require('./src/context/ThemeContext');
const { NetworkProvider, useNetwork } = require('./src/context/NetworkContext');
const { store, resetAllState } = require('./src/redux/store');
const { setAuthUser } = require('./src/redux/slices/authSlice');
const { initDatabase } = require('./src/database/init');
const { queueRepository } = require('./src/database/queueRepository');
const { getFirebaseClients, isFirebaseConfigured } = require('./src/services/firebase');
const { startGroupDeltaSync, flushOfflineQueue } = require('./src/services/syncService');
const RootNavigator = require('./src/navigation/RootNavigator');

SplashScreen.preventAutoHideAsync().catch(() => {});

function buildPaperTheme() {
  const fontConfig = {
    default: {
      fontFamily: TYPOGRAPHY.fontFamily.regular,
    },
  };

  return {
    ...MD3DarkTheme,
    dark: true,
    fonts: configureFonts({ config: fontConfig }),
    colors: {
      ...MD3DarkTheme.colors,
      primary: DARK_THEME.primary,
      onPrimary: DARK_THEME.textPrimary,
      background: DARK_THEME.bg,
      onBackground: DARK_THEME.textPrimary,
      surface: DARK_THEME.cardBg,
      onSurface: DARK_THEME.textPrimary,
      surfaceVariant: DARK_THEME.cardBgSecondary,
      onSurfaceVariant: DARK_THEME.textSecondary,
      outline: DARK_THEME.border,
      error: DARK_THEME.danger,
      onError: DARK_THEME.textPrimary,
    },
  };
}

function isConnectivityError(err) {
  const code = err && typeof err === 'object' ? String(err.code || '') : '';
  const msg = err instanceof Error ? err.message : String(err || '');
  return (
    code === 'unavailable' ||
    /unavailable|network|offline|timeout|failed to fetch/i.test(msg)
  );
}

/**
 * Coordinates Firebase Auth state listener, SQLite cache hydration,
 * Firestore real-time delta sync, and automatic reconnect queue flushing.
 */
function AppRuntime() {
  const dispatch = useDispatch();
  const { isOnline, reportNetworkFailure, reportNetworkSuccess } = useNetwork();
  const currentUid = useSelector((state) => state.auth?.user?.uid || null);

  const syncUnsubRef = React.useRef(null);
  const activeSyncUidRef = React.useRef(null);
  const isFlushingRef = React.useRef(false);
  const prevOnlineRef = React.useRef(isOnline);

  const attemptQueueFlush = React.useCallback(
    async (uid) => {
      if (!uid || isFlushingRef.current || !isFirebaseConfigured()) {
        return;
      }
      let counts;
      try {
        counts = queueRepository().hasUnsyncedItems();
      } catch (_err) {
        return;
      }
      if (Number(counts.pendingCount || 0) === 0) {
        return;
      }

      isFlushingRef.current = true;
      try {
        const result = await flushOfflineQueue({
          includeFailed: false,
          dispatch,
          currentUid: uid,
        });
        if (result && result.syncedCount > 0) {
          reportNetworkSuccess();
        }
      } catch (err) {
        if (isConnectivityError(err)) {
          reportNetworkFailure();
        }
      } finally {
        isFlushingRef.current = false;
      }
    },
    [dispatch, reportNetworkFailure, reportNetworkSuccess]
  );

  React.useEffect(() => {
    if (!isFirebaseConfigured()) {
      return undefined;
    }

    const fb = getFirebaseClients();
    if (!fb || !fb.auth) {
      return undefined;
    }

    const unsubscribeAuth = onAuthStateChanged(fb.auth, (firebaseUser) => {
      if (firebaseUser) {
        const normalizedUser = {
          uid: firebaseUser.uid,
          email: firebaseUser.email || '',
          displayName: firebaseUser.displayName || '',
        };
        dispatch(setAuthUser(normalizedUser));

        if (activeSyncUidRef.current !== firebaseUser.uid) {
          if (typeof syncUnsubRef.current === 'function') {
            syncUnsubRef.current();
            syncUnsubRef.current = null;
          }
          activeSyncUidRef.current = firebaseUser.uid;
          try {
            syncUnsubRef.current = startGroupDeltaSync({
              uid: firebaseUser.uid,
              dispatch,
              onError: (err) => {
                if (isConnectivityError(err)) {
                  reportNetworkFailure();
                }
              },
            });
          } catch (_err) {
            // Keep cached UI usable even if listener attachment fails temporarily.
          }
        }
      } else {
        if (typeof syncUnsubRef.current === 'function') {
          syncUnsubRef.current();
          syncUnsubRef.current = null;
        }
        activeSyncUidRef.current = null;
        resetAllState(dispatch);
      }
    });

    return () => {
      if (typeof unsubscribeAuth === 'function') {
        unsubscribeAuth();
      }
      if (typeof syncUnsubRef.current === 'function') {
        syncUnsubRef.current();
        syncUnsubRef.current = null;
      }
      activeSyncUidRef.current = null;
    };
  }, [dispatch, reportNetworkFailure]);

  React.useEffect(() => {
    const transitionedOnline = !prevOnlineRef.current && isOnline;
    prevOnlineRef.current = isOnline;

    if (currentUid && (transitionedOnline || isOnline)) {
      attemptQueueFlush(currentUid);
    }
  }, [isOnline, currentUid, attemptQueueFlush]);

  return (
    <>
      <StatusBar style="light" backgroundColor={DARK_THEME.bg} />
      <RootNavigator />
    </>
  );
}

function App() {
  const [fontsLoaded, fontError] = useFonts({
    Inter_400Regular: require('@expo-google-fonts/inter/400Regular/Inter_400Regular.ttf'),
    Inter_500Medium: require('@expo-google-fonts/inter/500Medium/Inter_500Medium.ttf'),
    Inter_600SemiBold: require('@expo-google-fonts/inter/600SemiBold/Inter_600SemiBold.ttf'),
    Inter_700Bold: require('@expo-google-fonts/inter/700Bold/Inter_700Bold.ttf'),
    PlusJakartaSans_600SemiBold: require('@expo-google-fonts/plus-jakarta-sans/600SemiBold/PlusJakartaSans_600SemiBold.ttf'),
    PlusJakartaSans_700Bold: require('@expo-google-fonts/plus-jakarta-sans/700Bold/PlusJakartaSans_700Bold.ttf'),
  });

  const [dbReady, setDbReady] = React.useState(false);
  const [bootError, setBootError] = React.useState(null);

  const paperTheme = React.useMemo(() => buildPaperTheme(), []);

  React.useEffect(() => {
    let active = true;
    try {
      initDatabase();
      if (active) {
        setDbReady(true);
      }
    } catch (err) {
      if (active) {
        setBootError(err instanceof Error ? err.message : String(err));
        setDbReady(true);
      }
    }
    return () => {
      active = false;
    };
  }, []);

  const appReady = Boolean((fontsLoaded || fontError) && dbReady);

  React.useEffect(() => {
    if (appReady) {
      SplashScreen.hideAsync().catch(() => {});
    }
  }, [appReady]);

  if (!appReady) {
    return (
      <View style={styles.bootContainer}>
        <StatusBar style="light" backgroundColor={DARK_THEME.bg} />
        <ActivityIndicator size="large" color={DARK_THEME.primary} />
      </View>
    );
  }

  if (bootError) {
    return (
      <View style={styles.bootContainer}>
        <StatusBar style="light" backgroundColor={DARK_THEME.bg} />
        <Text style={styles.bootErrorTitle}>Failed to initialize local storage</Text>
        <Text style={styles.bootErrorBody}>{bootError}</Text>
      </View>
    );
  }

  return (
    <GestureHandlerRootView style={styles.root}>
      <SafeAreaProvider>
        <Provider store={store}>
          <PaperProvider theme={paperTheme}>
            <ThemeProvider>
              <NetworkProvider>
                <AppRuntime />
              </NetworkProvider>
            </ThemeProvider>
          </PaperProvider>
        </Provider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: DARK_THEME.bg,
  },
  bootContainer: {
    flex: 1,
    backgroundColor: DARK_THEME.bg,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  bootErrorTitle: {
    color: DARK_THEME.danger,
    fontSize: 18,
    marginBottom: 8,
    textAlign: 'center',
  },
  bootErrorBody: {
    color: DARK_THEME.textSecondary,
    fontSize: 14,
    textAlign: 'center',
  },
});

module.exports = App;
module.exports.default = App;
module.exports.App = App;
