import { trialMarket } from './trial-market.ts';
import { requireAccess } from './access.ts';
import { createCheckoutHandler } from './checkout.ts';
import { frontendAssets } from './frontend-assets.ts';

const checkout = createCheckoutHandler();
const root = new URL('.', import.meta.url);
const types: Record<string, string> = {
  html: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8',
  js: 'application/javascript; charset=utf-8', png: 'image/png',
  svg: 'image/svg+xml', webmanifest: 'application/manifest+json',
};

Deno.serve(async req => {
  const { pathname } = new URL(req.url);
  const key = Deno.env.get('MIDTRANS_SERVER_KEY_MTA') || Deno.env.get('MIDTRANS_SERVER_KEY');
  const trial = Deno.env.get('APP_TRIAL_MODE') === 'true';
  const production = Deno.env.get('MIDTRANS_PRODUCTION') === 'true';
  const privateAccess = Deno.env.get('APP_PRIVATE_ACCESS') === 'true';
  if (pathname === '/health') return Response.json({
    ok: true, privateAccess, accessConfigured: !!Deno.env.get('APP_ACCESS_CODE'), checkoutConfigured: !trial && !!key, trialMode: trial,
    midtransMode: production ? 'production' : 'sandbox',
  }, { headers: { 'Cache-Control': 'no-store' } });

  if (privateAccess) {
    const guard = await requireAccess(req, {
      access: Deno.env.get('APP_ACCESS_CODE'), sessionSecret: Deno.env.get('APP_SESSION_SECRET'),
    });
    if (guard) return guard;
  }
  if (trial && (pathname === '/api/trial-market' || pathname === '/api/trial-market/batch')) {
    return trialMarket(req);
  }
  if (pathname.startsWith('/api/scans/')) return checkout(
    req, key, production, trial,
  );

  const file = frontendAssets.get(pathname);
  if (!file) return new Response('Not found', { status: 404 });
  const body = await Deno.readFile(new URL(file, root));
  return new Response(body, { headers: {
    'Content-Type': types[file.split('.').at(-1)!],
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  } });
});
