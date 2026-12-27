import { calculateSnapshot } from './market-snapshot.ts';

const PRICE = 1900;
const ORDER_ID = /^mta-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
type Snapshot = NonNullable<Awaited<ReturnType<typeof calculateSnapshot>>>;
export type ScanOrder = { snapshot: Snapshot; checkout?: string };
export interface OrderStore {
  get(id: string): Promise<ScanOrder | null>;
  insert(id: string, order: ScanOrder): Promise<boolean>;
  save(id: string, order: ScanOrder): Promise<void>;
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
    store: OrderStore | undefined,
    serverKey: string | undefined,
    production: boolean,
  ): Promise<Response> {
    const url = new URL(req.url);
    const id = url.pathname.split('/').at(-1) ?? '';
    if (!ORDER_ID.test(id)) return reply({ error: 'ID scan tidak valid.' }, 400);
    if (!store || !serverKey?.trim()) return reply({ error: 'Pembayaran Midtrans belum dikonfigurasi.' }, 503);
    const checkoutHost = production ? 'app.midtrans.com' : 'app.sandbox.midtrans.com';
    const statusHost = production ? 'api.midtrans.com' : 'api.sandbox.midtrans.com';
    const authorization = 'Basic ' + btoa(serverKey.trim() + ':');

    try {
      if (req.method === 'GET') {
        const order = await store.get(id);
        if (!order) return reply({ state: 'missing' }, 404);
        const response = await midtransFetch(`https://${statusHost}/v2/${id}/status`, {
          headers: { Authorization: authorization, Accept: 'application/json' },
          cache: 'no-store',
          signal: AbortSignal.timeout(15000),
        });
        const payment = await response.json();
        if ([response.status, Number(payment.status_code)].includes(404) && response.status < 500) {
          return reply({ state: 'pending', checkout: order.checkout });
        }
        if (!response.ok) throw Error('Midtrans status request failed');
        if (payment.order_id !== id || Number(payment.gross_amount) !== PRICE ||
            (payment.currency && payment.currency !== 'IDR')) {
          throw Error('Midtrans transaction does not match scan');
        }
        const settled = payment.transaction_status === 'settlement' &&
          (!payment.fraud_status || payment.fraud_status === 'accept');
        const captured = payment.transaction_status === 'capture' && payment.fraud_status === 'accept';
        if (settled || captured) return reply({ state: 'paid', snapshot: order.snapshot });
        if (['deny', 'cancel', 'expire', 'failure', 'refund', 'partial_refund'].includes(payment.transaction_status) ||
            payment.fraud_status === 'deny') return reply({ state: 'closed' });
        return reply({ state: 'pending', checkout: order.checkout });
      }

      if (req.method !== 'POST') return reply({ error: 'Metode tidak didukung.' }, 405);
      if (req.headers.get('origin') !== url.origin) return reply({ error: 'Origin tidak valid.' }, 403);
      const input = await req.json().catch(() => null);
      const lookback = input?.lookback;
      if (lookback !== 5 && lookback !== 30) return reply({ error: 'Pilih lookback 5 atau 30 hari.' }, 400);

      const running = preparing.get(id);
      if (running) return (await running).clone();
      const task = (async () => {
        let order = await store.get(id);
        if (!order) {
          const snapshot = await calculate(lookback);
          if (!snapshot) return reply({ error: 'Data OHLCV terbaru belum cukup. Pembayaran belum dibuat.' }, 422);
          order = { snapshot };
          if (!await store.insert(id, order)) order = await store.get(id);
          if (!order) throw Error('Scan order was not persisted');
        }
        if (order.snapshot.lookback !== lookback) return reply({ error: 'Lookback pesanan sudah dikunci.' }, 409);
        if (order.checkout) return reply({ state: 'pending', checkout: order.checkout });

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
        await store.save(id, { ...order, checkout: redirect.href });
        return reply({ state: 'pending', checkout: redirect.href });
      })();
      preparing.set(id, task);
      try {
        return (await task).clone();
      } finally {
        preparing.delete(id);
      }
    } catch (error) {
      console.error('[MTA checkout]', error instanceof Error ? error.name : 'error');
      return reply({ error: 'Scan atau pembayaran belum dapat diverifikasi. Coba lagi.' }, 502);
    }
  };
}
