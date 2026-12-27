import { createCheckoutHandler, type OrderStore, type ScanOrder } from '../checkout.ts';
import { buildScan } from '../scan-engine.js';

const base = 'http://127.0.0.1:3000';
const id = 'mta-9244ede0-fce0-4000-9000-f3008d9041e9';
const url = base + '/api/scans/' + id;
const request = () => new Request(url, {
  method: 'POST', headers: { origin: base }, body: JSON.stringify({ lookback: 5 }),
});
function assert(value: unknown, message: string): asserts value {
  if (!value) throw Error(message);
}

function sample() {
  const rows = ['TEST', 'DOWN'].flatMap((ticker, side) =>
    Array.from({ length: 40 }, (_, i) => {
      const close = 500 + i * (side ? -2 : 2);
      return {
        ticker, date: new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10),
        close, open: close + (side ? 5 : -5), high: close + (side ? 5 : 0),
        low: close - (side ? 0 : 5), volume: 10000,
      };
    }));
  return buildScan(rows, 5, {}, 'Fixture', '2025-01-01', '2025-02-09');
}

Deno.test('checkout persists a single computed scan and verifies amount before release', async () => {
  const orders = new Map<string, ScanOrder>();
  const store: OrderStore = {
    get: id => Promise.resolve(orders.get(id) ?? null),
    insert: (id, order) => {
      if (orders.has(id)) return Promise.resolve(false);
      orders.set(id, order);
      return Promise.resolve(true);
    },
    save: (id, order) => {
      orders.set(id, order);
      return Promise.resolve();
    },
  };
  const report = sample();
  assert(report, 'Fixture must produce a report');
  assert(report.buy.length && report.sell.length, 'Fixture must exercise both Pareto sides');
  for (const item of [...report.buy, ...report.sell]) {
    assert(item.backtest.map((row: { h: number }) => row.h).join() === '1,3,5,7', 'Wrong horizons');
    assert(item.backtest.some((row: { return: number | null }) => Number.isFinite(row.return)), 'No historical results');
  }
  let calculations = 0;
  let creations = 0;
  let transaction_status = 'pending';
  let gross_amount = '1900.00';
  let fraud_status = 'accept';
  const handle = createCheckoutHandler(
    () => { calculations++; return Promise.resolve(report); },
    (input, init) => {
      if (String(input).includes('/snap/')) {
        creations++;
        const payload = JSON.parse(String(init?.body));
        assert(payload.transaction_details.gross_amount === 1900, 'Wrong amount');
        assert(orders.has(id), 'Report must exist before checkout');
        return Promise.resolve(Response.json({ redirect_url: 'https://app.sandbox.midtrans.com/snap/v4/redirection/test' }));
      }
      return Promise.resolve(Response.json({ order_id: id, gross_amount, transaction_status, fraud_status }));
    },
  );
  const reserve = () => handle(request(), store, 'test-key', false);
  const check = () => handle(new Request(url), store, 'test-key', false);
  const created = await Promise.all([reserve(), reserve()]);
  for (const response of created) {
    const body = await response.json();
    assert(body.checkout && !body.snapshot, 'Creation must return checkout only');
  }
  assert(calculations === 1 && creations === 1, 'Checkout must deduplicate');
  assert(!(await (await check()).json()).snapshot, 'Pending must not leak report');
  transaction_status = 'capture';
  fraud_status = 'challenge';
  assert(!(await (await check()).json()).snapshot, 'Challenged payment must not unlock');
  transaction_status = 'settlement';
  fraud_status = 'accept';
  gross_amount = '100.00';
  assert((await check()).status === 502, 'Mismatched amount must not unlock');
  gross_amount = '1900.00';
  const paid = await (await check()).json();
  assert(paid.state === 'paid' && paid.snapshot.results.length === 2, 'Verified payment lost snapshot');
  assert(calculations === 1, 'Paid read must not recalculate');
});

Deno.test('failed calculation creates no order or Midtrans transaction', async () => {
  const handle = createCheckoutHandler(
    () => Promise.resolve(null),
    () => { throw Error('Gateway should not be called'); },
  );
  const store: OrderStore = {
    get: () => Promise.resolve(null),
    insert: () => { throw Error('Nothing should be stored'); },
    save: () => { throw Error('Nothing should be saved'); },
  };
  assert((await handle(request(), store, 'test-key', false)).status === 422, 'Expected missing data error');
});
