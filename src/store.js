'use strict';

const fs = require('node:fs');
const path = require('node:path');

class DuplicateCodeError extends Error {
  constructor(code) {
    super(`Short code "${code}" already exists`);
    this.name = 'DuplicateCodeError';
    this.code = code;
  }
}

/**
 * Repository layer. The HTTP app depends only on this small interface:
 *
 *   getByCode(code)        -> link | null
 *   has(code)              -> boolean
 *   insert(link)           -> link (throws DuplicateCodeError)
 *   recordClick(code, click)
 *
 * That seam is what makes the storage swappable: InMemoryStore for
 * tests, JsonFileStore for a single-instance deployment, and a
 * Postgres/Redis implementation later without touching route code.
 */
class InMemoryStore {
  constructor() {
    this.links = new Map();
  }

  getByCode(code) {
    return this.links.get(code) || null;
  }

  has(code) {
    return this.links.has(code);
  }

  insert(link) {
    if (this.links.has(link.code)) throw new DuplicateCodeError(link.code);
    this.links.set(link.code, link);
    return link;
  }

  recordClick(code, click) {
    const link = this.links.get(code);
    if (!link) return null;
    link.clicks.push(click);
    return link;
  }
}

/**
 * JSON-file store: the whole dataset lives in one file, rewritten
 * atomically (temp file + rename) on every mutation so a crash
 * mid-write can't corrupt existing data. Fine for a single instance
 * and modest volume; it is NOT safe for concurrent writers, which is
 * exactly the point where Postgres takes over (see README).
 */
class JsonFileStore extends InMemoryStore {
  constructor(filePath) {
    super();
    this.filePath = filePath;
    this.load();
  }

  load() {
    let raw;
    try {
      raw = fs.readFileSync(this.filePath, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') return; // first run: start empty
      throw err;
    }
    if (!raw.trim()) return;
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error(`Data file ${this.filePath} is not valid JSON; refusing to overwrite it.`);
    }
    const links = Array.isArray(parsed) ? parsed : parsed.links;
    if (!Array.isArray(links)) {
      throw new Error(`Data file ${this.filePath} has an unexpected shape; expected { "links": [...] }.`);
    }
    for (const link of links) {
      if (link && typeof link.code === 'string') {
        link.clicks = Array.isArray(link.clicks) ? link.clicks : [];
        this.links.set(link.code, link);
      }
    }
  }

  persist() {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${this.filePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify({ links: [...this.links.values()] }, null, 2));
    fs.renameSync(tmpPath, this.filePath);
  }

  insert(link) {
    const inserted = super.insert(link);
    this.persist();
    return inserted;
  }

  recordClick(code, click) {
    const link = super.recordClick(code, click);
    if (link) this.persist();
    return link;
  }
}

module.exports = { InMemoryStore, JsonFileStore, DuplicateCodeError };
