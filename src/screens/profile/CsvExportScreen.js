const React = require('react');
const {
  View,
  Text,
  Pressable,
  ActivityIndicator,
  StyleSheet,
} = require('react-native');
const { MaterialCommunityIcons } = require('@expo/vector-icons');
const { useSelector } = require('react-redux');
const { useTheme } = require('../../context/ThemeContext');
const ScreenShell = require('../../components/ScreenShell');
const EmptyState = require('../../components/EmptyState');
const { calculateGroupBalances } = require('../../calculations/balanceEngine');
const {
  exportGroupCsv,
  exportGroupJsonBackup,
} = require('../../services/exportService');
const { buildMembersById } = require('../shared/groupHelpers');

const EXPORT_OPTIONS = [
  { key: 'expenses', label: 'Expenses CSV', icon: 'receipt-text-outline' },
  { key: 'shares', label: 'Expense Shares CSV', icon: 'account-cash-outline' },
  { key: 'settlements', label: 'Settlements CSV', icon: 'handshake-outline' },
  { key: 'balances', label: 'Balances CSV', icon: 'scale-balance' },
  { key: 'json', label: 'Full JSON Backup', icon: 'code-json' },
];

function CsvExportScreen({ route }) {
  const initialGroupId = route?.params?.groupId || null;
  const { colors, spacing, typography } = useTheme();

  const groups = useSelector((state) => state.groups?.items || []);
  const membersByGroupId = useSelector((state) => state.groups?.membersByGroupId || {});
  const expensesByGroupId = useSelector((state) => state.ledger?.expensesByGroupId || {});
  const settlementsByGroupId = useSelector((state) => state.ledger?.settlementsByGroupId || {});

  const [selectedGroupId, setSelectedGroupId] = React.useState(
    initialGroupId || groups[0]?.id || null
  );
  const [exportType, setExportType] = React.useState('expenses');
  const [exporting, setExporting] = React.useState(false);
  const [statusMsg, setStatusMsg] = React.useState(null);
  const [errorMsg, setErrorMsg] = React.useState(null);

  React.useEffect(() => {
    if (!selectedGroupId && groups.length > 0) {
      setSelectedGroupId(groups[0].id);
    }
  }, [selectedGroupId, groups]);

  const selectedGroup = React.useMemo(
    () => groups.find((g) => g && g.id === selectedGroupId) || null,
    [groups, selectedGroupId]
  );

  const groupMembers = React.useMemo(
    () => (selectedGroupId ? membersByGroupId[selectedGroupId] || [] : []),
    [selectedGroupId, membersByGroupId]
  );
  const groupExpenses = React.useMemo(
    () => (selectedGroupId ? expensesByGroupId[selectedGroupId] || [] : []),
    [selectedGroupId, expensesByGroupId]
  );
  const groupSettlements = React.useMemo(
    () => (selectedGroupId ? settlementsByGroupId[selectedGroupId] || [] : []),
    [selectedGroupId, settlementsByGroupId]
  );

  const handleExport = React.useCallback(async () => {
    if (!selectedGroup) {
      setErrorMsg('Please select a group to export.');
      return;
    }

    setErrorMsg(null);
    setStatusMsg(null);
    setExporting(true);

    try {
      const activeExpenses = groupExpenses.filter((e) => e && e.deletedAt == null);
      const activeSettlements = groupSettlements.filter((s) => s && s.deletedAt == null);
      const membersById = buildMembersById(groupMembers);
      const { summaryByMember } = calculateGroupBalances({
        members: groupMembers,
        expenses: activeExpenses,
        settlements: activeSettlements,
      });

      if (exportType === 'json') {
        const res = await exportGroupJsonBackup({
          group: selectedGroup,
          members: groupMembers,
          membersById,
          expenses: groupExpenses,
          settlements: groupSettlements,
          summaryByMember,
        });
        setStatusMsg(`Exported ${res.fileName}`);
      } else {
        const res = await exportGroupCsv({
          group: selectedGroup,
          members: groupMembers,
          membersById,
          expenses: activeExpenses,
          settlements: activeSettlements,
          summaryByMember,
          reportType: exportType,
        });
        setStatusMsg(`Exported ${res.fileName}`);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setExporting(false);
    }
  }, [
    selectedGroup,
    groupMembers,
    groupExpenses,
    groupSettlements,
    exportType,
  ]);

  if (groups.length === 0) {
    return (
      <ScreenShell title="Export Data" subtitle="CSV & JSON backups">
        <EmptyState
          icon="file-export-outline"
          title="No groups available"
          description="Join or create a group before exporting expenses and balances."
        />
      </ScreenShell>
    );
  }

  return (
    <ScreenShell
      title="Export Group Data"
      subtitle="Share CSV spreadsheets or JSON backups"
      error={errorMsg}
    >
      {statusMsg ? (
        <View
          style={[
            styles.successBanner,
            {
              backgroundColor: colors.cardBg,
              borderColor: colors.success,
              padding: spacing.md,
              marginBottom: spacing.md,
            },
          ]}
        >
          <MaterialCommunityIcons name="check-circle-outline" size={18} color={colors.success} />
          <Text
            style={{
              flex: 1,
              color: colors.success,
              fontFamily: typography.fontFamily.medium,
              fontSize: typography.caption.fontSize,
            }}
          >
            {statusMsg}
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
          1. Select Group
        </Text>

        <View style={[styles.chipWrap, { gap: spacing.xs, marginBottom: spacing.md }]}>
          {groups.map((group) => {
            const selected = group.id === selectedGroupId;
            return (
              <Pressable
                key={group.id}
                onPress={() => setSelectedGroupId(group.id)}
                style={[
                  styles.chip,
                  {
                    backgroundColor: selected ? colors.primary : colors.bg,
                    borderColor: selected ? colors.primary : colors.border,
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
                  {group.name}
                  {group.status === 'ARCHIVED' ? ' (Archived)' : ''}
                </Text>
              </Pressable>
            );
          })}
        </View>

        {selectedGroup ? (
          <Text
            style={{
              color: colors.textMuted,
              fontFamily: typography.fontFamily.regular,
              fontSize: typography.sizes.xs,
              marginBottom: spacing.md,
            }}
          >
            {`${groupMembers.length} member(s) · ${
              groupExpenses.filter((e) => e && e.deletedAt == null).length
            } active expense(s) · ${
              groupSettlements.filter((s) => s && s.deletedAt == null).length
            } settlement(s)`}
          </Text>
        ) : null}

        <Text
          style={{
            color: colors.textSecondary,
            fontFamily: typography.fontFamily.semiBold,
            fontSize: typography.label.fontSize,
            marginBottom: spacing.xs,
          }}
        >
          2. Export Format
        </Text>

        <View style={{ gap: spacing.xs, marginBottom: spacing.lg }}>
          {EXPORT_OPTIONS.map((opt) => {
            const selected = exportType === opt.key;
            return (
              <Pressable
                key={opt.key}
                onPress={() => setExportType(opt.key)}
                style={[
                  styles.optionRow,
                  {
                    backgroundColor: colors.cardBgSecondary,
                    borderColor: selected ? colors.primary : colors.border,
                    padding: spacing.md,
                  },
                ]}
              >
                <MaterialCommunityIcons
                  name={opt.icon}
                  size={20}
                  color={selected ? colors.primary : colors.textSecondary}
                />
                <Text
                  style={{
                    flex: 1,
                    color: colors.textPrimary,
                    fontFamily: typography.fontFamily.semiBold,
                    fontSize: typography.body.fontSize,
                  }}
                >
                  {opt.label}
                </Text>
                <MaterialCommunityIcons
                  name={selected ? 'radiobox-marked' : 'radiobox-blank'}
                  size={20}
                  color={selected ? colors.primary : colors.textMuted}
                />
              </Pressable>
            );
          })}
        </View>

        <Pressable
          disabled={exporting || !selectedGroup}
          onPress={handleExport}
          style={({ pressed }) => [
            styles.submitBtn,
            {
              backgroundColor: colors.primary,
              opacity: exporting || !selectedGroup ? 0.55 : pressed ? 0.85 : 1,
            },
          ]}
        >
          {exporting ? (
            <ActivityIndicator size="small" color={colors.textPrimary} />
          ) : (
            <Text
              style={{
                color: colors.textPrimary,
                fontFamily: typography.fontFamily.semiBold,
                fontSize: typography.body.fontSize,
              }}
            >
              Export & Share
            </Text>
          )}
        </Pressable>
      </View>
    </ScreenShell>
  );
}

const styles = StyleSheet.create({
  successBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: 12,
    gap: 10,
  },
  card: {
    borderWidth: 1,
    borderRadius: 16,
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
  optionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: 12,
    gap: 10,
  },
  submitBtn: {
    minHeight: 48,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
});

module.exports = CsvExportScreen;
module.exports.CsvExportScreen = CsvExportScreen;
