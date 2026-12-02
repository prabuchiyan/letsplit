const INVITE_CHARSET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const SHA256_INIT = [
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
  0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
];

let fallbackPrngState = ((Date.now() >>> 0) ^ 0x9e3779b9) >>> 0;

/**
 * Pure-JS xorshift32 fallback byte generator for environments lacking WebCrypto.
 * @returns {number}
 */
function nextFallbackByte() {
  const mix = Math.floor(Math.random() * 0x100000000) >>> 0;
  fallbackPrngState = (fallbackPrngState ^ mix) >>> 0;
  fallbackPrngState ^= fallbackPrngState << 13;
  fallbackPrngState ^= fallbackPrngState >>> 17;
  fallbackPrngState ^= fallbackPrngState << 5;
  fallbackPrngState = (fallbackPrngState >>> 0) || 0x6d2b79f5;
  return fallbackPrngState & 0xff;
}

/**
 * Fill a byte buffer using WebCrypto when available, falling back to pure-JS PRNG.
 * @param {number} length
 * @returns {Uint8Array}
 */
function getRandomBytes(length) {
  const bytes = new Uint8Array(length);
  if (
    typeof globalThis !== 'undefined' &&
    globalThis.crypto &&
    typeof globalThis.crypto.getRandomValues === 'function'
  ) {
    globalThis.crypto.getRandomValues(bytes);
    return bytes;
  }

  for (let i = 0; i < length; i += 1) {
    bytes[i] = nextFallbackByte();
  }
  return bytes;
}

/**
 * Generate an RFC-4122 version 4 UUID string without native module dependencies.
 * @returns {string}
 */
function generateUuidV4() {
  const bytes = getRandomBytes(16);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;

  let hex = '';
  for (let i = 0; i < 16; i += 1) {
    hex += bytes[i].toString(16).padStart(2, '0');
    if (i === 3 || i === 5 || i === 7 || i === 9) {
      hex += '-';
    }
  }
  return hex;
}

/**
 * Generate an unambiguous uppercase invite code using a 32-character alphabet (no 0/O/1/I).
 * @param {number} [length=8]
 * @returns {string}
 */
function generateInviteCode(length = 8) {
  if (!Number.isSafeInteger(length) || length <= 0) {
    throw new Error(`Invite code length must be a positive integer, received: ${String(length)}`);
  }

  const bytes = getRandomBytes(length);
  let code = '';
  for (let i = 0; i < length; i += 1) {
    // INVITE_CHARSET has 32 chars (2^5), so masking with 31 has zero modulo bias.
    code += INVITE_CHARSET[bytes[i] & 31];
  }
  return code;
}

/**
 * Encode a JS string into UTF-8 bytes consistently across Node and Hermes.
 * @param {string} str
 * @returns {Uint8Array}
 */
function encodeUtf8(str) {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(str);
  }

  const out = [];
  for (let i = 0; i < str.length; i += 1) {
    let code = str.charCodeAt(i);

    if (code < 0x80) {
      out.push(code);
    } else if (code < 0x800) {
      out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code >= 0xd800 && code <= 0xdbff) {
      if (i + 1 < str.length) {
        const next = str.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          const cp = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
          out.push(
            0xf0 | (cp >> 18),
            0x80 | ((cp >> 12) & 0x3f),
            0x80 | ((cp >> 6) & 0x3f),
            0x80 | (cp & 0x3f)
          );
          i += 1;
          continue;
        }
      }
      // Replace unpaired high surrogate with U+FFFD
      out.push(0xef, 0xbf, 0xbd);
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      // Replace unpaired low surrogate with U+FFFD
      out.push(0xef, 0xbf, 0xbd);
    } else {
      out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    }
  }
  return new Uint8Array(out);
}

function rotr(value, bits) {
  return (value >>> bits) | (value << (32 - bits));
}

/**
 * Compute a synchronous pure-JS SHA-256 digest as a 64-character lowercase hex string.
 * @param {string} input
 * @returns {string}
 */
function sha256Hex(input) {
  if (typeof input !== 'string') {
    throw new TypeError(`sha256Hex input must be a string, received: ${typeof input}`);
  }

  const msgBytes = encodeUtf8(input);
  const msgLen = msgBytes.length;
  const totalLen = Math.ceil((msgLen + 9) / 64) * 64;
  const padded = new Uint8Array(totalLen);
  padded.set(msgBytes);
  padded[msgLen] = 0x80;

  const bitLen = msgLen * 8;
  const highBits = Math.floor(bitLen / 0x100000000);
  const lowBits = bitLen >>> 0;
  const view = new DataView(padded.buffer);
  view.setUint32(totalLen - 8, highBits, false);
  view.setUint32(totalLen - 4, lowBits, false);

  const hash = new Uint32Array(SHA256_INIT);
  const w = new Uint32Array(64);

  for (let offset = 0; offset < totalLen; offset += 64) {
    for (let t = 0; t < 16; t += 1) {
      w[t] = view.getUint32(offset + t * 4, false);
    }
    for (let t = 16; t < 64; t += 1) {
      const s0 = rotr(w[t - 15], 7) ^ rotr(w[t - 15], 18) ^ (w[t - 15] >>> 3);
      const s1 = rotr(w[t - 2], 17) ^ rotr(w[t - 2], 19) ^ (w[t - 2] >>> 10);
      w[t] = (w[t - 16] + s0 + w[t - 7] + s1) >>> 0;
    }

    let [a, b, c, d, e, f, g, h] = hash;

    for (let t = 0; t < 64; t += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[t] + w[t]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    hash[0] = (hash[0] + a) >>> 0;
    hash[1] = (hash[1] + b) >>> 0;
    hash[2] = (hash[2] + c) >>> 0;
    hash[3] = (hash[3] + d) >>> 0;
    hash[4] = (hash[4] + e) >>> 0;
    hash[5] = (hash[5] + f) >>> 0;
    hash[6] = (hash[6] + g) >>> 0;
    hash[7] = (hash[7] + h) >>> 0;
  }

  let hex = '';
  for (let i = 0; i < 8; i += 1) {
    hex += hash[i].toString(16).padStart(8, '0');
  }
  return hex;
}

module.exports = {
  generateUuidV4,
  generateInviteCode,
  sha256Hex,
};
