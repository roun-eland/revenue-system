// 로운 홈 — 브랜드 점수판 (v2). 핵심 지표만: 매출(현재월 예상매출·동일매장 성장율) → 원가(현재월 누적 원가율) →
// 생산성(현재월 누적 인건비율·생산성) → 고객(최근 7일). 각 카드의 계산식은 해당 화면과 같다.
// ⚠ 복제본 주의: 매출 = sales.js renderBrand·sameStoreGrowth, 생산성 = ot.js otMtdRows·staffFor, 원가 = app.js loadCostTrend.
//   그쪽 계산을 바꾸면 여기도 같이 바꿀 것 (숫자가 화면마다 달라지지 않게).

const SUPABASE_URL = 'https://mnqgqgwdoztdbdyhjqyo.supabase.co';
const SUPABASE_KEY = 'sb_publishable_V7ZsNdBMXGHxodVvI6mOTw_MB8PapC2';
const sb = supabase.createClient(SUPABASE_URL, SUPABASE_KEY);
const $ = id => document.getElementById(id);
const esc = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const won = n => Math.round(n).toLocaleString('ko-KR');
const eok1 = n => (n / 1e8).toFixed(1) + '억';
const sgn = (v, d = 1) => (v >= 0 ? '+' : '') + v.toFixed(d);

// ---------- 날짜 헬퍼 ----------
const dObj = s => new Date(s + 'T00:00:00');
const dStr = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const addD = (s, n) => { const d = dObj(s); d.setDate(d.getDate() + n); return dStr(d); };
const daysIn = ym => { const [y, m] = ym.split('-').map(Number); return new Date(y, m, 0).getDate(); };
const monthDates = ym => Array.from({ length: daysIn(ym) }, (_, i) => `${ym}-${String(i + 1).padStart(2, '0')}`);
const shiftYm = (ym, n) => { const [y, m] = ym.split('-').map(Number); const t = y * 12 + (m - 1) + n; return `${Math.floor(t / 12)}-${String(t % 12 + 1).padStart(2, '0')}`; };
const endExclusive = ym => `${shiftYm(ym, 1)}-01`;
const TODAY = dStr(new Date());
const CUR_YM = TODAY.slice(0, 7);

let isPlanner = false;

async function init() {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) { location.replace('../'); return; }
  $('loginView').hidden = true; $('appView').hidden = false;
  $('whoEmail').textContent = session.user.email;
  let role = 'planner';
  try {
    const { data } = await sb.from('ot_profiles').select('role').eq('user_id', session.user.id).maybeSingle();
    if (data && data.role) role = data.role;
  } catch (e) { /* 무시 */ }
  isPlanner = role === 'planner';
  $('roleChip').textContent = isPlanner ? '기획자' : '매장 관리자';
  renderCards();
}
$('logoutBtn').onclick = async () => { await sb.auth.signOut(); location.replace('../'); };

// ---------- 카드 공통 ----------
const metric = (label, value, sub, color) => `<div class="m"><div class="ml">${label}</div><div class="mv" style="${color ? 'color:' + color : ''}">${value}</div><div class="ms">${sub || ''}</div></div>`;
const card = (href, title, sub, body, foot) => `<a class="hcard" href="${href}"><div class="t">${title}<span>${sub}</span></div><div class="mrow">${body}</div><div class="f">${foot}</div></a>`;
const pending = (href, title, sub) => card(href, title, sub, '<div class="m"><div class="mv" style="color:var(--muted2);font-size:18px">불러오는 중…</div></div>', '');
const failed = (href, title, sub, e) => card(href, title, sub, '<div class="m"><div class="mv" style="color:var(--crit);font-size:16px">불러오기 실패</div></div>', esc(e && e.message || e));
const noData = (href, title, sub, msg) => card(href, title, sub, `<div class="m"><div class="mv" style="color:var(--muted2);font-size:18px">자료 없음</div></div>`, msg);
function setCard(k, html) { const e = $('hc-' + k); if (e) e.innerHTML = html; }

function renderCards() {
  const defs = [
    ['sales', '../sales/', '매출', '현재월'],
    ['cost', '../cost/', '원가', '현재월 누적'],
    ['labor', '../labor/', '생산성', '현재월 누적'],
    ['voc', '../voc/', '고객', '최근 7일 리뷰']
  ];
  if (isPlanner) defs.push(['demand', '../demand/', '수요', '최근 승인 월간 리포트']); // demand_reports는 기획자만 읽을 수 있다
  $('homeCards').innerHTML = defs.map(([k, h, t, s]) => `<div id="hc-${k}" style="display:contents">${pending(h, t, s)}</div>`).join('');
  const jobs = [
    fillSales().catch(e => setCard('sales', failed('../sales/', '매출', '현재월', e))),
    fillCost().catch(e => setCard('cost', failed('../cost/', '원가', '현재월 누적', e))),
    fillLabor().catch(e => setCard('labor', failed('../labor/', '생산성', '현재월 누적', e))),
    fillVoc().catch(e => setCard('voc', failed('../voc/', '고객', '최근 7일 리뷰', e)))
  ];
  if (isPlanner) jobs.push(fillDemand().catch(e => setCard('demand', failed('../demand/', '수요', '최근 승인 월간 리포트', e))));
  // 월별 추이 그래프는 세 카드의 현재월 값이 정해진 뒤 그린다 (현재월 점은 카드와 같은 값)
  Promise.all(jobs).then(() => renderTrend()).catch(e => { $('trendNote').textContent = '추이 그래프를 불러오지 못했습니다: ' + (e && e.message || e); });
}
const TREND = { sales: null, cost: null, labor: {} }; // 카드가 채우는 현재월 값

// 수요: 기획자가 승인한 가장 최근 월간 리포트의 총평과 요점을 보여 준다 (승인 전 초안은 홈에 올리지 않는다)
async function fillDemand() {
  const { data, error } = await sb.from('demand_reports').select('ym,title,narrative,highlights,approved_at').eq('status', 'approved').order('ym', { ascending: false }).limit(1);
  if (error) throw error;
  const r = data && data[0];
  if (!r) { setCard('demand', noData('../demand/', '수요', '최근 승인 월간 리포트', '아직 승인된 월간 리포트가 없습니다. 수요 화면에서 초안을 검토·승인하세요.')); return; }
  const n = r.narrative || {};
  const bullets = ((n.summary && n.summary.length) ? n.summary : (r.highlights || [])).slice(0, 3);
  const head = n.headline || (r.highlights && r.highlights[0]) || r.title;
  setCard('demand', card('../demand/', '수요', `${r.ym} 월간 리포트`,
    `<div class="m" style="white-space:normal"><div class="ml">총평</div><div style="font-size:14px;font-weight:700;line-height:1.5;margin-top:2px">${esc(head)}</div></div>`,
    bullets.map(b => '· ' + esc(b)).join('<br>')));
}

// 1000행씩 나뉘는 조회를 순서대로 받으면 페이지 수만큼 서버 왕복을 기다린다. 첫 페이지를 받아 더 있으면 6페이지씩 동시에 받는다 (2026-12-18 속도 개선).
async function fetchRows(build, size = 1000) {
  const get = async i => { const { data, error } = await build().range(i * size, i * size + size - 1); if (error) throw error; return data || []; };
  const first = await get(0);
  if (first.length < size) return first;
  const acc = first.slice();
  for (let b = 1; ; b += 6) {
    const pages = await Promise.all([0, 1, 2, 3, 4, 5].map(k => get(b + k)));
    for (const p of pages) { acc.push(...p); if (p.length < size) return acc; }
  }
}

// 월 합계 RPC는 DB에서 몇 초 걸려 한 번만 부르고 결과를 같이 쓴다
let monthlyTotalsP = null;
const monthlyTotals = () => monthlyTotalsP || (monthlyTotalsP = sb.rpc('material_usage_monthly_totals').then(r => r));

// ================= 매출: 현재월 예상매출 · 동일매장 성장율 (sales.js renderBrand와 같은 계산) =================
const SF_PAST_HOLIDAYS = new Set(['2025-08-15', '2025-10-03', '2025-10-05', '2025-10-06', '2025-10-07',
  '2025-10-08', '2025-10-09', '2025-12-25', '2026-01-01', '2026-02-16', '2026-02-17', '2026-02-18',
  '2026-03-01', '2026-03-02', '2026-05-05', '2026-05-24', '2026-05-25', '2026-06-06', '2026-08-15', '2026-08-17']);
const isHolCmp = d => OT_HOLIDAYS.has(d) || SF_PAST_HOLIDAYS.has(d);

// 월초 기준 발행본: 해당 월에 발행한 것 중 가장 이른 버전. 없으면 월 시작 전 마지막 발행본 (발행일은 한국시간 기준)
function openingRunOf(runs, ym) {
  const list = runs.filter(r => r.ym === ym && r.kind === '확정').sort((a, b) => a.version - b.version);
  const kym = r => new Date(Date.parse(r.published_at) + 9 * 3600e3).toISOString().slice(0, 7);
  return list.find(r => kym(r) === ym) || list.filter(r => kym(r) < ym).pop() || list[0] || null;
}

async function fillSales() {
  const { data: runs, error } = await sb.from('sf_forecast_runs').select('ym,version,kind,published_at,daily').eq('kind', '확정').order('ym', { ascending: false }).order('version', { ascending: false });
  if (error) throw error;
  if (!runs || !runs.length) { setCard('sales', noData('../sales/', '매출', '현재월', '발행된 확정 예측이 없습니다.')); return; }
  if (typeof otApplyClosures === 'function') otApplyClosures(runs); // 폐점 매장은 폐점 이후 예측 0 (ot-seed.js)
  const run = runs.find(r => r.ym === CUR_YM) || runs[0];
  const ym = run.ym, dates = monthDates(ym);
  const open = openingRunOf(runs, ym);
  const py0 = addD(ym + '-01', -364);
  const [cur, prev] = await Promise.all([
    fetchRows(() => sb.from('ot_sales_daily').select('store_code,sales_date,total').gte('sales_date', ym + '-01').lt('sales_date', endExclusive(ym)).order('sales_date').order('store_code')),
    fetchRows(() => sb.from('ot_sales_daily').select('store_code,sales_date,total').gte('sales_date', py0).lt('sales_date', addD(endExclusive(ym), -364)).order('sales_date').order('store_code'))
  ]);
  const S = {};
  for (const r of [...cur, ...prev]) (S[r.store_code] || (S[r.store_code] = new Map())).set(r.sales_date, Number(r.total));
  let asOf = null;
  for (const r of cur) if (!asOf || r.sales_date > asOf) asOf = r.sales_date;
  let fcT = 0, landT = 0;
  for (const [code, f] of Object.entries(run.daily.stores)) {
    const m = S[code] || new Map();
    fcT += (open.daily.stores[code] || f).total;
    for (const d of dates) landT += (asOf && d <= asOf) ? (m.get(d) || 0) : (f.daily[d] || 0);
  }
  // 동일매장 성장율: 전년 -364일(같은 요일), 양쪽 모두 영업 실적이 있는 날짜쌍만, 어느 한쪽이 공휴일이면 제외
  let cs = 0, ps = 0, n = 0;
  if (asOf) {
    for (const code of Object.keys(OT_DATA)) {
      const m = S[code]; if (!m) continue;
      let c = 0, p = 0;
      for (let d = ym + '-01'; d <= asOf; d = addD(d, 1)) {
        const pd = addD(d, -364);
        if (isHolCmp(d) || isHolCmp(pd)) continue;
        const cv = m.get(d), pv = m.get(pd);
        if (cv > 0 && pv > 0) { c += cv; p += pv; }
      }
      if (c > 0 && p > 0) { cs += c; ps += p; n++; }
    }
  }
  const ssg = ps ? (cs / ps - 1) * 100 : null;
  const vs = fcT ? (landT / fcT - 1) * 100 : 0;
  const gcol = g => g < 0 ? 'var(--crit)' : g < 5 ? 'var(--warn)' : 'var(--good)';
  const body = metric('현재 예상 매출', eok1(landT), `월초 예측 대비 <b style="color:${vs >= 0 ? 'var(--good)' : 'var(--crit)'}">${sgn(vs)}%</b>`)
    + metric('동일매장 성장율', ssg == null ? '—' : sgn(ssg) + '%', ssg == null ? '실적 대기' : `전년 동기간 대비 · ${n}개점`, ssg == null ? '' : gcol(ssg));
  TREND.sales = { ym, landT };
  setCard('sales', card('../sales/?v=brand', '매출', `${+ym.slice(5)}월` + (asOf ? ` · 실적 ~${asOf.slice(5).replace('-', '/')}` : ''), body, '현재 예상 = 지난 날은 실적 + 남은 날은 확정 예측 · 성장율은 요일 맞춤·공휴일 제외'));
}

// ================= 원가: 현재월 누적 원가율 (app.js loadCostTrend와 같은 식: 자재 실사용액 ÷ 순매출(외형÷1.1)) =================
async function fillCost() {
  const { data: tot, error } = await monthlyTotals();
  if (error) throw error;
  const costBy = {};
  (tot || []).forEach(r => { const m = (r.usage_month || '').slice(0, 7); if (m) costBy[m] = (costBy[m] || 0) + (Number(r.total_amount) || 0); });
  const months = Object.keys(costBy).filter(m => m <= CUR_YM).sort();
  if (!months.length) { setCard('cost', noData('../cost/', '원가', '현재월 누적', '자재 사용량 데이터가 없습니다.')); return; }
  const ym = months[months.length - 1];
  const um = ym + '-01';
  const [a, b] = await Promise.all([
    sb.from('material_usage').select('period_start').eq('usage_month', um).order('period_start', { ascending: true }).limit(1),
    sb.from('material_usage').select('period_end').eq('usage_month', um).order('period_end', { ascending: false }).limit(1)
  ]);
  const from = a.data && a.data[0] && a.data[0].period_start, to = b.data && b.data[0] && b.data[0].period_end;
  if (!from || !to) { setCard('cost', noData('../cost/', '원가', '현재월 누적', '주차 정보를 찾지 못했습니다.')); return; }
  const pym = shiftYm(ym, -1);
  const [sales, psales] = await Promise.all([
    fetchRows(() => sb.from('store_sales').select('sales_total').gte('sales_date', from).lte('sales_date', to).order('id')),
    fetchRows(() => sb.from('store_sales').select('sales_total').gte('sales_date', pym + '-01').lt('sales_date', ym + '-01').order('id'))
  ]);
  const net = sales.reduce((t, r) => t + (Number(r.sales_total) || 0), 0) / 1.1;
  if (!net) { setCard('cost', noData('../cost/', '원가', '현재월 누적', '해당 기간 매출이 없습니다.')); return; }
  const ratio = costBy[ym] / net * 100;
  const pnet = psales.reduce((t, r) => t + (Number(r.sales_total) || 0), 0) / 1.1;
  const pratio = pnet && costBy[pym] ? costBy[pym] / pnet * 100 : null;
  const d = pratio == null ? null : ratio - pratio;
  const body = metric('누적 원가율', ratio.toFixed(1) + '%', `${from.slice(5).replace('-', '/')}~${to.slice(5).replace('-', '/')} 마감 주차 기준`)
    + metric('전월 원가율', pratio == null ? '—' : pratio.toFixed(1) + '%', d == null ? '' : `이번 달 <b style="color:${d > 0 ? 'var(--crit)' : 'var(--good)'}">${sgn(d)}%p</b>`);
  TREND.cost = { ym, ratio };
  setCard('cost', card('../cost/?v=pivot', '원가', `${+ym.slice(5)}월 누적`, body, ''));
}

// ================= 생산성: 현재월 누적 인건비율 · 생산성 (ot.js otMtdRows와 같은 계산) =================
const GRADE_ORDER = ['선임점장', '점장', '부점장', 'GM', '매니저', '캡틴', '헤드', 'ST', 'TM', 'HIT'];
async function fillLabor() {
  const [a, b] = await Promise.all([
    sb.from('ot_sales_daily').select('sales_date').order('sales_date', { ascending: false }).limit(1),
    sb.from('ot_labor_daily').select('work_date').order('work_date', { ascending: false }).limit(1)
  ]);
  const ls = a.data && a.data[0] && a.data[0].sales_date, ll = b.data && b.data[0] && b.data[0].work_date;
  if (!ls || !ll) { setCard('labor', noData('../labor/', '생산성', '현재월 누적', '매출·근태 실적이 없습니다.')); return; }
  const ym = (ls < ll ? ls : ll).slice(0, 7);
  const R = await laborMonth(ym);
  if (!R) { setCard('labor', noData('../labor/', '생산성', '현재월 누적', '이 달에 적재된 실적이 없습니다.')); return; }
  TREND.labor[ym] = R;
  const { ratio, prod, n, nEst, first, last, rCut } = R;
  const rcol = ratio <= 24 ? 'var(--good)' : ratio <= 28 ? 'var(--warn)' : 'var(--crit)';
  const pcol = prod >= 72000 ? 'var(--good)' : prod >= 60000 ? 'var(--warn)' : 'var(--crit)';
  const body = metric('누적 인건비율', ratio.toFixed(1) + '%', `${first.slice(5).replace('-', '/')}~${rCut.slice(5).replace('-', '/')} 급여 등록일까지 · 본부 포함`, rcol)
    + metric('누적 생산성', won(prod) + '<span class="mu">원/MH</span>', `${first.slice(5).replace('-', '/')}~${last.slice(5).replace('-', '/')} · 목표 72,000 대비 ${(prod / 72000 * 100).toFixed(0)}%`, pcol);
  setCard('labor', card('../labor/?v=dash', '생산성', `${+ym.slice(5)}월 누적 · ${n}개점`, body, nEst ? `<span style="color:var(--crit)">급여대장이 없어 추정으로 계산한 매장 ${nEst}곳</span>` : ''));
}

// 한 달의 누적 인건비율·생산성 (카드와 월별 추이 그래프가 같이 쓴다) — ot.js otMtdRows와 같은 계산, 없으면 null
async function laborMonth(ym) {
  const [sr, lr, perRows, rosterRows, gradeRes, ftRows] = await Promise.all([
    fetchRows(() => sb.from('ot_sales_daily').select('store_code,sales_date,total,is_closed').gte('sales_date', ym + '-01').lt('sales_date', endExclusive(ym)).order('sales_date').order('store_code')),
    fetchRows(() => sb.from('ot_labor_daily').select('store_code,work_date,mate_mh,ft_mh').gte('work_date', ym + '-01').lt('work_date', endExclusive(ym)).order('work_date').order('store_code')),
    fetchRows(() => sb.from('ot_labor_periods').select('store_code,period_start,period_end,mate_pay,mate_mh').gte('period_start', ym + '-01').lt('period_start', endExclusive(ym)).order('period_start').order('store_code')),
    fetchRows(() => sb.from('ot_staff_roster').select('ym,store_code,grade,headcount').order('ym').order('store_code').order('grade')).catch(() => []),
    isPlanner ? sb.from('ot_grades').select('grade,std_monthly_cost,allowance') : Promise.resolve({ data: null }),
    fetchRows(() => sb.from('ot_labor_monthly').select('store_code,ft_pay').eq('ym', ym)).catch(() => [])
  ]);
  // 정직원 구성·급여 — ot.js staffFor/calcStaffPay와 같은 규칙 (맨파워가 있으면 그것, 없으면 8월 실측 시드)
  const ROSTER = {};
  for (const r of rosterRows) { const byStore = (ROSTER[r.ym] = ROSTER[r.ym] || {}); (byStore[r.store_code] = byStore[r.store_code] || {})[r.grade] = r.headcount; }
  let gradeCost = null, gradeAllow = null;
  if (gradeRes.data && gradeRes.data.length) { gradeCost = {}; gradeAllow = {}; for (const g of gradeRes.data) { gradeCost[g.grade] = g.std_monthly_cost; gradeAllow[g.grade] = g.allowance || 0; } }
  const confPay = {}; ftRows.forEach(r => { if (r.ft_pay != null) confPay[r.store_code] = +r.ft_pay; }); // 확정 정직원 급여(SAP) — ot.js staffFor와 같은 규칙
  const staffBase = code => {
    const s0 = OT_DATA[code];
    const k = Object.keys(ROSTER).filter(m => m <= ym).sort().pop(); // 가장 최근 맨파워 파일 — 거기에 매장이 없으면 정직원 없음 (ot.js rosterFor와 같은 규칙)
    if (!k) return { nfull: s0.nfull, fullpay: s0.fullpay };
    const counts = ROSTER[k][code] || {};
    if (!GRADE_ORDER.some(g => counts[g] > 0)) return { nfull: 0, fullpay: 0 };
    const nf = GRADE_ORDER.reduce((t, g) => t + (counts[g] || 0), 0);
    let fullpay;
    if (gradeCost) {
      const allow = g => (gradeAllow && gradeAllow[g]) || 0;
      const base = GRADE_ORDER.reduce((t, g) => t + (counts[g] || 0) * ((gradeCost[g] || 0) + allow(g)), 0);
      fullpay = Math.max(0, base);   // 월별 맨파워 기준: 그 달 직급 구성 × 직급 단가(+직책수당) — ot.js calcStaffPay와 같은 규칙 (2026-10-29)
    } else {
      const avg = s0.fullpay / s0.nfull;
      fullpay = Math.max(0, s0.fullpay + (Math.max(1, nf) - s0.nfull) * avg);
    }
    return { nfull: Math.max(1, nf), fullpay };
  };
  const staffFor = code => { const b = staffBase(code); return confPay[code] != null ? { ...b, fullpay: confPay[code] } : b; };
  const sBy = {}, lBy = {};
  sr.forEach(r => { (sBy[r.store_code] = sBy[r.store_code] || {})[r.sales_date] = r; });
  lr.forEach(r => { (lBy[r.store_code] = lBy[r.store_code] || {})[r.work_date] = r; });
  const pBy = {};
  perRows.forEach(r => { (pBy[r.store_code] = pBy[r.store_code] || []).push(r); });
  const dim = daysIn(ym);
  let sMax = '', lMax = '';
  sr.forEach(r => { if (r.sales_date > sMax) sMax = r.sales_date; });
  lr.forEach(r => { if (r.work_date > lMax) lMax = r.work_date; });
  const dataThrough = sMax && lMax ? (sMax < lMax ? sMax : lMax) : null; // 전 매장 기준 매출·근태가 모두 올라온 마지막 일자 (labor-calc.js lcStoreCost)
  let tSales = 0, tMH = 0, tLabor = 0, tRatioSales = 0, n = 0, nEst = 0, first = null, last = null, rCut = '';
  for (const [code, s0] of Object.entries(OT_DATA)) {
    const S = sBy[code], L = lBy[code];
    if (!S || !L) continue;
    let sales = 0, mate = 0, ft = 0, days = 0, sFirst = null, sLast = null;
    const dayRows = [];
    for (const iso of monthDates(ym)) {
      const x = S[iso], y = L[iso];
      if (!x || !y || x.is_closed || !(+x.total > 0)) continue;
      sales += +x.total; mate += +y.mate_mh || 0; ft += +y.ft_mh || 0; days++;
      dayRows.push({ iso, mate_mh: +y.mate_mh || 0, sales: +x.total });
      if (!sFirst) sFirst = iso;
      sLast = iso;
    }
    if (!days) continue;
    const attByDate = {};
    for (const iso of Object.keys(L)) attByDate[iso] = +L[iso].mate_mh || 0;
    const lc = lcStoreCost({ dim, eff: s0.eff, staff: staffFor(code), dayRows, attByDate, periods: pBy[code], dataThrough });
    tLabor += lc.labor;                 // 급여 등록일까지의 인건비
    tRatioSales += lc.ratioSales;       // 같은 날짜까지의 매출 (인건비율용)
    if (lc.cutIso > rCut) rCut = lc.cutIso;
    if (!lc.hasPay || lc.estDays > 0) nEst++;
    tSales += sales; tMH += mate + ft; n++;
    if (!first || sFirst < first) first = sFirst;
    if (!last || sLast > last) last = sLast;
  }
  if (!n) return null;
  tLabor += lcHqCost(dim, rCut);   // 본부 인건비를 기준일÷월일수로 환산 — 전사 합계에만
  return { ym, ratio: tLabor / (tRatioSales / 1.1) * 100, prod: tSales / tMH, n, nEst, first, last, rCut };
}

// ================= 고객: 최근 7일 리뷰 =================
const sig = (r, y, g) => `<div class="m"><div class="sg"><span class="r"><i></i>${r}</span><span class="y"><i></i>${y}</span><span class="g"><i></i>${g}</span></div></div>`;
async function fillVoc() {
  const { data: last, error } = await sb.from('cx_reviews').select('sale_date').order('sale_date', { ascending: false }).limit(1);
  if (error) throw error;
  if (!last || !last.length) { setCard('voc', noData('../voc/', '고객', '최근 7일 리뷰', '리뷰 데이터가 없습니다.')); return; }
  const end = last[0].sale_date, start = addD(end, -6);
  const rows = await fetchRows(() => sb.from('cx_reviews').select('id,rating,red_flag,categories').gte('sale_date', start).lte('sale_date', end).order('id'));
  const red = rows.filter(r => r.red_flag);
  const neg = rows.filter(r => !r.red_flag && (r.rating <= 3 || (r.categories && r.categories.length)));
  const ok = rows.length - red.length - neg.length;
  let open = red.length;
  if (red.length) {
    const { data: acts } = await sb.from('cx_actions').select('review_id,status').in('review_id', red.map(r => r.id));
    const done = new Set((acts || []).filter(a => a.status === '완료').map(a => a.review_id));
    open = red.filter(r => !done.has(r.id)).length;
  }
  setCard('voc', card('../voc/?v=' + (open ? 'red' : 'brand'), '고객', `${start.slice(5)} ~ ${end.slice(5)} · 리뷰 ${rows.length}건`, sig(red.length, neg.length, ok), `🔴 레드플래그(미조치 ${open}건) · 🟠 그 외 불만(평점 3 이하·부정 요인) · 🟢 정상`));
}

// ================= 월별 추이 그래프: 매출(외형·막대) + 원가율·인건비율(선) =================
// 매출 = 월 외형매출(ot_sales_daily 합, 현재월은 카드의 "현재 예상 매출"), 원가율 = 자재 실사용액 ÷ 순매출(월 전체, 현재월은 카드값),
// 인건비율 = 카드와 같은 계산(laborMonth). 인건비율은 근태 자료가 있는 8월부터만 나온다.
let trendChart = null;
// 확정 실적이 들어 있는 월 범위 문구 (예: "1~9월")
const manualRange = manual => { const ks = Object.keys(manual).sort(); return ks.length ? (ks.length === 1 ? `${+ks[0].slice(5)}월` : `${+ks[0].slice(5)}~${+ks[ks.length - 1].slice(5)}월`) : '확정 실적 없음'; };
async function renderTrend() {
  // 2026-01부터 현재월까지 (최대 12개월)
  const start = shiftYm(CUR_YM, -11) > '2026-01' ? shiftYm(CUR_YM, -11) : '2026-01';
  const months = [];
  for (let m = start; m <= CUR_YM; m = shiftYm(m, 1)) months.push(m);
  const from = months[0] + '-01', endEx = endExclusive(CUR_YM);
  const [sRows, ssRows, usageRes, manualRes] = await Promise.all([
    fetchRows(() => sb.from('ot_sales_daily').select('sales_date,total').gte('sales_date', from).lt('sales_date', endEx).order('sales_date').order('store_code')),
    fetchRows(() => sb.from('store_sales').select('sales_date,sales_total').gte('sales_date', from).lt('sales_date', endEx).order('id')),
    monthlyTotals(),
    sb.from('ot_labor_ratio_actual').select('ym,ratio')   // 사용자 제공 월 인건비율 실적(확정치) — 있는 달은 계산 대신 이 값
  ]);
  const manual = {};
  (manualRes.data || []).forEach(r => { manual[r.ym] = Number(r.ratio); });
  const sumBy = (rows, dk, vk) => { const o = {}; for (const r of rows) { const m = r[dk].slice(0, 7); o[m] = (o[m] || 0) + (Number(r[vk]) || 0); } return o; };
  const salesBy = sumBy(sRows, 'sales_date', 'total');       // 외형 매출
  const netBy = sumBy(ssRows, 'sales_date', 'sales_total');   // 원가율 분모 (외형, 아래서 ÷1.1)
  const costBy = {};
  (usageRes.data || []).forEach(r => { const m = (r.usage_month || '').slice(0, 7); if (m) costBy[m] = (costBy[m] || 0) + (Number(r.total_amount) || 0); });

  const partial = months.map(m => m === CUR_YM);              // 진행 중인 달은 누적·예상이라 따로 표시
  const sales = months.map(m => {
    if (TREND.sales && TREND.sales.ym === m) return TREND.sales.landT / 1e8;   // 현재월 = 카드의 현재 예상 매출
    return salesBy[m] ? salesBy[m] / 1e8 : null;
  });
  const cost = months.map(m => {
    if (TREND.cost && TREND.cost.ym === m && m === CUR_YM) return TREND.cost.ratio;   // 현재월 = 카드의 누적 원가율
    return costBy[m] && netBy[m] ? costBy[m] / (netBy[m] / 1.1) * 100 : null;
  });
  const labor = [];
  for (const m of months) {
    if (manual[m] != null) { labor.push(manual[m]); continue; } // 확정 실적이 있는 달(1~8월)
    if (m < '2026-08') { labor.push(null); continue; }          // 확정 실적도 근태·급여 자료도 없는 달
    let R = TREND.labor[m];
    if (!R) { try { R = await laborMonth(m); } catch (e) { R = null; } }
    labor.push(R ? R.ratio : null);
  }

  const labels = months.map((m, i) => `${+m.slice(5)}월${partial[i] ? ' 누적' : ''}`);
  const vals = [...cost, ...labor].filter(v => v != null);
  if (!vals.length && !sales.some(v => v != null)) { $('trendNote').textContent = '표시할 월별 자료가 없습니다.'; return; }
  const y2min = vals.length ? Math.floor(Math.min(...vals) - 3) : 0, y2max = vals.length ? Math.ceil(Math.max(...vals) + 3) : 50;
  const dash = ctx => partial[ctx.p1DataIndex] ? [5, 4] : undefined;
  const hollow = col => ctx => partial[ctx.dataIndex] ? '#fff' : col;
  if (trendChart) trendChart.destroy();
  trendChart = new Chart($('trendChart'), {
    type: 'bar',
    data: {
      labels,
      datasets: [
        { type: 'bar', label: '매출(외형, 억)', data: sales, yAxisID: 'y', order: 3,
          backgroundColor: ctx => partial[ctx.dataIndex] ? 'rgba(130,220,40,0.25)' : '#e6e6e6', borderColor: ctx => partial[ctx.dataIndex] ? '#82dc28' : '#c9c9c9', borderWidth: 1, borderRadius: 2, maxBarThickness: 46 },
        { type: 'line', label: '원가율(%)', data: cost, yAxisID: 'y2', order: 1, borderColor: '#d9822b', backgroundColor: '#d9822b', borderWidth: 2.5, tension: 0, pointRadius: 4, pointBorderWidth: 2, pointBackgroundColor: hollow('#d9822b'), pointBorderColor: '#d9822b', spanGaps: false, segment: { borderDash: dash } },
        { type: 'line', label: '인건비율(%)', data: labor, yAxisID: 'y2', order: 2, borderColor: '#3f9e12', backgroundColor: '#3f9e12', borderWidth: 2.5, tension: 0, pointRadius: 4, pointBorderWidth: 2, pointBackgroundColor: hollow('#3f9e12'), pointBorderColor: '#3f9e12', spanGaps: false, segment: { borderDash: dash } }
      ]
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      scales: {
        y: { position: 'left', beginAtZero: true, grid: { color: '#f0f0f0' }, ticks: { callback: v => v + '억' }, title: { display: false } },
        y2: { position: 'right', min: y2min, max: y2max, grid: { drawOnChartArea: false }, ticks: { callback: v => v + '%' } }
      },
      plugins: {
        legend: { position: 'bottom', labels: { usePointStyle: true, boxWidth: 10 } },
        tooltip: { callbacks: { label: c => c.raw == null ? `${c.dataset.label}: —` : (c.dataset.yAxisID === 'y' ? `${c.dataset.label}: ${c.raw.toFixed(1)}억` : `${c.dataset.label}: ${c.raw.toFixed(1)}%`) } }
      }
    }
  });
  $('trendNote').textContent = `${+CUR_YM.slice(5)}월은 진행 중(매출=현재 예상, 원가율·인건비율=누적)이라 점선·빈 점으로 표시합니다. 인건비율은 ${manualRange(manual)}은 제공받은 월 확정 실적, 그 이후는 급여대장 기준 계산값입니다.`;
}

init();
