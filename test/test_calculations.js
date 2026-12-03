const assert = require('assert');

const {
  parseRupeesToPaise,
  formatPaiseToInr,
  formatPaiseToDecimal,
} = require('../src/calculations/money');
const {
  calculateEqualSplits,
  validateCustomSplits,
} = require('../src/calculations/splitCalculator');
const {
  calculateGroupBalances,
} = require('../src/calculations/balanceEngine');
const {
  simplifyDebts,
} = require('../src/calculations/debtSimplifier');

function runTest(name, fn) {
  try {
    fn();
    console.log(`PASS: ${name}`);
  } catch (err) {
    console.error(`FAIL: ${name}`);
    throw err;
  }
}

// --- money.js tests ---

runTest('parseRupeesToPaise parses valid string and number inputs without float drift', () => {
  assert.strictEqual(parseRupeesToPaise('19.99'), 1999);
  assert.strictEqual(parseRupeesToPaise('1,250.5'), 125050);
  assert.strictEqual(parseRupeesToPaise('1,00,000.00'), 10000000);
  assert.strictEqual(parseRupeesToPaise('100'), 10000);
  assert.strictEqual(parseRupeesToPaise(' 42.50 '), 4250);
  assert.strictEqual(parseRupeesToPaise('0.01'), 1);
  assert.strictEqual(parseRupeesToPaise(19.99), 1999);
  assert.strictEqual(parseRupeesToPaise(100), 10000);
  assert.strictEqual(parseRupeesToPaise(1250.5), 125050);
});

runTest('parseRupeesToPaise throws on invalid, zero, negative, or >2 decimal inputs', () => {
  const badInputs = [
    '0',
    '0.00',
    '-5',
    '-19.99',
    '12.345',
    'abc',
    '',
    '   ',
    '100.',
    '.5',
    '1,2,3',
    '1,23',
    '12,,345',
    ',100',
    '100,',
    '100,000',
    '12.3,4',
    0,
    -5,
    12.345,
    NaN,
    Infinity,
    -Infinity,
    null,
    undefined,
  ];

  for (const bad of badInputs) {
    assert.throws(() => parseRupeesToPaise(bad), Error, `Expected throw for input: ${String(bad)}`);
  }
});

runTest('formatPaiseToDecimal formats integer paise and rejects non-integers', () => {
  assert.strictEqual(formatPaiseToDecimal(125050), '1250.50');
  assert.strictEqual(formatPaiseToDecimal(-5000), '-50.00');
  assert.strictEqual(formatPaiseToDecimal(0), '0.00');
  assert.strictEqual(formatPaiseToDecimal(-0), '0.00');
  assert.strictEqual(formatPaiseToDecimal(5), '0.05');
  assert.strictEqual(formatPaiseToDecimal(-5), '-0.05');

  assert.throws(() => formatPaiseToDecimal(12.5), Error);
  assert.throws(() => formatPaiseToDecimal(NaN), Error);
  assert.throws(() => formatPaiseToDecimal('100'), Error);
});

runTest('formatPaiseToInr formats Indian numbering with symbol and sign options', () => {
  assert.strictEqual(formatPaiseToInr(125050), '₹1,250.50');
  assert.strictEqual(formatPaiseToInr(10000000), '₹1,00,000.00');
  assert.strictEqual(formatPaiseToInr(0), '₹0.00');
  assert.strictEqual(formatPaiseToInr(-5000), '-₹50.00');
  assert.strictEqual(formatPaiseToInr(5000, { showSign: true }), '+₹50.00');
  assert.strictEqual(formatPaiseToInr(0, { showSign: true }), '₹0.00');
  assert.strictEqual(formatPaiseToInr(125050, { showSymbol: false }), '1,250.50');
  assert.strictEqual(formatPaiseToInr(-10000000, { showSymbol: false }), '-1,00,000.00');

  assert.throws(() => formatPaiseToInr(10.5), Error);
});

// --- splitCalculator.js tests ---

runTest('calculateEqualSplits divides evenly and assigns remainder deterministically by sorted memberId', () => {
  assert.deepStrictEqual(
    calculateEqualSplits(120000, ['m1', 'm2', 'm3']),
    { m1: 40000, m2: 40000, m3: 40000 }
  );

  const callerIds = ['m3', 'm1', 'm2'];
  const splits = calculateEqualSplits(10000, callerIds);
  assert.deepStrictEqual(splits, { m1: 3334, m2: 3333, m3: 3333 });
  assert.deepStrictEqual(callerIds, ['m3', 'm1', 'm2'], 'Must not mutate caller array');

  const total = Object.values(splits).reduce((acc, v) => acc + v, 0);
  assert.strictEqual(total, 10000);
});

runTest('calculateEqualSplits rejects invalid totals, empty list, and duplicate memberIds', () => {
  assert.throws(() => calculateEqualSplits(0, ['m1']), Error);
  assert.throws(() => calculateEqualSplits(-100, ['m1']), Error);
  assert.throws(() => calculateEqualSplits(10.5, ['m1']), Error);
  assert.throws(() => calculateEqualSplits(1000, []), Error);
  assert.throws(() => calculateEqualSplits(1000, ['m1', 'm1']), Error);
  assert.throws(() => calculateEqualSplits(1000, ['m1', '']), Error);
});

runTest('validateCustomSplits validates exact sum and non-negative integer shares', () => {
  const valid = validateCustomSplits(120000, { m1: 50000, m2: 40000, m3: 30000 });
  assert.deepStrictEqual(valid, { m1: 50000, m2: 40000, m3: 30000 });

  assert.deepStrictEqual(
    validateCustomSplits(10000, { m1: 10000, m2: 0 }),
    { m1: 10000, m2: 0 }
  );

  assert.throws(() => validateCustomSplits(120000, { m1: 50000, m2: 40000, m3: 29999 }), Error);
  assert.throws(() => validateCustomSplits(120000, { m1: 120000, m2: -1, m3: 1 }), Error);
  assert.throws(() => validateCustomSplits(120000, { m1: 60000.5, m2: 59999.5 }), Error);
  assert.throws(() => validateCustomSplits(120000, {}), Error);
  assert.throws(() => validateCustomSplits(0, { m1: 0 }), Error);
});

// --- balanceEngine.js tests ---

runTest('calculateGroupBalances computes multi-payer, settlement, soft-delete, guest, and zero-sum balances', () => {
  const members = [
    { id: 'A', displayName: 'Alice', type: 'REGISTERED', status: 'ACTIVE' },
    { id: 'B', displayName: 'Bob', type: 'REGISTERED', status: 'ACTIVE' },
    { memberId: 'C', displayName: 'Charlie (Guest)', type: 'GUEST', status: 'ACTIVE' },
  ];

  const expenses = [
    {
      id: 'e1',
      amountPaise: 200000,
      paidByMemberId: 'A',
      splits: { A: 66667, B: 66667, C: 66666 },
      deletedAt: null,
    },
    {
      id: 'e2',
      amountPaise: 100000,
      paidByMemberId: 'B',
      splits: { A: 33333, B: 33333, C: 33334 },
      deletedAt: null,
    },
    {
      id: 'e-deleted',
      amountPaise: 99999,
      paidByMemberId: 'C',
      splits: { A: 33333, B: 33333, C: 33333 },
      deletedAt: '2026-12-01T10:00:00Z',
    },
  ];

  const beforeSettlement = calculateGroupBalances({
    members,
    expenses,
    settlements: [
      {
        id: 's-deleted',
        fromMemberId: 'C',
        toMemberId: 'A',
        amountPaise: 10000,
        deletedAt: 1700000000000,
      },
    ],
  });

  assert.strictEqual(beforeSettlement.totalExpensesPaise, 300000);
  assert.deepStrictEqual(beforeSettlement.memberBalances, {
    A: 100000,
    B: 0,
    C: -100000,
  });

  const afterSettlement = calculateGroupBalances({
    members,
    expenses,
    settlements: [
      {
        id: 's1',
        fromMemberId: 'C',
        toMemberId: 'A',
        amountPaise: 50000,
        deletedAt: null,
      },
    ],
  });

  assert.strictEqual(afterSettlement.totalExpensesPaise, 300000);
  assert.deepStrictEqual(afterSettlement.memberBalances, {
    A: 50000,
    B: 0,
    C: -50000,
  });

  const netSum = Object.values(afterSettlement.memberBalances).reduce((acc, v) => acc + v, 0);
  assert.strictEqual(netSum, 0);

  const charlieSummary = afterSettlement.summaryByMember.find((m) => m.memberId === 'C');
  assert.deepStrictEqual(charlieSummary, {
    memberId: 'C',
    displayName: 'Charlie (Guest)',
    type: 'GUEST',
    status: 'ACTIVE',
    paidPaise: 0,
    sharePaise: 100000,
    sentPaise: 50000,
    receivedPaise: 0,
    netBalancePaise: -50000,
  });
});

runTest('calculateGroupBalances handles missing/placeholder members defensively', () => {
  const result = calculateGroupBalances({
    members: [{ id: 'A', displayName: 'Alice', type: 'REGISTERED', status: 'ACTIVE' }],
    expenses: [
      {
        id: 'e1',
        amountPaise: 10000,
        paidByMemberId: 'A',
        splits: { A: 5000, G1: 5000 },
        deletedAt: null,
      },
    ],
    settlements: [],
  });

  assert.deepStrictEqual(result.memberBalances, { A: 5000, G1: -5000 });
  const placeholder = result.summaryByMember.find((m) => m.memberId === 'G1');
  assert.ok(placeholder, 'Expected placeholder summary for missing member');
  assert.strictEqual(placeholder.netBalancePaise, -5000);
});

// --- debtSimplifier.js tests ---

runTest('simplifyDebts produces minimal deterministic repayments matching positive balance sum', () => {
  const balances = { A: 100000, B: -60000, C: -40000 };
  const suggestions = simplifyDebts(balances);

  assert.deepStrictEqual(suggestions, [
    { fromMemberId: 'B', toMemberId: 'A', amountPaise: 60000 },
    { fromMemberId: 'C', toMemberId: 'A', amountPaise: 40000 },
  ]);

  const totalSuggested = suggestions.reduce((acc, s) => acc + s.amountPaise, 0);
  const totalPositive = Object.values(balances)
    .filter((v) => v > 0)
    .reduce((acc, v) => acc + v, 0);
  assert.strictEqual(totalSuggested, totalPositive);

  assert.deepStrictEqual(simplifyDebts({ A: 0, B: 0 }), []);
  assert.deepStrictEqual(simplifyDebts({}), []);
  assert.throws(() => simplifyDebts({ A: 100, B: -50 }), Error);
  assert.throws(() => simplifyDebts({ A: 10.5, B: -10.5 }), Error);
});

console.log('\nAll calculation tests passed!');
