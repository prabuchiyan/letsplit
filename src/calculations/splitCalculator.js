/**
 * Assert that a total paise value is a positive safe integer.
 * @param {number} totalPaise
 */
function assertPositivePaise(totalPaise) {
  if (!Number.isSafeInteger(totalPaise) || totalPaise <= 0) {
    throw new Error(`totalPaise must be a positive safe integer, received: ${String(totalPaise)}`);
  }
}

/**
 * Deterministically split totalPaise equally across participants.
 * Sorts participantMemberIds lexicographically without mutating the caller's array
 * and assigns remainder paise (+1 each) to the earliest sorted members.
 * @param {number} totalPaise
 * @param {string[]} participantMemberIds
 * @returns {Record<string, number>}
 */
function calculateEqualSplits(totalPaise, participantMemberIds) {
  assertPositivePaise(totalPaise);

  if (!Array.isArray(participantMemberIds) || participantMemberIds.length === 0) {
    throw new Error('participantMemberIds must be a non-empty array');
  }

  const seen = new Set();
  for (const id of participantMemberIds) {
    if (typeof id !== 'string' || id.trim().length === 0) {
      throw new Error('Each participantMemberId must be a non-empty string');
    }
    if (seen.has(id)) {
      throw new Error(`Duplicate participantMemberId: ${id}`);
    }
    seen.add(id);
  }

  const sortedIds = [...participantMemberIds].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const count = sortedIds.length;
  const remainder = totalPaise % count;
  const base = (totalPaise - remainder) / count;

  const splits = {};
  for (let i = 0; i < count; i += 1) {
    splits[sortedIds[i]] = base + (i < remainder ? 1 : 0);
  }

  return splits;
}

/**
 * Validate a custom splits map: each share must be a non-negative safe integer
 * and the sum of shares must strictly equal totalPaise.
 * @param {number} totalPaise
 * @param {Record<string, number>} splitsMap
 * @returns {Record<string, number>}
 */
function validateCustomSplits(totalPaise, splitsMap) {
  assertPositivePaise(totalPaise);

  if (!splitsMap || typeof splitsMap !== 'object' || Array.isArray(splitsMap)) {
    throw new Error('splitsMap must be a plain object');
  }

  const entries = Object.entries(splitsMap);
  if (entries.length === 0) {
    throw new Error('splitsMap must contain at least one participant');
  }

  let sum = 0;
  const validated = {};

  for (const [memberId, sharePaise] of entries) {
    if (typeof memberId !== 'string' || memberId.trim().length === 0) {
      throw new Error('Split memberId key must be a non-empty string');
    }
    if (!Number.isSafeInteger(sharePaise) || sharePaise < 0) {
      throw new Error(`Invalid share for ${memberId}: must be a non-negative safe integer`);
    }
    sum += sharePaise;
    validated[memberId] = sharePaise;
  }

  if (sum !== totalPaise) {
    throw new Error(`Custom splits sum (${sum}) does not equal totalPaise (${totalPaise})`);
  }

  return validated;
}

module.exports = {
  calculateEqualSplits,
  validateCustomSplits,
};
