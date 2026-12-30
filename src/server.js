'use strict';

const path = require('node:path');
const { createApp } = require('./app');
const { JsonFileStore } = require('./store');
const { FixedWindowRateLimiter } = require('./rateLimit');

const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || '0.0.0.0';
const dataFile = process.env.DATA_FILE || path.join(__dirname, '..', 'data', 'links.json');

const store = new JsonFileStore(dataFile);
const rateLimiter = new FixedWindowRateLimiter({
  max: Number(process.env.RATE_LIMIT_MAX || 30),
  windowMs: Number(process.env.RATE_LIMIT_WINDOW_MS || 60_000)
});

// Periodically drop expired rate-limit buckets; unref so it never
// keeps the process alive on its own.
setInterval(() => rateLimiter.prune(), 60_000).unref();

const server = createApp({
  store,
  baseUrl: process.env.BASE_URL || '',
  codeLength: Number(process.env.CODE_LENGTH || 7),
  rateLimiter
});

server.listen(port, host, () => {
  console.log(`URL shortener listening on http://${host}:${port}`);
  console.log(`Data file: ${dataFile}`);
});
