import { frontendAssets } from './frontend-assets.ts';
import { requireAccess } from './access.ts';
import { createCheckoutHandler, type OrderStore, type ScanOrder } from './checkout.ts';

interface Env {
  ASSETS: { fetch(req: Request): Promise<Response> };
  SCAN_ORDERS?: {
    get(key: string): Promise<{ json<T>(): Promise<T> } | null>;
    put(key: string, value: string, options?: {
      onlyIf: { etagDoesNotMatch: string };
    }): Promise<unknown>;
  };
  APP_PRIVATE_ACCESS?: string;
  APP_ACCESS_CODE?: string;
  APP_SESSION_SECRET?: string;
  MIDTRANS_SERVER_KEY_MTA?: string;
  MIDTRANS_SERVER_KEY?: string;
  MIDTRANS_PRODUCTION?: string;
}

function orderStore(bucket: Env['SCAN_ORDERS']): OrderStore | undefined {
  if (!bucket) return;
  return {
    async get(id) {
      const record = await bucket.get(id);
      return record ? record.json<ScanOrder>() : null;
    },
    async insert(id, order) {
      return !!await bucket.put(id, JSON.stringify(order), { onlyIf: { etagDoesNotMatch: '*' } });
    },
    async save(id, order) {
      await bucket.put(id, JSON.stringify(order));
    },
  };
}

const checkout = createCheckoutHandler();
export default {
  async fetch(req: Request, env: Env) {
    const { pathname } = new URL(req.url);
    const key = env.MIDTRANS_SERVER_KEY_MTA || env.MIDTRANS_SERVER_KEY;
    const production = env.MIDTRANS_PRODUCTION === 'true';
    const privateAccess = env.APP_PRIVATE_ACCESS === 'true';
    if (pathname === '/health') return Response.json({
      ok: true, privateAccess, accessConfigured: !!env.APP_ACCESS_CODE,
      checkoutConfigured: !!(key && env.SCAN_ORDERS),
      midtransMode: production ? 'production' : 'sandbox',
    }, { headers: { 'Cache-Control': 'no-store' } });
    if (privateAccess) {
      const guard = await requireAccess(req, {
        access: env.APP_ACCESS_CODE, sessionSecret: env.APP_SESSION_SECRET,
      });
      if (guard) return guard;
    }
    if (pathname.startsWith('/api/scans/')) return checkout(
      req, orderStore(env.SCAN_ORDERS), key, production,
    );
    if (!frontendAssets.has(pathname)) return new Response('Not found', { status: 404 });
    return env.ASSETS.fetch(req);
  },
};
