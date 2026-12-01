const {equityHours, krxCloseMinutes} = require('./calendar');

const CFG = [
  {code:'360200', name:'ACE 미국S&P500', type:'future', primary:'ES=F', modelLabel:'S&P500 선물', confidence:'high'},
  {code:'381180', name:'TIGER 미국필라델피아반도체나스닥', type:'equity', primary:'SOXQ', future:'NQ=F', moveScale:0.75, modelLabel:'SOXQ + NQ 보정 ×0.75', confidence:'medium'},
  {code:'381170', creationUnit:50000, name:'TIGER 미국테크TOP10 INDXX', type:'basket', primary:'QQQ', future:'NQ=F', modelLabel:'TIGER 공시 편입 비중', confidence:'medium'},
  {code:'481190', creationUnit:50000, name:'SOL 미국테크TOP10', type:'basket', primary:'QQQ', future:'NQ=F', modelLabel:'SOL 공시 편입 비중', confidence:'medium'},
  {code:'487230', creationUnit:50000, name:'KODEX 미국AI전력핵심인프라', type:'basket', primary:'PAVE', future:'NQ=F', moveScale:0.80, modelLabel:'KODEX 공시 편입 비중 ×0.80', confidence:'medium'},
  {code:'0183J0', creationUnit:50000, name:'TIGER 미국우주테크', type:'basket', primary:'ARKX', future:'NQ=F', backupFuture:'RTY=F', modelLabel:'우주테크 공시 편입 비중', confidence:'medium'},
  {code:'0072R0', name:'TIGER KRX금현물', type:'timed', primary:'GC=F', moveScale:0.80, modelLabel:'국제금 × 환율 ×0.80', confidence:'medium'}
];

const num = v => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string') return null;
  const n = +v.replace(/[^0-9.+-]/g, '');
  return Number.isFinite(n) ? n : null;
};

function kstParts(date = new Date()) {
  const d = new Date(date.getTime() + 9 * 3600e3);
  return {y:d.getUTCFullYear(), m:d.getUTCMonth()+1, d:d.getUTCDate(), h:d.getUTCHours(), mi:d.getUTCMinutes()};
}
function epochKst(y,m,d,h,mi=0) { return Date.UTC(y,m-1,d,h-9,mi)/1000; }
function dateKey(y,m,d) { return `${y}-${String(m).padStart(2,'0')}-${String(d).padStart(2,'0')}`; }
function parseRowDate(r) {
  const s = String(r?.localTradedAt || r?.tradeDate || r?.date || r?.businessDay || '');
  const m = s.match(/(20\d{2})[-.]?(\d{2})[-.]?(\d{2})/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}
function rowClose(r) {
  return [r?.closePrice, r?.close, r?.nowVal, r?.currentPrice].map(num).find(x => x > 0) || null;
}
function selectKrxReference(rows, now = new Date()) {
  const k = kstParts(now), today = dateKey(k.y,k.m,k.d);
  const afterClose = (k.h * 60 + k.mi) >= krxCloseMinutes(today) + 5;
  const dates = rows.filter(rowClose).map(parseRowDate).filter(Boolean)
    .filter(d => afterClose ? d <= today : d < today).sort().reverse();
  if (!dates[0]) return null;
  const [y,m,d] = dates[0].split('-').map(Number);
  const closeMinutes = krxCloseMinutes(dates[0]);
  return {date:dates[0], t:epochKst(y,m,d,Math.floor(closeMinutes/60),closeMinutes%60), source:'naver'};
}
function selectKrxReferenceConsensus(rowsByCode, now = new Date()) {
  const candidates = Object.entries(rowsByCode || {}).map(([code,rows]) => {
    const ref = selectKrxReference(Array.isArray(rows) ? rows : [], now);
    return ref ? {...ref, code} : null;
  }).filter(Boolean);
  if (!candidates.length) return null;
  const counts = new Map();
  for (const c of candidates) counts.set(c.date, (counts.get(c.date) || 0) + 1);
  const chosenDate = [...counts.entries()].sort((a,b) => b[1]-a[1] || b[0].localeCompare(a[0]))[0][0];
  const chosen = candidates.find(c => c.date === chosenDate);
  return {date:chosen.date,t:chosen.t,source:'naver-consensus',votes:counts.get(chosenDate),total:candidates.length,candidates:Object.fromEntries(candidates.map(c => [c.code,c.date]))};
}
function findExactClose(rows, date) {
  const r = (rows || []).find(x => parseRowDate(x) === date), v = rowClose(r);
  return v ? {v, date, source:'naver'} : null;
}
function latestAtOrBefore(points, t) {
  for (let i=(points?.length || 0)-1;i>=0;i--) if (points[i].t <= t) return points[i];
  return null;
}
function ratioLatest(points, anchorT, targetT, startMaxLagSec=90*60) {
  const start=latestAtOrBefore(points,anchorT), end=latestAtOrBefore(points,targetT);
  if (!start?.p || !end?.p || end.t < anchorT) return null;
  if (anchorT-start.t > startMaxLagSec) return null;
  return {factor:end.p/start.p,start,end,sourceAt:end.t,ageSec:Math.max(0,targetT-end.t)};
}
function marketSession(t) {
  const h = equityHours(t);
  let code = 'OVERNIGHT', label = '미국 주식 장외 시간';
  if (h.closed) { code = 'CLOSED'; label = '미국 주식 휴장'; }
  else if (h.minute >= 4*60 && h.minute < 9*60+30) { code = 'PRE'; label = '미국 프리마켓'; }
  else if (h.minute >= 9*60+30 && h.minute < h.regularEnd) { code = 'REG'; label = '미국 정규장'; }
  else if (h.minute >= h.regularEnd && h.minute < h.lateEnd) { code = 'POST'; label = '미국 애프터마켓'; }
  return {code,label,et:h.et,calendarAware:h.calendarAware};
}

function regularCloseBefore(points, anchorT) {
  let session = equityHours(anchorT);
  for (let days = 1; session.closed || (session.date === equityHours(anchorT).date && session.minute < session.regularEnd); days++) {
    session = equityHours(anchorT - days*86400);
  }
  for (let i = points.length-1; i >= 0; i--) {
    const bar = points[i];
    if (bar.t > anchorT) continue;
    const h = equityHours(bar.t);
    if (h.date < session.date) break;
    if (h.date === session.date && h.minute <= session.regularEnd && h.minute >= session.regularEnd-30) return bar;
  }
  return null;
}

function fairEquity(eqPoints, futurePoints, anchorT, targetT) {
  const cur = latestAtOrBefore(eqPoints,targetT);
  if (!cur) return null;

  // A stock that has not traded since the Korean close has no new stock return.
  if (cur.t <= anchorT) {
    const futures = ratioLatest(futurePoints,anchorT,targetT);
    return futures ? {factor:futures.factor, mode:'future-only', equityAt:cur.t, futureAt:futures.sourceAt} : null;
  }

  const directAnchor = latestAtOrBefore(eqPoints,anchorT);
  const sameTime = directAnchor && anchorT-directAnchor.t <= 15*60;
  const reference = sameTime ? directAnchor : regularCloseBefore(eqPoints,anchorT);
  if (!reference) return null;

  let factor = cur.p/reference.p;
  let adjustFailed = false, futureAt = null;
  if (!sameTime) {
    const fr = latestAtOrBefore(futurePoints,reference.t);
    const fa = latestAtOrBefore(futurePoints,anchorT);
    if (fr && reference.t-fr.t <= 15*60 && fa && anchorT-fa.t <= 30*60) factor /= fa.p/fr.p;
    else adjustFailed = true;
  }
  if (targetT-cur.t >= 5*60) {
    const fc = latestAtOrBefore(futurePoints,cur.t);
    const ft = latestAtOrBefore(futurePoints,targetT);
    if (fc && cur.t-fc.t <= 15*60 && ft && ft.t > cur.t) {
      factor *= ft.p/fc.p;
      futureAt = ft.t;
    }
  }
  return {factor,adjustFailed,equityAt:cur.t,futureAt,mode:futureAt?'equity+future':'equity'};
}

function classifyQuality({dataOk,ageSec,fxFallback,adjustFailed,proxy,estimated}) {
  if (!dataOk) return {quality:'unavailable',label:'추정 보류'};
  const labels = [];
  if (ageSec > 30*60) labels.push('이전 시세');
  if (proxy) labels.push('대체 지표');
  if (estimated) labels.push('선물 보정');
  if (fxFallback) labels.push('환율 미반영');
  if (adjustFailed) labels.push('기준가 보정 누락');
  return {
    quality:fxFallback||adjustFailed?'partial':ageSec>30*60?'stale':proxy?'proxy':'delayed',
    label:labels.join(' · ') || '지연 시세'
  };
}
function applyMoveScale(factor, scale=1) {
  if (!Number.isFinite(factor)) return null;
  const s=Number.isFinite(scale) ? scale : 1;
  return 1 + (factor - 1) * s;
}
function pct(f) { return (f - 1) * 100; }
module.exports={CFG,num,kstParts,epochKst,dateKey,parseRowDate,rowClose,selectKrxReference,selectKrxReferenceConsensus,findExactClose,latestAtOrBefore,ratioLatest,marketSession,regularCloseBefore,fairEquity,classifyQuality,applyMoveScale,pct};
