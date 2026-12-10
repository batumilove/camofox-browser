/**
 * Shared auth middleware for camofox-browser.
 *
 * Extracts the duplicated auth pattern from cookie/storage_state endpoints
 * into a reusable Express middleware factory.
 *
 * Policy (requireAuth / per-route):
 *   - If CAMOFOX_API_KEY is set, require Bearer token match (timing-safe).
 *   - If CAMOFOX_ACCESS_KEY is set, also accept it as an alternative (superkey).
 *   - If neither key set and NODE_ENV !== production, allow loopback (127.0.0.1 / ::1).
 *   - Otherwise, reject.
 *
 */

import crypto from 'crypto';

/**
 * Timing-safe string comparison.
 */
function timingSafeCompare(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) {
    // Compare against self to burn constant time, then return false
    crypto.timingSafeEqual(bufA, bufA);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Check if an address is loopback.
 */
function isLoopbackAddress(address) {
  if (!address) return false;
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

/**
 * Create an Express middleware that enforces API key auth.
 *
 * Accepts CAMOFOX_API_KEY as primary token. When CAMOFOX_ACCESS_KEY is also
 * configured, it is accepted as an alternative ("superkey") so that routes
 * gated by both the global access-key middleware AND this per-route middleware
 * don't require two different tokens in a single Authorization header.
 *
 * @param {object} config - Must have { apiKey, nodeEnv }; optionally { accessKey }
 * @param {object} [options]
 * @param {string} [options.errorMessage] - Custom error message when rejecting unauthenticated requests
 * @returns {function} Express middleware (req, res, next)
 */
export function requireAuth(config, options = {}) {
  const errorMessage = options.errorMessage ||
    'This endpoint requires CAMOFOX_API_KEY except for loopback requests in non-production environments.';

  return function requireAuthCheck(req, res, next) {
    const auth = String(req.headers['authorization'] || '');
    const match = auth.match(/^Bearer\s+(.+)$/i);
    const token = match ? match[1]?.trim() : null;

    // Accept API key
    if (config.apiKey && token && timingSafeCompare(token, config.apiKey)) {
      return next();
    }

    // Accept access key as alternative (superkey)
    if (config.accessKey && token && timingSafeCompare(token, config.accessKey)) {
      return next();
    }

    // If any key is configured, a valid token was required -- reject
    if (config.apiKey || config.accessKey) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    // No keys configured -- allow loopback in non-production
    const remoteAddress = req.socket?.remoteAddress || '';
    const allowUnauthedLocal = config.nodeEnv !== 'production' && isLoopbackAddress(remoteAddress);
    if (!allowUnauthedLocal) {
      return res.status(403).json({ error: errorMessage });
    }

    next();
  };
}

/**
 * Remote listeners serve one configured tenant. Dedicated import and maintenance
 * credentials apply only to their own routes. Local keyless access requires a loopback host.
 */
export function accessKeyMiddleware(config) {
  const scoped = Boolean(config.tenantId);
  const localBind = isLoopbackAddress(config.bindHost) || config.bindHost === 'localhost';
  if (!localBind && config.bindHost && !(config.accessKey && scoped)) {
    throw new Error('Remote binding requires CAMOFOX_ACCESS_KEY and CAMOFOX_TENANT_ID');
  }
  if (scoped && !config.accessKey) throw new Error('Tenant binding requires CAMOFOX_ACCESS_KEY');

  return function accessKeyCheck(req, res, next) {
    // No broad exemptions: dedicated-key routes authenticate here or in their handler.
    const adminRoute = req.method === 'POST' && ['/pressure/cleanup', '/stop'].includes(req.path);
    if (adminRoute) {
      if (config.adminKey && timingSafeCompare(req.headers['x-admin-key'], config.adminKey)) return next();
      return res.status(403).json({ error: 'Forbidden' });
    }
    if (req.method === 'GET' && req.path === '/health') return next();
    if (!config.accessKey) {
      const host = req.headers.host || '';
      const origin = req.headers.origin;
      if (isLoopbackAddress(req.socket?.remoteAddress)
          && /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(host)
          && (!origin || origin === 'http://' + host || origin === 'https://' + host)) return next();
      return res.status(403).json({ error: 'Local clients only' });
    }

    const token = String(req.headers.authorization || '').match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
    const importRoute = req.method === 'POST' && /^\/sessions\/[^/]+\/cookies$/.test(req.path);
    if (!timingSafeCompare(token, config.accessKey) &&
        !(importRoute && config.apiKey && timingSafeCompare(token, config.apiKey))) {
      return res.status(401).set('WWW-Authenticate', 'Bearer realm="camofox"').json({ error: 'Unauthorized' });
    }
    if (scoped) {
      // Expose the browser and session namespaces to the configured tenant. Plugins run as trusted code.
      if (!/^\/(?:tabs(?:\/|$)|sessions\/|(?:navigate|snapshot|act|start|youtube\/transcript|openapi\.json)$|$)/.test(req.path)) {
        return res.status(403).json({ error: 'Forbidden' });
      }
      req.tenantId = config.tenantId;
    }
    next();
  };
}

// Run after JSON parsing. Express 5 exposes query as a getter.
export function bindRequestOwner(req, res, next) {
  if (!req.tenantId) return next();
  const query = req.query || {};
  for (const owner of [query.userId, req.body?.userId]) {
    if (owner !== undefined && owner !== req.tenantId) return res.status(403).json({ error: 'Forbidden' });
  }
  Object.defineProperty(req, 'query', { value: { ...query, userId: req.tenantId } });
  if (req.body && typeof req.body === 'object') req.body.userId = req.tenantId;
  next();
}

export function checkPathOwner(req, res, next, userId) {
  if (req.tenantId && userId !== req.tenantId) return res.status(403).json({ error: 'Forbidden' });
  next();
}

export { timingSafeCompare, isLoopbackAddress };
