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
const SplitEditor = require('../../components/SplitEditor');
const EmptyState = require('../../components/EmptyState');
const {
  parseRupeesToPaise,
  formatPaiseToDecimal,
} = require('../../calculations/money');
const { formatIsoDate } = require('../../utils/dateUtils');
const {
  createExpense,
  updateExpense,
  ConflictError,
  normalizeTimestampValue,
} = require('../../services/expenseService');
const { getFirebaseClients } = require('../../services/firebase');
const { upsertExpenseLocal } = require('../../redux/slices/ledgerSlice');
const { isConnectivityError, formatMutationError } = require('../../utils/networkErrors');
const {
  EXPENSE_CATEGORIES,
  findMemberForUid,
  getRemovedMemberSet,
  isExpenseLocked,
  isGroupAdminForUid,
} = require('../shared/groupHelpers');

function buildCustomAmountsMap(splits = {}) {
  const out = {};
  if (!splits || typeof splits !== 'object') {
    return out;
  }
  for (const [memberId, paise] of Object.entries(splits)) {
    if (Number.isSafeInteger(paise) && paise >= 0) {
      out[memberId] = formatPaiseToDecimal(paise);
    }
  }
  return out;
}

function AddEditExpenseScreen({ navigation, route }) {
  const { groupId, expenseId } = route?.params || {};
  const isEdit = Boolean(expenseId);

  const { colors, spacing, typography } = useTheme();
  const { isOnline, reportNetworkFailure } = useNetwork();
  const dispatch = useDispatch();

  const user = useSelector((state) => state.auth?.user);
  const group = useSelector((state) =>
    (state.groups?.items || []).find((g) => g && g.id === groupId)
  );
  const members = useSelector(
    (state) => state.groups?.membersByGroupId?.[groupId] || []
  );
  const existingExpense = useSelector((state) =>
    isEdit
      ? (state.ledger?.expensesByGroupId?.[groupId] || []).find(
          (e) => e && e.id === expenseId
        )
      : null
  );

  const activeMembers = React.useMemo(
    () => members.filter((m) => m && m.status !== 'REMOVED'),
    [members]
  );
  const removedSet = React.useMemo(
    () => getRemovedMemberSet(group, members),
    [group, members]
  );
  const isAdmin = React.useMemo(
    () => isGroupAdminForUid(group, members, user?.uid),
    [group, members, user?.uid]
  );
  const isArchived = group?.status === 'ARCHIVED';

  const editorMembers = React.useMemo(() => {
    if (!isEdit || !existingExpense) {
      return activeMembers;
    }
    const referencedIds = new Set([
      existingExpense.paidByMemberId,
      ...(Array.isArray(existingExpense.participantMemberIds)
        ? existingExpense.participantMemberIds
        : Object.keys(existingExpense.splits || {})),
    ]);
    const activeIds = new Set(activeMembers.map((m) => m.id));
    const extras = members.filter(
      (m) => m && !activeIds.has(m.id) && referencedIds.has(m.id)
    );
    return [...activeMembers, ...extras];
  }, [isEdit, existingExpense, activeMembers, members]);

  const defaultPayerId = React.useMemo(() => {
    const mine = findMemberForUid(activeMembers, user?.uid);
    return mine?.id || activeMembers[0]?.id || '';
  }, [activeMembers, user?.uid]);

  const [description, setDescription] = React.useState(
    existingExpense?.description || ''
  );
  const [amountText, setAmountText] = React.useState(
    existingExpense && Number.isSafeInteger(existingExpense.amountPaise)
      ? formatPaiseToDecimal(existingExpense.amountPaise)
      : ''
  );
  const [paidByMemberId, setPaidByMemberId] = React.useState(
    existingExpense?.paidByMemberId || defaultPayerId
  );
  const [splitType, setSplitType] = React.useState(
    existingExpense?.splitType || 'EQUAL'
  );
  const [selectedMemberIds, setSelectedMemberIds] = React.useState(
    existingExpense
      ? Array.isArray(existingExpense.participantMemberIds)
        ? existingExpense.participantMemberIds
        : Object.keys(existingExpense.splits || {})
      : activeMembers.map((m) => m.id)
  );
  const [customAmounts, setCustomAmounts] = React.useState(
    existingExpense ? buildCustomAmountsMap(existingExpense.splits) : {}
  );
  const [splitEvaluation, setSplitEvaluation] = React.useState(null);
  const [category, setCategory] = React.useState(
    existingExpense ? existingExpense.category || '' : 'Food'
  );
  const [expenseDate, setExpenseDate] = React.useState(
    existingExpense?.expenseDate || formatIsoDate()
  );
  const [notes, setNotes] = React.useState(existingExpense?.notes || '');
  const [loadedVersion, setLoadedVersion] = React.useState(
    existingExpense?.version || 1
  );

  const [submitting, setSubmitting] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState(null);
  const [conflictRecord, setConflictRecord] = React.useState(null);
  const [hasConflict, setHasConflict] = React.useState(false);
  const [expenseDeletedOrMissing, setExpenseDeletedOrMissing] = React.useState(false);

  const hasInitializedSelectionRef = React.useRef(
    Boolean(isEdit || activeMembers.length > 0)
  );

  React.useEffect(() => {
    if (!isEdit && !paidByMemberId && defaultPayerId) {
      setPaidByMemberId(defaultPayerId);
    }
    if (!isEdit && !hasInitializedSelectionRef.current && activeMembers.length > 0) {
      hasInitializedSelectionRef.current = true;
      setSelectedMemberIds(activeMembers.map((m) => m.id));
    }
  }, [isEdit, paidByMemberId, defaultPayerId, activeMembers]);

  const isLocked = Boolean(
    isEdit && existingExpense && isExpenseLocked(existingExpense, removedSet)
  );
  const editRequiresOnline = isEdit && !isOnline;
  const formDisabled = isArchived || editRequiresOnline || submitting;
  const financialDisabled = formDisabled || isLocked;

  const parsedAmount = React.useMemo(() => {
    const trimmed = amountText.trim();
    if (!trimmed) {
      return { paise: 0, error: 'Enter an amount greater than ₹0.00.' };
    }
    try {
      return { paise: parseRupeesToPaise(trimmed), error: null };
    } catch (err) {
      return {
        paise: 0,
        error: err instanceof Error ? err.message : 'Invalid INR amount.',
      };
    }
  }, [amountText]);

  const applyRecordToForm = React.useCallback(
    (record) => {
      if (!record || typeof record !== 'object') return;
      const participants = Array.isArray(record.participantMemberIds)
        ? record.participantMemberIds
        : Object.keys(record.splits || {});
      setDescription(record.description || '');
      if (Number.isSafeInteger(record.amountPaise)) {
        setAmountText(formatPaiseToDecimal(record.amountPaise));
      }
      setPaidByMemberId(record.paidByMemberId || defaultPayerId);
      setSplitType(record.splitType || 'EQUAL');
      setSelectedMemberIds(participants);
      setCustomAmounts(buildCustomAmountsMap(record.splits));
      setCategory(record.category || '');
      setExpenseDate(record.expenseDate || formatIsoDate());
      setNotes(record.notes || '');
      setLoadedVersion(Number.isSafeInteger(record.version) ? record.version : 1);

      dispatch(
        upsertExpenseLocal({
          groupId,
          expense: {
            ...record,
            id: record.id || expenseId,
            groupId,
            syncStatus: 'SYNCED',
            createdAt: normalizeTimestampValue(record.createdAt),
            updatedAt: normalizeTimestampValue(record.updatedAt),
            deletedAt: normalizeTimestampValue(record.deletedAt),
          },
        })
      );
    },
    [defaultPayerId, dispatch, groupId, expenseId]
  );

  const handleReloadLatest = React.useCallback(async () => {
    setErrorMsg(null);
    if (conflictRecord) {
      applyRecordToForm(conflictRecord);
      if (conflictRecord.deletedAt != null) {
        setExpenseDeletedOrMissing(true);
      }
      setConflictRecord(null);
      setHasConflict(false);
      return;
    }

    try {
      const { db } = getFirebaseClients();
      if (!db) {
        setErrorMsg('Cannot reload latest record because Firestore is unavailable.');
        return;
      }
      const { doc, getDoc } = require('firebase/firestore');
      const snap = await getDoc(doc(db, 'groups', groupId, 'expenses', expenseId));
      if (snap && snap.exists && snap.exists()) {
        const latestData = snap.data();
        applyRecordToForm(latestData);
        if (latestData && latestData.deletedAt != null) {
          setExpenseDeletedOrMissing(true);
        }
        setHasConflict(false);
      } else {
        setExpenseDeletedOrMissing(true);
        setHasConflict(false);
      }
    } catch (err) {
      if (isConnectivityError(err)) {
        reportNetworkFailure();
      }
      setErrorMsg(
        formatMutationError(
          err,
          'Connection lost while reloading the latest expense.'
        )
      );
    }
  }, [conflictRecord, applyRecordToForm, groupId, expenseId, reportNetworkFailure]);

  const handleSave = React.useCallback(async () => {
    if (isArchived) {
      setErrorMsg('Archived groups are read-only.');
      return;
    }
    if (isEdit && !isOnline) {
      setErrorMsg('Editing expenses requires an online connection.');
      return;
    }

    const trimmedDesc = description.trim();
    if (!trimmedDesc) {
      setErrorMsg('Please enter an expense description.');
      return;
    }

    if (!isLocked) {
      if (parsedAmount.error || parsedAmount.paise <= 0) {
        setErrorMsg(parsedAmount.error || 'Enter an amount greater than ₹0.00.');
        return;
      }
      if (!paidByMemberId) {
        setErrorMsg('Select who paid for this expense.');
        return;
      }
      if (!splitEvaluation || !splitEvaluation.isValid) {
        setErrorMsg(
          (splitEvaluation && splitEvaluation.error) ||
            'Fix the split amounts before saving.'
        );
        return;
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(expenseDate.trim())) {
        setErrorMsg('Enter expense date as YYYY-MM-DD.');
        return;
      }
    }

    setErrorMsg(null);
    setHasConflict(false);
    setSubmitting(true);

    try {
      if (!isEdit) {
        const expensePayload = {
          description: trimmedDesc,
          amountPaise: parsedAmount.paise,
          paidByMemberId,
          splitType,
          participantMemberIds: splitEvaluation.participantMemberIds,
          splits: splitEvaluation.splits,
          category,
          expenseDate: expenseDate.trim(),
          notes: notes.trim(),
        };

        try {
          await createExpense({
            groupId,
            payload: expensePayload,
            currentUid: user?.uid,
            isOnline,
            dispatch,
            groupRemovedMemberIds: Array.from(removedSet),
          });
        } catch (createErr) {
          if (isOnline && isConnectivityError(createErr)) {
            reportNetworkFailure();
            await createExpense({
              groupId,
              payload: expensePayload,
              currentUid: user?.uid,
              isOnline: false,
              dispatch,
              groupRemovedMemberIds: Array.from(removedSet),
            });
          } else {
            throw createErr;
          }
        }
        navigation.goBack();
        return;
      }

      const updates = isLocked
        ? {
            description: trimmedDesc,
            category,
            notes: notes.trim(),
          }
        : {
            description: trimmedDesc,
            amountPaise: parsedAmount.paise,
            paidByMemberId,
            splitType,
            participantMemberIds: splitEvaluation.participantMemberIds,
            splits: splitEvaluation.splits,
            category,
            expenseDate: expenseDate.trim(),
            notes: notes.trim(),
          };

      await updateExpense({
        groupId,
        expenseId,
        updates,
        expectedVersion: loadedVersion,
        currentUid: user?.uid,
        isAdmin,
        groupRemovedMemberIds: Array.from(removedSet),
        isOnline,
        dispatch,
      });
      navigation.goBack();
    } catch (err) {
      if (err instanceof ConflictError || err?.code === 'VERSION_CONFLICT') {
        setHasConflict(true);
        setConflictRecord(err.cloudRecord || null);
      } else if (isConnectivityError(err)) {
        reportNetworkFailure();
      }
      setErrorMsg(
        formatMutationError(
          err,
          'Connection lost. Editing expenses requires an online connection.'
        )
      );
    } finally {
      setSubmitting(false);
    }
  }, [
    isArchived,
    isEdit,
    isOnline,
    description,
    isLocked,
    parsedAmount,
    paidByMemberId,
    splitEvaluation,
    expenseDate,
    groupId,
    splitType,
    category,
    notes,
    user?.uid,
    dispatch,
    removedSet,
    navigation,
    expenseId,
    loadedVersion,
    isAdmin,
    reportNetworkFailure,
  ]);

  if (isEdit && (!existingExpense || existingExpense.deletedAt != null || expenseDeletedOrMissing)) {
    return (
      <ScreenShell title="Edit Expense" subtitle={group?.name || ''}>
        <EmptyState
          icon="receipt-text-outline"
          title="Expense not found"
          description="This expense may have been deleted."
          actionLabel="Go Back"
          onAction={() => navigation.goBack()}
        />
      </ScreenShell>
    );
  }

  return (
    <ScreenShell
      title={isEdit ? 'Edit Expense' : 'Add Expense'}
      subtitle={group?.name || 'INR Expense'}
      error={errorMsg}
    >
      {hasConflict ? (
        <View
          style={[
            styles.alertBanner,
            {
              backgroundColor: colors.cardBg,
              borderColor: colors.danger,
              padding: spacing.md,
              marginBottom: spacing.md,
            },
          ]}
        >
          <View style={styles.alertBody}>
            <Text
              style={{
                color: colors.danger,
                fontFamily: typography.fontFamily.semiBold,
                fontSize: typography.caption.fontSize,
              }}
            >
              Version Conflict Detected
            </Text>
            <Text
              style={{
                color: colors.textSecondary,
                fontFamily: typography.fontFamily.regular,
                fontSize: typography.sizes.xs,
                marginTop: 2,
              }}
            >
              Someone else updated this expense. Reload the latest version before saving.
            </Text>
          </View>
          <Pressable
            onPress={handleReloadLatest}
            style={[
              styles.reloadBtn,
              {
                borderColor: colors.danger,
                backgroundColor: colors.cardBgSecondary,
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
              Reload Latest
            </Text>
          </Pressable>
        </View>
      ) : null}

      {isLocked ? (
        <View
          style={[
            styles.alertBanner,
            {
              backgroundColor: colors.cardBg,
              borderColor: colors.warning,
              padding: spacing.md,
              marginBottom: spacing.md,
            },
          ]}
        >
          <MaterialCommunityIcons name="lock-outline" size={20} color={colors.warning} />
          <Text
            style={{
              flex: 1,
              color: colors.warning,
              fontFamily: typography.fontFamily.medium,
              fontSize: typography.caption.fontSize,
            }}
          >
            Financial fields and deletion are locked because this expense references a removed member. You can still edit Description, Category, and Notes.
          </Text>
        </View>
      ) : null}

      {editRequiresOnline ? (
        <View
          style={[
            styles.alertBanner,
            {
              backgroundColor: colors.cardBg,
              borderColor: colors.warning,
              padding: spacing.md,
              marginBottom: spacing.md,
            },
          ]}
        >
          <MaterialCommunityIcons name="cloud-off-outline" size={18} color={colors.warning} />
          <Text
            style={{
              flex: 1,
              color: colors.warning,
              fontFamily: typography.fontFamily.medium,
              fontSize: typography.caption.fontSize,
            }}
          >
            Editing existing expenses requires an online connection.
          </Text>
        </View>
      ) : null}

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
        <Text
          style={{
            color: colors.textSecondary,
            fontFamily: typography.fontFamily.semiBold,
            fontSize: typography.label.fontSize,
            marginBottom: spacing.xs,
          }}
        >
          Description
        </Text>
        <TextInput
          value={description}
          onChangeText={setDescription}
          placeholder="e.g., Dinner at Thalassa"
          placeholderTextColor={colors.textMuted}
          editable={!formDisabled}
          style={[
            styles.input,
            {
              backgroundColor: colors.bg,
              borderColor: colors.border,
              color: colors.textPrimary,
              fontFamily: typography.fontFamily.regular,
              fontSize: typography.body.fontSize,
              marginBottom: spacing.md,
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
          Amount (INR ₹)
        </Text>
        <View
          style={[
            styles.amountWrap,
            {
              backgroundColor: colors.bg,
              borderColor: colors.border,
              opacity: financialDisabled ? 0.6 : 1,
              marginBottom: spacing.md,
            },
          ]}
        >
          <Text
            style={{
              color: colors.textSecondary,
              fontFamily: typography.fontFamily.semiBold,
              fontSize: typography.h3.fontSize,
            }}
          >
            ₹
          </Text>
          <TextInput
            value={amountText}
            onChangeText={setAmountText}
            placeholder="0.00"
            placeholderTextColor={colors.textMuted}
            keyboardType="decimal-pad"
            editable={!financialDisabled}
            style={[
              styles.amountInput,
              {
                color: colors.textPrimary,
                fontFamily: typography.fontFamily.semiBold,
                fontSize: typography.h3.fontSize,
              },
            ]}
          />
        </View>

        <Text
          style={{
            color: colors.textSecondary,
            fontFamily: typography.fontFamily.semiBold,
            fontSize: typography.label.fontSize,
            marginBottom: spacing.xs,
          }}
        >
          Paid By
        </Text>
        <View style={[styles.chipWrap, { gap: spacing.xs, marginBottom: spacing.md }]}>
          {editorMembers.map((member) => {
            const selected = paidByMemberId === member.id;
            const disabled = financialDisabled || (member.status === 'REMOVED' && !selected);
            return (
              <Pressable
                key={`payer-${member.id}`}
                disabled={disabled}
                onPress={() => setPaidByMemberId(member.id)}
                style={[
                  styles.chip,
                  {
                    backgroundColor: selected ? colors.primary : colors.bg,
                    borderColor: selected ? colors.primary : colors.border,
                    opacity: disabled ? 0.55 : 1,
                  },
                ]}
              >
                <Text
                  style={{
                    color: selected ? colors.textPrimary : colors.textSecondary,
                    fontFamily: typography.fontFamily.semiBold,
                    fontSize: typography.sizes.xs,
                  }}
                >
                  {member.displayName}
                  {member.type === 'GUEST' ? ' (Guest)' : ''}
                </Text>
              </Pressable>
            );
          })}
        </View>

        <Text
          style={{
            color: colors.textSecondary,
            fontFamily: typography.fontFamily.semiBold,
            fontSize: typography.label.fontSize,
            marginBottom: spacing.xs,
          }}
        >
          Category
        </Text>
        <View style={[styles.chipWrap, { gap: spacing.xs, marginBottom: spacing.md }]}>
          {EXPENSE_CATEGORIES.map((cat) => {
            const selected = category === cat;
            return (
              <Pressable
                key={cat}
                disabled={formDisabled}
                onPress={() => setCategory(selected ? '' : cat)}
                style={[
                  styles.chip,
                  {
                    backgroundColor: selected ? colors.primary : colors.bg,
                    borderColor: selected ? colors.primary : colors.border,
                    opacity: formDisabled ? 0.6 : 1,
                  },
                ]}
              >
                <Text
                  style={{
                    color: selected ? colors.textPrimary : colors.textSecondary,
                    fontFamily: typography.fontFamily.semiBold,
                    fontSize: typography.sizes.xs,
                  }}
                >
                  {cat}
                </Text>
              </Pressable>
            );
          })}
        </View>

        <Text
          style={{
            color: colors.textSecondary,
            fontFamily: typography.fontFamily.semiBold,
            fontSize: typography.label.fontSize,
            marginBottom: spacing.xs,
          }}
        >
          Expense Date (YYYY-MM-DD)
        </Text>
        <TextInput
          value={expenseDate}
          onChangeText={setExpenseDate}
          placeholder="2026-12-02"
          placeholderTextColor={colors.textMuted}
          editable={!financialDisabled}
          style={[
            styles.input,
            {
              backgroundColor: colors.bg,
              borderColor: colors.border,
              color: colors.textPrimary,
              fontFamily: typography.fontFamily.regular,
              fontSize: typography.body.fontSize,
              opacity: financialDisabled ? 0.6 : 1,
              marginBottom: spacing.md,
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
          Notes (Optional)
        </Text>
        <TextInput
          value={notes}
          onChangeText={setNotes}
          placeholder="Optional details or receipt ref"
          placeholderTextColor={colors.textMuted}
          editable={!formDisabled}
          style={[
            styles.input,
            {
              backgroundColor: colors.bg,
              borderColor: colors.border,
              color: colors.textPrimary,
              fontFamily: typography.fontFamily.regular,
              fontSize: typography.body.fontSize,
            },
          ]}
        />
      </View>

      <Text
        style={{
          color: colors.textSecondary,
          fontFamily: typography.fontFamily.semiBold,
          fontSize: typography.label.fontSize,
          marginBottom: spacing.xs,
        }}
      >
        Split Between Members
      </Text>

      <SplitEditor
        members={editorMembers}
        amountPaise={parsedAmount.paise}
        splitType={splitType}
        onSplitTypeChange={setSplitType}
        selectedMemberIds={selectedMemberIds}
        onSelectedMemberIdsChange={setSelectedMemberIds}
        customAmounts={customAmounts}
        onCustomAmountsChange={setCustomAmounts}
        onSplitsChange={setSplitEvaluation}
        disabled={financialDisabled}
        style={{ marginBottom: spacing.lg }}
      />

      <Pressable
        disabled={formDisabled}
        onPress={handleSave}
        style={({ pressed }) => [
          styles.submitBtn,
          {
            backgroundColor: colors.primary,
            opacity: formDisabled ? 0.5 : pressed ? 0.85 : 1,
          },
        ]}
      >
        {submitting ? (
          <ActivityIndicator size="small" color={colors.textPrimary} />
        ) : (
          <Text
            style={{
              color: colors.textPrimary,
              fontFamily: typography.fontFamily.semiBold,
              fontSize: typography.body.fontSize,
            }}
          >
            {isEdit
              ? 'Save Changes'
              : isOnline
                ? 'Save Expense'
                : 'Save Offline (Queues for Sync)'}
          </Text>
        )}
      </Pressable>
    </ScreenShell>
  );
}

const styles = StyleSheet.create({
  alertBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: 12,
    gap: 10,
  },
  alertBody: {
    flex: 1,
  },
  reloadBtn: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  card: {
    borderWidth: 1,
    borderRadius: 16,
  },
  input: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    minHeight: 46,
  },
  amountWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    minHeight: 50,
    gap: 8,
  },
  amountInput: {
    flex: 1,
    fontVariant: ['tabular-nums'],
  },
  chipWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  chip: {
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  submitBtn: {
    minHeight: 48,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
});

module.exports = AddEditExpenseScreen;
module.exports.AddEditExpenseScreen = AddEditExpenseScreen;
