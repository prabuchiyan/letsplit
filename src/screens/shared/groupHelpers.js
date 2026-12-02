const { calculateGroupBalances } = require('../../calculations/balanceEngine');
const {
  findExpenseRemovedMemberRefs,
  normalizeTimestampValue,
} = require('../../services/expenseService');

function normalizeGroupForRedux(group, fallbackIso = new Date().toISOString()) {
  if (!group || typeof group !== 'object') {
    return group;
  }
  return {
    ...group,
    memberUserIds: Array.isArray(group.memberUserIds) ? [...group.memberUserIds] : [],
    adminUserIds: Array.isArray(group.adminUserIds) ? [...group.adminUserIds] : [],
    removedMemberIds: Array.isArray(group.removedMemberIds) ? [...group.removedMemberIds] : [],
    createdAt: normalizeTimestampValue(group.createdAt) || fallbackIso,
    updatedAt: normalizeTimestampValue(group.updatedAt) || fallbackIso,
  };
}

function normalizeMemberForRedux(member, fallbackIso = new Date().toISOString()) {
  if (!member || typeof member !== 'object') {
    return member;
  }
  return {
    ...member,
    joinedAt: normalizeTimestampValue(member.joinedAt) || fallbackIso,
    claimedAt:
      member.claimedAt == null ? null : normalizeTimestampValue(member.claimedAt),
    updatedAt: normalizeTimestampValue(member.updatedAt) || fallbackIso,
  };
}

const EXPENSE_CATEGORIES = [
  'Food',
  'Travel',
  'Groceries',
  'Utilities',
  'Stay',
  'Other',
];

const FILTER_CATEGORIES = ['All', ...EXPENSE_CATEGORIES];

function buildMembersById(members = []) {
  const map = {};
  if (!Array.isArray(members)) {
    return map;
  }
  for (const member of members) {
    const id = member && (member.id ?? member.memberId);
    if (typeof id === 'string' && id.length > 0) {
      map[id] = member;
    }
  }
  return map;
}

function findMemberForUid(members = [], uid) {
  if (!Array.isArray(members) || typeof uid !== 'string' || !uid) {
    return null;
  }
  return (
    members.find((m) => m && m.status === 'ACTIVE' && m.userId === uid) ||
    members.find((m) => m && m.userId === uid) ||
    members.find((m) => m && (m.id ?? m.memberId) === uid) ||
    null
  );
}

function isGroupAdminForUid(group, members = [], uid) {
  if (typeof uid !== 'string' || !uid) {
    return false;
  }
  if (group && Array.isArray(group.adminUserIds) && group.adminUserIds.includes(uid)) {
    return true;
  }
  if (Array.isArray(members)) {
    return members.some(
      (m) => m && m.status === 'ACTIVE' && m.userId === uid && m.role === 'ADMIN'
    );
  }
  return false;
}

function getRemovedMemberSet(group, members = []) {
  const set = new Set();
  if (group && Array.isArray(group.removedMemberIds)) {
    for (const id of group.removedMemberIds) {
      if (typeof id === 'string' && id.trim().length > 0) {
        set.add(id.trim());
      }
    }
  }
  if (Array.isArray(members)) {
    for (const member of members) {
      const id = member && (member.id ?? member.memberId);
      if (member && member.status === 'REMOVED' && typeof id === 'string' && id.trim()) {
        set.add(id.trim());
      }
    }
  }
  return set;
}

function isExpenseLocked(expense, removedSet) {
  if (!expense || !removedSet || removedSet.size === 0) {
    return false;
  }
  return findExpenseRemovedMemberRefs(expense, removedSet).length > 0;
}

function isSettlementLocked(settlement, removedSet) {
  if (!settlement || !removedSet || removedSet.size === 0) {
    return false;
  }
  return (
    removedSet.has(settlement.fromMemberId) ||
    removedSet.has(settlement.toMemberId)
  );
}

function getMemberDisplayName(membersById, memberId) {
  if (!memberId) {
    return 'Unknown';
  }
  const member = membersById && membersById[memberId];
  return (member && member.displayName) || memberId;
}

function formatShortDate(value) {
  if (typeof value !== 'string' || value.length === 0) {
    return '';
  }
  return value.slice(0, 10);
}

function sortByDateDesc(items = [], dateField = 'expenseDate') {
  return [...items].sort((a, b) => {
    const da = String((a && a[dateField]) || '');
    const db = String((b && b[dateField]) || '');
    if (da !== db) {
      return db.localeCompare(da);
    }
    const ca = String((a && a.createdAt) || '');
    const cb = String((b && b.createdAt) || '');
    if (ca !== cb) {
      return cb.localeCompare(ca);
    }
    return String((b && b.id) || '').localeCompare(String((a && a.id) || ''));
  });
}

function computeUserDashboardStats({
  groups = [],
  membersByGroupId = {},
  expensesByGroupId = {},
  settlementsByGroupId = {},
  currentUid = null,
} = {}) {
  let activeGroupCount = 0;
  let archivedGroupCount = 0;
  let totalGroupExpensesPaise = 0;
  let youOwePaise = 0;
  let owedToYouPaise = 0;
  const byGroupId = {};

  for (const group of groups) {
    if (!group || !group.id) {
      continue;
    }
    if (group.status === 'ARCHIVED') {
      archivedGroupCount += 1;
    } else {
      activeGroupCount += 1;
    }

    const members = Array.isArray(membersByGroupId[group.id])
      ? membersByGroupId[group.id]
      : [];
    const expenses = Array.isArray(expensesByGroupId[group.id])
      ? expensesByGroupId[group.id]
      : [];
    const settlements = Array.isArray(settlementsByGroupId[group.id])
      ? settlementsByGroupId[group.id]
      : [];

    const { memberBalances, totalExpensesPaise, summaryByMember } =
      calculateGroupBalances({ members, expenses, settlements });

    totalGroupExpensesPaise += totalExpensesPaise;

    const currentMember = findMemberForUid(members, currentUid);
    const userMemberId = currentMember
      ? currentMember.id ?? currentMember.memberId
      : currentUid;
    const userNetPaise =
      userMemberId && Number.isSafeInteger(memberBalances[userMemberId])
        ? memberBalances[userMemberId]
        : 0;

    if (userNetPaise > 0) {
      owedToYouPaise += userNetPaise;
    } else if (userNetPaise < 0) {
      youOwePaise += Math.abs(userNetPaise);
    }

    byGroupId[group.id] = {
      groupId: group.id,
      totalExpensesPaise,
      userMemberId,
      userNetPaise,
      memberBalances,
      summaryByMember,
    };
  }

  return {
    activeGroupCount,
    archivedGroupCount,
    totalGroupExpensesPaise,
    youOwePaise,
    owedToYouPaise,
    overallNetPaise: owedToYouPaise - youOwePaise,
    byGroupId,
  };
}

module.exports = {
  EXPENSE_CATEGORIES,
  FILTER_CATEGORIES,
  normalizeGroupForRedux,
  normalizeMemberForRedux,
  buildMembersById,
  findMemberForUid,
  isGroupAdminForUid,
  getRemovedMemberSet,
  isExpenseLocked,
  isSettlementLocked,
  getMemberDisplayName,
  formatShortDate,
  sortByDateDesc,
  computeUserDashboardStats,
};
