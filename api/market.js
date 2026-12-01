const memory = new Map();
const stats = {hit:0, miss:0, stale:0, error:0};
async function fetchJson(url, {headers={}, timeoutMs=4500}={}) {
  const c=new AbortController(), timer=setTimeout(()=>c.abort(),timeoutMs);
  try {
    const r=await fetch(url,{headers:{'User-Agent':'Mozilla/5.0 ETF-Night-Watch/1.4','Accept':'application/json,text/plain,*/*',...headers},signal:c.signal});
    if (!r.ok) throw Error(`HTTP ${r.status}`);
    return await r.json();
  } finally { clearTimeout(timer); }
}
async function cached(key, loader, {ttlMs, staleMs}) {
  const now=Date.now(), old=memory.get(key);
  if (old && now-old.savedAt <= ttlMs) {stats.hit++;return {value:old.value,cache:'hit',savedAt:old.savedAt};}
  try {
    const value=await loader(); memory.set(key,{value,savedAt:now}); stats.miss++;
    return {value,cache:'miss',savedAt:now};
  } catch(e) {
    if (old && now-old.savedAt <= staleMs) {stats.stale++;return {value:old.value,cache:'stale',savedAt:old.savedAt,warning:e.message};}
    stats.error++; throw e;
  }
}
async function daily(code) {
  const url=`https://m.stock.naver.com/api/stock/${encodeURIComponent(code)}/price?pageSize=14&page=1`;
  return cached(`naver:${code}`,async()=>{
    const j=await fetchJson(url,{timeoutMs:3500,headers:{Referer:`https://m.stock.naver.com/domestic/stock/${code}/total`}});
    return Array.isArray(j)?j:(j.priceInfos||j.prices||j.result||j.items||[]);
  },{ttlMs:5*60e3,staleMs:24*3600e3});
}
const BAR_SEC = 5*60;

function completedBars(result) {
  const close = result.indicators?.quote?.[0]?.close || [];
  return (result.timestamp||[]).flatMap((start,i) => {
    const p = close[i];
    // Off-grid points may be the provider's current quote appended to the series.
    return Number.isInteger(start) && start % BAR_SEC === 0 && Number.isFinite(p) && p > 0
      ? [{t:start+BAR_SEC,p}] : [];
  });
}

function parseHoldings(rows) {
  if (!Array.isArray(rows) || !rows.length) throw Error('No disclosed holdings');
  const date = rows[0].referenceDate, weights = {}, quantities = {};
  if (!/^20\d{2}-\d{2}-\d{2}$/.test(date)) throw Error('Invalid holdings date');

  let complete = Number(rows[0].componentCount) === rows.length;
  let cashKrw = 0, disclosedKrw = 0, hasCash = false;
  for (const row of rows) {
    const evaluation = row.evalAmount == null || row.evalAmount === '' ? NaN : Number(row.evalAmount);
    if (row.referenceDate !== date || !Number.isFinite(evaluation)) complete = false;
    if (row.referenceDate !== date) continue;
    if (Number.isFinite(evaluation)) disclosedKrw += evaluation;
    if (row.componentMarketType === '0' && row.componentName === '원화현금' && Number.isFinite(evaluation)) {
      cashKrw += evaluation;
      hasCash = true;
      continue;
    }
    if (row.componentMarketType !== '2') {
      complete = false;
      continue;
    }
    const symbol = /^([A-Z][A-Z0-9]{0,9})(?:\.(?:O|N|K|A|P))?$/.exec(row.componentReutersCode)?.[1];
    const weight = Number(row.weight)/100;
    const quantity = Number(row.cuUnitQuantity);
    if (symbol && weight>0 && weight<=1) weights[symbol] = (weights[symbol]||0)+weight;
    if (symbol && Number.isFinite(quantity) && quantity>0 && evaluation>0) {
      quantities[symbol] = (quantities[symbol]||0)+quantity;
    } else {
      complete = false;
    }
  }
  const total = Object.values(weights).reduce((a,b)=>a+b,0);
  if (total < 0.70 || total > 1.02 || Object.keys(weights).length > 12) throw Error('Incomplete holdings');
  // Weight-only estimates can still run when the disclosure cannot price a complete creation unit.
  if (!complete || !hasCash || disclosedKrw<=0) return {date,weights};
  return {date,weights,portfolio:{quantities,cashKrw,disclosedKrw}};
}

async function loadHoldings(codes) {
  const holdings = {}, errors = {};
  await Promise.all(codes.map(async code => {
    try {
      const url = `https://stock.naver.com/api/domestic/detail/${encodeURIComponent(code)}/ETFComponent?startIdx=0&pageSize=20`;
      const result = await cached(`holdings:${code}`,async()=>parseHoldings(await fetchJson(url,{timeoutMs:3500})),{ttlMs:3600e3,staleMs:5*86400e3});
      holdings[code] = {...result.value,source:result.cache==='stale'?'cache':'naver'};
      if (result.warning) errors[code] = result.warning;
    } catch (e) { errors[code] = e.message; }
  }));
  return {holdings,errors};
}

async function chart(symbol, range='5d') {
  const url=`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=5m&range=${range}&includePrePost=true&events=div%2Csplits`;
  return cached(`yahoo:${symbol}:${range}`,async()=>{
    const j=await fetchJson(url,{timeoutMs:4500}), r=j.chart?.result?.[0];
    if (!r) throw Error(`Yahoo ${symbol}: no result`);
    if (symbol !== 'KRW=X' && r.meta?.currency !== 'USD') throw Error(`Yahoo ${symbol}: non-USD quote`);
    const points=completedBars(r);
    if (!points.length) throw Error(`Yahoo ${symbol}: no points`);
    return points;
  },{ttlMs:45e3,staleMs:24*3600e3});
}
async function loadDailies(codes) {
  const rows={},errors={},cache={};
  await Promise.all(codes.map(async code=>{try{const x=await daily(code);rows[code]=x.value;cache[code]=x.cache;if(x.warning)errors[code]=`stale-cache: ${x.warning}`;}catch(e){rows[code]=[];errors[code]=e.message;}}));
  return {rows,errors,cache};
}
async function loadCharts(symbols, range='5d', concurrency=6) {
  const arr=[...symbols],charts={},errors={},cache={},cursor={i:0};
  const workers=Array.from({length:Math.min(concurrency,arr.length)},async()=>{for(;;){const i=cursor.i++;if(i>=arr.length)return;const symbol=arr[i];try{const x=await chart(symbol,range);charts[symbol]=x.value;cache[symbol]=x.cache;if(x.warning)errors[symbol]=`stale-cache: ${x.warning}`;}catch(e){charts[symbol]=null;errors[symbol]=e.message;}}});
  await Promise.all(workers); return {charts,errors,cache};
}
function cacheStats(){return {...stats,entries:memory.size};}
module.exports={daily,chart,completedBars,parseHoldings,loadHoldings,loadDailies,loadCharts,cacheStats};
