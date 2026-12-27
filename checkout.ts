import { demoSnapshot } from './trial-snapshot.ts';
import { calculateSnapshot } from './market-snapshot.ts';

const PRICE = 1900;
const ORDER_ID = /^mta-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
type Snapshot = NonNullable<Awaited<ReturnType<typeof calculateSnapshot>>>;
const encoder = new TextEncoder();
const maxEnvelopeLength = 2_000_000;

async function snapshotKey(secret: string) {
  const material = await crypto.subtle.importKey('raw', encoder.encode(secret), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({
    name: 'HKDF', hash: 'SHA-256', salt: encoder.encode('mta-snapshot-v1'),
    info: encoder.encode('browser-storage'),
  }, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

async function seal(snapshot: Snapshot, secret: string, context: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt({
    name: 'AES-GCM', iv, additionalData: encoder.encode(context),
  }, await snapshotKey(secret), encoder.encode(JSON.stringify(snapshot)));
  const envelope = iv.toBase64() + '.' + new Uint8Array(encrypted).toBase64();
  if (envelope.length > maxEnvelopeLength) throw Error('Scan snapshot exceeds browser storage limit');
  return envelope;
}

async function unseal(envelope: string, secret: string, context: string): Promise<string> {
  const [nonce, data] = envelope.split('.');
  const iv = Uint8Array.fromBase64(nonce);
  if (iv.length !== 12) throw Error('Invalid nonce');
  const plain = await crypto.subtle.decrypt({
    name: 'AES-GCM', iv, additionalData: encoder.encode(context),
  }, await snapshotKey(secret), Uint8Array.fromBase64(data));
  return new TextDecoder().decode(plain);
}

const reply = (body: object, status = 200) => Response.json(body, {
  status, headers: { 'Cache-Control': 'no-store' },
});

export function createCheckoutHandler(
  calculate = calculateSnapshot,
  midtransFetch = fetch,
) {
  const preparing = new Map<string, Promise<Response>>();

  return async function checkout(
    req: Request,
    serverKey: string | undefined,
    production: boolean,
    trial = false,
  ): Promise<Response> {
    const url = new URL(req.url);
    const requestId = url.pathname.split('/').at(-1) ?? '';
    if (!ORDER_ID.test(requestId)) return reply({ error: 'ID scan tidak valid.' }, 400);
    if (!trial && !serverKey?.trim()) return reply({ error: 'Pembayaran Midtrans belum dikonfigurasi.' }, 503);
    const checkoutHost = production ? 'app.midtrans.com' : 'app.sandbox.midtrans.com';
    const statusHost = production ? 'api.midtrans.com' : 'api.sandbox.midtrans.com';
    const secret = serverKey?.trim() ?? '';
    const authorization = 'Basic ' + btoa(secret + ':');

    try {
      if (req.method !== 'POST') return reply({ error: 'Metode tidak didukung.' }, 405);
      if (req.headers.get('origin') !== url.origin) return reply({ error: 'Origin tidak valid.' }, 403);
      const input = await req.json().catch(() => null);
      const context = (id: string) => statusHost + '/' + id;

      if (input?.action === 'verify') {
        if (!secret) return reply({ error: 'Pembayaran Midtrans belum dikonfigurasi.' }, 503);
        const id = requestId;
        const envelope = input.envelope;
        if (typeof envelope !== 'string' || envelope.length > maxEnvelopeLength ||
            !/^[A-Za-z0-9+/]{16}\.[A-Za-z0-9+/=]+$/.test(envelope)) {
          return reply({ error: 'Hasil scan lokal tidak valid.' }, 400);
        }
        const response = await midtransFetch(`https://${statusHost}/v2/${id}/status`, {
          headers: { Authorization: authorization, Accept: 'application/json' },
          cache: 'no-store',
          signal: AbortSignal.timeout(15000),
        });
        const payment = await response.json();
        if ([response.status, Number(payment.status_code)].includes(404) && response.status < 500) {
          return reply({ state: 'pending' });
        }
        if (!response.ok) throw Error('Midtrans status request failed');
        if (payment.order_id !== id || Number(payment.gross_amount) !== PRICE ||
            (payment.currency && payment.currency !== 'IDR')) {
          throw Error('Midtrans transaction does not match scan');
        }
        const settled = payment.transaction_status === 'settlement' &&
          (!payment.fraud_status || payment.fraud_status === 'accept');
        const captured = payment.transaction_status === 'capture' && payment.fraud_status === 'accept';
        if (settled || captured) {
          const snapshot = await unseal(envelope, secret, context(id)).catch(() => null);
          if (!snapshot) return reply({ error: 'Hasil scan lokal tidak dapat dibuka.' }, 400);
          return reply({ state: 'paid', snapshot: JSON.parse(snapshot) });
        }
        if (['deny', 'cancel', 'expire', 'failure', 'refund', 'partial_refund'].includes(payment.transaction_status) ||
            payment.fraud_status === 'deny') return reply({ state: 'closed' });
        return reply({ state: 'pending' });
      }

      const lookback = input?.lookback;
      if (lookback !== 5 && lookback !== 30) return reply({ error: 'Pilih lookback 5 atau 30 hari.' }, 400);

      const running = preparing.get(requestId);
      if (running) return (await running).clone();
      const task = (async () => {
        if (trial) {
          const live = await calculate(lookback).catch(() => null);
          const snapshot = live ?? demoSnapshot(lookback);
          if (!snapshot) return reply({ error: 'Data trial belum tersedia.' }, 422);
          return reply({ state: 'trial', snapshot: { ...snapshot, trial: true, demo: !live } });
        }
        const snapshot = await calculate(lookback);
        if (!snapshot) return reply({ error: 'Data OHLCV terbaru belum cukup. Pembayaran belum dibuat.' }, 422);
        const id = 'mta-' + crypto.randomUUID();
        const envelope = await seal(snapshot, secret, context(id));

        const response = await midtransFetch(`https://${checkoutHost}/snap/v1/transactions`, {
          method: 'POST',
          headers: { Authorization: authorization, 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({
            transaction_details: { order_id: id, gross_amount: PRICE },
            item_details: [{ id: 'mta-scan', price: PRICE, quantity: 1, name: 'MTA Stock Flow Scan' }],
            callbacks: { finish: new URL('/', url).href },
          }),
          signal: AbortSignal.timeout(15000),
        });
        if (!response.ok) throw Error(`Midtrans checkout HTTP ${response.status}`);
        const result = await response.json();
        const redirect = new URL(result.redirect_url);
        if (redirect.origin !== `https://${checkoutHost}`) throw Error('Unexpected Midtrans checkout URL');
        return reply({ state: 'pending', id, envelope, checkout: redirect.href });
      })();
      preparing.set(requestId, task);
      try {
        return (await task).clone();
      } finally {
        preparing.delete(requestId);
      }
    } catch (error) {
      console.error('[MTA checkout]', error instanceof Error ? error.name : 'error');
      return reply({ error: 'Scan atau pembayaran belum dapat diverifikasi. Coba lagi.' }, 502);
    }
  };
}
