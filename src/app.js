'use strict';

const http = require('node:http');
const { generateUniqueCode, validateCustomAlias } = require('./shortcode');
const { validateDestinationUrl, resolveExpiry, isExpired } = require('./validate');
const { buildClick, aggregateClicks } = require('./analytics');
const { FixedWindowRateLimiter } = require('./rateLimit');
const { DuplicateCodeError } = require('./store');

const MAX_BODY_BYTES = 16 * 1024;

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    ...extraHeaders
  });
  res.end(body);
}

function sendError(res, status, message, extraHeaders) {
  sendJson(res, status, { error: message }, extraHeaders);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('Request body too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('Request body must be valid JSON'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function clientKey(req) {
  // Behind a trusted proxy you would use X-Forwarded-For instead;
  // trusting it unconditionally would let clients spoof rate-limit keys.
  return req.socket.remoteAddress || 'unknown';
}

/**
 * Build the HTTP server without listening, so tests can bind an
 * ephemeral port and inject an in-memory store / fake clock.
 */
function createApp({
  store,
  baseUrl = '',
  codeLength = 7,
  rateLimiter = new FixedWindowRateLimiter(),
  now = () => new Date()
} = {}) {
  if (!store) throw new Error('createApp requires a store');

  function shortUrlFor(req, code) {
    const base = baseUrl || `http://${req.headers.host || 'localhost'}`;
    return `${base.replace(/\/$/, '')}/${code}`;
  }

  async function handleCreateLink(req, res) {
    const limit = rateLimiter.check(clientKey(req), now().getTime());
    const rateHeaders = {
      'X-RateLimit-Limit': String(limit.limit),
      'X-RateLimit-Remaining': String(limit.remaining),
      'X-RateLimit-Reset': String(Math.ceil(limit.resetAt / 1000))
    };
    if (!limit.allowed) {
      return sendError(res, 429, 'Too many links created. Please retry later.', {
        ...rateHeaders,
        'Retry-After': String(limit.retryAfterSeconds)
      });
    }

    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      return sendError(res, err.status || 400, err.message, rateHeaders);
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return sendError(res, 400, 'Request body must be a JSON object.', rateHeaders);
    }

    const destination = validateDestinationUrl(body.url ?? body.originalUrl);
    if (!destination.valid) return sendError(res, 400, destination.error, rateHeaders);

    const expiry = resolveExpiry(body, now());
    if (expiry.error) return sendError(res, 400, expiry.error, rateHeaders);

    let code;
    if (body.customAlias !== undefined) {
      const aliasError = validateCustomAlias(body.customAlias);
      if (aliasError) return sendError(res, 400, aliasError, rateHeaders);
      code = body.customAlias;
    } else {
      code = generateUniqueCode({ exists: (candidate) => store.has(candidate), length: codeLength });
    }

    const link = {
      code,
      originalUrl: destination.url,
      createdAt: now().toISOString(),
      expiresAt: expiry.expiresAt,
      clicks: []
    };

    try {
      store.insert(link);
    } catch (err) {
      if (err instanceof DuplicateCodeError) {
        return sendError(res, 409, `Short code "${code}" is already taken.`, rateHeaders);
      }
      throw err;
    }

    return sendJson(res, 201, {
      code: link.code,
      shortUrl: shortUrlFor(req, link.code),
      originalUrl: link.originalUrl,
      createdAt: link.createdAt,
      expiresAt: link.expiresAt
    }, rateHeaders);
  }

  function handleAnalytics(req, res, code) {
    const link = store.getByCode(code);
    if (!link) return sendError(res, 404, `No link found for code "${code}".`);
    return sendJson(res, 200, {
      code: link.code,
      shortUrl: shortUrlFor(req, link.code),
      originalUrl: link.originalUrl,
      createdAt: link.createdAt,
      expiresAt: link.expiresAt,
      expired: isExpired(link, now()),
      ...aggregateClicks(link.clicks)
    });
  }

  function handleRedirect(req, res, code) {
    const link = store.getByCode(code);
    if (!link) return sendError(res, 404, `No link found for code "${code}".`);
    if (isExpired(link, now())) {
      // 410 Gone (not 404): the link existed, it has deliberately expired.
      return sendError(res, 410, 'This link has expired.');
    }
    store.recordClick(code, buildClick({
      referer: req.headers.referer || req.headers.referrer,
      userAgent: req.headers['user-agent']
    }, now()));
    // 302 (not 301): browsers must come back every time so clicks keep
    // being counted, and the destination can still be changed/expired.
    res.writeHead(302, { Location: link.originalUrl, 'Cache-Control': 'no-store' });
    return res.end();
  }

  const server = http.createServer(async (req, res) => {
    try {
      const { pathname } = new URL(req.url, 'http://localhost');

      if (req.method === 'GET' && pathname === '/health') {
        return sendJson(res, 200, { status: 'ok' });
      }
      if (req.method === 'GET' && pathname === '/') {
        return sendJson(res, 200, {
          service: 'url-shortener-analytics',
          endpoints: {
            createLink: 'POST /api/links',
            analytics: 'GET /api/links/:code/analytics',
            redirect: 'GET /:code',
            health: 'GET /health'
          }
        });
      }
      if (req.method === 'POST' && pathname === '/api/links') {
        return await handleCreateLink(req, res);
      }

      const analyticsMatch = pathname.match(/^\/api\/links\/([^/]+)\/analytics$/);
      if (req.method === 'GET' && analyticsMatch) {
        return handleAnalytics(req, res, decodeURIComponent(analyticsMatch[1]));
      }

      const codeMatch = pathname.match(/^\/([A-Za-z0-9_-]{3,32})$/);
      if (req.method === 'GET' && codeMatch) {
        return handleRedirect(req, res, codeMatch[1]);
      }

      if (pathname.startsWith('/api/')) {
        return sendError(res, 404, 'Unknown API endpoint.');
      }
      return sendError(res, 404, 'Not found.');
    } catch (err) {
      console.error('Unhandled error:', err);
      if (!res.headersSent) return sendError(res, 500, 'Internal server error.');
      return res.end();
    }
  });

  return server;
}

module.exports = { createApp };
