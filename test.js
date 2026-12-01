const assert = require('node:assert/strict');
const {CFG,selectKrxReference,selectKrxReferenceConsensus,findExactClose,ratioLatest,marketSession,regularCloseBefore,fairEquity,classifyQuality,applyMoveScale} = require('./api/core');
const {completedBars,parseHoldings} = require('./api/market');
const {estimateItem,estimatePortfolio,usableHoldings,symbolSet,SAFE_LAG_SEC} = require('./api/engine');
const snapshots = require('./api/holdings.json');
const t = date => Date.parse(date)/1000;
const near = (a,b) => assert(Math.abs(a-b)<1e-10,`${a} should be near ${b}`);

const rows = [
  {localTradedAt:'2026-09-18',closePrice:'7,700'},
  {localTradedAt:'2026-09-17',closePrice:'7,585'}
];
assert.equal(selectKrxReference(rows,new Date('2026-09-18T11:00Z')).date,'2026-09-18');
assert.equal(selectKrxReference(rows,new Date('2026-09-18T05:00Z')).date,'2026-09-17');
const consensus = selectKrxReferenceConsensus({a:rows,b:rows,c:rows.slice(1)},new Date('2026-09-18T11:00Z'));
assert.equal(consensus.votes,2);
assert.equal(consensus.total,3);
assert.equal(findExactClose(rows,'2026-09-18').v,7700);
assert.equal(findExactClose(rows,'2026-09-15'),null);
const csatRows = [{localTradedAt:'2026-11-19',closePrice:'100'},{localTradedAt:'2026-11-18',closePrice:'99'}];
assert.equal(selectKrxReference(csatRows,new Date('2026-11-19T07:00Z')).date,'2026-11-18');
assert.equal(selectKrxReference(csatRows,new Date('2026-11-19T07:35Z')).t,t('2026-11-19T07:30Z'));

const thanksgiving = t('2026-11-26T18:00Z');
const earlyClose = t('2026-11-27T18:00Z');
const wednesday = t('2026-11-25T21:00Z');
const mondayAnchor = t('2026-11-30T06:30Z');
assert.equal(marketSession(thanksgiving).code,'CLOSED');
assert.equal(marketSession(earlyClose-60).code,'REG');
assert.equal(marketSession(earlyClose).code,'POST');
assert.equal(marketSession(t('2026-11-27T22:30Z')).code,'OVERNIGHT');
const points = [{t:wednesday,p:100},{t:earlyClose,p:102},{t:earlyClose+300,p:105}];
assert.equal(regularCloseBefore(points,mondayAnchor).t,earlyClose);
assert.equal(regularCloseBefore(points.slice(0,1),mondayAnchor),null);
assert.equal(regularCloseBefore(points,thanksgiving).t,wednesday);

const bar = t('2026-12-01T23:00Z');
assert.deepEqual(completedBars({
  timestamp:[bar,bar+300,bar+311],
  indicators:{quote:[{close:[100,null,105]}]}
}),[{t:bar+300,p:100}]);
assert.equal(ratioLatest([{t:bar+300,p:100}],bar,bar+600),null);
assert.equal(ratioLatest([{t:bar-300,p:100}],bar,bar+600),null);

const anchor = t('2026-09-18T06:30Z');
const priorClose = t('2026-09-17T20:00Z');
const end = t('2026-09-18T11:00Z');
const equity = [{t:priorClose,p:100},{t:end-300,p:102}];
const future = [{t:priorClose,p:100},{t:anchor,p:101},{t:end-300,p:102},{t:end,p:103}];
const estimate = fairEquity(equity,future,anchor,end);
near(estimate.factor,(1.02/1.01)*(103/102));
assert.equal(estimate.equityAt,end-300);
assert.equal(estimate.futureAt,end);
assert.equal(fairEquity(equity,null,anchor,end).adjustFailed,true);
near(fairEquity(equity.slice(0,1),future,anchor,end).factor,103/101);

const close = {v:100};
const start = t('2026-12-01T06:30Z');
const latest = t('2026-12-01T23:10Z');
const now = latest+600;
const charts = {
  'KRW=X':[{t:start,p:100},{t:latest,p:101}],
  'ES=F':[{t:start,p:100},{t:latest,p:102}],
  'GC=F':[{t:start,p:100},{t:latest-3600,p:104}]
};
const sp = estimateItem(CFG[0],close,null,charts,{t:start},latest,now);
assert.equal(sp.asOfAt,new Date(latest*1000).toISOString());
near(sp.expectedMovePct,3.02);
const gold = estimateItem(CFG.at(-1),close,null,charts,{t:start},latest,now);
assert.equal(gold.asOfLagSec,4200);
assert.equal(gold.fxMovePct,null);
assert.equal(gold.quality,'partial');
assert(gold.qualityLabel.includes('환율 미반영'));
assert.equal(sp.qualityLabel,'지연 시세');
assert.equal(classifyQuality({dataOk:true,ageSec:1900}).quality,'stale');
near(applyMoveScale(1.02,0.75),1.015);
assert.equal(SAFE_LAG_SEC,600);

const asOf = t('2026-12-02T00:00Z');
assert.equal(usableHoldings('0183J0',null,asOf).source,'snapshot');
assert.equal(usableHoldings('0183J0',null,t('2026-12-20T00:00Z')),null);
assert(symbolSet(snapshots).has('SPCX'));
assert.notDeepEqual(snapshots['381170'].weights,snapshots['481190'].weights);
assert.deepEqual(parseHoldings([
  {referenceDate:'2026-12-02',weight:'98',componentReutersCode:'AAPL.O',componentMarketType:'2'},
  {referenceDate:'2026-12-02',weight:'2',componentReutersCode:null,componentMarketType:'0'}
]), {date:'2026-12-02',weights:{AAPL:0.98}});
assert.throws(()=>parseHoldings([{referenceDate:'2026-12-02',weight:'10',componentReutersCode:'AAPL.O',componentMarketType:'2'}]));
const testBasket = {code:'TEST',type:'basket',primary:'QQQ',future:'NQ=F'};
const held = {date:'2026-12-02',weights:{A:0.81,B:0.18}};
const basket = estimateItem(testBasket,close,held,{
  'NQ=F':future,A:equity,QQQ:equity,'KRW=X':future
},{t:anchor},end,end+600);
assert.equal(basket.mode,'basket');
assert.equal(basket.coverage,0.81);
assert.equal(basket.quality,'proxy');
const fallback = estimateItem(testBasket,close,held,{'NQ=F':future,QQQ:equity,'KRW=X':future},{t:anchor},end,end+600);
assert.equal(fallback.mode,'basket-fallback');
assert.equal(fallback.coverage,0);

const assetDate = '2026-12-02';
const assetRows = [
  {referenceDate:assetDate,componentCount:'3',weight:'60',componentReutersCode:'AAPL.O',
    componentMarketType:'2',cuUnitQuantity:'20',evalAmount:'6000000'},
  {referenceDate:assetDate,componentCount:'3',weight:'35',componentReutersCode:'MSFT.O',
    componentMarketType:'2',cuUnitQuantity:'10',evalAmount:'3500000'},
  {referenceDate:assetDate,componentCount:'3',weight:'5',componentReutersCode:null,
    componentMarketType:'0',componentName:'원화현금',evalAmount:'500000'}
];
const assetHoldings = parseHoldings(assetRows);
const k = {date:'2026-12-01'};
const assetCharts = {
  AAPL:[{t:latest-600,p:220},{t:latest+300,p:999}],
  MSFT:[{t:latest-300,p:330}],
  'KRW=X':[{t:latest,p:1400}]
};
const asset = estimatePortfolio({creationUnit:1000},assetHoldings,assetCharts,k,latest+300);
assert.equal(asset.value,11280);
assert.equal(asset.disclosedValue,10000);
assert.equal(asset.asOfAt,new Date(latest*1000).toISOString());
assert.equal(asset.oldestQuoteAt,new Date((latest-600)*1000).toISOString());
assert.equal(estimatePortfolio({creationUnit:1000},assetHoldings,{...assetCharts,MSFT:[]},k,latest),null);
assert.equal(estimatePortfolio({creationUnit:1000},assetHoldings,assetCharts,{date:'2026-12-03'},latest),null);
assert.equal(estimatePortfolio({creationUnit:1000},assetHoldings,assetCharts,k,latest+5*86400),null);
assert.equal(parseHoldings(assetRows.slice(0,2)).portfolio,undefined);
assert.equal(parseHoldings([
  ...assetRows.slice(0,2),{...assetRows[2],componentName:'달러현금'}
]).portfolio,undefined);

console.log('all tests passed');
