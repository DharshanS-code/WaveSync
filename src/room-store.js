// Background room store — keeps host and guest room sessions separate and
// synchronized with the live signaling connection. Persists only public
// room metadata (code, role, name, connection); resume tokens never leave
// the in-memory SignalClient.

export const ROOM_STORE_KEY = 'wavesync.room';

// Recovery windows mirror the signaling server grace periods.
export const ROOM_MAX_AGE = Object.freeze({ host: 30_000, guest: 120_000 });

const ROLES = new Set(['host', 'guest']);
const CONNECTIONS = new Set(['connecting', 'connected', 'reconnecting', 'disconnected']);

function emptySlots() {
  return { host: null, guest: null };
}

function cleanText(value, max = 40) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function cleanCode(value) {
  return typeof value === 'string' ? value.trim().toUpperCase().slice(0, 12) : '';
}

function normalize(record, now) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return null;
  const role = ROLES.has(record.role) ? record.role : null;
  const code = cleanCode(record.code);
  if (!role || !code) return null;
  const updatedAt = Number(record.updatedAt);
  const safeUpdatedAt = Number.isFinite(updatedAt) && updatedAt > 0 ? updatedAt : now;
  return {
    session: Number.isFinite(Number(record.session)) ? Number(record.session) : 0,
    role,
    code,
    name: cleanText(record.name),
    hostName: cleanText(record.hostName),
    hostId: cleanText(record.hostId, 256),
    connection: CONNECTIONS.has(record.connection) ? record.connection : 'disconnected',
    epoch: cleanText(record.epoch, 256),
    createdAt: Number.isFinite(Number(record.createdAt)) ? Number(record.createdAt) : safeUpdatedAt,
    updatedAt: safeUpdatedAt
  };
}

function isFresh(record, now) {
  const limit = ROOM_MAX_AGE[record.role] || ROOM_MAX_AGE.guest;
  return now - record.updatedAt <= limit;
}

/**
 * In-memory room state with safe per-tab persistence. Each role has its own
 * slot so host and guest information never overwrite each other.
 */
export class RoomStore extends EventTarget {
  constructor({ storage = null, now = () => Date.now(), persist = true } = {}) {
    super();
    this.now = typeof now === 'function' ? now : () => Date.now();
    this.persist = persist;
    this.storage = storage;
    this.slots = emptySlots();
    this.sessionCounter = 0;
    this.activeSession = 0;
    this._load();
  }

  _store() {
    if (this.storage) return this.storage;
    try { return globalThis.sessionStorage || null; } catch { return null; }
  }

  _readStorage() {
    if (!this.persist) return emptySlots();
    const storage = this._store();
    if (!storage) return emptySlots();
    try {
      const parsed = JSON.parse(storage.getItem(ROOM_STORE_KEY) || 'null');
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return emptySlots();
      const now = this.now();
      const result = emptySlots();
      for (const role of ROLES) {
        const record = normalize(parsed[role], now);
        // The host cannot resume after a full reload; keep only fresh guest hints.
        if (record && role === 'guest' && isFresh(record, now)) result[role] = record;
      }
      return result;
    } catch {
      return emptySlots();
    }
  }

  _writeStorage() {
    if (!this.persist) return;
    const storage = this._store();
    if (!storage) return;
    try {
      const now = this.now();
      const stored = {};
      for (const role of ROLES) {
        const record = this.slots[role];
        if (record && record.connection !== 'disconnected' && isFresh(record, now)) stored[role] = record;
      }
      if (Object.keys(stored).length) storage.setItem(ROOM_STORE_KEY, JSON.stringify(stored));
      else storage.removeItem(ROOM_STORE_KEY);
    } catch { /* Storage may be blocked; live room state stays in memory. */ }
  }

  _load() {
    const stored = this._readStorage();
    this.slots = stored;
    // Persisted sessions have no resume token in this document, so they are
    // recovery hints only. Clear them once read to avoid stale UI state.
    if (stored.guest || stored.host) {
      try { this._store()?.removeItem(ROOM_STORE_KEY); } catch { /* Ignore blocked storage. */ }
    }
  }

  /** Return a fresh recovery hint from the previous page load, if any. */
  restoreHint() {
    const record = this.slots.guest || this.slots.host;
    return record ? { ...record } : null;
  }

  /** Begin a new live session for the given role. */
  start({ role, code, name = '', hostName = '', signalUrl = '' }) {
    if (!ROLES.has(role)) return null;
    const safeCode = cleanCode(code);
    if (!safeCode) return null;
    const now = this.now();
    const session = ++this.sessionCounter;
    this.activeSession = session;
    const record = {
      session,
      role,
      code: safeCode,
      name: cleanText(name),
      hostName: cleanText(hostName),
      hostId: '',
      connection: 'connecting',
      epoch: '',
      createdAt: now,
      updatedAt: now
    };
    this.slots[role] = record;
    this._notify('start', record);
    return { ...record };
  }

  /** Merge updates for the active session. Stale session ids are ignored. */
  update(session, values = {}) {
    const peer = this._session(session);
    if (!peer) return null;
    const next = { ...peer };
    if (typeof values.connection === 'string' && CONNECTIONS.has(values.connection)) next.connection = values.connection;
    if (typeof values.name === 'string') next.name = cleanText(values.name);
    if (typeof values.hostName === 'string') next.hostName = cleanText(values.hostName);
    if (typeof values.hostId === 'string') next.hostId = cleanText(values.hostId, 256);
    if (typeof values.epoch === 'string') next.epoch = cleanText(values.epoch, 256);
    if (typeof values.code === 'string' && cleanCode(values.code)) next.code = cleanCode(values.code);
    next.updatedAt = this.now();
    if (JSON.stringify(next) === JSON.stringify(peer)) return { ...peer };
    this.slots[peer.role] = next;
    this._notify('update', next);
    return { ...next };
  }

  /** Mark the active session as lost/stale while keeping it for recovery. */
  markInterrupted(session) {
    return this.update(session, { connection: 'reconnecting' });
  }

  /** End the session and clear only its own role slot. */
  end(session, reason = 'left') {
    const peer = this._session(session);
    if (!peer) return false;
    this.slots[peer.role] = null;
    if (this.activeSession === peer.session) this.activeSession = 0;
    this._notify('end', { ...peer, reason });
    return true;
  }

  /** Clear sessions whose recovery window has expired. */
  prune() {
    const now = this.now();
    let removed = false;
    for (const role of ROLES) {
      const record = this.slots[role];
      if (record && !isFresh(record, now)) {
        this.slots[role] = null;
        if (record.session === this.activeSession) this.activeSession = 0;
        removed = true;
        this._notify('stale', { ...record, reason: 'expired' });
      }
    }
    if (removed) this._writeStorage();
    return removed;
  }

  get active() {
    const record = this._session(this.activeSession);
    return record ? { ...record } : null;
  }

  snapshot() {
    const result = emptySlots();
    for (const role of ROLES) if (this.slots[role]) result[role] = { ...this.slots[role] };
    return result;
  }

  destroy() {
    this.slots = emptySlots();
    this.activeSession = 0;
    this._writeStorage();
    this._notify('destroy', null);
  }

  _session(session) {
    const wanted = Number(session);
    if (!Number.isFinite(wanted) || wanted <= 0) return null;
    for (const role of ROLES) {
      const peer = this.slots[role];
      if (peer && peer.session === wanted) return peer;
    }
    return null;
  }

  _notify(type, record) {
    this._writeStorage();
    this.dispatchEvent(new CustomEvent(type, { detail: record }));
    this.dispatchEvent(new CustomEvent('change', { detail: { type, record, snapshot: this.snapshot() } }));
  }
}
