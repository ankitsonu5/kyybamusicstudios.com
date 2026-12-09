export function readConfig(env = process.env) {
  const origin = new URL(env.APP_ORIGIN || 'http://localhost:3000');
  if (origin.pathname !== '/' || origin.search || origin.hash || origin.username || origin.password) throw new Error('APP_ORIGIN must be a bare origin.');
  const production = env.NODE_ENV === 'production';
  const local = ['localhost','127.0.0.1','[::1]'].includes(origin.hostname);
  if (origin.protocol !== 'https:' && !(origin.protocol === 'http:' && local && !production)) throw new Error('Use HTTPS except for local development.');
  if (!['true','false'].includes(env.STRIPE_LIVE_MODE || 'false')) throw new Error('STRIPE_LIVE_MODE must be true or false.');
  const liveMode = env.STRIPE_LIVE_MODE === 'true';
  const key = env.STRIPE_SECRET_KEY || '';
  if (!key.startsWith(liveMode ? 'sk_live_' : 'sk_test_') || key.includes('REPLACE_ME')) throw new Error('Set the matching Stripe secret key in the server environment.');
  if (liveMode && origin.protocol !== 'https:') throw new Error('Live Stripe payments require HTTPS.');
  if (!/^whsec_[A-Za-z0-9]+$/.test(env.STRIPE_WEBHOOK_SECRET || '') || env.STRIPE_WEBHOOK_SECRET.includes('REPLACE_ME')) throw new Error('Set the webhook endpoint signing secret.');
  const port = Number(env.PORT || 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PORT.');
  const proxyHops = Number(env.TRUST_PROXY_HOPS || 0);
  if (!Number.isInteger(proxyHops) || proxyHops < 0 || proxyHops > 5) throw new Error('Set an exact trusted proxy hop count from 0 to 5.');
  return { origin: origin.origin, production, liveMode, secretKey: key, webhookSecret: env.STRIPE_WEBHOOK_SECRET, port, proxyHops, databasePath: env.DATABASE_PATH || './data/bookings.sqlite' };
}
