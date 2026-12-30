import './analysis.js';
import './calibration.js';
import earlyCalibration from './early-calibration.json' with { type: 'json' };
import { calibratedProbability } from './early-probability.js';
import { comparePareto } from './pareto-ranking.js';

const clamp=(x,a=0,b=100)=>Math.max(a,Math.min(b,x));
const pct=(a,b)=>b?((a/b)-1)*100:0;
const horizons=[1,3,5,7];

export function signalTiming(r,a,lb){
    // IMPORTANT: scoreBreakdown.accumulation/distribution are RAW 0-100
    // evidence. The *Weighted variants are already multiplied by their
    // weights (for example broker max=18), so using them as 0-100 inputs
    // compresses the Pareto score into the old 45-48 range.
    const sb=a.scoreBreakdown||{},ae=sb.accumulation||{},de=sb.distribution||{};
    const b=a.broker;
    const recent=r.slice(-Math.min(lb,r.length));
    const prev=recent.length>1?recent[recent.length-2]:null;
    const priceMove1=prev&&prev.close?pct(a.price,prev.close):0;
    // Use the same swing-structure levels as the core analyzer so the
    // timing layer does not fall back to a separate crude high/low range.
    const baseHigh=a.resistance;
    const baseLow=a.support;
    const baseWidth=a.atr>0?(baseHigh-baseLow)/a.atr:99;
    const extension=a.atr>0?Math.max(0,(a.price-a.resistance)/a.atr):0;
    const belowSupport=a.atr>0?(a.support-a.price)/a.atr:0;
    const priceMove5=recent.length>5&&recent[recent.length-6].close
      ?pct(a.price,recent[recent.length-6].close):priceMove1;

    const persistence=b.available?Number(b.persistence5??50):50;
    const concentration=b.available?Number(b.concentration||0):0;

    // "Early" is a separate objective from strength:
    // strong broker/flow evidence is useful, but extension, chase and
    // already-completed breakouts reduce the timing score.
    const trendEarly=100-Math.min(100,Math.abs(Number(a.trend??50)-55)*2);
    const baseScore=clamp(100-baseWidth*14);
    const extensionPenalty=clamp(
      Math.max(0,priceMove5-4)*7+
      Math.max(0,priceMove1-6)*6+
      Math.max(0,extension)*22+
      Math.max(0,Number(a.chasePenalty||0))
    );
    const earlyFactor=clamp(100-extensionPenalty);

    const buyTiming=clamp((
      .20*Number(ae.broker??a.brokerScore??50)+
      .13*Number(ae.absorption??a.absorption??50)+
      .12*Number(ae.flowDivergence??50)+
      .10*Number(ae.support??50)+
      .10*trendEarly+
      .10*Number(ae.moneyFlow??a.mfNorm??50)+
      .07*Number(ae.pressure??a.pressure??50)+
      .08*Math.min(100,persistence)+
      .05*Math.min(100,100-concentration)+
      .05*baseScore+
      .10*earlyFactor
    )/1.1);

    const sellEarlyFactor=clamp(
      100-
      Math.max(0,Math.abs(Math.min(0,priceMove5)))*4-
      Math.max(0,belowSupport)*12
    );
    const sellTiming=clamp((
      .20*Number(de.broker??100-(a.brokerScore??50))+
      .13*Number(de.rejection??50)+
      .12*Number(de.flowDivergence??50)+
      .10*Number(de.support??50)+
      .10*Number(de.trend??100-(a.trend??50))+
      .10*Number(de.moneyFlow??100-(a.mfNorm??50))+
      .07*Number(de.pressure??100-(a.pressure??50))+
      .08*Math.min(100,100-persistence)+
      .05*Math.min(100,concentration)+
      .10*Math.min(100,sellEarlyFactor)+
      .05*a.breakdown
    )/1.1);

    const buyPhase=extensionPenalty>=55?'LATE / CHASE':
      a.pattern==='MARKUP / BREAKOUT'?'EARLY BREAKOUT':
      a.pattern==='ABSORPTION'||a.pattern==='QUIET ACCUMULATION'?'PRE-ACCUMULATION':
      a.trend>=65?'PEAK':'TRANSITION';
    const sellPhase=(priceMove1<=-8&&a.volRatio>=1.5)||belowSupport>=1.5
      ?'PANIC / LATE EXIT':'BREAKDOWN';
    if(a.signal==='BUY')return {timing:buyTiming,phase:buyPhase};
    if(a.signal==='SELL')return {timing:sellTiming,phase:sellPhase};
    return {timing:null,phase:null};
}

export function confirmsSwing(signal, history) {
  if (signal.signal !== 'BUY' && signal.signal !== 'SELL') return false;
  const last = history.at(-1);
  const previous = history.at(-2);
  if (!previous || !(previous.close > 0) || !(signal.atr > 0) ||
      !(last.volume > 0) || !(signal.volRatio >= 1)) return false;

  const move = last.close - previous.close;
  const directionalMove = signal.signal === 'BUY' ? move : -move;
  const minimumMove = Math.max(previous.close * .003, signal.atr * .35);
  return directionalMove >= minimumMove;
}

function historical(series, side, lookback) {
  const direction = side === 'BUY' ? 1 : -1;
  return horizons.map(h => {
    const { observations } = globalThis.StockFlowCalibration.walkForward([series], {
      lookback, horizon: h, buyCostPct: 0, sellCostPct: 0, confirmSignal: confirmsSwing,
    });
    const eligibleSessions = Math.max(0, series.rows.length - lookback - h + 1);
    const moves = observations.filter(row => row.signal === side).map(row => row.priceReturn);
    const count = moves.length;
    return {
      h, count, eligibleSessions, returnBasis: 'price',
      return: count ? moves.reduce((sum, move) => sum + move, 0) / count : null,
      hitRate: count ? 100 * moves.filter(move => move * direction > 0).length / count : null,
    };
  });
}

/** @param {((history: any[]) => boolean) | null} earlySellFilter */
export function buildScan(rows,lookback,catalog,source,from,to,earlySellFilter=null){
  const byTicker=new Map();
  for(const row of rows){
    if(!/^[A-Z0-9]{2,6}$/.test(row.ticker)||!/^\d{4}-\d{2}-\d{2}$/.test(row.date)||
      ![row.open,row.high,row.low,row.close].every(n=>Number.isFinite(n)&&n>0))continue;
    if(!byTicker.has(row.ticker))byTicker.set(row.ticker,new Map());
    byTicker.get(row.ticker).set(row.date,row);
  }
  const series=[...byTicker].map(([ticker,dates])=>({
    ticker,rows:[...dates.values()].sort((a,b)=>a.date.localeCompare(b.date))
  }));
  const latest=series.map(s=>s.rows.at(-1).date).sort().at(-1);
  const cutoff=new Date(Date.parse(to)-10*86400000).toISOString().slice(0,10);
  if(!latest||latest<cutoff)return null;

  const active=series.filter(s=>s.rows.length>=lookback&&s.rows.at(-1).date===latest);
  if(!active.length)return null;
  const analyses=globalThis.StockFlow.classify(active,lookback).results;
  const indexed=new Map(active.map(s=>[s.ticker,s]));
  const results=analyses.map(a=>{
    const history=indexed.get(a.ticker);
    const issuer=catalog[a.ticker];
    return {
      ticker:a.ticker,name:issuer?.name||history.rows.at(-1).name||'',
      band:issuer?.band||null,signal:a.signal,price:a.price,resistance:a.resistance,support:a.support,atr:a.atr,
      acc:a.acc,dist:a.dist,
      score:a.score,paretoConfirmed:confirmsSwing(a,history.rows),volRatio:a.volRatio,breakdown:a.breakdown,confidence:a.confidence,
      ...signalTiming(history.rows,a,lookback)
    };
  });
  const top = side => {
    const candidates = results.filter(stock => stock.signal === side && stock.paretoConfirmed)
      .sort(comparePareto);
    const ranked = [];
    const watch = [];
    for (const candidate of candidates) {
      const history = indexed.get(candidate.ticker);
      const earlySellConfirmed = side === 'SELL' && earlySellFilter
        ? earlySellFilter(history.rows) : null;
      if (earlySellConfirmed === false && watch.length === 5) continue;
      const backtest = historical(history, side, lookback);
      if (!backtest.some(row => row.count > 0)) continue;
      const earlyProbability = side === 'SELL' && earlySellFilter
        ? null : calibratedProbability(earlyCalibration, candidate, history.rows, lookback);
      const entry = { ...candidate, backtest, earlyProbability, earlySellConfirmed };
      if (earlySellConfirmed === false) watch.push(entry);
      else ranked.push(entry);
      if (ranked.length === 5) break;
    }
    return [...ranked, ...watch].slice(0, 5);
  };
  return {
    lookback,source,from,to,latest,barCount:rows.length,results,buy:top('BUY'),sell:top('SELL')
  };
}
