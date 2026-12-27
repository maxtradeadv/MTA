import { trialMarket } from './trial-market.ts';
import { frontendAssets } from './frontend-assets.ts';
import { requireAccess } from './access.ts';
import { createCheckoutHandler } from './checkout.ts';

interface Env {
  ASSETS: { fetch(req: Request): Promise<Response> };
  APP_PRIVATE_ACCESS?: string;
  APP_TRIAL_MODE?: string;
  APP_ACCESS_CODE?: string;
  APP_SESSION_SECRET?: string;
  MIDTRANS_SERVER_KEY_MTA?: string;
  MIDTRANS_SERVER_KEY?: string;
  MIDTRANS_PRODUCTION?: string;
}

const checkout = createCheckoutHandler();
export default {
  async fetch(req: Request, env: Env) {
    const { pathname } = new URL(req.url);
    const key = env.MIDTRANS_SERVER_KEY_MTA || env.MIDTRANS_SERVER_KEY;
    const trial = env.APP_TRIAL_MODE === 'true';
    const production = env.MIDTRANS_PRODUCTION === 'true';
    const privateAccess = env.APP_PRIVATE_ACCESS === 'true';
    if (pathname === '/health') return Response.json({
      ok: true, privateAccess, accessConfigured: !!env.APP_ACCESS_CODE,
      checkoutConfigured: !trial && !!key, trialMode: trial,
      midtransMode: production ? 'production' : 'sandbox',
    }, { headers: { 'Cache-Control': 'no-store' } });
    if (privateAccess) {
      const guard = await requireAccess(req, {
        access: env.APP_ACCESS_CODE, sessionSecret: env.APP_SESSION_SECRET,
      });
      if (guard) return guard;
    }
    if (trial && (pathname === '/api/trial-market' || pathname === '/api/trial-market/batch')) {
      return trialMarket(req);
    }
    if (pathname.startsWith('/api/scans/')) return checkout(
      req, key, production, trial,
    );
    if (!frontendAssets.has(pathname)) return new Response('Not found', { status: 404 });
    return env.ASSETS.fetch(req);
  },
};
