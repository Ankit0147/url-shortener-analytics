'use strict';

const MAX_URL_LENGTH = 2048;

/**
 * Only http/https destinations are accepted. This blocks javascript:,
 * data:, file: and similar schemes that would turn a short link into
 * an XSS or local-file vector. URLs with embedded credentials are
 * rejected too, so a short link can't disguise its real destination.
 */
function validateDestinationUrl(value) {
  if (typeof value !== 'string' || value.trim() === '') {
    return { valid: false, error: 'A destination URL is required.' };
  }
  const trimmed = value.trim();
  if (trimmed.length > MAX_URL_LENGTH) {
    return { valid: false, error: `URL must be at most ${MAX_URL_LENGTH} characters.` };
  }
  let url;
  try {
    url = new URL(trimmed);
  } catch {
    return { valid: false, error: 'URL is not a valid absolute URL.' };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { valid: false, error: 'Only http:// and https:// URLs are allowed.' };
  }
  if (!url.hostname) {
    return { valid: false, error: 'URL must include a hostname.' };
  }
  if (url.username || url.password) {
    return { valid: false, error: 'URLs with embedded credentials are not allowed.' };
  }
  return { valid: true, url: url.toString() };
}

/**
 * Resolve an optional expiry from either `expiresAt` (ISO timestamp)
 * or `ttlSeconds` (relative). Returns { expiresAt } or { error }.
 */
function resolveExpiry({ expiresAt, ttlSeconds }, now = new Date()) {
  if (expiresAt !== undefined && ttlSeconds !== undefined) {
    return { error: 'Provide either expiresAt or ttlSeconds, not both.' };
  }
  if (ttlSeconds !== undefined) {
    if (!Number.isFinite(ttlSeconds) || ttlSeconds <= 0) {
      return { error: 'ttlSeconds must be a positive number.' };
    }
    return { expiresAt: new Date(now.getTime() + ttlSeconds * 1000).toISOString() };
  }
  if (expiresAt !== undefined) {
    const parsed = new Date(expiresAt);
    if (Number.isNaN(parsed.getTime())) {
      return { error: 'expiresAt must be a valid ISO 8601 timestamp.' };
    }
    if (parsed.getTime() <= now.getTime()) {
      return { error: 'expiresAt must be in the future.' };
    }
    return { expiresAt: parsed.toISOString() };
  }
  return { expiresAt: null };
}

function isExpired(link, now = new Date()) {
  return Boolean(link.expiresAt) && new Date(link.expiresAt).getTime() <= now.getTime();
}

module.exports = { MAX_URL_LENGTH, validateDestinationUrl, resolveExpiry, isExpired };
