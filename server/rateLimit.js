'use strict';

function getClientIp(reqOrSocket) {
  if (!reqOrSocket) return 'unknown';
  const headers =
    reqOrSocket.headers ||
    (reqOrSocket.handshake && reqOrSocket.handshake.headers) ||
    {};
  const xff = headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) {
    return xff.split(',')[0].trim();
  }
  return (
    reqOrSocket.ip ||
    (reqOrSocket.handshake && reqOrSocket.handshake.address) ||
    (reqOrSocket.socket && reqOrSocket.socket.remoteAddress) ||
    'unknown'
  );
}

class RateLimiter {
  constructor() {
    this.buckets = new Map();
    this.pruneTimer = setInterval(() => this._prune(), 60 * 1000);
    if (typeof this.pruneTimer.unref === 'function') {
      this.pruneTimer.unref();
    }
  }

  check(key, limit, windowMs) {
    const now = Date.now();
    const cutoff = now - windowMs;
    let list = this.buckets.get(key);
    if (!list) {
      list = [];
      this.buckets.set(key, list);
    }
    while (list.length > 0 && list[0] <= cutoff) {
      list.shift();
    }
    if (list.length >= limit) {
      const retryAfterMs = Math.max(0, list[0] + windowMs - now);
      return { allowed: false, remaining: 0, retryAfterMs };
    }
    list.push(now);
    return { allowed: true, remaining: Math.max(0, limit - list.length), retryAfterMs: 0 };
  }

  _prune() {
    const now = Date.now();
    for (const [key, list] of this.buckets.entries()) {
      if (!list.length || now - list[list.length - 1] > 10 * 60 * 1000) {
        this.buckets.delete(key);
      }
    }
  }

  destroy() {
    clearInterval(this.pruneTimer);
    this.buckets.clear();
  }
}

module.exports = {
  RateLimiter,
  getClientIp,
};
