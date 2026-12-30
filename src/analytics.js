'use strict';

/**
 * Classify a User-Agent into a coarse device class. Deliberately
 * coarse: enough for product analytics, not fingerprinting.
 */
function deviceClass(userAgent) {
  if (!userAgent || typeof userAgent !== 'string') return 'unknown';
  const ua = userAgent.toLowerCase();
  if (/bot|crawl|spider|slurp|preview|headless/.test(ua)) return 'bot';
  if (/ipad|tablet|kindle|silk/.test(ua)) return 'tablet';
  if (/mobile|iphone|ipod|android.*mobile|windows phone/.test(ua)) return 'mobile';
  if (/android/.test(ua)) return 'tablet'; // Android without "Mobile" is usually a tablet
  return 'desktop';
}

/**
 * Reduce a Referer header to its hostname ("direct" when absent).
 * Storing only the hostname avoids collecting full referring URLs,
 * which can contain private paths or query parameters.
 */
function referrerHost(referer) {
  if (!referer || typeof referer !== 'string') return 'direct';
  try {
    return new URL(referer).hostname || 'direct';
  } catch {
    return 'direct';
  }
}

function buildClick({ referer, userAgent }, now = new Date()) {
  return {
    timestamp: now.toISOString(),
    referrer: referrerHost(referer),
    device: deviceClass(userAgent)
  };
}

function countBy(items, keyFn) {
  const counts = {};
  for (const item of items) {
    const key = keyFn(item);
    counts[key] = (counts[key] || 0) + 1;
  }
  return counts;
}

/**
 * Aggregate a link's click events. Pure function: same input, same
 * output, which keeps it trivially testable. Days are UTC dates.
 */
function aggregateClicks(clicks = []) {
  const byDay = countBy(clicks, (click) => click.timestamp.slice(0, 10));
  return {
    totalClicks: clicks.length,
    byDay: Object.fromEntries(Object.entries(byDay).sort(([a], [b]) => a.localeCompare(b))),
    byReferrer: countBy(clicks, (click) => click.referrer || 'direct'),
    byDevice: countBy(clicks, (click) => click.device || 'unknown'),
    lastClickedAt: clicks.length ? clicks[clicks.length - 1].timestamp : null
  };
}

module.exports = { deviceClass, referrerHost, buildClick, aggregateClicks };
