import { comparePareto, compareSellCandidates } from './pareto-ranking.js';

const $ = id => document.getElementById(id);
const orderKey = 'mta-scan-order-v2';
const resultKey = 'mta-scan-result-v1';
const phases = {
  'PRE-ACCUMULATION': [23, 39],
  'EARLY BREAKOUT': [38, 24],
  'PEAK': [65, 7],
  'TRANSITION': [49, 30],
  'LATE / CHASE': [77, 25],
  'BREAKDOWN': [40, 33],
  'PANIC / LATE EXIT': [61, 35],
};
const bands = {
  purple: 'Sehat + murah', green: 'Sehat', yellow: 'Moderat', orange: 'Lemah', red: 'Buruk',
};
let snapshot;
const localReports = new Map();
let busy = false;

function read(key) {
  try { return JSON.parse(localStorage.getItem(key)); }
  catch { return null; }
}
function escapeHTML(value) {
  return String(value ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[c]);
}
const number = (value, places = 0) => Number.isFinite(value) ? value.toFixed(places) : '—';
const metric = (label, value) => `<div><dt>${label}</dt><dd>${value}</dd></div>`;
const percentage = (value, places = 1) => Number.isFinite(value) ? `${number(value, places)}%` : '—';
const rupiah = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 2 });
const formatPrice = value => Number.isFinite(value) ? rupiah.format(value) : '—';

function phaseGraphic(stock) {
  const position = phases[stock.phase];
  if (!position) return '';
  const sell = stock.signal === 'SELL';
  const line = sell ? '5,31 18,8 40,33 50,23 66,43 81,19' : '5,22 23,39 38,24 49,30 65,7 81,31';
  return `<div class="phase ${sell ? 'sell' : ''}">
    <svg viewBox="0 0 86 48" aria-hidden="true">
      <polyline points="${line}" fill="none" stroke="#15251f" stroke-width="2.1" stroke-linejoin="round"/>
      <circle cx="${position[0]}" cy="${position[1]}" r="4" fill="white" stroke="#b43a34" stroke-width="2.4"/>
    </svg><span>${escapeHTML(stock.phase)}</span></div>`;
}

function chartRows(stock) {
  const sell = stock.signal === 'SELL';
  return (stock.backtest || []).map(row => {
    if (row.returnBasis === 'price') return row;
    // Old BUY snapshots used a 0.15% entry fee and 0.25% exit fee.
    // Old SELL snapshots used avoided downside less the 0.25% exit fee.
    let priceReturn = null;
    if (Number.isFinite(row.return)) {
      priceReturn = sell
        ? -(row.return + .25)
        : ((1 + row.return / 100) * 1.0015 / .9975 - 1) * 100;
    }
    // The fee-adjusted hit rate cannot be converted without individual samples.
    return { ...row, return: priceReturn, hitRate: null };
  });
}

function chartScale(stocks) {
  const rows = stocks.flatMap(chartRows);
  const returns = rows.map(row => row.return ?? 0);
  return {
    minPercent: 25 * Math.floor(Math.min(0, ...returns) / 25),
    maxPercent: 25 * Math.ceil(Math.max(100, ...returns) / 25),
    signals: Math.max(2, 2 * Math.ceil(Math.max(0, ...rows.map(row => row.count)) / 2)),
  };
}

function backtestChart(stock, scale = chartScale([stock])) {
  const rows = chartRows(stock);
  if (!rows.some(row => row.count > 0)) {
    const checked = rows.find(row => row.h === 1)?.eligibleSessions;
    const reason = checked === 0
      ? 'Histori belum cukup untuk lookback dan T+1.'
      : Number.isFinite(checked)
        ? `0 sinyal terkonfirmasi dari ${checked} sesi yang bisa diuji di T+1.`
        : 'Belum ada sampel pada horizon yang ditampilkan.';
    return `<span class="condition">${reason}</span>`;
  }
  const x = i => 66 + 62 * i;
  const top = 12, bottom = 78, height = bottom - top;
  const percentY = value => bottom - height * (value - scale.minPercent) / (scale.maxPercent - scale.minPercent);
  const signalY = value => bottom - height * value / scale.signals;
  const path = (key, position) => {
    let drawing = false;
    return rows.map((row, i) => {
      if (!Number.isFinite(row[key])) { drawing = false; return ''; }
      const command = drawing ? 'L' : 'M';
      drawing = true;
      return `${command}${x(i)},${position(row[key])}`;
    }).join(' ');
  };
  const dots = (key, position, color) => rows.map((row, i) => Number.isFinite(row[key])
    ? `<circle cx="${x(i)}" cy="${position(row[key])}" r="2.5" fill="${color}"/>` : '').join('');
  const percentTicks = [...new Set([scale.minPercent, 0, 50, scale.maxPercent])];
  const leftAxis = percentTicks.map(value => {
    const y = percentY(value);
    return `<path d="M40 ${y}H278" stroke="${value === 0 ? '#91a89b' : '#dce6df'}"/>
      <text x="36" y="${y + 3}" text-anchor="end" fill="#405b50">${value}%</text>`;
  }).join('');
  const rightAxis = [0, scale.signals / 2, scale.signals].map(value => {
    const y = signalY(value);
    return `<path d="M278 ${y}h4" stroke="#91a89b"/>
      <text x="286" y="${y + 3}" fill="#405b50">${value}</text>`;
  }).join('');
  const hitLabel = stock.signal === 'SELL' ? 'harga turun' : 'harga naik';
  const description = rows.map(row =>
    `T+${row.h}: perubahan harga ${percentage(row.return)}, ${hitLabel} ${percentage(row.hitRate, 0)}, ${row.count} sinyal`).join('; ');
  return `<svg class="backtest-chart" viewBox="0 0 332 98" role="img" aria-label="${escapeHTML(description)}" font-size="10">
    <title>${escapeHTML(description)}</title>
    <path d="M40 ${top}V${bottom}H278V${top}" fill="none" stroke="#91a89b"/>
    ${leftAxis}${rightAxis}
    ${rows.map((row, i) => `<rect x="${x(i)-10}" y="${signalY(row.count)}" width="20"
      height="${bottom-signalY(row.count)}" fill="#e6eee9" stroke="#a4bbae"/>
      <text x="${x(i)}" y="92" text-anchor="middle" fill="#15251f">T+${row.h}</text>`).join('')}
    <path d="${path('return', percentY)}" fill="none" stroke="#b43a34" stroke-width="2"/>
    <path d="${path('hitRate', percentY)}" fill="none" stroke="#126746" stroke-width="2"/>
    ${dots('return', percentY, '#b43a34')}${dots('hitRate', percentY, '#126746')}
    ${rows.map((row, i) => {
      if (!Number.isFinite(row.return)) return '';
      const y = percentY(row.return);
      return `<text x="${x(i)}" y="${y < top + 12 ? y + 13 : y - 6}" text-anchor="middle"
        fill="#b43a34" stroke="#fff" stroke-width="2.5" paint-order="stroke" font-weight="700">
        ${percentage(row.return, 2)}</text>`;
    }).join('')}
  </svg>`;
}

function probabilitySummary(stock) {
  const estimate = stock.earlyProbability;
  if (stock.earlySellConfirmed === true) return '<p class="early-estimate">Early exit terkonfirmasi</p>';
  if (stock.earlySellConfirmed === false) return '<p class="early-estimate">Pantauan · model early exit belum konfirmasi</p>';
  if (!estimate) return '<p class="early-estimate">Kalibrasi peluang T+5 belum tersedia.</p>';
  const move = stock.signal === 'SELL' ? 'turun' : 'naik';
  const sampleScope = estimate.basis === 'baseline' ? ' umum' : '';
  return `<p class="early-estimate"><strong>${percentage(estimate.probability * 100, 0)}</strong>
    peluang ${move} ≥${number(estimate.targetAtr)} ATR di T+${number(estimate.horizon)}
    · ${formatPrice(estimate.samples)} sampel${sampleScope}</p>`;
}

function paretoTable(stocks, side, signals) {
  const coverage = `<p class="condition">${paretoCoverage(signals, stocks.length)}</p>`;
  if (!stocks.length) return `${coverage}<p class="condition">Belum ada kandidat yang lolos harga dan volume serta punya sampel backtest.</p>`;
  const scale = chartScale(stocks);
  const level = side === 'SELL' ? 'support' : 'resistance';
  const levelLabel = side === 'SELL' ? 'Ref. Support' : 'Ref. Resistance';
  const headers = ['#', 'Emiten', 'Accum', 'Distrib', 'Timing', levelLabel, 'Fase', 'Backtest'];
  return `${coverage}<table class="rank-table" aria-label="Pareto ${side}">
    <thead><tr>${headers.map(label => `<th scope="col">${label}</th>`).join('')}</tr></thead>
    <tbody>${stocks.map((stock, i) => {
      const band = Object.hasOwn(bands, stock.band) ? stock.band : '';
      const label = bands[band] || 'Data fundamental belum tersedia';
      return `<tr><td>${i + 1}</td><td>
        <span class="dot ${band}" title="${label}" role="img" aria-label="${label}"></span>
        <button class="ticker" type="button" data-ticker="${escapeHTML(stock.ticker)}">${escapeHTML(stock.ticker)}</button>
        <p class="company">${escapeHTML(stock.name)}</p></td>
        <td>${number(stock.acc, 1)}</td><td>${number(stock.dist, 1)}</td>
        <td>${number(stock.timing, 1)}</td>
        <td class="reference-price">${formatPrice(stock[level])}</td>
        <td>${phaseGraphic(stock) || '—'}</td>
        <td class="chart-cell">${backtestChart(stock, scale)}${probabilitySummary(stock)}</td></tr>`;
    }).join('')}</tbody></table>`;
}

function paretoCoverage(signals, shown) {
  const stages = [`${signals.length} sinyal dasar`];
  if (signals.every(stock => typeof stock.paretoConfirmed === 'boolean')) {
    const confirmed = signals.filter(stock => stock.paretoConfirmed).length;
    stages.push(`${confirmed} lolos harga dan volume`);
  }
  stages.push(`${shown} tampil dengan sampel backtest`);
  return stages.join(' · ');
}

function display(result) {
  // Saved scans can predate the backtest filter.
  const hasSamples = stock => stock.backtest?.some(row => row.count > 0);
  snapshot = {
    ...result,
    buy: result.buy.filter(hasSamples).sort(comparePareto),
    sell: result.sell.filter(hasSamples).sort(compareSellCandidates),
  };
  const { results, buy, sell, lookback, latest, from, to, barCount, source } = snapshot;
  const buySignals = results.filter(x => x.signal === 'BUY');
  const sellSignals = results.filter(x => x.signal === 'SELL');
  const buyCount = buySignals.length;
  const sellCount = sellSignals.length;
  const neutral = results.length - buyCount - sellCount;
  const slices = [buyCount, neutral, sellCount].map(count => 100 * count / results.length);
  const colors = ['#126746', '#d98817', '#b43a34'];
  let offset = 0;
  $('donut-segments').innerHTML = slices.map((slice, index) => {
    const segment = `<circle cx="60" cy="60" r="48" pathLength="100" fill="none" stroke="${colors[index]}"
      stroke-width="22" stroke-dasharray="${slice} ${100 - slice}" stroke-dashoffset="${-offset}"/>`;
    offset += slice;
    return slice ? segment : '';
  }).join('');
  $('counts').textContent = `${buyCount} / ${neutral} / ${sellCount}`;
  const avg = key => results.reduce((sum, stock) => sum + stock[key], 0) / results.length;
  const level = value => value < 35 ? 'rendah' : value < 65 ? 'moderat' : 'tinggi';
  $('metrics').innerHTML = metric('Avg Accum', number(avg('acc'))) +
    metric('Avg Vol Ratio', number(avg('volRatio'), 2) + 'x') +
    metric('Avg Distrib', number(avg('dist'))) + metric('Avg Breakdown Risk', number(avg('breakdown')));
  $('market-summary').textContent = `Akumulasi ${level(avg('acc'))}, distribusi ${level(avg('dist'))}. Risiko turun ${number(avg('breakdown'))}/100.`;
  $('buy-list').innerHTML = paretoTable(buy, 'BUY', buySignals);
  $('sell-list').innerHTML = paretoTable(sell, 'SELL', sellSignals);
  const brokerDetail = source === 'Yahoo Finance' ? ' · tanpa rincian broker' : '';
  $('metadata').textContent = `Data Connection · ${source}${brokerDetail} · ${results.length} emiten dianalisis · ${barCount} baris OHLCV · ${from} s.d. ${to} · Sesi terakhir ${latest}`;
  $('scan-form').hidden = false;
  $('scan').hidden = true;
  for (const radio of $('scan-form').querySelectorAll('input')) {
    radio.checked = Number(radio.value) === lookback;
    radio.disabled = !localReports.has(Number(radio.value));
  }
  $('payment').hidden = true;
  $('paid').hidden = false;
  const label = result.demo ? 'TRIAL DEMO · Harga dan sinyal simulasi' :
    result.trial ? 'Trial gratis' : 'Pembayaran terverifikasi';
  $('report-mode').textContent = result.trial ? label : '';
  $('report-mode').hidden = !result.trial;
  $('status').textContent = `${label} · Lookback ${lookback} hari bursa`;
  if (result.coverage) {
    const { total, asOf, attempted, received, failed } = result.coverage;
    $('report-mode').textContent += ` · OHLCV tersedia untuk ${received}/${total} emiten · ${results.length} dianalisis pada sesi ${latest}`;
    $('metadata').textContent += ` · Daftar emiten per ${asOf} · ${attempted}/${total} permintaan tercatat · ${failed} batch gagal`;
  }
}

async function scanTrialMarket(lookback) {
  async function get(path) {
    const response = await fetch(path, { cache: 'no-store' });
    if (!response.ok) throw Error('Data scan pasar belum tersedia.');
    return response.json();
  }

  const market = await get('/api/trial-market');
  const reports = [];
  const alternatives = [];
  let received = 0;
  let attempted = 0;
  let failed = 0;
  for (let i = 0; i < market.batches; i += 2) {
    const indexes = [i, i + 1].filter(index => index < market.batches);
    const group = await Promise.allSettled(indexes.map(index =>
      get(`/api/trial-market/batch?index=${index}&lookback=${lookback}`)));
    for (const response of group) {
      if (response.status === 'rejected') {
        failed++;
        continue;
      }
      const { report, alternate, received: found, attempted: requested } = response.value;
      attempted += requested;
      received += found;
      if (report) reports.push(report);
      if (alternate) alternatives.push(alternate);
    }
    $('status').textContent = `Scan Yahoo Finance · ${Math.min(i + 2, market.batches)}/${market.batches} batch selesai`;
  }
  if (!reports.length) throw Error('Yahoo Finance belum menyediakan riwayat yang cukup untuk lookback ini.');
  const coverage = { total: market.total, asOf: market.asOf, attempted, received, failed };
  const report = mergeTrialReports(reports, lookback, coverage);
  const alternate = alternatives.length
    ? mergeTrialReports(alternatives, lookback === 5 ? 30 : 5, coverage)
    : null;
  return { ...report, alternate };
}

function mergeTrialReports(reports, lookback, coverage) {
  const latest = reports.map(report => report.latest).sort().at(-1);
  const current = reports.filter(report => report.latest === latest);
  const { from, to } = current[0];
  return {
    trial: true, source: current[0].source, latest, lookback, from, to,
    results: current.flatMap(report => report.results),
    buy: current.flatMap(report => report.buy).sort(comparePareto).slice(0, 5),
    sell: current.flatMap(report => report.sell).sort(compareSellCandidates).slice(0, 5),
    barCount: current.reduce((sum, report) => sum + report.barCount, 0),
    coverage,
  };
}

function openReports(result) {
  const { alternate, ...primary } = result;
  localReports.clear();
  localReports.set(primary.lookback, primary);
  if (alternate?.results?.length) {
    localReports.set(alternate.lookback, { ...alternate, trial: primary.trial, demo: primary.demo });
  }
  display(primary);
}

$('scan-form').addEventListener('change', event => {
  const result = localReports.get(Number(event.target.value));
  if (result && snapshot?.lookback !== result.lookback) {
    $('detail').hidden = true;
    $('suggestions').hidden = true;
    display(result);
  }
});

async function api(order, input) {
  const response = await fetch('/api/scans/' + order.id, {
    method: 'POST', cache: 'no-store',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
  });
  const body = await response.json().catch(() => null);
  if (!body) throw Error('Sesi berakhir. Muat ulang untuk masuk kembali.');
  if (!response.ok) throw Object.assign(Error(body.error || 'Pembayaran belum dapat diverifikasi.'), { status: response.status });
  return body;
}

function pending(checkout) {
  $('status').textContent = 'Menunggu konfirmasi pembayaran Midtrans.';
  $('scan-form').hidden = !!checkout;
  $('payment').hidden = !checkout;
  $('checkout').hidden = !checkout;
  if (checkout) $('checkout').href = checkout;
}

async function verify() {
  const order = read(orderKey);
  if (!order || busy || snapshot) return;
  busy = true;
  $('verify').disabled = true;
  $('scan').disabled = true;
  try {
    const result = await api(order, { action: 'verify', envelope: order.envelope });
    if (result.state === 'paid') {
      openReports(result.snapshot);
      try {
        localStorage.setItem(resultKey, JSON.stringify(result.snapshot));
        localStorage.removeItem(orderKey);
      }
      catch { $('status').textContent += ' · Penyimpanan browser penuh.'; }
    } else if (result.state === 'closed') {
      localStorage.removeItem(orderKey);
      $('payment').hidden = true;
      $('scan-form').hidden = false;
      for (const radio of $('scan-form').querySelectorAll('input')) radio.disabled = false;
      $('status').textContent = 'Pembayaran ditutup. Pilih Scan untuk memulai lagi.';
    } else if (result.state === 'pending') {
      pending(order.checkout);
    }
  } catch (error) {
    $('status').textContent = error.message;
    $('payment').hidden = false;
  } finally {
    busy = false;
    $('verify').disabled = false;
    $('scan').disabled = false;
  }
}

$('scan-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (busy || snapshot) return;
  busy = true;
  $('scan').disabled = true;
  try {
    const order = {
      id: 'mta-' + crypto.randomUUID(), lookback: Number(new FormData(event.currentTarget).get('lookback')),
    };
    $('status').textContent = 'Mengambil 60 hari data dan menghitung sinyal…';
    const health = await healthConfig;
    if (health?.trialMode) {
      openReports(await scanTrialMarket(order.lookback));
      return;
    }
    const result = await api(order, { lookback: order.lookback });
    if (result.state === 'trial') {
      openReports(result.snapshot);
      return;
    }
    if (!result.id || !result.envelope || !result.checkout) throw Error('Hasil scan belum siap.');
    try {
      localStorage.setItem(orderKey, JSON.stringify({
        id: result.id, lookback: order.lookback, envelope: result.envelope, checkout: result.checkout,
      }));
    } catch {
      throw Error('Penyimpanan browser tidak tersedia. Pembayaran belum dibuka.');
    }
    pending(result.checkout);
    location.assign(result.checkout);
  } catch (error) {
    if (error.status === 422) {
      localStorage.removeItem(orderKey);
      for (const radio of $('scan-form').querySelectorAll('input')) radio.disabled = false;
    }
    $('status').textContent = error.message;
  } finally {
    $('scan').disabled = false;
    busy = false;
  }
});
$('verify').addEventListener('click', verify);

function detail(ticker) {
  const stock = snapshot?.results.find(row => row.ticker === ticker);
  if (!stock) return;
  const ranked = [...snapshot.buy, ...snapshot.sell].find(row => row.ticker === ticker);
  const watch = stock.paretoConfirmed === false && ['BUY', 'SELL'].includes(stock.signal);
  $('detail').innerHTML = `<h2>${escapeHTML(stock.ticker)} · ${watch ? 'PANTAU' : escapeHTML(stock.signal)}</h2>
    ${watch ? `<p class="condition">Sinyal dasar ${escapeHTML(stock.signal)} belum lolos konfirmasi gerak harga dan volume Pareto.</p>` : ''}
    <p class="company">${escapeHTML(stock.name)}</p><dl class="metrics">
    ${metric('Accum', number(stock.acc))}${metric('Distrib', number(stock.dist))}
    ${metric('Timing', number(stock.timing))}${metric('Harga', formatPrice(stock.price))}
    ${metric('Ref. Support', formatPrice(stock.support))}${metric('Ref. Resistance', formatPrice(stock.resistance))}</dl>
    ${phaseGraphic(stock)}${ranked ? backtestChart(ranked) + probabilitySummary(ranked) : ''}`;
  $('detail').hidden = false;
  $('detail').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  $('search').value = stock.ticker;
  $('suggestions').hidden = true;
}
function matches() {
  const query = $('search').value.trim().toUpperCase();
  if (!query || !snapshot) return [];
  return snapshot.results.filter(row =>
    row.ticker.includes(query) || row.name.toUpperCase().includes(query))
    .sort((a,b) => Number(b.ticker.startsWith(query))-Number(a.ticker.startsWith(query)) || a.ticker.localeCompare(b.ticker))
    .slice(0, 8);
}
$('search').addEventListener('input', () => {
  const rows = matches();
  $('suggestions').innerHTML = rows.map(row => `<li><button type="button" data-ticker="${escapeHTML(row.ticker)}">
    ${escapeHTML(row.ticker)} ${escapeHTML(row.name)}</button></li>`).join('');
  $('suggestions').hidden = !rows.length;
});
$('search-form').addEventListener('submit', event => {
  event.preventDefault();
  const rows = matches();
  const stock = rows.find(row => row.ticker === $('search').value.trim().toUpperCase()) || rows[0];
  if (stock) detail(stock.ticker);
  else {
    $('suggestions').textContent = 'Emiten tidak ditemukan dalam hasil scan ini.';
    $('suggestions').hidden = false;
  }
});
$('paid').addEventListener('click', event => {
  const button = event.target.closest('button[data-ticker]');
  if (button) detail(button.dataset.ticker);
});
$('save').addEventListener('click', async () => {
  const button = $('save');
  button.disabled = true;
  try {
    const canvas = await window.html2canvas($('report'), {
      scale: Math.min(devicePixelRatio, 1.5),
      backgroundColor: '#f2f6f3',
      onclone: doc => {
        const footer = doc.getElementById('scan-disclaimer');
        doc.getElementById('report').append(footer);
        footer.classList.add('card');
      },
    });
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw Error('PNG gagal dibuat.');
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `mta-scan-${snapshot.latest}.png`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  } catch {
    $('status').textContent = 'Gagal menyimpan PNG. Coba lagi.';
    $('status').scrollIntoView({ block: 'center' });
  } finally {
    button.disabled = false;
  }
});

const cached = read(resultKey);
if (cached?.results?.length && !cached.demo) openReports(cached);
else {
  const order = read(orderKey);
  if (order) {
    const choice = [...$('scan-form').elements].find(input => input.value === String(order.lookback));
    if (choice) {
      choice.checked = true;
      for (const radio of $('scan-form').querySelectorAll('input')) radio.disabled = true;
    }
    $('checkout').hidden = true;
    verify();
  }
}
window.addEventListener('pageshow', event => { if (event.persisted) verify(); });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(console.warn);

const healthConfig = fetch('/health', { cache: 'no-store' }).then(response => response.json()).then(health => {
  $('scan-price').textContent = health.trialMode ? 'Trial gratis' : 'Rp1.900';
  return health;
}).catch(() => {});
