const React = require('react');
const {
  View,
  Text,
  Pressable,
  Modal,
  ScrollView,
  ActivityIndicator,
  StyleSheet,
} = require('react-native');
const { MaterialCommunityIcons } = require('@expo/vector-icons');
const { useDispatch, useSelector } = require('react-redux');
const { useTheme } = require('../context/ThemeContext');
const { useNetwork } = require('../context/NetworkContext');
const { formatPaiseToInr } = require('../calculations/money');
const { cacheRepository } = require('../database/cacheRepository');
const { queueRepository } = require('../database/queueRepository');
const { isFirebaseConfigured } = require('../services/firebase');
const { flushOfflineQueue } = require('../services/syncService');
const { setGroupExpenses } = require('../redux/slices/ledgerSlice');
const { setSyncStatus } = require('../redux/slices/syncSlice');
const { isConnectivityError } = require('../utils/networkErrors');

function syncStatusAfterQueueUpdate(dispatch, queueRepo) {
  const counts = queueRepo.hasUnsyncedItems();
  const pendingCount = Number(counts.pendingCount || 0);
  const failedCount = Number(counts.failedCount || 0);
  const remainingFailed = queueRepo
    .getPendingQueueItems({ includeFailed: true })
    .filter((item) => item.status === 'FAILED');

  dispatch(
    setSyncStatus({
      status: failedCount > 0 ? 'ERROR' : 'IDLE',
      pendingCount,
      failedCount,
      lastError: remainingFailed.length > 0 ? remainingFailed[0].lastError || null : null,
    })
  );
  return { pendingCount, failedCount, remainingFailed };
}

/**
 * Compact status banner displaying offline connectivity, pending local expenses,
 * and failed queue items with "Sync Now" and "View / Discard" actions.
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
  const groups = useSelector((state) => state.groups?.items || []);

  const [manualSyncing, setManualSyncing] = React.useState(false);
  const [failuresModalVisible, setFailuresModalVisible] = React.useState(false);
  const [failedItems, setFailedItems] = React.useState([]);
  const [modalBusyId, setModalBusyId] = React.useState(null);
  const [modalError, setModalError] = React.useState(null);

  const status = syncState.status || 'IDLE';
  const pendingCount = Number(syncState.pendingCount || 0);
  const failedCount = Number(syncState.failedCount || 0);
  const lastError = syncState.lastError || null;
  const totalUnsynced = pendingCount + failedCount;

  const isActivelySyncing = manualSyncing || status === 'SYNCING';
  const isCheckingRelevant = isChecking && (!isOnline || totalUnsynced > 0);
  const isSyncing = isActivelySyncing || isCheckingRelevant;
  const hasSyncError = failedCount > 0 || status === 'ERROR';
  const shouldShow = !isOnline || isActivelySyncing || totalUnsynced > 0 || hasSyncError;

  const groupNamesById = React.useMemo(() => {
    const map = {};
    for (const grp of groups) {
      if (grp && grp.id) {
        map[grp.id] = grp.name || grp.id;
      }
    }
    return map;
  }, [groups]);

  const loadFailedItems = React.useCallback(() => {
    try {
      const items = queueRepository()
        .getPendingQueueItems({ includeFailed: true })
        .filter((item) => item.status === 'FAILED');
      setFailedItems(items);
      return items;
    } catch (_err) {
      setFailedItems([]);
      return [];
    }
  }, []);

  const handleOpenFailuresModal = React.useCallback(() => {
    setModalError(null);
    loadFailedItems();
    setFailuresModalVisible(true);
  }, [loadFailedItems]);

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

      if (failuresModalVisible) {
        const remaining = loadFailedItems();
        if (remaining.length === 0) {
          setFailuresModalVisible(false);
        }
      }

      if (typeof onSyncComplete === 'function') {
        onSyncComplete(result);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (isConnectivityError(err)) {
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
    failuresModalVisible,
    loadFailedItems,
    onSyncComplete,
  ]);

  const handleDiscardItem = React.useCallback(
    (item) => {
      if (!item || modalBusyId) {
        return;
      }
      const expenseId = item.entityId || item.payload?.id;
      if (!expenseId) {
        return;
      }

      setModalError(null);
      setModalBusyId(item.id);
      try {
        const queueRepo = queueRepository();
        const discarded = queueRepo.discardOfflineExpense(expenseId);
        const targetGroupId = discarded.groupId || item.groupId;
        if (targetGroupId) {
          dispatch(
            setGroupExpenses({
              groupId: targetGroupId,
              expenses: cacheRepository().getAllActiveExpenses(targetGroupId),
            })
          );
        }
        const { remainingFailed } = syncStatusAfterQueueUpdate(dispatch, queueRepo);
        setFailedItems(remainingFailed);
        if (remainingFailed.length === 0) {
          setFailuresModalVisible(false);
        }
      } catch (err) {
        setModalError(err instanceof Error ? err.message : String(err));
      } finally {
        setModalBusyId(null);
      }
    },
    [modalBusyId, dispatch]
  );

  const handleRetryItem = React.useCallback(
    async (item) => {
      if (!item || modalBusyId) {
        return;
      }
      setModalError(null);
      setModalBusyId(item.id);
      try {
        const reachable = await checkReachability();
        if (!reachable) {
          setModalError('Offline: reconnect to retry, or discard this expense.');
          return;
        }
        reportNetworkSuccess();

        if (!isFirebaseConfigured()) {
          setModalError('Firebase is unavailable.');
          return;
        }

        const queueRepo = queueRepository();
        queueRepo.markQueueItemStatus(item.id, 'PENDING', null);

        const result = await flushOfflineQueue({
          includeFailed: false,
          dispatch,
          currentUid,
        });

        const remaining = loadFailedItems();
        if (remaining.length === 0) {
          setFailuresModalVisible(false);
        } else {
          const matched = remaining.find((q) => q.id === item.id);
          if (matched && matched.lastError) {
            setModalError(matched.lastError);
          }
        }

        if (typeof onSyncComplete === 'function') {
          onSyncComplete(result);
        }
      } catch (err) {
        if (isConnectivityError(err)) {
          reportNetworkFailure();
        }
        setModalError(err instanceof Error ? err.message : String(err));
        loadFailedItems();
      } finally {
        setModalBusyId(null);
      }
    },
    [
      modalBusyId,
      checkReachability,
      reportNetworkSuccess,
      reportNetworkFailure,
      dispatch,
      currentUid,
      loadFailedItems,
      onSyncComplete,
    ]
  );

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
    detail =
      failedCount > 0
        ? `${failedCount} failed item${failedCount === 1 ? '' : 's'} can be reviewed or discarded.`
        : 'New expenses queue locally and sync automatically online.';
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
    detail =
      lastError ||
      (failedCount > 0 ? 'Tap View / Discard to retry or remove failed items.' : null);
  }

  return (
    <>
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

        <View style={styles.actionsWrap}>
          {failedCount > 0 && !isSyncing ? (
            <Pressable
              onPress={handleOpenFailuresModal}
              style={({ pressed }) => [
                styles.syncBtn,
                {
                  borderColor: colors.danger,
                  backgroundColor: colors.cardBgSecondary,
                  opacity: pressed ? 0.8 : 1,
                },
              ]}
            >
              <Text
                style={{
                  color: colors.danger,
                  fontFamily: typography.fontFamily.semiBold,
                  fontSize: typography.sizes.xs,
                }}
              >
                View / Discard
              </Text>
            </Pressable>
          ) : null}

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
      </View>

      <Modal
        visible={failuresModalVisible}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => {
          if (!modalBusyId) {
            setFailuresModalVisible(false);
          }
        }}
      >
        <View style={styles.modalBackdrop}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={() => {
              if (!modalBusyId) {
                setFailuresModalVisible(false);
              }
            }}
          />
          <View
            style={[
              styles.modalCard,
              {
                backgroundColor: colors.cardBg,
                borderColor: colors.border,
                padding: spacing.lg,
              },
            ]}
          >
            <View style={[styles.modalHeader, { marginBottom: spacing.sm }]}>
              <MaterialCommunityIcons
                name="alert-circle-outline"
                size={22}
                color={colors.danger}
              />
              <Text
                style={{
                  flex: 1,
                  color: colors.textPrimary,
                  fontFamily: typography.fontFamily.headingSemiBold,
                  fontSize: typography.h3.fontSize,
                }}
              >
                Failed Offline Expenses ({failedItems.length})
              </Text>
            </View>

            <Text
              style={{
                color: colors.textSecondary,
                fontFamily: typography.fontFamily.regular,
                fontSize: typography.sizes.xs,
                marginBottom: spacing.md,
              }}
            >
              Retry syncing or permanently discard local expenses that can no longer sync (e.g., archived group or removed member).
            </Text>

            {modalError ? (
              <View
                style={[
                  styles.modalErrorBox,
                  {
                    backgroundColor: colors.cardBgSecondary,
                    borderColor: colors.danger,
                    padding: spacing.sm,
                    marginBottom: spacing.sm,
                  },
                ]}
              >
                <Text
                  style={{
                    color: colors.danger,
                    fontFamily: typography.fontFamily.regular,
                    fontSize: typography.sizes.xs,
                  }}
                >
                  {modalError}
                </Text>
              </View>
            ) : null}

            <ScrollView
              style={{ maxHeight: 300 }}
              contentContainerStyle={{ gap: spacing.sm }}
              showsVerticalScrollIndicator={false}
            >
              {failedItems.length === 0 ? (
                <Text
                  style={{
                    color: colors.textSecondary,
                    fontFamily: typography.fontFamily.regular,
                    fontSize: typography.caption.fontSize,
                    paddingVertical: spacing.md,
                    textAlign: 'center',
                  }}
                >
                  No failed items remaining.
                </Text>
              ) : (
                failedItems.map((item) => {
                  const busy = modalBusyId === item.id;
                  const payload = item.payload || {};
                  const title = payload.description || item.entityId;
                  const amountPaise = payload.amountPaise;
                  const groupName = groupNamesById[item.groupId] || item.groupId;
                  return (
                    <View
                      key={item.id}
                      style={[
                        styles.failedItemCard,
                        {
                          backgroundColor: colors.cardBgSecondary,
                          borderColor: colors.border,
                          padding: spacing.md,
                        },
                      ]}
                    >
                      <View style={styles.failedItemTop}>
                        <Text
                          numberOfLines={1}
                          style={{
                            flex: 1,
                            color: colors.textPrimary,
                            fontFamily: typography.fontFamily.semiBold,
                            fontSize: typography.body.fontSize,
                          }}
                        >
                          {title}
                        </Text>
                        {Number.isSafeInteger(amountPaise) ? (
                          <Text
                            style={{
                              color: colors.textPrimary,
                              fontFamily: typography.fontFamily.semiBold,
                              fontSize: typography.caption.fontSize,
                              fontVariant: ['tabular-nums'],
                            }}
                          >
                            {formatPaiseToInr(amountPaise)}
                          </Text>
                        ) : null}
                      </View>

                      <Text
                        numberOfLines={1}
                        style={{
                          color: colors.textSecondary,
                          fontFamily: typography.fontFamily.regular,
                          fontSize: typography.sizes.xs,
                          marginTop: 2,
                        }}
                      >
                        {groupName}
                      </Text>

                      {item.lastError ? (
                        <Text
                          style={{
                            color: colors.danger,
                            fontFamily: typography.fontFamily.regular,
                            fontSize: typography.sizes.xs,
                            marginTop: 4,
                          }}
                        >
                          {item.lastError}
                        </Text>
                      ) : null}

                      <View style={[styles.failedItemActions, { marginTop: spacing.sm, gap: spacing.sm }]}>
                        <Pressable
                          disabled={Boolean(modalBusyId)}
                          onPress={() => handleRetryItem(item)}
                          style={[
                            styles.itemBtn,
                            {
                              borderColor: colors.primary,
                              opacity: modalBusyId ? 0.55 : 1,
                            },
                          ]}
                        >
                          {busy ? (
                            <ActivityIndicator size="small" color={colors.primary} />
                          ) : (
                            <Text
                              style={{
                                color: colors.primary,
                                fontFamily: typography.fontFamily.semiBold,
                                fontSize: typography.sizes.xs,
                              }}
                            >
                              Retry
                            </Text>
                          )}
                        </Pressable>

                        <Pressable
                          disabled={Boolean(modalBusyId)}
                          onPress={() => handleDiscardItem(item)}
                          style={[
                            styles.itemBtn,
                            {
                              borderColor: colors.danger,
                              opacity: modalBusyId ? 0.55 : 1,
                            },
                          ]}
                        >
                          <Text
                            style={{
                              color: colors.danger,
                              fontFamily: typography.fontFamily.semiBold,
                              fontSize: typography.sizes.xs,
                            }}
                          >
                            Discard
                          </Text>
                        </Pressable>
                      </View>
                    </View>
                  );
                })
              )}
            </ScrollView>

            <Pressable
              disabled={Boolean(modalBusyId)}
              onPress={() => setFailuresModalVisible(false)}
              style={[
                styles.closeModalBtn,
                {
                  borderColor: colors.border,
                  marginTop: spacing.md,
                  opacity: modalBusyId ? 0.55 : 1,
                },
              ]}
            >
              <Text
                style={{
                  color: colors.textSecondary,
                  fontFamily: typography.fontFamily.semiBold,
                  fontSize: typography.caption.fontSize,
                }}
              >
                Close
              </Text>
            </Pressable>
          </View>
        </View>
      </Modal>
    </>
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
  actionsWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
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
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(5, 8, 15, 0.78)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  modalCard: {
    width: '100%',
    maxWidth: 420,
    borderWidth: 1,
    borderRadius: 16,
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  modalErrorBox: {
    borderWidth: 1,
    borderRadius: 10,
  },
  failedItemCard: {
    borderWidth: 1,
    borderRadius: 12,
  },
  failedItemTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  failedItemActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
  },
  itemBtn: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 6,
    minHeight: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
  closeModalBtn: {
    borderWidth: 1,
    borderRadius: 10,
    minHeight: 42,
    alignItems: 'center',
    justifyContent: 'center',
  },
});

module.exports = OfflineSyncBanner;
module.exports.OfflineSyncBanner = OfflineSyncBanner;
