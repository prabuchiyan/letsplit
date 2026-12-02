/**
 * Find index of the entry with the highest remaining amount (deterministic memberId tie-break).
 * @param {Array<{ memberId: string, amount: number }>} list
 * @returns {number}
 */
function findMaxEntryIndex(list) {
  let bestIdx = 0;
  for (let i = 1; i < list.length; i += 1) {
    const curr = list[i];
    const best = list[bestIdx];
    if (curr.amount > best.amount || (curr.amount === best.amount && curr.memberId < best.memberId)) {
      bestIdx = i;
    }
  }
  return bestIdx;
}

/**
 * Greedily match maximum creditor against maximum debtor in integer paise
 * to produce minimal read-only repayment suggestions.
 * @param {Record<string, number>} memberBalances
 * @returns {Array<{ fromMemberId: string, toMemberId: string, amountPaise: number }>}
 */
function simplifyDebts(memberBalances) {
  if (!memberBalances || typeof memberBalances !== 'object' || Array.isArray(memberBalances)) {
    throw new Error('memberBalances must be a plain object');
  }

  const creditors = [];
  const debtors = [];
  let sum = 0;

  for (const [memberId, balance] of Object.entries(memberBalances)) {
    if (typeof memberId !== 'string' || memberId.trim().length === 0) {
      throw new Error('memberId must be a non-empty string');
    }
    if (!Number.isSafeInteger(balance)) {
      throw new Error(`Balance for ${memberId} must be a safe integer, received: ${String(balance)}`);
    }
    sum += balance;
    if (balance > 0) {
      creditors.push({ memberId, amount: balance });
    } else if (balance < 0) {
      debtors.push({ memberId, amount: -balance });
    }
  }

  if (sum !== 0) {
    throw new Error(`memberBalances must satisfy zero-sum invariant, got sum=${sum}`);
  }

  const suggestions = [];

  while (creditors.length > 0 && debtors.length > 0) {
    const creditorIdx = findMaxEntryIndex(creditors);
    const debtorIdx = findMaxEntryIndex(debtors);
    const creditor = creditors[creditorIdx];
    const debtor = debtors[debtorIdx];

    const amountPaise = Math.min(creditor.amount, debtor.amount);
    suggestions.push({
      fromMemberId: debtor.memberId,
      toMemberId: creditor.memberId,
      amountPaise,
    });

    creditor.amount -= amountPaise;
    debtor.amount -= amountPaise;

    if (creditor.amount === 0) {
      creditors.splice(creditorIdx, 1);
    }
    if (debtor.amount === 0) {
      debtors.splice(debtorIdx, 1);
    }
  }

  return suggestions;
}

module.exports = {
  simplifyDebts,
};
