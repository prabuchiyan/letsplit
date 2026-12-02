/**
 * Ensure a member entry exists in the summary map, creating a defensive placeholder if missing.
 * @param {Map<string, object>} summaryMap
 * @param {string} memberId
 * @returns {object}
 */
function ensureMemberEntry(summaryMap, memberId) {
  if (typeof memberId !== 'string' || memberId.trim().length === 0) {
    throw new Error('Referenced memberId must be a non-empty string');
  }
  let entry = summaryMap.get(memberId);
  if (!entry) {
    entry = {
      memberId,
      displayName: 'Unknown Member',
      type: 'UNKNOWN',
      status: 'UNKNOWN',
      paidPaise: 0,
      sharePaise: 0,
      sentPaise: 0,
      receivedPaise: 0,
      netBalancePaise: 0,
    };
    summaryMap.set(memberId, entry);
  }
  return entry;
}

/**
 * Calculate per-member net balances and group expense totals in integer paise.
 * Soft-deleted expenses and settlements (deletedAt != null) are ignored.
 * @param {{ members?: Array<object>, expenses?: Array<object>, settlements?: Array<object> }} input
 * @returns {{
 *   memberBalances: Record<string, number>,
 *   totalExpensesPaise: number,
 *   summaryByMember: Array<{
 *     memberId: string,
 *     displayName: string,
 *     type: string,
 *     status: string,
 *     paidPaise: number,
 *     sharePaise: number,
 *     sentPaise: number,
 *     receivedPaise: number,
 *     netBalancePaise: number
 *   }>
 * }}
 */
function calculateGroupBalances({ members = [], expenses = [], settlements = [] } = {}) {
  const summaryMap = new Map();

  for (const member of members) {
    if (!member || typeof member !== 'object') {
      continue;
    }
    const memberId = member.memberId ?? member.id;
    if (typeof memberId !== 'string' || memberId.trim().length === 0) {
      continue;
    }
    summaryMap.set(memberId, {
      memberId,
      displayName: member.displayName || memberId,
      type: member.type || 'REGISTERED',
      status: member.status || 'ACTIVE',
      paidPaise: 0,
      sharePaise: 0,
      sentPaise: 0,
      receivedPaise: 0,
      netBalancePaise: 0,
    });
  }

  let totalExpensesPaise = 0;

  for (const expense of expenses) {
    if (!expense || expense.deletedAt != null) {
      continue;
    }

    const { amountPaise, paidByMemberId, splits } = expense;
    if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0) {
      throw new Error(`Invalid expense amountPaise: ${String(amountPaise)}`);
    }

    const payerEntry = ensureMemberEntry(summaryMap, paidByMemberId);
    payerEntry.paidPaise += amountPaise;
    totalExpensesPaise += amountPaise;

    if (!splits || typeof splits !== 'object' || Array.isArray(splits)) {
      throw new Error('Expense splits must be a plain object');
    }

    let splitsSum = 0;
    for (const [memberId, sharePaise] of Object.entries(splits)) {
      if (!Number.isSafeInteger(sharePaise) || sharePaise < 0) {
        throw new Error(`Invalid expense share for ${memberId}: ${String(sharePaise)}`);
      }
      const participantEntry = ensureMemberEntry(summaryMap, memberId);
      participantEntry.sharePaise += sharePaise;
      splitsSum += sharePaise;
    }

    if (splitsSum !== amountPaise) {
      throw new Error(
        `Expense splits sum (${splitsSum}) does not match amountPaise (${amountPaise})`
      );
    }
  }

  for (const settlement of settlements) {
    if (!settlement || settlement.deletedAt != null) {
      continue;
    }

    const { fromMemberId, toMemberId, amountPaise } = settlement;
    if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0) {
      throw new Error(`Invalid settlement amountPaise: ${String(amountPaise)}`);
    }
    if (fromMemberId === toMemberId) {
      throw new Error(`Settlement fromMemberId and toMemberId cannot match: ${fromMemberId}`);
    }

    const fromEntry = ensureMemberEntry(summaryMap, fromMemberId);
    const toEntry = ensureMemberEntry(summaryMap, toMemberId);
    fromEntry.sentPaise += amountPaise;
    toEntry.receivedPaise += amountPaise;
  }

  const memberBalances = {};
  const summaryByMember = [];

  for (const entry of summaryMap.values()) {
    entry.netBalancePaise =
      entry.paidPaise - entry.sharePaise + entry.sentPaise - entry.receivedPaise;
    memberBalances[entry.memberId] = entry.netBalancePaise;
    summaryByMember.push(entry);
  }

  return {
    memberBalances,
    totalExpensesPaise,
    summaryByMember,
  };
}

module.exports = {
  calculateGroupBalances,
};
