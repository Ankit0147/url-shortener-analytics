'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { createApp } = require('../src/app');
const { InMemoryStore } = require('../src/store');
const { FixedWindowRateLimiter } = require('../src/rateLimit');

async function startServer(t, options = {}) {
  const server = createApp({
    store: new InMemoryStore(),
    rateLimiter: new FixedWindowRateLimiter({ max: 100, windowMs: 60_000 }),
    ...options
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

function postLink(base, body) {
  return fetch(`${base}/api/links`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
}

test('health endpoint reports ok', async (t) => {
  const base = await startServer(t);
  const res = await fetch(`${base}/health`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { status: 'ok' });
});

test('creating a link returns 201 with a 7-character base62 code', async (t) => {
  const base = await startServer(t);
  const res = await postLink(base, { url: 'https://example.com/some/long/path' });
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.match(body.code, /^[0-9a-zA-Z]{7}$/);
  assert.equal(body.shortUrl, `${base}/${body.code}`);
  assert.equal(body.originalUrl, 'https://example.com/some/long/path');
  assert.equal(body.expiresAt, null);
});

test('custom alias works, duplicates get 409, bad aliases get 400', async (t) => {
  const base = await startServer(t);
  const created = await postLink(base, { url: 'https://example.com', customAlias: 'my-link' });
  assert.equal(created.status, 201);
  assert.equal((await created.json()).code, 'my-link');

  const duplicate = await postLink(base, { url: 'https://example.org', customAlias: 'my-link' });
  assert.equal(duplicate.status, 409);

  const invalid = await postLink(base, { url: 'https://example.org', customAlias: 'no spaces!' });
  assert.equal(invalid.status, 400);

  const reserved = await postLink(base, { url: 'https://example.org', customAlias: 'api' });
  assert.equal(reserved.status, 400);
});

test('invalid destination URLs are rejected with 400', async (t) => {
  const base = await startServer(t);
  for (const url of ['javascript:alert(1)', 'ftp://example.com', 'not-a-url', '']) {
    const res = await postLink(base, { url });
    assert.equal(res.status, 400, `expected 400 for ${url}`);
  }
  const malformed = await fetch(`${base}/api/links`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{not json'
  });
  assert.equal(malformed.status, 400);
});

test('redirect is 302 to the destination and records a click', async (t) => {
  const base = await startServer(t);
  await postLink(base, { url: 'https://example.com/landing', customAlias: 'landing' });

  const redirect = await fetch(`${base}/landing`, {
    redirect: 'manual',
    headers: {
      Referer: 'https://news.example.com/story',
      'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Mobile/15E148'
    }
  });
  assert.equal(redirect.status, 302);
  assert.equal(redirect.headers.get('location'), 'https://example.com/landing');

  const analyticsRes = await fetch(`${base}/api/links/landing/analytics`);
  assert.equal(analyticsRes.status, 200);
  const analytics = await analyticsRes.json();
  assert.equal(analytics.totalClicks, 1);
  assert.deepEqual(analytics.byReferrer, { 'news.example.com': 1 });
  assert.deepEqual(analytics.byDevice, { mobile: 1 });
  assert.equal(Object.values(analytics.byDay)[0], 1);
  assert.equal(analytics.expired, false);
});

test('unknown codes get 404 for redirect and analytics', async (t) => {
  const base = await startServer(t);
  assert.equal((await fetch(`${base}/missing1`, { redirect: 'manual' })).status, 404);
  assert.equal((await fetch(`${base}/api/links/missing1/analytics`)).status, 404);
});

test('expired links return 410 and stop counting clicks', async (t) => {
  let clock = new Date('2026-01-01T00:00:00.000Z');
  const base = await startServer(t, { now: () => clock });

  const created = await postLink(base, {
    url: 'https://example.com/promo',
    customAlias: 'promo',
    ttlSeconds: 60
  });
  assert.equal(created.status, 201);
  assert.equal((await created.json()).expiresAt, '2026-01-01T00:01:00.000Z');

  const alive = await fetch(`${base}/promo`, { redirect: 'manual' });
  assert.equal(alive.status, 302);

  clock = new Date('2026-01-01T00:02:00.000Z'); // past expiry
  const gone = await fetch(`${base}/promo`, { redirect: 'manual' });
  assert.equal(gone.status, 410);

  const analytics = await (await fetch(`${base}/api/links/promo/analytics`)).json();
  assert.equal(analytics.expired, true);
  assert.equal(analytics.totalClicks, 1); // the 410 response did not add a click
});

test('link creation is rate limited with 429 and Retry-After', async (t) => {
  const base = await startServer(t, {
    rateLimiter: new FixedWindowRateLimiter({ max: 2, windowMs: 60_000 })
  });
  assert.equal((await postLink(base, { url: 'https://example.com/1' })).status, 201);
  assert.equal((await postLink(base, { url: 'https://example.com/2' })).status, 201);
  const limited = await postLink(base, { url: 'https://example.com/3' });
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get('retry-after')) >= 1);
  assert.equal(limited.headers.get('x-ratelimit-limit'), '2');
  assert.equal(limited.headers.get('x-ratelimit-remaining'), '0');
});
