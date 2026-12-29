const CHARTS=['https://query1.finance.yahoo.com/v8/finance/chart','https://query2.finance.yahoo.com/v8/finance/chart'];
const UA='Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140 Safari/537.36';
async function yahooFetch(url:string){let last:any=null;for(const baseUrl of [url,url.replace('query1.finance.yahoo.com','query2.finance.yahoo.com')]){try{const r=await fetch(baseUrl,{headers:{Accept:'application/json','User-Agent':UA},signal:AbortSignal.timeout(10000)});last=r;if(r.ok)return r;await r.body?.cancel()}catch(e){last=e}}if(last instanceof Response)return last;throw last instanceof Error?last:Error('Yahoo Finance request failed')}
async function yahooBars(symbol: string, ticker: string, from: string, to: string, name = '') {
  const startOfDay = (date: string) => Date.parse(`${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}T00:00:00Z`) / 1000;
  const start = startOfDay(from);
  const end = startOfDay(to) + 86400;
  const query = `period1=${start}&period2=${end}&interval=1d&events=history&includeAdjustedClose=false`;
  const response = await yahooFetch(`${CHARTS[0]}/${encodeURIComponent(symbol)}?${query}`);
  if (!response.ok) throw Error(`Yahoo Finance HTTP ${response.status}`);
  let payload;
  try { payload = JSON.parse(await response.text()); }
  catch { throw Error('Yahoo Finance returned non-JSON response'); }
  if (payload?.chart?.error) throw Error(`Yahoo Finance: ${payload.chart.error.description || payload.chart.error.code || 'chart error'}`);
  const chart = payload?.chart?.result?.[0];
  if (!chart) throw Error(`Yahoo Finance: no data for ${symbol}`);
  const quote = chart.indicators?.quote?.[0] ?? {};
  return ((chart.timestamp ?? []) as number[]).map((timestamp, index) => ({
    date: new Date(timestamp * 1000).toISOString().slice(0, 10),
    ticker, name: name || chart.meta?.longName || chart.meta?.shortName || undefined,
    open: Number(quote.open?.[index]), high: Number(quote.high?.[index]),
    low: Number(quote.low?.[index]), close: Number(quote.close?.[index]),
    volume: Number(quote.volume?.[index] ?? 0), value: 0,
  })).filter(row => [row.open, row.high, row.low, row.close].every(Number.isFinite));
}

export function yahooOhlcv(ticker: string, from: string, to: string, name = '') {
  const code = ticker.toUpperCase();
  return yahooBars(`${code}.JK`, code, from, to, name);
}

export function yahooMarketIndex(from: string, to: string) {
  return yahooBars('^JKSE', 'IHSG', from, to);
}
