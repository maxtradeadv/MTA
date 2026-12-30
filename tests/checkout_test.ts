import { createCheckoutHandler } from '../checkout.ts';
import { calibratedProbability } from '../early-probability.js';
import { buildScan } from '../scan-engine.js';
import { comparePareto, compareSellPareto } from '../pareto-ranking.js';
import { studyEarlySignals } from '../scripts/early-study.js';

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

Deno.test('checkout returns a sealed scan and verifies amount before release', async () => {
  const report = sample();
  assert(report, 'Fixture must produce a report');
  assert(report.buy.length && report.sell.length, 'Fixture must exercise both Pareto sides');
  assert(report.buy[0].resistance === 576, 'BUY must carry the engine resistance');
  assert(report.sell[0].support === 424, 'SELL must carry the engine support');
  for (const item of [...report.buy, ...report.sell]) {
    assert(item.backtest.map((row: { h: number }) => row.h).join() === '1,3,5,7', 'Wrong horizons');
    assert(item.backtest.some((row: { return: number | null }) => Number.isFinite(row.return)), 'No historical results');
  }
  let calculations = 0;
  let creations = 0;
  let transaction_status = 'pending';
  let gross_amount = '1900.00';
  let fraud_status = 'accept';
  let paymentOrder = '';
  const handle = createCheckoutHandler(
    () => { calculations++; return Promise.resolve(report); },
    (input, init) => {
      if (String(input).includes('/snap/')) {
        creations++;
        const payload = JSON.parse(String(init?.body));
        assert(payload.transaction_details.gross_amount === 1900, 'Wrong amount');
        paymentOrder = payload.transaction_details.order_id;
        assert(paymentOrder !== id, 'Order ID should be assigned by the server');
        return Promise.resolve(Response.json({ redirect_url: 'https://app.sandbox.midtrans.com/snap/v4/redirection/test' }));
      }
      return Promise.resolve(Response.json({ order_id: paymentOrder, gross_amount, transaction_status, fraud_status }));
    },
  );
  const reserve = () => handle(request(), 'test-key', false);
  const created = await Promise.all([reserve(), reserve()]);
  const order = await created[0].json();
  const repeated = await created[1].json();
  assert(order.checkout && order.envelope && !order.snapshot, 'Creation must return encrypted report only');
  assert(order.envelope === repeated.envelope, 'Concurrent calls must return the same envelope');
  assert(calculations === 1 && creations === 1, 'Checkout must deduplicate');
  const check = (envelope = order.envelope) => handle(new Request(base + '/api/scans/' + order.id, {
    method: 'POST', headers: { origin: base }, body: JSON.stringify({ action: 'verify', envelope }),
  }), 'test-key', false);
  assert(!(await (await check()).json()).snapshot, 'Pending must not leak report');
  transaction_status = 'capture';
  fraud_status = 'challenge';
  assert(!(await (await check()).json()).snapshot, 'Challenged payment must not unlock');
  transaction_status = 'settlement';
  fraud_status = 'accept';
  gross_amount = '100.00';
  assert((await check()).status === 502, 'Mismatched amount must not unlock');
  gross_amount = '1900.00';
  const [iv, data] = order.envelope.split('.');
  const tampered = iv + '.' + (data[0] === 'A' ? 'B' : 'A') + data.slice(1);
  assert((await check(tampered)).status === 400, 'Modified ciphertext must fail');
  const paid = await (await check()).json();
  assert(paid.state === 'paid' && paid.snapshot.results.length === 2, 'Verified payment lost snapshot');
  assert(calculations === 1, 'Paid read must not recalculate');
});

Deno.test('failed calculation creates no order or Midtrans transaction', async () => {
  const handle = createCheckoutHandler(
    () => Promise.resolve(null),
    () => { throw Error('Gateway should not be called'); },
  );
  assert((await handle(request(), 'test-key', false)).status === 422, 'Expected missing data error');
});

Deno.test('trial returns live results without checkout and rejects missing data', async () => {
  const noGateway = () => { throw Error('Trial must never call the payment gateway'); };
  const checkout = createCheckoutHandler(() => Promise.resolve(sample()), noGateway);
  const response = await checkout(request(), undefined, true, true);
  const result = await response.json();
  assert(response.ok && result.state === 'trial', 'Expected a free trial result');
  assert(result.snapshot.results.length && !result.snapshot.demo, 'Expected scan results');
  assert(!result.checkout, 'Trial must not create checkout');
  const unavailable = createCheckoutHandler(() => Promise.resolve(null), noGateway);
  assert((await unavailable(request(), undefined, true, true)).status === 422, 'Missing live data must not show demo');
});

Deno.test('Pareto rejects small moves and confirms qualifying BUY and SELL bars', async () => {
  const { confirmsSwing } = await import('../scan-engine.js');
  const setup = { signal: 'BUY', atr: 10, volRatio: 1 };
  const bars = (close: number) => [{ close: 1000, volume: 100 }, { close, volume: 100 }];
  assert(!confirmsSwing(setup, bars(1002)), 'Weak price move must stay on watch');
  assert(confirmsSwing(setup, bars(1004)), 'Directional BUY with volume must qualify');
  assert(!confirmsSwing({ ...setup, volRatio: .9 }, bars(1004)), 'Weak volume must not qualify');
  assert(!confirmsSwing(setup, bars(996)), 'Move against BUY must not qualify');
  assert(confirmsSwing({ ...setup, signal: 'SELL' }, bars(996)), 'Directional SELL must qualify');
});

Deno.test('walk-forward uses the first session with a full lookback and a completed horizon', () => {
  const rows = Array.from({ length: 6 }, (_, i) => {
    const close = 500 + 2 * i;
    return {
      ticker: 'TEST', date: `2025-01-0${i + 1}`, close, open: close - 5,
      high: close, low: close - 5, volume: 10000,
    };
  });
  const result = buildScan(rows, 5, {}, 'Fixture', '2025-01-01', '2025-01-06');
  assert(result?.buy.length, 'Fixture must qualify for BUY');
  const { backtest } = result.buy[0];
  assert(backtest[0].count === 1 && backtest[0].eligibleSessions === 1, 'First full lookback was skipped');
  const buyMove = (510 / 508 - 1) * 100;
  assert(backtest[0].returnBasis === 'price' &&
    Math.abs((backtest[0].return ?? NaN) - buyMove) < 1e-8 && backtest[0].hitRate === 100,
    'BUY must show price change from signal close and count a rise before fees');
  assert(backtest[1].count === 0 && backtest[1].eligibleSessions === 0, 'Incomplete T+3 must stay empty');
});

Deno.test('Pareto skips candidates without samples before taking the top five', () => {
  const series = (ticker: string, sessions: number, direction: number) =>
    Array.from({ length: sessions }, (_, i) => {
      const day = 6 - sessions + i;
      const close = 500 + 2 * day * direction;
      const open = close - 5 * direction;
      return {
        ticker, date: `2025-01-0${day + 1}`, close, open,
        high: Math.max(close, open), low: Math.min(close, open), volume: 10000,
      };
    });
  const eligibleBuys = ['BUYB', 'BUYC', 'BUYD', 'BUYE', 'BUYF', 'BUYG'];
  const rows = [
    ...series('BUYA', 5, 1),
    ...eligibleBuys.flatMap(ticker => series(ticker, 6, 1)),
    ...series('SELLA', 5, -1),
    ...series('SELLB', 6, -1),
    ...series('SELLC', 6, -1),
    ...series('SELLD', 6, -1),
  ];
  const catalog = {
    BUYA: { band: 'purple' }, BUYB: { band: 'orange' }, BUYD: { band: 'yellow' }, BUYG: { band: 'green' },
    SELLA: { band: 'purple' }, SELLB: { band: 'red' }, SELLD: { band: 'green' },
  };
  const result = buildScan(rows, 5, catalog, 'Fixture', '2025-01-01', '2025-01-06');
  assert(result, 'Fixture must produce a scan');
  assert(result.results.find((row: { ticker: string }) => row.ticker === 'BUYA')?.paretoConfirmed,
    'BUYA must pass the price and volume filter and remain searchable');
  assert(result.buy.map((row: { ticker: string }) => row.ticker).join() === 'BUYG,BUYD,BUYB,BUYC,BUYE',
    'BUY must omit a purple candidate without samples and take the best eligible categories before cutting to five');
  assert(result.buy[0].backtest[0].count === 1, 'A single BUY sample must qualify');
  assert(result.sell.map((row: { ticker: string }) => row.ticker).join() === 'SELLD,SELLB,SELLC',
    'SELL must omit a purple candidate without samples and retain eligible red and unrated candidates');
  const withFilter = buildScan(rows, 5, catalog, 'Fixture', '2025-01-01', '2025-01-06',
    history => history[0].ticker === 'SELLB');
  assert(withFilter?.sell.map(row => row.ticker).join() === 'SELLB,SELLD,SELLC',
    'Confirmed SELL must precede watch candidates and candidates without samples stay excluded');
  assert(withFilter.sell.map(row => row.earlySellConfirmed).join() === 'true,false,false',
    'Watch candidates must be marked separately from confirmed early exits');
  const allWatch = buildScan(rows, 5, catalog, 'Fixture', '2025-01-01', '2025-01-06', () => false);
  assert(allWatch?.sell.length === 3 && allWatch.sell.every(row => row.earlySellConfirmed === false),
    'A strict filter must leave the eligible SELL watchlist visible');
  const sellBacktest = result.sell[0].backtest[0];
  const sellMove = (490 / 492 - 1) * 100;
  assert(sellBacktest.count === 1 && sellBacktest.returnBasis === 'price' &&
    Math.abs((sellBacktest.return ?? NaN) - sellMove) < 1e-8 && sellBacktest.hitRate === 100,
    'SELL must show a negative price change and count a decline before fees');
});

Deno.test('Pareto orders both sides by fundamental category, timing, then score', () => {
  const candidates = [
    { ticker: 'NODATA', band: null, timing: 100, score: 100 },
    { ticker: 'RED', band: 'red', timing: 99, score: 90 },
    { ticker: 'ORNG', band: 'orange', timing: 98, score: 90 },
    { ticker: 'YLW', band: 'yellow', timing: 98, score: 80 },
    { ticker: 'SLOW', band: 'green', timing: 60, score: 90 },
    { ticker: 'FAST', band: 'green', timing: 70, score: 80 },
    { ticker: 'BEST', band: 'green', timing: 70, score: 90 },
    { ticker: 'PURP', band: 'purple', timing: 70, score: 80 },
  ];
  const order = candidates.sort(comparePareto).map(stock => stock.ticker).join();
  assert(order === 'PURP,BEST,FAST,SLOW,YLW,ORNG,RED,NODATA', 'Both sides group categories before comparing scores');
  assert(compareSellPareto === comparePareto, 'Older PWA callers must also receive the shared ordering rule');
});

Deno.test('early probability uses earlier calibration and an explicitly validated group or baseline', () => {
  const history = [{ date: '2026-12-29' }];
  const buy = { signal: 'BUY', phase: 'EARLY BREAKOUT', timing: 72, price: 500, resistance: 503, atr: 5 };
  const table = {
    asOf: '2026-12-28',
    models: { '5:BUY': { method: 'phase', groups: {
      all: { probability: .26, samples: 140 }, early: { probability: .34, samples: 78 },
    } } },
  };
  const phase = calibratedProbability(table, buy, history, 5);
  const baseline = calibratedProbability(table, { ...buy, phase: 'PEAK' }, history, 5);
  assert(phase?.probability === .34 && phase.samples === 78 && phase.horizon === 5 && phase.targetAtr === 1,
    'An early group should return its validated estimate');
  assert(baseline?.probability === .26 && baseline.basis === 'baseline', 'Missing groups should show a labeled baseline');
  assert(calibratedProbability(table, buy, history, 30) === null, 'Missing lookback must abstain');
  assert(calibratedProbability(table, buy, [{ date: '2026-12-28' }], 5) === null,
    'A signal on the calibration cutoff must abstain');
});

Deno.test('early study measures executable forward moves and withholds small samples', () => {
  const bars = (ticker: string, direction: number) => Array.from({ length: 250 }, (_, index) => {
    const start = direction > 0 ? 100 : direction < 0 ? 600 : 1000;
    const close = start + index * direction * 2;
    const open = close - direction * 5;
    return {
      ticker, date: new Date(Date.UTC(2025, 0, 1 + index)).toISOString().slice(0, 10),
      open, high: Math.max(open, close), low: Math.min(open, close), close, volume: 10000,
    };
  });
  const series = [{ ticker: 'UP', rows: bars('UP', 1) }, { ticker: 'DOWN', rows: bars('DOWN', -1) }];
  const { model, study } = studyEarlySignals(series, bars('IHSG', 0));
  assert(Object.keys(model.models).length === 0, 'Two issuers must not yield published probabilities');
  const groups = study.groups as Record<string, { holdout: { samples: number; meanAtr: number | null } }>;
  for (const side of ['BUY', 'SELL']) {
    const holdout = groups[`5:${side}`].holdout;
    assert(holdout.samples > 0 && holdout.samples <= 10, 'Holdout signals must not overlap for an issuer');
    assert(holdout.meanAtr !== null && Math.abs(holdout.meanAtr - 2.6) < 1e-9,
      'An opening T+1 to closing T+5 favorable move is 13 rupiah against 5 rupiah ATR');
  }
});
