const INDIAN_COMMA_GROUP_RE = /^\d{1,2}(,\d{2})*,\d{3}$/;
const DIGITS_ONLY_RE = /^\d+$/;
const FRAC_DIGITS_RE = /^\d{1,2}$/;

/**
 * Split integer paise into sign, whole rupees, and 2-digit fractional paise.
 * @param {number} paise
 * @returns {{ isNegative: boolean, whole: number, frac: string }}
 */
function splitPaiseParts(paise) {
  if (!Number.isSafeInteger(paise)) {
    throw new Error(`paise must be a safe integer, received: ${String(paise)}`);
  }

  if (paise === 0) {
    return { isNegative: false, whole: 0, frac: '00' };
  }

  const isNegative = paise < 0;
  const absPaise = Math.abs(paise);
  const rem = absPaise % 100;
  const whole = (absPaise - rem) / 100;
  const frac = String(rem).padStart(2, '0');

  return { isNegative, whole, frac };
}

/**
 * Format a non-negative integer using Indian numbering comma grouping (e.g. 100000 -> "1,00,000").
 * @param {number} whole
 * @returns {string}
 */
function formatIndianInteger(whole) {
  const digits = String(whole);
  if (digits.length <= 3) {
    return digits;
  }
  const lastThree = digits.slice(-3);
  const leading = digits.slice(0, -3);
  return `${leading.replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${lastThree}`;
}

/**
 * Parse a positive Rupee amount (string or number) into integer paise without float multiplication.
 * @param {string | number} input
 * @returns {number}
 */
function parseRupeesToPaise(input) {
  let raw;

  if (typeof input === 'number') {
    if (!Number.isFinite(input) || input <= 0) {
      throw new Error('Amount must be a finite number greater than zero');
    }
    raw = String(input);
    if (!/^\d+(\.\d+)?$/.test(raw)) {
      throw new Error(`Unsupported numeric format: ${raw}`);
    }
  } else if (typeof input === 'string') {
    raw = input.trim();
    if (raw.length === 0) {
      throw new Error('Amount cannot be empty');
    }
  } else {
    throw new Error('Amount must be a string or number');
  }

  const parts = raw.split('.');
  if (parts.length > 2) {
    throw new Error(`Invalid decimal format: ${raw}`);
  }

  const [intRaw, fracRaw] = parts;
  if (!intRaw) {
    throw new Error(`Missing integer rupees part: ${raw}`);
  }

  if (intRaw.includes(',')) {
    if (!INDIAN_COMMA_GROUP_RE.test(intRaw)) {
      throw new Error(`Invalid Indian comma grouping: ${raw}`);
    }
  } else if (!DIGITS_ONLY_RE.test(intRaw)) {
    throw new Error(`Invalid integer rupees part: ${raw}`);
  }

  let fracDigits = '00';
  if (fracRaw !== undefined) {
    if (!FRAC_DIGITS_RE.test(fracRaw)) {
      throw new Error(`Fractional part must have 1 or 2 digits: ${raw}`);
    }
    fracDigits = fracRaw.padEnd(2, '0');
  }

  const intDigits = intRaw.replace(/,/g, '');
  const paise = Number(`${intDigits}${fracDigits}`);

  if (!Number.isSafeInteger(paise)) {
    throw new Error(`Amount exceeds safe integer paise range: ${raw}`);
  }
  if (paise <= 0) {
    throw new Error('Amount must be greater than zero');
  }

  return paise;
}

/**
 * Format integer paise as plain decimal INR string (e.g. 125050 -> "1250.50", -5000 -> "-50.00").
 * @param {number} paise
 * @returns {string}
 */
function formatPaiseToDecimal(paise) {
  const { isNegative, whole, frac } = splitPaiseParts(paise);
  const sign = isNegative ? '-' : '';
  return `${sign}${whole}.${frac}`;
}

/**
 * Format integer paise using Indian numbering (e.g. 125050 -> "₹1,250.50", 10000000 -> "₹1,00,000.00").
 * @param {number} paise
 * @param {{ showSymbol?: boolean, showSign?: boolean }} [options]
 * @returns {string}
 */
function formatPaiseToInr(paise, options = {}) {
  const { showSymbol = true, showSign = false } = options || {};
  const { isNegative, whole, frac } = splitPaiseParts(paise);

  let sign = '';
  if (isNegative) {
    sign = '-';
  } else if (paise > 0 && showSign) {
    sign = '+';
  }

  const symbol = showSymbol ? '₹' : '';
  return `${sign}${symbol}${formatIndianInteger(whole)}.${frac}`;
}

module.exports = {
  parseRupeesToPaise,
  formatPaiseToDecimal,
  formatPaiseToInr,
};
