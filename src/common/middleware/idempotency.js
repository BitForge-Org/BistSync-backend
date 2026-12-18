/**
 * Lightweight in-memory Idempotency-Key guard (TTL 5 minutes).
 * Prevents flaky Wi-Fi retries from double-charging checkouts or double-crediting wallets.
 */
const DEFAULT_TTL_MS = 5 * 60 * 1000;

const createIdempotencyMiddleware = ({ ttlMs = DEFAULT_TTL_MS } = {}) => {
  const store = new Map();

  const cleanup = setInterval(() => {
    const now = Date.now();
    for (const [k, entry] of store.entries()) {
      if (now - entry.createdAt > ttlMs) {
        store.delete(k);
      }
    }
  }, Math.min(ttlMs, 60 * 1000));
  if (typeof cleanup.unref === 'function') {
    cleanup.unref();
  }

  return (req, res, next) => {
    const rawKey = req.headers['idempotency-key'];
    const key = rawKey ? String(rawKey).trim() : '';
    if (!key) return next();

    const scopeKey = `${req.user?.id || req.ip}:${req.method}:${req.originalUrl}:${key}`;
    const existing = store.get(scopeKey);

    if (existing) {
      if (existing.pending) {
        return res.status(409).json({
          error: 'Duplicate request already in progress for this Idempotency-Key',
          code: 'IDEMPOTENCY_IN_PROGRESS',
        });
      }
      if (Date.now() - existing.createdAt <= ttlMs) {
        res.setHeader('X-Idempotent-Replay', 'true');
        return res.status(existing.statusCode).json(existing.body);
      }
      store.delete(scopeKey);
    }

    store.set(scopeKey, { pending: true, createdAt: Date.now() });

    const origJson = res.json.bind(res);
    res.json = (body) => {
      if (res.statusCode >= 200 && res.statusCode < 300) {
        store.set(scopeKey, {
          pending: false,
          statusCode: res.statusCode,
          body,
          createdAt: Date.now(),
        });
      } else {
        store.delete(scopeKey);
      }
      return origJson(body);
    };

    res.on('close', () => {
      const current = store.get(scopeKey);
      if (current?.pending) {
        store.delete(scopeKey);
      }
    });

    return next();
  };
};

module.exports = createIdempotencyMiddleware;
