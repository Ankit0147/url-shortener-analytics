'use strict';

const crypto = require('node:crypto');

// Base62: digits + lower + upper. URL-safe, no escaping, no ambiguous
// separators. 62^7 ≈ 3.5 trillion codes at the default length of 7.
const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';

const RESERVED_CODES = new Set([
  'api', 'health', 'admin', 'login', 'signup', 'static', 'assets',
  'favicon.ico', 'robots.txt', 'sitemap.xml', 'analytics', 'links'
]);

function randomCode(length = 7, randomInt = crypto.randomInt) {
  let code = '';
  for (let i = 0; i < length; i += 1) {
    code += ALPHABET[randomInt(ALPHABET.length)];
  }
  return code;
}

/**
 * Generate a code that does not collide with an existing one.
 *
 * Random codes (vs. a sequential counter) don't leak how many links
 * exist and aren't enumerable, at the cost of needing collision checks.
 * With 62^7 codes, collisions stay rare until tens of millions of links
 * (birthday bound), and the retry loop absorbs them. If a length keeps
 * colliding, we grow the code by one character instead of failing.
 *
 * `exists(code)` and `generate(length)` are injectable for testing.
 */
function generateUniqueCode({ exists, length = 7, maxAttemptsPerLength = 5, generate = randomCode }) {
  let currentLength = length;
  for (let round = 0; round < 4; round += 1) {
    for (let attempt = 0; attempt < maxAttemptsPerLength; attempt += 1) {
      const code = generate(currentLength);
      if (!RESERVED_CODES.has(code.toLowerCase()) && !exists(code)) {
        return code;
      }
    }
    currentLength += 1; // space is crowded at this length; grow it
  }
  throw new Error('Could not generate a unique short code');
}

function validateCustomAlias(alias) {
  if (typeof alias !== 'string') return 'Custom alias must be a string.';
  if (alias.length < 3 || alias.length > 32) {
    return 'Custom alias must be between 3 and 32 characters.';
  }
  if (!/^[A-Za-z0-9_-]+$/.test(alias)) {
    return 'Custom alias may only contain letters, numbers, hyphens and underscores.';
  }
  if (RESERVED_CODES.has(alias.toLowerCase())) {
    return `Custom alias "${alias}" is reserved.`;
  }
  return null;
}

module.exports = { ALPHABET, RESERVED_CODES, randomCode, generateUniqueCode, validateCustomAlias };
