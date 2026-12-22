'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

// Count failed attempts since the last spawn, independently for each profile.
function reconnectDelay(failures = 0) {
  return Math.min(6, 1 + Math.max(0, failures)) * 5000;
}

function protectRetiredClient(client, isRetired) {
  const emit = client.emit;
  if (typeof emit !== 'function') return;
  client.emit = function (event, ...args) {
    if (event === 'error' && isRetired() && this.listenerCount('error') === 0) return false;
    return emit.call(this, event, ...args);
  };
}

function fingerprint(a, t) {
  return crypto.createHash('sha256').update(JSON.stringify([
    a.id, a.edition, a.vpnSlot, a.email, t.host, t.port, t.version
  ])).digest('hex');
}

// Keep Start intent through process exits. Only this worker edits its journal.
// A controller can leave a separate stop marker while the worker is down.
class RecoveryLedger {
  constructor(dir) {
    this.dir = dir;
    this.file = path.join(dir, 'recoverable-sessions.json');
  }
  marker(id) {
    return path.join(this.dir, 'stop-' + crypto.createHash('sha256').update(id).digest('hex'));
  }
  requestStop(id) {
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(this.marker(id), '', { mode: 0o600 });
  }
  stopped(id) { return fs.existsSync(this.marker(id)); }
  allowStart(id) { fs.rmSync(this.marker(id), { force: true }); }
  read() {
    try {
      const obj = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) return obj;
    } catch (e) { if (e.code === 'ENOENT') return {}; }
    throw Error('Cannot read recovery journal. Check storage and restore it before starting.');
  }
  write(obj) {
    const tmp = this.file + '.' + crypto.randomUUID() + '.tmp';
    try {
      fs.writeFileSync(tmp, JSON.stringify(obj) + '\n', { mode: 0o600, flag: 'wx' });
      fs.renameSync(tmp, this.file);
    } finally { try { fs.unlinkSync(tmp); } catch {} }
  }
  set(account, target, attempt, failures = attempt, retryAt = null, progress = {}) {
    const obj = this.read();
    obj[account.id] = {
      fingerprint: fingerprint(account, target), attempt, failures, retryAt,
      onlineMs: progress.onlineMs, runOnlineMs: progress.runOnlineMs,
      firstStartedAt: progress.firstStartedAt, maintenancePending: progress.maintenancePending,
      homeRetries: progress.homeRetries
    };
    this.write(obj);
  }
  clear(id) {
    const obj = this.read();
    if (Object.hasOwn(obj, id)) { delete obj[id]; this.write(obj); }
  }
  pending() { return this.read(); }
  matches(record, account, target) {
    return record?.fingerprint === fingerprint(account, target) &&
      Number.isSafeInteger(record.attempt) && record.attempt >= 0 &&
      (record.failures == null || (Number.isSafeInteger(record.failures) && record.failures >= 0)) &&
      (record.retryAt == null || Number.isSafeInteger(record.retryAt));
  }
}
module.exports = { reconnectDelay, protectRetiredClient, RecoveryLedger };
