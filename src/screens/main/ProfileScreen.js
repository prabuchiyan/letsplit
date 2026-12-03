const React = require('react');
const {
  View,
  Text,
  TextInput,
  Pressable,
  ActivityIndicator,
  StyleSheet,
} = require('react-native');
const { MaterialCommunityIcons } = require('@expo/vector-icons');
const { useDispatch, useSelector } = require('react-redux');
const { useTheme } = require('../../context/ThemeContext');
const { useNetwork } = require('../../context/NetworkContext');
const ScreenShell = require('../../components/ScreenShell');
const ConfirmModal = require('../../components/ConfirmModal');
const {
  updateUserDisplayName,
  checkLogoutSafety,
  logoutUser,
} = require('../../services/authService');
const { isFirebaseConfigured } = require('../../services/firebase');
const { flushOfflineQueue } = require('../../services/syncService');
const { updateDisplayNameLocal } = require('../../redux/slices/authSlice');
const { resetAllState } = require('../../redux/store');
const { isConnectivityError, formatMutationError } = require('../../utils/networkErrors');

function ProfileScreen({ navigation }) {
  const { colors, spacing, typography } = useTheme();
  const { isOnline, reportNetworkFailure } = useNetwork();
  const dispatch = useDispatch();

  const user = useSelector((state) => state.auth?.user);
  const groups = useSelector((state) => state.groups?.items || []);
  const syncState = useSelector((state) => state.sync || {});

  const [displayNameInput, setDisplayNameInput] = React.useState(user?.displayName || '');
  const [savingName, setSavingName] = React.useState(false);
  const [nameFeedback, setNameFeedback] = React.useState(null);
  const [errorMsg, setErrorMsg] = React.useState(null);

  const [confirmVisible, setConfirmVisible] = React.useState(false);
  const [unsyncedCounts, setUnsyncedCounts] = React.useState({
    pendingCount: 0,
    failedCount: 0,
  });
  const [checkingLogout, setCheckingLogout] = React.useState(false);
  const [loggingOut, setLoggingOut] = React.useState(false);

  const isMountedRef = React.useRef(true);
  React.useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  React.useEffect(() => {
    setDisplayNameInput(user?.displayName || '');
  }, [user?.displayName]);

  const handleSaveDisplayName = React.useCallback(async () => {
    if (!isOnline) {
      setErrorMsg('Updating display name requires an online connection.');
      return;
    }
    const trimmed = displayNameInput.trim();
    if (!trimmed) {
      setErrorMsg('Display name cannot be empty.');
      return;
    }
    if (!user?.uid) {
      setErrorMsg('No signed-in user found.');
      return;
    }

    setErrorMsg(null);
    setNameFeedback(null);
    setSavingName(true);

    try {
      // Only propagate to ACTIVE groups so Firestore Rules never reject archived groups.
      const activeGroupIds = groups
        .filter((g) => g && g.status === 'ACTIVE')
        .map((g) => g.id);

      await updateUserDisplayName(user.uid, trimmed, activeGroupIds);
      dispatch(updateDisplayNameLocal(trimmed));
      if (isMountedRef.current) {
        setNameFeedback('Display name updated across your active groups.');
      }
    } catch (err) {
      if (isConnectivityError(err)) {
        reportNetworkFailure();
      }
      if (isMountedRef.current) {
        setErrorMsg(
          formatMutationError(
            err,
            'Connection lost. Updating display name requires an online connection.'
          )
        );
      }
    } finally {
      if (isMountedRef.current) {
        setSavingName(false);
      }
    }
  }, [isOnline, displayNameInput, user?.uid, groups, dispatch, reportNetworkFailure]);

  const handleRequestLogout = React.useCallback(async () => {
    if (checkingLogout || loggingOut) {
      return;
    }
    setErrorMsg(null);
    setCheckingLogout(true);
    try {
      let safety = checkLogoutSafety();
      if (isOnline && safety.pendingCount > 0 && isFirebaseConfigured()) {
        try {
          await flushOfflineQueue({
            includeFailed: false,
            dispatch,
            currentUid: user?.uid,
          });
        } catch (flushErr) {
          if (isConnectivityError(flushErr)) {
            reportNetworkFailure();
          }
        }
        safety = checkLogoutSafety();
      }
      if (isMountedRef.current) {
        setUnsyncedCounts({
          pendingCount: safety.pendingCount,
          failedCount: safety.failedCount,
        });
        setConfirmVisible(true);
      }
    } catch (_err) {
      if (isMountedRef.current) {
        setUnsyncedCounts({ pendingCount: 0, failedCount: 0 });
        setConfirmVisible(true);
      }
    } finally {
      if (isMountedRef.current) {
        setCheckingLogout(false);
      }
    }
  }, [checkingLogout, loggingOut, isOnline, dispatch, user?.uid, reportNetworkFailure]);

  const handleConfirmLogout = React.useCallback(async () => {
    setLoggingOut(true);
    setErrorMsg(null);
    try {
      const hasUnsynced =
        unsyncedCounts.pendingCount > 0 || unsyncedCounts.failedCount > 0;
      await logoutUser({
        forceDiscard: hasUnsynced,
        flushBeforeLogout:
          isOnline && isFirebaseConfigured()
            ? () => flushOfflineQueue({ includeFailed: false, dispatch, currentUid: user?.uid })
            : undefined,
      });
      // Close modal and reset local UI flags BEFORE resetAllState unmounts MainTabs.
      if (isMountedRef.current) {
        setConfirmVisible(false);
        setLoggingOut(false);
      }
      resetAllState(dispatch);
    } catch (err) {
      if (isConnectivityError(err)) {
        reportNetworkFailure();
      }
      if (isMountedRef.current) {
        setErrorMsg(
          formatMutationError(err, 'Connection lost while signing out. Please try again.')
        );
        setLoggingOut(false);
      }
    }
  }, [unsyncedCounts, isOnline, dispatch, user?.uid, reportNetworkFailure]);

  const hasUnsynced =
    unsyncedCounts.pendingCount > 0 || unsyncedCounts.failedCount > 0;

  return (
    <ScreenShell
      title="Profile"
      subtitle="Account, exports & preferences"
      showBack={false}
      edges={['top', 'left', 'right']}
      error={errorMsg}
    >
      <View
        style={[
          styles.card,
          {
            backgroundColor: colors.cardBg,
            borderColor: colors.border,
            padding: spacing.lg,
            marginBottom: spacing.md,
          },
        ]}
      >
        <View style={styles.accountTop}>
          <View
            style={[
              styles.avatarCircle,
              {
                backgroundColor: colors.cardBgSecondary,
                borderColor: colors.border,
              },
            ]}
          >
            <MaterialCommunityIcons name="account-outline" size={26} color={colors.primary} />
          </View>
          <View style={styles.accountInfo}>
            <Text
              numberOfLines={1}
              style={{
                color: colors.textPrimary,
                fontFamily: typography.fontFamily.headingSemiBold,
                fontSize: typography.h3.fontSize,
              }}
            >
              {user?.displayName || 'LetSplit Member'}
            </Text>
            <Text
              numberOfLines={1}
              style={{
                color: colors.textSecondary,
                fontFamily: typography.fontFamily.regular,
                fontSize: typography.caption.fontSize,
                marginTop: 2,
              }}
            >
              {user?.email || 'Signed in'}
            </Text>
          </View>
        </View>

        <View
          style={[
            styles.divider,
            {
              backgroundColor: colors.border,
              marginVertical: spacing.md,
            },
          ]}
        />

        <Text
          style={{
            color: colors.textSecondary,
            fontFamily: typography.fontFamily.semiBold,
            fontSize: typography.label.fontSize,
            marginBottom: spacing.xs,
          }}
        >
          Display Name
        </Text>

        <View style={[styles.nameRow, { gap: spacing.sm }]}>
          <TextInput
            value={displayNameInput}
            onChangeText={setDisplayNameInput}
            placeholder="Your display name"
            placeholderTextColor={colors.textMuted}
            editable={isOnline && !savingName}
            style={[
              styles.nameInput,
              {
                backgroundColor: colors.bg,
                borderColor: colors.border,
                color: colors.textPrimary,
                fontFamily: typography.fontFamily.regular,
                fontSize: typography.body.fontSize,
                opacity: isOnline ? 1 : 0.6,
              },
            ]}
          />
          <Pressable
            disabled={!isOnline || savingName}
            onPress={handleSaveDisplayName}
            style={({ pressed }) => [
              styles.saveBtn,
              {
                backgroundColor: colors.primary,
                opacity: !isOnline || savingName ? 0.55 : pressed ? 0.85 : 1,
              },
            ]}
          >
            {savingName ? (
              <ActivityIndicator size="small" color={colors.textPrimary} />
            ) : (
              <Text
                style={{
                  color: colors.textPrimary,
                  fontFamily: typography.fontFamily.semiBold,
                  fontSize: typography.caption.fontSize,
                }}
              >
                Save
              </Text>
            )}
          </Pressable>
        </View>

        {!isOnline ? (
          <Text
            style={{
              color: colors.warning,
              fontFamily: typography.fontFamily.regular,
              fontSize: typography.sizes.xs,
              marginTop: spacing.xs,
            }}
          >
            Connect to the internet to update your display name.
          </Text>
        ) : null}

        {nameFeedback ? (
          <Text
            style={{
              color: colors.success,
              fontFamily: typography.fontFamily.medium,
              fontSize: typography.sizes.xs,
              marginTop: spacing.xs,
            }}
          >
            {nameFeedback}
          </Text>
        ) : null}
      </View>

      <View
        style={[
          styles.card,
          {
            backgroundColor: colors.cardBg,
            borderColor: colors.border,
            padding: spacing.lg,
            marginBottom: spacing.md,
          },
        ]}
      >
        <View style={[styles.prefRow, { marginBottom: spacing.md }]}>
          <View style={styles.prefLabelWrap}>
            <Text
              style={{
                color: colors.textPrimary,
                fontFamily: typography.fontFamily.semiBold,
                fontSize: typography.body.fontSize,
              }}
            >
              Ledger Currency
            </Text>
            <Text
              style={{
                color: colors.textSecondary,
                fontFamily: typography.fontFamily.regular,
                fontSize: typography.sizes.xs,
              }}
            >
              Fixed integer-paise Indian Rupee ledger
            </Text>
          </View>
          <View
            style={[
              styles.fixedBadge,
              {
                backgroundColor: colors.cardBgSecondary,
                borderColor: colors.border,
              },
            ]}
          >
            <Text
              style={{
                color: colors.textPrimary,
                fontFamily: typography.fontFamily.semiBold,
                fontSize: typography.caption.fontSize,
              }}
            >
              INR (₹)
            </Text>
          </View>
        </View>

        <Pressable
          onPress={() => navigation.navigate('CsvExport')}
          style={({ pressed }) => [
            styles.exportBtn,
            {
              backgroundColor: colors.cardBgSecondary,
              borderColor: colors.border,
              opacity: pressed ? 0.8 : 1,
            },
          ]}
        >
          <View style={styles.exportLeft}>
            <MaterialCommunityIcons
              name="file-export-outline"
              size={20}
              color={colors.primary}
            />
            <View style={{ flex: 1 }}>
              <Text
                style={{
                  color: colors.textPrimary,
                  fontFamily: typography.fontFamily.semiBold,
                  fontSize: typography.body.fontSize,
                }}
              >
                Export Group Data (CSV / JSON)
              </Text>
              <Text
                style={{
                  color: colors.textSecondary,
                  fontFamily: typography.fontFamily.regular,
                  fontSize: typography.sizes.xs,
                }}
              >
                Save expenses, splits, settlements, or full JSON backup
              </Text>
            </View>
          </View>
          <MaterialCommunityIcons
            name="chevron-right"
            size={20}
            color={colors.textSecondary}
          />
        </Pressable>

        <Text
          style={{
            color: colors.textMuted,
            fontFamily: typography.fontFamily.regular,
            fontSize: typography.sizes.xs,
            lineHeight: 16,
            marginTop: spacing.sm,
          }}
        >
          Manual backup tip: Export a CSV or JSON archive before leaving or deleting a settled group.
        </Text>
      </View>

      <View
        style={[
          styles.card,
          {
            backgroundColor: colors.cardBg,
            borderColor: colors.border,
            padding: spacing.lg,
            marginBottom: spacing.md,
          },
        ]}
      >
        <View style={styles.prefRow}>
          <Text
            style={{
              color: colors.textPrimary,
              fontFamily: typography.fontFamily.semiBold,
              fontSize: typography.body.fontSize,
            }}
          >
            LetSplit v1.0.0
          </Text>
          <Text
            style={{
              color: isOnline ? colors.success : colors.warning,
              fontFamily: typography.fontFamily.semiBold,
              fontSize: typography.sizes.xs,
            }}
          >
            {isOnline ? 'Online' : 'Offline'}
          </Text>
        </View>
        <Text
          style={{
            color: colors.textSecondary,
            fontFamily: typography.fontFamily.regular,
            fontSize: typography.sizes.xs,
            marginTop: spacing.xs,
          }}
        >
          {`Queue: ${Number(syncState.pendingCount || 0)} pending · ${Number(syncState.failedCount || 0)} failed`}
          {syncState.lastSyncedAt ? ` · Last synced ${String(syncState.lastSyncedAt).slice(0, 16).replace('T', ' ')}` : ''}
        </Text>
      </View>

      <Pressable
        disabled={checkingLogout || loggingOut}
        onPress={handleRequestLogout}
        style={({ pressed }) => [
          styles.logoutBtn,
          {
            backgroundColor: colors.cardBg,
            borderColor: colors.danger,
            opacity: checkingLogout || loggingOut ? 0.6 : pressed ? 0.8 : 1,
          },
        ]}
      >
        {checkingLogout ? (
          <ActivityIndicator size="small" color={colors.danger} />
        ) : (
          <MaterialCommunityIcons name="logout" size={18} color={colors.danger} />
        )}
        <Text
          style={{
            color: colors.danger,
            fontFamily: typography.fontFamily.semiBold,
            fontSize: typography.body.fontSize,
          }}
        >
          {checkingLogout ? 'Checking Sync...' : 'Log Out'}
        </Text>
      </Pressable>

      <ConfirmModal
        visible={confirmVisible}
        destructive
        loading={loggingOut}
        title={hasUnsynced ? 'Discard unsynced changes?' : 'Log out of LetSplit?'}
        message={
          hasUnsynced
            ? `You have ${unsyncedCounts.pendingCount} pending and ${unsyncedCounts.failedCount} failed offline expense(s). Sync them first, or discard them permanently to log out now.`
            : 'Logging out will clear cached local group data from this device.'
        }
        confirmLabel={hasUnsynced ? 'Discard & Log Out' : 'Log Out'}
        onCancel={() => setConfirmVisible(false)}
        onConfirm={handleConfirmLogout}
      />
    </ScreenShell>
  );
}

const styles = StyleSheet.create({
  card: {
    borderWidth: 1,
    borderRadius: 16,
  },
  accountTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  avatarCircle: {
    width: 48,
    height: 48,
    borderRadius: 24,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  accountInfo: {
    flex: 1,
  },
  divider: {
    height: 1,
  },
  nameRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  nameInput: {
    flex: 1,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    minHeight: 44,
  },
  saveBtn: {
    minWidth: 74,
    minHeight: 44,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 14,
  },
  prefRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  prefLabelWrap: {
    flex: 1,
  },
  fixedBadge: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  exportBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderWidth: 1,
    borderRadius: 12,
    padding: 12,
    gap: 10,
  },
  exportLeft: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  logoutBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderRadius: 12,
    minHeight: 48,
    gap: 8,
  },
});

module.exports = ProfileScreen;
module.exports.ProfileScreen = ProfileScreen;
