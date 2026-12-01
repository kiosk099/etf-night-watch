const {
  CFG,selectKrxReferenceConsensus,findExactClose,ratioLatest,fairEquity,pct,
  marketSession,classifyQuality,applyMoveScale,latestAtOrBefore
} = require('./core');
const {loadDailies,loadCharts,loadHoldings,cacheStats} = require('./market');
const backupHoldings = require('./holdings.json');
const validation = require('./validation.json');

const VERSION = '1.7.1';
const SAFE_LAG_SEC = 10*60;
const MAX_FX_SKEW = 15*60;
const MIN_COVERAGE = 0.75;
const iso = t => Number.isFinite(t) ? new Date(t*1000).toISOString() : null;

function usableHoldings(code, live, now) {
  for (const record of [live,backupHoldings[code] && {...backupHoldings[code],source:'snapshot'}]) {
    if (!record) continue;
    const age = now - Date.parse(`${record.date}T00:00:00+09:00`)/1000;
    if (age >= 0 && age <= 14*86400) return record;
  }
  return null;
}

function symbolSet(holdings) {
  const symbols = new Set(['KRW=X']);
  for (const c of CFG) {
    for (const symbol of [c.primary,c.future,c.backupFuture,...Object.keys(holdings[c.code]?.weights||{})]) {
      if (symbol) symbols.add(symbol);
    }
  }
  return symbols;
}

function chooseFutures(c,charts,anchorT,cap) {
  const options = [c.future,c.backupFuture].filter(Boolean);
  const chosen = options.find(symbol => ratioLatest(charts[symbol],anchorT,cap,30*60));
  return {points:charts[chosen],backup:!!chosen && chosen !== c.future};
}

function basketEquity(c, holdings, charts, future, anchorT, targetT) {
  const entries = Object.entries(holdings?.weights||{});
  const total = entries.reduce((sum,[,weight])=>sum+weight,0);
  const proxy = () => fairEquity(charts[c.primary],future,anchorT,targetT);
  const results = entries.flatMap(([symbol,weight]) => {
    const x = fairEquity(charts[symbol],future,anchorT,targetT);
    return x && !x.adjustFailed ? [{...x,weight}] : [];
  });
  const covered = results.reduce((sum,x)=>sum+x.weight,0);
  const coverage = Math.min(1,covered);
  if (covered < MIN_COVERAGE) {
    const x = proxy();
    return x ? {...x,mode:'basket-fallback',coverage,proxy:true} : null;
  }

  const missing = Math.max(0,total-covered);
  const fill = missing > 0.005 ? proxy() : null;
  if (fill && !fill.adjustFailed) results.push({...fill,weight:missing});
  const weighted = results.reduce((sum,x)=>sum+x.weight*(x.factor-1),0);
  const futureTimes = results.map(x=>x.futureAt).filter(Number.isFinite);
  return {
    factor:1+weighted/Math.max(1,total),mode:'basket',coverage,
    equityAt:Math.min(...results.map(x=>x.equityAt)),
    futureAt:futureTimes.length ? Math.min(...futureTimes) : null,
    effectiveAt:Math.min(...results.map(x=>x.futureAt??x.equityAt)),
    proxy:!!fill && !fill.adjustFailed,
    adjustFailed:missing > 0.02 && (!fill || fill.adjustFailed)
  };
}

function estimatePortfolio(c, holdings, charts, K, cap) {
  const portfolio = holdings?.portfolio;
  if (!c.creationUnit || !portfolio || holdings.date < K.date) return null;
  const fx = latestAtOrBefore(charts['KRW=X'],cap);
  if (!fx || cap-fx.t > 4*86400) return null;

  let usd = 0, oldest = fx.t;
  for (const [symbol,quantity] of Object.entries(portfolio.quantities)) {
    const quote = latestAtOrBefore(charts[symbol],fx.t);
    if (!quote || fx.t-quote.t > 4*86400) return null;
    usd += quantity*quote.p;
    oldest = Math.min(oldest,quote.t);
  }
  const value = (usd*fx.p+portfolio.cashKrw)/c.creationUnit;
  if (!Number.isFinite(value) || value <= 0) return null;
  return {
    value,disclosedValue:portfolio.disclosedKrw/c.creationUnit,
    holdingsDate:holdings.date,asOfAt:iso(fx.t),oldestQuoteAt:iso(oldest)
  };
}

function estimateItem(c, close, holdings, charts, K, cap, now) {
  const direct = c.type==='future'||c.type==='timed';
  const futures = chooseFutures(c,charts,K.t,cap);
  const candidates = [charts[c.primary],futures.points,...Object.keys(holdings?.weights||{}).map(s=>charts[s])];
  const latest = Math.max(...candidates.map(points=>latestAtOrBefore(points,cap)?.t??-Infinity));
  const fxEnd = latestAtOrBefore(charts['KRW=X'],latest);
  let target = latest;
  if (fxEnd && latest-fxEnd.t<=MAX_FX_SKEW) target = fxEnd.t;
  const alignedFx = fxEnd && latest-fxEnd.t<=MAX_FX_SKEW;
  const fx = alignedFx ? ratioLatest(charts['KRW=X'],K.t,target) : null;
  const ratio = direct ? ratioLatest(charts[c.primary],K.t,target) : null;
  const calc = direct
    ? ratio && {factor:ratio.factor,futureAt:ratio.sourceAt,mode:'direct'}
    : c.type==='basket'
      ? basketEquity(c,holdings,charts,futures.points,K.t,target)
      : fairEquity(charts[c.primary],futures.points,K.t,target);

  const fxFactor = fx?.factor??1;
  const scale = c.moveScale??1;
  const candidateFactor = calc ? applyMoveScale(calc.factor,scale)*fxFactor : null;
  const dataOk = !!close && candidateFactor>0 && Number.isFinite(candidateFactor);
  const effectiveAt = calc?.effectiveAt ?? calc?.futureAt ?? calc?.equityAt;
  const sourceAgeSec = effectiveAt == null ? null : now-Math.min(effectiveAt,fx?.sourceAt??effectiveAt);
  const quality = classifyQuality({
    dataOk,ageSec:sourceAgeSec,fxFallback:!fx,adjustFailed:!!calc?.adjustFailed,
    proxy:!!calc?.proxy||futures.backup,estimated:!direct && !!calc?.futureAt
  });

  const asset = estimatePortfolio(c,holdings,charts,K,cap);
  return {
    code:c.code,name:c.name,marketClose:close?.v??null,supportsAssetEstimate:!!c.creationUnit,asset,
    estimate:dataOk ? close.v*candidateFactor : null,
    expectedMovePct:dataOk ? pct(candidateFactor) : null,
    rawExpectedMovePct:dataOk ? pct(calc.factor*fxFactor) : null,
    underlyingMovePct:calc ? pct(calc.factor) : null,fxMovePct:fx ? pct(fx.factor) : null,
    fxMode:fx?'aligned':'unavailable',futureAdjustFailed:!!calc?.adjustFailed,
    calibrationScale:scale,coverage:calc?.coverage??null,
    holdingsDate:holdings?.date??null,holdingsSource:holdings?.source??null,
    modelLabel:c.modelLabel,confidence:c.confidence,quality:quality.quality,qualityLabel:quality.label,
    dataOk,anchorDate:K.date,
    anchorSource:close?.source||'unavailable',asOfAt:iso(target),
    asOfLagSec:Number.isFinite(target)?now-target:null,
    sourceAt:iso(effectiveAt),sourceAgeSec,mode:calc?.mode??null,
    equityAt:iso(calc?.equityAt),futureAt:iso(calc?.futureAt),fxAt:iso(fx?.sourceAt)
  };
}

async function buildEstimate({now=Math.floor(Date.now()/1000),debug=false}={}) {
  const session = marketSession(now);
  const [dailyResult,holdingsResult] = await Promise.all([
    loadDailies(CFG.map(c=>c.code)),loadHoldings(CFG.filter(c=>c.type==='basket').map(c=>c.code))
  ]);
  const K = selectKrxReferenceConsensus(dailyResult.rows,new Date(now*1000));
  if (!K) throw Error('최근 확정 KRX 종가 기준일을 찾지 못했습니다.');

  const holdings = Object.fromEntries(CFG.filter(c=>c.type==='basket')
    .map(c=>[c.code,usableHoldings(c.code,holdingsResult.holdings[c.code],now)]));
  const symbols = symbolSet(holdings);
  const range = now-K.t>4*86400?'1mo':'5d';
  const {charts,errors,cache} = await loadCharts(symbols,range,12);
  const cap = now-SAFE_LAG_SEC;
  const fx = ratioLatest(charts['KRW=X'],K.t,cap);
  const items = CFG.map(c=>estimateItem(c,findExactClose(dailyResult.rows[c.code],K.date),holdings[c.code],charts,K,cap,now));

  const result = {
    version:VERSION,generatedAt:iso(now),session,validation,
    snapshot:{targetAt:iso(cap),asOfAt:iso(cap),lagSec:SAFE_LAG_SEC,safeLagSec:SAFE_LAG_SEC,label:session.label},
    krxCloseDate:K.date,krxAnchorAt:iso(K.t),krxCloseSource:K.source,
    krxConsensus:{votes:K.votes,total:K.total},
    fx:{movePct:fx?pct(fx.factor):null,dataOk:!!fx,fallback:!fx,sourceAt:iso(fx?.sourceAt),ageSec:fx?now-fx.sourceAt:null},
    items,sourceSummary:{
      requestedSymbols:symbols.size,chartFailures:Object.keys(errors).length,
      dailyFailures:Object.keys(dailyResult.errors).length,holdingsFailures:Object.keys(holdingsResult.errors).length
    },
    disclaimer:'종가 기준 추정과 편입 수량을 시가로 평가한 1좌당 자산 추정치를 제공합니다.'
  };
  if (debug) result.debug = {
    chartRange:range,symbols:[...symbols],chartErrors:errors,chartCache:cache,
    dailyErrors:dailyResult.errors,holdingsErrors:holdingsResult.errors,
    latestBySymbol:Object.fromEntries([...symbols].map(symbol=>[symbol,iso(charts[symbol]?.at(-1)?.t)])),
    krxCandidates:K.candidates,cacheStats:cacheStats()
  };
  return result;
}

module.exports = {buildEstimate,estimateItem,estimatePortfolio,usableHoldings,symbolSet,VERSION,SAFE_LAG_SEC};
