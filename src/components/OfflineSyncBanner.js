const React = require('react');
const { View, Text, Pressable, ActivityIndicator, StyleSheet } = require('react-native');
const { MaterialCommunityIcons } = require('@expo/vector-icons');
const { useDispatch, useSelector } = require('react-redux');
const { useTheme } = require('../context/ThemeContext');
const { useNetwork } = require('../context/NetworkContext');
const { isFirebaseConfigured } = require('../services/firebase');
const { flushOfflineQueue } = require('../services/syncService');
const { setSyncStatus } = require('../redux/slices/syncSlice');

/**
 * Compact status banner displaying offline connectivity, pending local expenses,
 * and failed queue retries with a manual "Sync Now" trigger.
 */
function OfflineSyncBanner({ style, onSyncComplete }) {
  const { colors, spacing, typography } = useTheme();
  const {
    isOnline,
    isChecking,
    checkReachability,
    reportNetworkFailure,
    reportNetworkSuccess,
  } = useNetwork();
  const dispatch = useDispatch();
  const syncState = useSelector((state) => state.sync || {});
  const currentUid = useSelector((state) => state.auth?.user?.uid || null);

  const [manualSyncing, setManualSyncing] = React.useState(false);

  const status = syncState.status || 'IDLE';
  const pendingCount = Number(syncState.pendingCount || 0);
  const failedCount = Number(syncState.failedCount || 0);
  const lastError = syncState.lastError || null;
  const totalUnsynced = pendingCount + failedCount;

  const isSyncing = manualSyncing || status === 'SYNCING' || isChecking;
  const hasSyncError = failedCount > 0 || status === 'ERROR';
  const shouldShow = !isOnline || isSyncing || totalUnsynced > 0 || hasSyncError;

  const handleSyncNow = React.useCallback(async () => {
    if (manualSyncing || isChecking) {
      return;
    }

    setManualSyncing(true);
    try {
      const reachable = await checkReachability();
      if (!reachable) {
        return;
      }
      reportNetworkSuccess();

      if (!isFirebaseConfigured()) {
        return;
      }

      const result = await flushOfflineQueue({
        includeFailed: true,
        dispatch,
        currentUid,
      });

      if (typeof onSyncComplete === 'function') {
        onSyncComplete(result);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (/unavailable|network|offline|timeout|failed to fetch/i.test(message)) {
        reportNetworkFailure();
      }
      dispatch(
        setSyncStatus({
          status: 'ERROR',
          lastError: message,
        })
      );
    } finally {
      setManualSyncing(false);
    }
  }, [
    manualSyncing,
    isChecking,
    checkReachability,
    reportNetworkSuccess,
    reportNetworkFailure,
    dispatch,
    currentUid,
    onSyncComplete,
  ]);

  if (!shouldShow) {
    return null;
  }

  let accentColor = colors.warning;
  let iconName = 'cloud-upload-outline';
  let headline = `${pendingCount} pending expense${pendingCount === 1 ? '' : 's'} to sync`;
  let detail = null;

  if (!isOnline) {
    accentColor = colors.warning;
    iconName = 'cloud-off-outline';
    headline =
      totalUnsynced > 0
        ? `Offline · ${totalUnsynced} unsynced expense${totalUnsynced === 1 ? '' : 's'}`
        : 'Offline · Viewing cached data';
    detail = 'New expenses queue locally and sync automatically online.';
  } else if (isSyncing) {
    accentColor = colors.primary;
    iconName = 'sync';
    headline =
      totalUnsynced > 0
        ? `Syncing ${totalUnsynced} item${totalUnsynced === 1 ? '' : 's'}...`
        : 'Checking connection...';
  } else if (hasSyncError) {
    accentColor = colors.danger;
    iconName = 'alert-circle-outline';
    headline =
      failedCount > 0
        ? `${failedCount} expense${failedCount === 1 ? '' : 's'} failed to sync`
        : 'Sync issue detected';
    detail = lastError;
  }

  return (
    <View
      style={[
        styles.banner,
        {
          backgroundColor: colors.cardBg,
          borderColor: accentColor,
          paddingHorizontal: spacing.md,
          paddingVertical: spacing.sm,
        },
        style,
      ]}
    >
      <View style={styles.leftRow}>
        {isSyncing ? (
          <ActivityIndicator size="small" color={accentColor} />
        ) : (
          <MaterialCommunityIcons name={iconName} size={18} color={accentColor} />
        )}
        <View style={styles.textWrap}>
          <Text
            numberOfLines={1}
            style={{
              color: colors.textPrimary,
              fontFamily: typography.fontFamily.semiBold,
              fontSize: typography.caption.fontSize,
              lineHeight: typography.caption.lineHeight,
            }}
          >
            {headline}
          </Text>
          {detail ? (
            <Text
              numberOfLines={2}
              style={{
                color: colors.textSecondary,
                fontFamily: typography.fontFamily.regular,
                fontSize: typography.sizes.xs,
                lineHeight: 15,
              }}
            >
              {detail}
            </Text>
          ) : null}
        </View>
      </View>

      <Pressable
        disabled={isSyncing}
        onPress={handleSyncNow}
        style={({ pressed }) => [
          styles.syncBtn,
          {
            borderColor: accentColor,
            backgroundColor: colors.cardBgSecondary,
            opacity: isSyncing ? 0.55 : pressed ? 0.8 : 1,
          },
        ]}
      >
        <Text
          style={{
            color: accentColor,
            fontFamily: typography.fontFamily.semiBold,
            fontSize: typography.sizes.xs,
          }}
        >
          {isSyncing ? 'Syncing' : 'Sync Now'}
        </Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderWidth: 1,
    borderRadius: 12,
    gap: 10,
  },
  leftRow: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  textWrap: {
    flex: 1,
  },
  syncBtn: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
    minHeight: 32,
    justifyContent: 'center',
    alignItems: 'center',
  },
});

module.exports = OfflineSyncBanner;
module.exports.OfflineSyncBanner = OfflineSyncBanner;
