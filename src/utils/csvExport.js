const { formatPaiseToDecimal } = require('../calculations/money');

const FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;
const NEEDS_QUOTES_RE = /[,"\n\r]/;

/**
 * Escape a single CSV cell per RFC-4180 and neutralize spreadsheet formula prefixes.
 * Pure finite numbers are converted without a leading quote prefix so numeric columns remain summable.
 * @param {unknown} value
 * @returns {string}
 */
function escapeCsvCell(value) {
  if (value === null || value === undefined) {
    return '';
  }

  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : '';
  }

  let str = String(value);
  if (str.length > 0 && FORMULA_PREFIX_RE.test(str)) {
    str = `'${str}`;
  }

  if (NEEDS_QUOTES_RE.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }

  return str;
}

function toCsv(headers, rows) {
  const lines = [headers.map(escapeCsvCell).join(',')];
  for (const row of rows) {
    lines.push(row.map(escapeCsvCell).join(','));
  }
  return lines.join('\n');
}

function resolveMemberName(membersById, memberId, fallbackName) {
  let member = null;
  if (membersById instanceof Map) {
    member = membersById.get(memberId) || null;
  } else if (membersById && typeof membersById === 'object' && memberId) {
    member = membersById[memberId] || null;
  }

  if (member && typeof member === 'object') {
    return member.displayName || member.name || fallbackName || memberId || 'Unknown Member';
  }
  return fallbackName || memberId || 'Unknown Member';
}

/**
 * Build RFC-4180 escaped CSV exports (expenses, individual shares, settlements, balances)
 * for a group, excluding soft-deleted records and formatting amounts using formatPaiseToDecimal.
 * @param {{
 *   group?: object,
 *   membersById?: Record<string, object> | Map<string, object>,
 *   expenses?: Array<object>,
 *   settlements?: Array<object>,
 *   summaryByMember?: Array<object>,
 * }} params
 * @returns {{ expensesCsv: string, sharesCsv: string, settlementsCsv: string, balancesCsv: string }}
 */
function buildGroupCsvExports({
  group = {},
  membersById = {},
  expenses = [],
  settlements = [],
  summaryByMember = [],
} = {}) {
  const groupName = (group && group.name) || '';
  const activeExpenses = (expenses || []).filter((e) => e && e.deletedAt == null);
  const activeSettlements = (settlements || []).filter((s) => s && s.deletedAt == null);

  const expenseRows = [];
  const shareRows = [];

  for (const expense of activeExpenses) {
    const payerId = expense.paidByMemberId || '';
    const payerName = resolveMemberName(membersById, payerId);
    const expenseDate = expense.expenseDate || '';
    const description = expense.description || '';

    expenseRows.push([
      expense.id || '',
      expenseDate,
      description,
      expense.category || '',
      formatPaiseToDecimal(expense.amountPaise),
      payerId,
      payerName,
      expense.splitType || '',
      expense.notes || '',
    ]);

    const splits = expense.splits && typeof expense.splits === 'object' ? expense.splits : {};
    const splitMemberIds = Object.keys(splits).sort();
    for (const memberId of splitMemberIds) {
      shareRows.push([
        expense.id || '',
        expenseDate,
        description,
        memberId,
        resolveMemberName(membersById, memberId),
        formatPaiseToDecimal(splits[memberId]),
        payerId,
        payerName,
      ]);
    }
  }

  const settlementRows = activeSettlements.map((settlement) => {
    const fromId = settlement.fromMemberId || '';
    const toId = settlement.toMemberId || '';
    return [
      settlement.id || '',
      settlement.settlementDate || '',
      fromId,
      resolveMemberName(membersById, fromId),
      toId,
      resolveMemberName(membersById, toId),
      formatPaiseToDecimal(settlement.amountPaise),
      settlement.notes || '',
    ];
  });

  const balanceRows = (summaryByMember || []).map((entry) => {
    const memberId = entry.memberId || '';
    const netPaise = entry.netBalancePaise ?? 0;
    const netInrNumber = Number(formatPaiseToDecimal(netPaise));
    const absAmountInr = formatPaiseToDecimal(Math.abs(netPaise));
    const balanceStatus = netPaise > 0 ? 'OWED' : netPaise < 0 ? 'OWES' : 'SETTLED';

    return [
      groupName,
      memberId,
      resolveMemberName(membersById, memberId, entry.displayName),
      entry.type || '',
      entry.status || '',
      formatPaiseToDecimal(entry.paidPaise ?? 0),
      formatPaiseToDecimal(entry.sharePaise ?? 0),
      formatPaiseToDecimal(entry.sentPaise ?? 0),
      formatPaiseToDecimal(entry.receivedPaise ?? 0),
      netInrNumber,
      absAmountInr,
      balanceStatus,
    ];
  });

  const expensesCsv = toCsv(
    [
      'expense_id',
      'date',
      'description',
      'category',
      'amount_inr',
      'paid_by_member_id',
      'paid_by_name',
      'split_type',
      'notes',
    ],
    expenseRows
  );

  const sharesCsv = toCsv(
    [
      'expense_id',
      'date',
      'description',
      'member_id',
      'member_name',
      'share_inr',
      'paid_by_member_id',
      'paid_by_name',
    ],
    shareRows
  );

  const settlementsCsv = toCsv(
    [
      'settlement_id',
      'date',
      'from_member_id',
      'from_name',
      'to_member_id',
      'to_name',
      'amount_inr',
      'notes',
    ],
    settlementRows
  );

  const balancesCsv = toCsv(
    [
      'group_name',
      'member_id',
      'member_name',
      'member_type',
      'member_status',
      'paid_inr',
      'share_inr',
      'sent_inr',
      'received_inr',
      'net_inr',
      'abs_amount_inr',
      'balance_status',
    ],
    balanceRows
  );

  return {
    expensesCsv,
    sharesCsv,
    settlementsCsv,
    balancesCsv,
  };
}

module.exports = {
  escapeCsvCell,
  buildGroupCsvExports,
};
