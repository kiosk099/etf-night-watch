const number = new Intl.NumberFormat('ko-KR', {maximumFractionDigits: 0});
const clock = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric', hour: '2-digit',
  minute: '2-digit', hourCycle: 'h23'
});
const shortClock = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
});
const issuers = {TIGER: 'TG', ACE: 'ACE', SOL: 'SOL', KODEX: 'KX'};
const elements = Object.fromEntries([
  'updated', 'refresh', 'session', 'average', 'fx-move', 'fx-time', 'basis-date',
  'coverage', 'status', 'cards', 'validation', 'version'
].map(id => [id, document.getElementById(id)]));
const filters = document.querySelector('.filters');
const filterButtons = [...filters.querySelectorAll('button')];
let selected = 'all';
let receivedData = false;

function escapeHtml(value) {
  const entities = {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'};
  return String(value ?? '').replace(/[&<>"']/g, char => entities[char]);
}

function formatTime(value, formatter = clock) {
  const date = value ? new Date(value) : null;
  return date && Number.isFinite(date.getTime()) ? formatter.format(date) : '—';
}

function percent(value) {
  return Number.isFinite(value) ? (value > 0 ? '+' : '') + value.toFixed(2) + '%' : '—';
}

function tone(value) {
  return value > 0 ? 'up' : value < 0 ? 'dn' : '';
}

function price(value) {
  return Number.isFinite(value) ? number.format(value) + '원' : '—';
}

function valuation(label, value, movement, subtitle, asset = false) {
  const amount = Number.isFinite(value) ? number.format(value) + '<span>원</span>' : '—';
  return `<div class="quote${asset ? ' asset' : ''}">
    <span class="quote-label">${label}</span>
    <strong class="quote-price">${amount}</strong>
    <span class="quote-sub"><strong class="${tone(movement)}">${percent(movement)}</strong> ${subtitle}</span>
  </div>`;
}

function metric(label, value, trend = '') {
  return `<div class="metric"><dt>${label}</dt><dd class="${trend}">${value}</dd></div>`;
}

function detail(label, value) {
  return `<div class="detail-row"><dt>${label}</dt><dd>${escapeHtml(value)}</dd></div>`;
}

function card(item, validation, expanded) {
  const asset = item.asset;
  const issuer = item.name.split(' ')[0];
  const review = validation?.byCode?.[item.code];
  const testError = review ? `${review.maePct.toFixed(2)}% · ${review.samples}일` : '—';
  const assetDelta = asset && item.marketClose ? (asset.value / item.marketClose - 1) * 100 : null;
  const model = item.mode === 'basket-fallback' ? '대체 ETF로 추정' : item.modelLabel;
  const holdingSource = item.holdingsSource === 'naver' ? '' : ' (저장본)';
  const category = item.supportsAssetEstimate ? 'asset' : 'close';
  const summaryTime = item.asOfAt ? formatTime(item.asOfAt) : '기준 시세 없음';
  const detailRows = [
    detail('종가 기준 계산 방식', model),
    item.equityAt && detail('기초 주식 시세', formatTime(item.equityAt)),
    item.futureAt && detail('선물 시세', formatTime(item.futureAt)),
    detail('종가 추정에 반영한 환율', item.fxAt ? formatTime(item.fxAt) : '미반영'),
    item.holdingsDate && detail('편입 공시 기준일', item.holdingsDate + holdingSource),
    Number.isFinite(item.coverage) && detail('종가 추정에 반영한 비중', Math.round(item.coverage * 100) + '%'),
    asset && detail('자산가 계산에 사용한 환율', formatTime(asset.asOfAt)),
    asset && detail('가장 오래된 편입종목 시세', formatTime(asset.oldestQuoteAt)),
    item.supportsAssetEstimate && !asset && detail('자산가', '편입 수량 또는 시세 미확인'),
    detail('종가 방식 검증 평균 오차', testError)
  ].filter(Boolean).join('');

  return `<article class="card" data-code="${escapeHtml(item.code)}" data-category="${category}">
    <div class="card-header">
      <div class="identity">
        <span class="fund-icon ${escapeHtml(issuer.toLowerCase())}" aria-hidden="true">${escapeHtml(issuers[issuer] ?? issuer)}</span>
        <div><span class="ticker">${escapeHtml(item.code)}</span><h3>${escapeHtml(item.name)}</h3></div>
      </div>
      <span class="badge${item.quality === 'delayed' ? '' : ' is-caution'}" title="종가 기준 추정가의 시세 상태">${escapeHtml(item.qualityLabel)}</span>
    </div>
    <div class="valuation${item.supportsAssetEstimate ? '' : ' single'}">
      ${item.supportsAssetEstimate ? valuation('편입 종목 기준 자산가', asset?.value, assetDelta, '국내 종가 대비', true) : ''}
      ${valuation('종가 기준 추정가', item.estimate, item.expectedMovePct, '국내 종가 대비')}
    </div>
    <dl class="metrics">
      ${metric('KRX 종가', price(item.marketClose))}
      ${metric('기초자산 변동', percent(item.underlyingMovePct), tone(item.underlyingMovePct))}
      ${metric('환율 변동', percent(item.fxMovePct), tone(item.fxMovePct))}
    </dl>
    <details class="card-details"${expanded ? ' open' : ''}>
      <summary>계산 정보 <span>종가 방식 · ${summaryTime}</span></summary>
      <dl>${detailRows}</dl>
    </details>
  </article>`;
}

function applyFilter() {
  let visible = 0;
  for (const item of elements.cards.querySelectorAll('.card')) {
    item.hidden = selected !== 'all' && item.dataset.category !== selected;
    if (!item.hidden) visible++;
  }
  elements.cards.querySelector('.empty').hidden = visible > 0;
  for (const button of filterButtons) {
    button.setAttribute('aria-pressed', String(button.dataset.filter === selected));
  }
}

function setMovement(element, value) {
  element.textContent = percent(value);
  element.className = tone(value);
}

function render(data) {
  const usable = data.items.filter(item => item.dataOk && Number.isFinite(item.expectedMovePct));
  const avg = usable.length ? usable.reduce((sum, item) => sum + item.expectedMovePct, 0) / usable.length : null;
  setMovement(elements.average, avg);
  setMovement(elements['fx-move'], data.fx?.movePct);
  elements['fx-time'].textContent = data.fx?.sourceAt ? formatTime(data.fx.sourceAt) + ' 시세' : '환율 시세 없음';
  elements['basis-date'].textContent = data.krxCloseDate;
  elements.coverage.textContent = `${usable.length}/${data.items.length}종 추정`;
  elements.session.textContent = data.session.label;
  elements.session.parentElement.classList.toggle('is-closed', ['CLOSED', 'OVERNIGHT'].includes(data.session.code));
  elements.updated.textContent = `갱신 ${formatTime(data.generatedAt, shortClock)} KST`;

  const opened = new Set([...elements.cards.querySelectorAll('.card:has(details[open])')].map(node => node.dataset.code));
  const focused = document.activeElement?.matches('.card-details > summary')
    ? document.activeElement.closest('.card').dataset.code : null;
  elements.cards.innerHTML = data.items.map(item => card(item, data.validation, opened.has(item.code))).join('')
    + '<p class="empty" hidden>이 조건에 해당하는 ETF가 없습니다.</p>';
  const assetCount = data.items.filter(item => item.supportsAssetEstimate).length;
  const counts = {all: data.items.length, asset: assetCount, close: data.items.length - assetCount};
  for (const button of filterButtons) {
    button.querySelector('span').textContent = counts[button.dataset.filter];
  }
  filters.hidden = false;
  applyFilter();
  if (focused) {
    const match = [...elements.cards.querySelectorAll('.card')].find(node => node.dataset.code === focused);
    match?.querySelector('summary').focus({preventScroll: true});
  }

  const review = data.validation;
  elements.validation.textContent = review
    ? `검증 기간 ${review.first}~${review.last} (${review.days}거래일). 국내 종가 기준 오전 8:50 추정치와 실제 시초가를 비교했습니다. ${review.holdingsDate} 공시 비중을 적용했습니다.`
    : '';
  elements.version.textContent = data.version ? 'v' + data.version : '';
}

async function load() {
  if (elements.refresh.disabled) return;
  elements.refresh.disabled = true;
  try {
    const response = await fetch('/api/estimate');
    const data = await response.json();
    if (!response.ok || !Array.isArray(data.items)) throw Error('Estimate unavailable');
    render(data);
    receivedData = true;
    elements.status.hidden = true;
    elements.status.classList.remove('is-error');
  } catch {
    elements.status.hidden = false;
    elements.status.classList.add('is-error');
    elements.status.textContent = receivedData
      ? '새 시세를 불러오지 못했습니다. 직전 조회 결과를 표시합니다.'
      : '시세를 불러오지 못했습니다. 새로고침으로 다시 시도해 주세요.';
  } finally {
    elements.refresh.disabled = false;
  }
}

filters.addEventListener('click', event => {
  const button = event.target.closest('button[data-filter]');
  if (!button) return;
  selected = button.dataset.filter;
  applyFilter();
});
elements.refresh.addEventListener('click', load);
load();
setInterval(load, 60000);
