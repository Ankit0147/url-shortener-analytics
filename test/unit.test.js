'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { randomCode, generateUniqueCode, validateCustomAlias, ALPHABET } = require('../src/shortcode');
const { validateDestinationUrl, resolveExpiry, isExpired } = require('../src/validate');
const { deviceClass, referrerHost, aggregateClicks } = require('../src/analytics');
const { FixedWindowRateLimiter } = require('../src/rateLimit');
const { InMemoryStore, JsonFileStore, DuplicateCodeError } = require('../src/store');

test('randomCode produces base62 codes of the requested length', () => {
  for (let i = 0; i < 200; i += 1) {
    const code = randomCode(7);
    assert.equal(code.length, 7);
    for (const ch of code) assert.ok(ALPHABET.includes(ch), `unexpected char ${ch}`);
  }
});

test('generateUniqueCode retries past collisions', () => {
  const taken = new Set(['taken01', 'taken02']);
  const sequence = ['taken01', 'taken02', 'free001'];
  let index = 0;
  const code = generateUniqueCode({
    exists: (candidate) => taken.has(candidate),
    generate: () => sequence[index++]
  });
  assert.equal(code, 'free001');
});

test('generateUniqueCode grows the code length when a length is crowded', () => {
  const code = generateUniqueCode({
    exists: (candidate) => candidate.length === 7,
    length: 7,
    maxAttemptsPerLength: 3,
    generate: (length) => 'a'.repeat(length)
  });
  assert.equal(code, 'aaaaaaaa'); // 8 chars: escaped the crowded length
});

test('custom alias validation accepts good aliases and rejects bad ones', () => {
  assert.equal(validateCustomAlias('my-link_1'), null);
  assert.match(validateCustomAlias('ab'), /between 3 and 32/);
  assert.match(validateCustomAlias('has space'), /may only contain/);
  assert.match(validateCustomAlias('bad/slash'), /may only contain/);
  assert.match(validateCustomAlias('api'), /reserved/);
  assert.match(validateCustomAlias(42), /must be a string/);
});

test('destination URL validation allows http/https only', () => {
  assert.equal(validateDestinationUrl('https://example.com/page?x=1').valid, true);
  assert.equal(validateDestinationUrl('http://example.com').valid, true);
  assert.equal(validateDestinationUrl('javascript:alert(1)').valid, false);
  assert.equal(validateDestinationUrl('data:text/html;base64,SGVsbG8=').valid, false);
  assert.equal(validateDestinationUrl('file:///etc/passwd').valid, false);
  assert.equal(validateDestinationUrl('not a url').valid, false);
  assert.equal(validateDestinationUrl('').valid, false);
  assert.equal(validateDestinationUrl('https://user:pass@example.com').valid, false);
});

test('expiry resolution and isExpired agree', () => {
  const now = new Date('2026-01-01T00:00:00.000Z');
  assert.deepEqual(resolveExpiry({}, now), { expiresAt: null });
  assert.equal(resolveExpiry({ ttlSeconds: 3600 }, now).expiresAt, '2026-01-01T01:00:00.000Z');
  assert.match(resolveExpiry({ ttlSeconds: -5 }, now).error, /positive/);
  assert.match(resolveExpiry({ expiresAt: '2025-01-01T00:00:00Z' }, now).error, /future/);
  assert.match(resolveExpiry({ expiresAt: 'soon' }, now).error, /ISO 8601/);
  assert.match(
    resolveExpiry({ expiresAt: '2027-01-01T00:00:00Z', ttlSeconds: 60 }, now).error,
    /not both/
  );

  assert.equal(isExpired({ expiresAt: null }, now), false);
  assert.equal(isExpired({ expiresAt: '2026-01-01T01:00:00.000Z' }, now), false);
  assert.equal(isExpired({ expiresAt: '2025-12-31T23:00:00.000Z' }, now), true);
});

test('deviceClass buckets common user agents', () => {
  assert.equal(deviceClass('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Mobile/15E148'), 'mobile');
  assert.equal(deviceClass('Mozilla/5.0 (iPad; CPU OS 17_0) Safari/604.1'), 'tablet');
  assert.equal(deviceClass('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120'), 'desktop');
  assert.equal(deviceClass('Googlebot/2.1 (+http://www.google.com/bot.html)'), 'bot');
  assert.equal(deviceClass(''), 'unknown');
  assert.equal(deviceClass(undefined), 'unknown');
});

test('referrerHost keeps only the hostname', () => {
  assert.equal(referrerHost('https://news.example.com/story?id=secret'), 'news.example.com');
  assert.equal(referrerHost(undefined), 'direct');
  assert.equal(referrerHost('not a url'), 'direct');
});

test('aggregateClicks totals by day, referrer and device', () => {
  const clicks = [
    { timestamp: '2026-01-01T10:00:00.000Z', referrer: 'direct', device: 'mobile' },
    { timestamp: '2026-01-01T12:00:00.000Z', referrer: 'news.example.com', device: 'desktop' },
    { timestamp: '2026-01-02T09:00:00.000Z', referrer: 'news.example.com', device: 'mobile' }
  ];
  const stats = aggregateClicks(clicks);
  assert.equal(stats.totalClicks, 3);
  assert.deepEqual(stats.byDay, { '2026-01-01': 2, '2026-01-02': 1 });
  assert.deepEqual(stats.byReferrer, { direct: 1, 'news.example.com': 2 });
  assert.deepEqual(stats.byDevice, { mobile: 2, desktop: 1 });
  assert.equal(stats.lastClickedAt, '2026-01-02T09:00:00.000Z');
  assert.equal(aggregateClicks([]).totalClicks, 0);
  assert.equal(aggregateClicks([]).lastClickedAt, null);
});

test('fixed-window rate limiter blocks after the limit and resets', () => {
  const limiter = new FixedWindowRateLimiter({ max: 3, windowMs: 60_000 });
  const t0 = 1_000_000;
  assert.equal(limiter.check('1.2.3.4', t0).allowed, true);
  assert.equal(limiter.check('1.2.3.4', t0 + 1).remaining, 1);
  assert.equal(limiter.check('1.2.3.4', t0 + 2).allowed, true);
  const blocked = limiter.check('1.2.3.4', t0 + 3);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.remaining, 0);
  assert.ok(blocked.retryAfterSeconds >= 1);
  // A different client has its own bucket.
  assert.equal(limiter.check('5.6.7.8', t0 + 3).allowed, true);
  // After the window passes, the first client is allowed again.
  assert.equal(limiter.check('1.2.3.4', t0 + 60_000).allowed, true);
});

test('stores reject duplicate codes and record clicks', () => {
  const store = new InMemoryStore();
  const link = { code: 'abc1234', originalUrl: 'https://example.com', clicks: [] };
  store.insert(link);
  assert.throws(() => store.insert({ ...link }), DuplicateCodeError);
  store.recordClick('abc1234', { timestamp: '2026-01-01T00:00:00.000Z', referrer: 'direct', device: 'desktop' });
  assert.equal(store.getByCode('abc1234').clicks.length, 1);
  assert.equal(store.getByCode('missing'), null);
});

test('JsonFileStore persists links and clicks across instances', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shortener-test-'));
  const file = path.join(dir, 'links.json');
  try {
    const first = new JsonFileStore(file);
    first.insert({
      code: 'persist1',
      originalUrl: 'https://example.com',
      createdAt: '2026-01-01T00:00:00.000Z',
      expiresAt: null,
      clicks: []
    });
    first.recordClick('persist1', {
      timestamp: '2026-01-01T01:00:00.000Z', referrer: 'direct', device: 'mobile'
    });

    const second = new JsonFileStore(file);
    const loaded = second.getByCode('persist1');
    assert.equal(loaded.originalUrl, 'https://example.com');
    assert.equal(loaded.clicks.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
