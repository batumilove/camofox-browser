export function createOriginPolicy(values, required) {
  if (!values.length && !required) return null;
  if (!values.length) throw new Error('Tenant binding requires CAMOFOX_ALLOWED_ORIGINS');
  const origins = new Set(values.map(value => {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.origin !== value || !url.hostname.includes('.') ||
        /(?:^\d+\.\d+\.\d+\.\d+$|[\[\]:]|\.$|\.(?:local|localhost|internal)$)/i.test(url.hostname)) {
      throw new Error('Expected an exact HTTPS origin with a public DNS name');
    }
    return url.origin;
  }));
  return raw => {
    try {
      const url = new URL(raw);
      return url.protocol === 'https:' && !url.username && !url.password && origins.has(url.origin);
    } catch {
      return false;
    }
  };
}

export async function installOriginPolicy(context, allows) {
  if (!allows) return;
  await context.route('**/*', route => allows(route.request().url()) ? route.continue() : route.abort('blockedbyclient'));
  await context.routeWebSocket('**/*', socket => socket.close());
}
