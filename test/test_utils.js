const assert = require('assert');
const nodeCrypto = require('crypto');

const {
  generateUuidV4,
  generateInviteCode,
  sha256Hex,
} = require('../src/utils/cryptoUtils');
const {
  escapeCsvCell,
  buildGroupCsvExports,
} = require('../src/utils/csvExport');
const { formatIsoDate } = require('../src/utils/dateUtils');

function runTest(name, fn) {
  try {
    fn();
    console.log(`PASS: ${name}`);
  } catch (err) {
    console.error(`FAIL: ${name}`);
    throw err;
  }
}

function withPatchedGlobal(prop, value, fn) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, prop);
  Object.defineProperty(globalThis, prop, {
    value,
    configurable: true,
    writable: true,
  });
  try {
    return fn();
  } finally {
    if (descriptor) {
      Object.defineProperty(globalThis, prop, descriptor);
    } else {
      delete globalThis[prop];
    }
  }
}

// --- cryptoUtils.js tests ---

runTest('generateUuidV4 returns valid unique RFC-4122 v4 UUIDs with and without WebCrypto', () => {
  const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  const seen = new Set();

  for (let i = 0; i < 20; i += 1) {
    const id = generateUuidV4();
    assert.match(id, uuidRegex);
    assert.strictEqual(seen.has(id), false, `Duplicate UUID generated: ${id}`);
    seen.add(id);
  }

  withPatchedGlobal('crypto', undefined, () => {
    for (let i = 0; i < 10; i += 1) {
      const id = generateUuidV4();
      assert.match(id, uuidRegex);
      assert.strictEqual(seen.has(id), false, `Duplicate fallback UUID generated: ${id}`);
      seen.add(id);
    }
  });
});

runTest('generateInviteCode generates unambiguous uppercase codes and validates length', () => {
  const allowed = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]+$/;

  for (let i = 0; i < 25; i += 1) {
    const code = generateInviteCode();
    assert.strictEqual(code.length, 8);
    assert.match(code, allowed);
  }

  const custom = generateInviteCode(12);
  assert.strictEqual(custom.length, 12);
  assert.match(custom, allowed);

  withPatchedGlobal('crypto', undefined, () => {
    const fallbackCode = generateInviteCode(10);
    assert.strictEqual(fallbackCode.length, 10);
    assert.match(fallbackCode, allowed);
  });

  assert.throws(() => generateInviteCode(0), Error);
  assert.throws(() => generateInviteCode(-4), Error);
  assert.throws(() => generateInviteCode(4.5), Error);
  assert.throws(() => generateInviteCode('8'), Error);
});

runTest('sha256Hex matches FIPS-180-4 vectors for ASCII, multi-block, and Unicode UTF-8', () => {
  assert.strictEqual(
    sha256Hex('abc'),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
  );
  assert.strictEqual(
    sha256Hex(''),
    'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
  );

  const samples = [
    'a'.repeat(55),
    'a'.repeat(56),
    'a'.repeat(64),
    'a'.repeat(130),
    '₹1,250.50',
    'Dinner 🍕🎉 café ₹500 — Goa Trip',
    'ABCD2345',
  ];

  for (const sample of samples) {
    const expected = nodeCrypto.createHash('sha256').update(sample, 'utf8').digest('hex');
    assert.strictEqual(sha256Hex(sample), expected, `Mismatch with TextEncoder for: ${sample}`);
  }

  withPatchedGlobal('TextEncoder', undefined, () => {
    for (const sample of samples) {
      const expected = nodeCrypto.createHash('sha256').update(sample, 'utf8').digest('hex');
      assert.strictEqual(sha256Hex(sample), expected, `Mismatch in pure-JS UTF-8 fallback for: ${sample}`);
    }
  });

  assert.throws(() => sha256Hex(null), TypeError);
  assert.throws(() => sha256Hex(undefined), TypeError);
  assert.throws(() => sha256Hex(12345), TypeError);
});

// --- dateUtils.js tests ---

runTest('formatIsoDate formats local calendar dates as YYYY-MM-DD and validates input', () => {
  assert.strictEqual(formatIsoDate(new Date(2026, 11, 2)), '2026-12-02');
  assert.strictEqual(formatIsoDate(new Date(2026, 0, 5)), '2026-01-05');
  assert.match(formatIsoDate(), /^\d{4}-\d{2}-\d{2}$/);

  assert.throws(() => formatIsoDate(new Date('invalid-date')), Error);
  assert.throws(() => formatIsoDate(null), Error);
  assert.throws(() => formatIsoDate('2026-12-02'), Error);
});

// --- csvExport.js tests ---

runTest('escapeCsvCell handles nullish, numbers, RFC-4180 quoting, and formula injection', () => {
  assert.strictEqual(escapeCsvCell(null), '');
  assert.strictEqual(escapeCsvCell(undefined), '');
  assert.strictEqual(escapeCsvCell(''), '');
  assert.strictEqual(escapeCsvCell('Dinner'), 'Dinner');

  // Pure numbers remain unprefixed
  assert.strictEqual(escapeCsvCell(1250.5), '1250.5');
  assert.strictEqual(escapeCsvCell(-500), '-500');
  assert.strictEqual(escapeCsvCell(0), '0');

  // Formula injection neutralization (Review Focus #3)
  assert.strictEqual(escapeCsvCell('=SUM(A1)'), "'=SUM(A1)");
  assert.strictEqual(escapeCsvCell('+1+1'), "'+1+1");
  assert.strictEqual(escapeCsvCell('-1+1'), "'-1+1");
  assert.strictEqual(escapeCsvCell('@SUM(A1)'), "'@SUM(A1)");
  assert.strictEqual(escapeCsvCell('\tcmd'), "'\tcmd");
  assert.strictEqual(escapeCsvCell('\rcmd'), '"\'\rcmd"');

  // RFC-4180 quoting for commas, quotes, and newlines
  assert.strictEqual(escapeCsvCell('Goa, India'), '"Goa, India"');
  assert.strictEqual(escapeCsvCell('Say "Hello"'), '"Say ""Hello"""');
  assert.strictEqual(escapeCsvCell('Line 1\nLine 2'), '"Line 1\nLine 2"');
  assert.strictEqual(
    escapeCsvCell('=HYPERLINK("http://bad","Click")'),
    '"\'=HYPERLINK(""http://bad"",""Click"")"'
  );
});

runTest('buildGroupCsvExports formats INR decimals, filters soft-deleted records, and escapes cells', () => {
  const group = { id: 'g1', name: 'Goa, 2026', currency: 'INR' };
  const membersById = {
    m1: { memberId: 'm1', displayName: 'Aarav' },
    m2: { memberId: 'm2', displayName: '=EvilName' },
    m3: { memberId: 'm3', displayName: 'Riya (Guest)' },
  };
  const expenses = [
    {
      id: 'e1',
      expenseDate: '2026-12-01',
      description: '=SUM(A1:A5)',
      category: 'Food',
      amountPaise: 125050,
      paidByMemberId: 'm1',
      splitType: 'CUSTOM',
      splits: { m1: 62525, m2: 62525 },
      notes: 'Lunch, "Beach"',
      deletedAt: null,
    },
    {
      id: 'e-deleted',
      expenseDate: '2026-12-01',
      description: 'Should be excluded',
      category: 'Other',
      amountPaise: 99900,
      paidByMemberId: 'm2',
      splitType: 'EQUAL',
      splits: { m1: 49950, m2: 49950 },
      notes: '',
      deletedAt: '2026-12-01T12:00:00Z',
    },
  ];
  const settlements = [
    {
      id: 's1',
      settlementDate: '2026-12-02',
      fromMemberId: 'm2',
      toMemberId: 'm1',
      amountPaise: 50000,
      notes: '+UPI',
      deletedAt: null,
    },
    {
      id: 's-deleted',
      settlementDate: '2026-12-02',
      fromMemberId: 'm3',
      toMemberId: 'm1',
      amountPaise: 10000,
      notes: 'Deleted settlement',
      deletedAt: '2026-12-02T09:00:00Z',
    },
  ];
  const summaryByMember = [
    {
      memberId: 'm1',
      displayName: 'Aarav',
      type: 'REGISTERED',
      status: 'ACTIVE',
      paidPaise: 125050,
      sharePaise: 62525,
      sentPaise: 0,
      receivedPaise: 50000,
      netBalancePaise: 12525,
    },
    {
      memberId: 'm2',
      displayName: '=EvilName',
      type: 'REGISTERED',
      status: 'ACTIVE',
      paidPaise: 0,
      sharePaise: 62525,
      sentPaise: 50000,
      receivedPaise: 0,
      netBalancePaise: -12525,
    },
    {
      memberId: 'm3',
      displayName: 'Riya (Guest)',
      type: 'GUEST',
      status: 'ACTIVE',
      paidPaise: 0,
      sharePaise: 0,
      sentPaise: 0,
      receivedPaise: 0,
      netBalancePaise: 0,
    },
  ];

  const {
    expensesCsv,
    sharesCsv,
    settlementsCsv,
    balancesCsv,
  } = buildGroupCsvExports({
    group,
    membersById,
    expenses,
    settlements,
    summaryByMember,
  });

  // Soft-deleted records excluded
  assert.strictEqual(expensesCsv.includes('e-deleted'), false);
  assert.strictEqual(expensesCsv.includes('Should be excluded'), false);
  assert.strictEqual(sharesCsv.includes('e-deleted'), false);
  assert.strictEqual(settlementsCsv.includes('s-deleted'), false);

  // INR decimal formatting & escaping in expensesCsv
  const expenseLines = expensesCsv.split('\n');
  assert.strictEqual(expenseLines.length, 2);
  assert.ok(expenseLines[1].includes("'=SUM(A1:A5)"));
  assert.ok(expenseLines[1].includes(',1250.50,'));
  assert.ok(expenseLines[1].includes('"Lunch, ""Beach"""'));

  // Shares CSV
  const shareLines = sharesCsv.split('\n');
  assert.strictEqual(shareLines.length, 3);
  assert.ok(shareLines[1].includes(',625.25,'));
  assert.ok(shareLines[2].includes("'=EvilName"));

  // Settlements CSV
  const settlementLines = settlementsCsv.split('\n');
  assert.strictEqual(settlementLines.length, 2);
  assert.ok(settlementLines[1].includes(',500.00,'));
  assert.ok(settlementLines[1].includes("'+UPI"));

  // Balances CSV: negative net_inr stays numeric (-125.25) while abs_amount_inr + balance_status preserve formatting
  const balanceLines = balancesCsv.split('\n');
  assert.strictEqual(balanceLines.length, 4);
  assert.ok(balanceLines[1].includes('"Goa, 2026"'));
  assert.ok(balanceLines[1].includes(',125.25,125.25,OWED'));
  assert.ok(balanceLines[2].includes("'=EvilName"));
  assert.ok(balanceLines[2].includes(',-125.25,125.25,OWES'));
  assert.ok(balanceLines[3].includes(',0,0.00,SETTLED'));
});

console.log('\nAll utils tests passed!');
