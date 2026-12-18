// 로운 OT — M1: 계획 시뮬레이션(엔진 v8 이관) + 전사 대시보드(8월 실측) + 기준정보
// PRD v1.1 기준. 엔진 산출은 표준 사용 계획표(F4) 수령 전까지의 임시 기준.

// ---------- Supabase (원가설계판과 동일 프로젝트·계정) ----------
const SUPABASE_URL = 'https://mnqgqgwdoztdbdyhjqyo.supabase.co';
const SUPABASE_KEY = 'sb_publishable_V7ZsNdBMXGHxodVvI6mOTw_MB8PapC2';
const sb = supabase.createClient(SUPABASE_URL, SUPABASE_KEY);

const $ = id => document.getElementById(id);
const won = n => Math.round(n).toLocaleString('ko-KR');

// ---------- 상수 (PRD §5.1 — 기준정보로 오버라이드 예정) ----------
const TARGET = 72000, PREP = 2, MINP = 2;
const HOURS = ["10:00","11:00","12:00","13:00","14:00","15:00","16:00","17:00","18:00","19:00","20:00","21:00"];
const WD = ["월","화","수","목","금","토","일"];
const PARTS = ["카운터","프리버싱","프랩","콜파트","핫파트","육절기","DMO"];
const GRADE_ORDER = ["선임점장","점장","부점장","GM","매니저","캡틴","헤드","ST","TM","HIT"];
const ENGINE_VERSION = 'ot-m1-v8';

// 직급 단가는 기밀 — 클라이언트 코드에 없음. planner 로그인 시에만 DB(ot_grades)에서 로드,
// 비-planner는 매장 급여 총액 기반 평균 단가로 폴백(직급별 단가 미노출).
let gradeCost = null;
// 직급별 월 직책수당(점장수당 등) — std_monthly_cost와 같은 테이블(ot_grades)이라 기획자만 조회된다.
let gradeAllow = null;
// 매장별 직급 구성 상태 (시뮬레이션 입력)
let staffCnt = {};
let staffSrcYm = null; // 지금 입력칸에 채워진 구성의 출처 맨파워 월(없으면 null = 8월 실측 기본값)

// 점장·셀 — 그 달 이하에서 가장 최근에 올린 맨파워 기준
let STORE_LEAD = [];
const leadOf = (code, ym) => STORE_LEAD.filter(r => r.store_code === code && r.ym <= ym).pop() || {};
// ---------- 정직원 맨파워 (월별·매장별·직급별 인원, ot_staff_roster) ----------
// 올린 달부터 다음 업로드 전까지 이어서 적용 — 조회월 이하의 가장 최근 맨파워를 쓰고, 없으면 8월 실측 시드(OT_STAFF0).
let ROSTER = {}; // ym -> { 매장코드 -> { 직급: 인원 } }
let ROSTER_SIDE = {}; // ym -> { 매장코드 -> { foh, boh } } — 홀 관리자(FOH)·주방 관리자(BOH) 인원
async function loadRoster() {
  ROSTER = {}; ROSTER_SIDE = {};
  const safe = p => p.then(r => r, () => ({ data: null })); // 테이블 접근 실패 시 시드 구성만 사용
  const [side, ros] = await Promise.all([
    safe(sb.from('ot_staff_roster_side').select('ym,store_code,foh,boh').limit(2000)),
    safe(sb.from('ot_staff_roster').select('ym,store_code,grade,headcount').limit(5000))
  ]);
  const lead = await safe(sb.from('ot_store_lead').select('ym,store_code,lead_name,cell').order('ym').limit(1000));   // 점장·셀 (표가 없거나 권한이 없으면 빈 값)
  STORE_LEAD = lead.data || [];
  for (const r of side.data || []) (ROSTER_SIDE[r.ym] = ROSTER_SIDE[r.ym] || {})[r.store_code] = { foh: r.foh, boh: r.boh };
  for (const r of ros.data || []) {
    const byStore = (ROSTER[r.ym] = ROSTER[r.ym] || {});
    (byStore[r.store_code] = byStore[r.store_code] || {})[r.grade] = r.headcount;
  }
}
function sideFor(code, ym) {
  const k = Object.keys(ROSTER_SIDE).filter(m => m <= ym && ROSTER_SIDE[m][code]).sort().pop();
  return k ? ROSTER_SIDE[k][code] : null;
}
// 조회월 이하의 가장 최근 맨파워 "파일"을 기준으로 한다. 그 파일에 이 매장이 없으면 이전 달을 이어받지 않고 정직원 없음(빈 구성)으로 본다 —
// 맨파워 현황에서 뺀 매장(폐점 등)이 지난달 인원으로 계속 잡히던 문제 (2026-11-03 사용자 지시: 맨파워 계획에 없으면 없는 것). 맨파워 파일이 아직 없는 달만 null(8월 실측 시드).
function rosterFor(code, ym) {
  const k = Object.keys(ROSTER).filter(m => m <= ym).sort().pop();
  if (!k) return null;
  return ROSTER[k][code] ? { ym: k, counts: ROSTER[k][code] } : { ym: k, counts: {}, none: true };
}
// 직급 구성 → 인원·월 정직원 급여.
//  · 월별 맨파워(기본): 그 달에 반영된 직급 구성 × 직급 단가(+직책수당)만으로 계산한다 — 8월 보정액(payOff)은 쓰지 않는다 (2026-10-29 사용자 지시:
//    각 월은 각 월의 맨파워 기준). 직급 단가는 인사 기준 단가를 받으면 교체(기준정보).
//  · opts.seed = true (맨파워가 없는 달의 8월 실측 시드 구성): 8월 실제 급여합에 맞추는 보정액(payOff)을 더한다. 직책수당(점장 30만원 등)은 8월 실제
//    급여합에 이미 들어 있으므로 8월 시드 구성이 가진 수당만큼을 빼서 이중 계산을 막는다.
function calcStaffPay(code, counts, opts) {
  const s0 = OT_DATA[code];
  const nf = GRADE_ORDER.reduce((t, g) => t + (counts[g] || 0), 0);
  if (!nf) return { nf: 0, fullpay: 0 }; // 정직원 없음 — 인원·급여·연차·퇴직 모두 0
  let fullpay;
  if (gradeCost) { // planner: 직급별 단가 정밀 계산
    const allow = g => (gradeAllow && gradeAllow[g]) || 0;
    const base = GRADE_ORDER.reduce((t, g) => t + (counts[g] || 0) * ((gradeCost[g] || 0) + allow(g)), 0);
    if (opts && opts.seed) {
      const seed = OT_STAFF0[code] || {};
      const seedAllow = GRADE_ORDER.reduce((t, g) => t + (seed[g] || 0) * allow(g), 0);
      fullpay = Math.max(0, base + (s0.payOff || 0) - seedAllow);
    } else fullpay = Math.max(0, base);
  } else { // 비-planner: 직급 단가 비공개 — 매장 실적 급여합 + 인원 증감×평균 단가
    const avg = s0.fullpay / s0.nfull;
    fullpay = Math.max(0, s0.fullpay + (Math.max(1, nf) - s0.nfull) * avg);
  }
  return { nf, fullpay };
}
// 확정 정직원 급여(SAP) — ot_labor_monthly.ft_pay, 2026-09부터. 확정 급여가 있는 달은 맨파워 직급 단가 추정 대신 이 값을 정직원 급여로 쓴다 (2026-10-29).
// 인원(연차·퇴직 계산용)·구성은 맨파워가 있으면 그것, 없으면 8월 실측 구성.
let OT_FTPAY = {}; // { ym: { 매장코드: 월 정직원 급여(원) } }
async function loadFtPay() {
  OT_FTPAY = {};
  try {
    const { data } = await sb.from('ot_labor_monthly').select('store_code,ym,ft_pay').gte('ym', '2026-09').not('ft_pay', 'is', null).limit(2000);
    (data || []).forEach(r => { (OT_FTPAY[r.ym] = OT_FTPAY[r.ym] || {})[r.store_code] = +r.ft_pay; });
  } catch (e) { /* 실패 시 맨파워·8월 구성으로 계산 */ }
}
// 매장×월의 정직원 인원·급여 — 확정 급여(SAP)가 있으면 그 값, 맨파워가 있으면 맨파워 구성×직급 단가, 둘 다 없으면 기존(8월 실측) 값 그대로
function staffFor(code, ym) {
  const r = rosterFor(code, ym);
  let out;
  if (!r) { const s0 = OT_DATA[code]; out = { nfull: s0.nfull, fullpay: s0.fullpay, counts: { ...(OT_STAFF0[code] || {}) }, srcYm: null }; }
  else { const t = calcStaffPay(code, r.counts); out = { nfull: t.nf, fullpay: t.fullpay, counts: { ...r.counts }, srcYm: r.ym }; }
  const conf = ym && OT_FTPAY[ym] ? OT_FTPAY[ym][code] : null;
  if (conf != null) { out.fullpay = conf; out.paySrc = 'sap'; }
  return out;
}

// 계획 시뮬레이션의 "예상 월매출"을 매출 앱의 확정 예측(sf_forecast_runs)과 연동하기 위한 캐시 —
// 같은 매장×월에 발행된 확정 예측이 있으면 그 값을, 없으면 8월 실측(OT_DATA[code].augM)으로 폴백한다.
let SF_RUNS = [];
async function loadSfRuns() {
  try {
    const { data } = await sb.from('sf_forecast_runs').select('ym,kind,daily')
      .order('ym', { ascending: false }).order('version', { ascending: false });
    SF_RUNS = otApplyClosures(data || []); // 폐점 매장은 폐점 이후 날짜 예측 0 (ot-seed.js OT_CLOSE_FROM)
  } catch (e) { /* 테이블 접근 실패 시 폴백만 사용 */ }
}
function forecastSales(code, ym) {
  const run = SF_RUNS.find(r => r.ym === ym && r.kind === '확정');
  return run?.daily?.stores?.[code]?.total ?? null;
}
// 선택한 매장×월의 "최선의 예상매출". 실적이 쌓인 달(dashActual.months)이면 지난 날짜는 실적
// (ot_sales_daily), 아직 안 지난 날짜(월 진행중일 때)는 확정 예측으로 채워 합산(=landing) — 전사
// 대시보드 계획 모드의 landingFor()와 같은 계산이라 월이 끝나면 자동으로 100% 실적이 된다.
// 실적이 전혀 없는 미래 달은 확정 예측 총합을 그대로 쓴다.
// (2026-10-08 피드백: 계획 시뮬레이션 탭이 월초 확정 예측에 고정돼 있던 버그 수정)
async function bestSalesEstimate(code, ym) {
  if (!dashActual.months.has(ym)) return forecastSales(code, ym);
  const [y, m] = ym.split('-').map(Number);
  const start = `${ym}-01`, endEx = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
  const act = {};
  try {
    const { data } = await sb.from('ot_sales_daily').select('sales_date,total,is_closed')
      .eq('store_code', code).gte('sales_date', start).lt('sales_date', endEx).limit(1000);
    (data || []).forEach(r => { if (!r.is_closed && +r.total > 0) act[r.sales_date] = +r.total; });
  } catch (e) { /* 실적 조회 실패 시 예측만 사용 */ }
  const fcRun = SF_RUNS.find(r => r.ym === ym && r.kind === '확정');
  const f = fcRun?.daily?.stores?.[code];
  const days = new Set([...(f ? Object.keys(f.daily) : []), ...Object.keys(act)]);
  if (!days.size) return null;
  let landing = 0;
  for (const d of days) landing += (act[d] != null ? act[d] : (f?.daily?.[d] || 0));
  return landing;
}
async function syncMsalesFromForecast() {
  const code = sel.value, ym = msel.value;
  const fc = await bestSalesEstimate(code, ym);
  $('msales').value = fc ?? OT_DATA[code].augM;
  if (fc == null) { $('msalesSrc').textContent = '예측 미발행 — 8월 실측 대체'; return; }
  if (!dashActual.months.has(ym)) { $('msalesSrc').textContent = `매출 앱 확정 예측(${ym}) 연동`; return; }
  const now = new Date(), curYm = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  $('msalesSrc').textContent = ym < curYm ? `실적 확정(${ym} 마감 누적)` : `실적+잔여예측 블렌드(${ym} 진행중)`;
}

// ---------- 인증 ----------
let currentUser = null, currentRole = 'planner';

async function init() {
  const { data: { session } } = await sb.auth.getSession();
  if (session) enterApp(session.user); else showLogin();
}
// 로그인은 랜딩(../)에서 통합 처리 — 세션 없으면 랜딩으로
function showLogin() { location.replace('../'); }
async function enterApp(user) {
  currentUser = user;
  $('loginView').hidden = true; // appView는 첫 데이터가 준비된 뒤에 보여 준다(그 전엔 로딩 표시) — 아래 showView 직전
  $('whoEmail').textContent = user.email;
  // 역할 확인을 기다리지 않고 모든 기준 데이터를 동시에 받는다 (2026-12-18 속도 개선). 직급 단가는 RLS가 비-planner에게 빈 결과를 주므로 함께 요청하고 planner일 때만 반영한다.
  const profileP = (async () => { try { return (await sb.from('ot_profiles').select('role,store_code').eq('user_id', user.id).maybeSingle()).data; } catch (e) { return null; /* 테이블 미생성 시 무시 */ } })();
  const gradesP = (async () => { try { return (await sb.from('ot_grades').select('grade,std_monthly_cost,allowance')).data; } catch (e) { return null; /* 실패 시 평균 단가 폴백 */ } })();
  if (window.ocLoad) ocLoad().catch(() => {}); // 시간대별 근태·매출(대시보드 제안 열·매장 피드백용)을 미리 받아 둔다
  if ((new URLSearchParams(location.search).get('v') || 'dash') === 'dash') { // 대시보드로 열릴 때는 이번 달 실적도 함께 받아 둔다(어제가 속한 달 — 틀리면 그냥 버려진다)
    const yd = new Date(Date.now() - 86400000), g = yd.getFullYear() + '-' + String(yd.getMonth() + 1).padStart(2, '0');
    const p = dashQueries(g); p.catch(() => {}); dashPre = { ym: g, p };
  }
  const loadersP = Promise.all([loadRoster(), loadStandardPlans().then(() => loadStdBaselines()), loadStoreAdjust(), loadFtPay(), loadActualCoverage(), loadSfRuns()]).catch(() => { /* 일부 실패해도 화면은 연다 */ });
  const profile = await profileP;
  if (profile && profile.role) currentRole = profile.role; // 없으면 planner로 동작 — M1은 기획자 계정만
  const isPlanner = currentRole === 'planner';
  $('roleChip').textContent = isPlanner ? '기획자' : '매장 관리자';
  otIsPlanner = isPlanner;
  const grades = await gradesP;
  if (isPlanner && grades && grades.length) {
    gradeCost = {}; gradeAllow = {};
    for (const g of grades) { gradeCost[g.grade] = g.std_monthly_cost; gradeAllow[g.grade] = g.allowance || 0; }
  }
  await loadersP;
  // 실적 입력은 planner 전용 (기준정보는 그 화면 아래에 함께 표시), 전사 대시보드는 모두 공개
  document.querySelector('#otNav button[data-view="actual"]').hidden = !isPlanner;
  // 처음 연 화면만 그린다 — 대시보드·기준정보·계획 시뮬레이션은 showView가 처음 열릴 때 그린다
  $('appView').hidden = false;
  showView(window.navStart ? navStart('dash') : 'dash');
}
// 표준 사용 계획표(F4) 로드 — 평일·주말이 모두 있는 매장만 유효, 없거나 실패하면 임시 기준(엔진)으로 폴백
async function loadStandardPlans() {
  OT_STD = {};
  try {
    const { data } = await sb.from('ot_standard_plans')
      .select('id,store_code,day_type,version,effective_ym,blocks,verified')
      .eq('is_current', true).order('version', { ascending: true });
    (data || []).forEach(r => { (OT_STD[r.store_code] = OT_STD[r.store_code] || {})[r.day_type] = stdPrepare(r); });
  } catch (e) { /* 테이블 미생성·권한 오류 시 무시 */ }
  for (const c of Object.keys(OT_STD)) if (!OT_STD[c].weekday || !OT_STD[c].weekend || !OT_DATA[c]) delete OT_STD[c];
}

// ---- 표준표 매장들의 매출연동 요일별 스케줄 (2026-10-02 사용자 확정 설계) ----
// 표준표는 "9월 평일/주말 평균 실측 매출" 수준에 맞춰 짜여 있다(선임점장 표 수령 당시 확정). 이 매출÷표
// MH = 그 매장의 "목표생산성"(평일/주말 각각, 고정값) — 요일마다 실제 예상매출이 달라져도 이 비율만큼은
// 유지하는 게 목표다. 다만 그날 필요 인원을 매끈한 산술 배분이 아니라, 비슷한 매출대의 "다른 매장 표"가
// 실제로 그 매출에서 어떻게 분포시키는지를 본떠서(모양은 빌리고, 총량만 그날 매출÷목표생산성으로 스케일)
// 만든다. 정직원은 그 매장 자기 표 그대로 고정(요일 조정 대상 아님) — 메이트만 늘고 줄어든다. 바닥은
// 등록된 표 중 총 MH가 가장 적은 매장(가장 근무시간 적은 매장)의 슬롯별 곡선 그대로 — 그 밑으로는 못 내려간다.
let STD_BASE = {}; // code -> { weekday: {sales, prod}|null, weekend: {...}|null }
let STD_FLOOR = null; // { weekday: cnt.all 길이34 배열, weekend: ... , weekdayStore, weekendStore }
async function loadStdBaselines() {
  STD_BASE = {}; STD_FLOOR = null;
  const codes = Object.keys(OT_STD);
  if (!codes.length) return;
  try {
    const { data } = await sb.from('ot_sales_daily').select('store_code,sales_date,total,is_closed')
      .gte('sales_date', '2026-09-01').lt('sales_date', '2026-10-01').in('store_code', codes).limit(1000);
    const sum = {};
    (data || []).forEach(r => {
      if (r.is_closed || !(+r.total > 0)) return;
      const dow = new Date(r.sales_date + 'T00:00:00').getDay(); // 0=일 6=토
      const k = (dow === 0 || dow === 6) ? 'we' : 'wd';
      const s = (sum[r.store_code] = sum[r.store_code] || { wd: [0, 0], we: [0, 0] });
      s[k][0] += +r.total; s[k][1]++;
    });
    for (const code of codes) {
      const st = OT_STD[code], s = sum[code];
      if (!s) continue;
      const avgWd = s.wd[1] ? s.wd[0] / s.wd[1] : null, avgWe = s.we[1] ? s.we[0] / s.we[1] : null;
      STD_BASE[code] = {
        weekday: avgWd ? { sales: avgWd, prod: avgWd / st.weekday.stats.totMH } : null,
        weekend: avgWe ? { sales: avgWe, prod: avgWe / st.weekend.stats.totMH } : null,
      };
    }
  } catch (e) { /* 실패 시 적응형 스케줄 비활성 — 표 그대로 폴백 */ }
  STD_FLOOR = {};
  for (const k of ['weekday', 'weekend']) {
    let min = null, minCode = null;
    for (const code of codes) {
      const mh = OT_STD[code][k].stats.totMH;
      if (min === null || mh < min) { min = mh; minCode = code; }
    }
    if (minCode) { STD_FLOOR[k] = OT_STD[minCode][k].stats.cnt.all.slice(); STD_FLOOR[k + 'Store'] = OT_DATA[minCode]?.name || minCode; }
  }
}
// 그 매장(code)의 day-type(k) 표를, 예상 일매출(A)에 맞춰 조정한 필요 인원 곡선. 기준(STD_BASE) 없으면 null
// — 호출부는 null이면 표 그대로(st) 쓴다.
function stdAdaptiveCurve(code, k, A) {
  const st = OT_STD[code][k].stats;
  const base = STD_BASE[code] && STD_BASE[code][k];
  if (!base || !base.prod || !A) return null;
  const idealTotMH = A / base.prod;

  // 비슷한 매출대 매장 찾기 — 같은 day-type의 다른 매장(자기 자신 포함) 중 평균매출이 A와 가장 가까운 표
  let bestCode = code, bestDiff = Infinity;
  for (const c of Object.keys(STD_BASE)) {
    const b = STD_BASE[c] && STD_BASE[c][k];
    if (!b) continue;
    const diff = Math.abs(b.sales - A);
    if (diff < bestDiff) { bestDiff = diff; bestCode = c; }
  }
  const shape = OT_STD[bestCode][k].stats.cnt.all;
  const shapeMH = shape.slice(1, 33).reduce((a, v) => a + (v || 0), 0) / 2;
  const scale = shapeMH > 0 ? idealTotMH / shapeMH : 1;

  const floor = STD_FLOOR ? STD_FLOOR[k] : null;
  const ftCurve = st.cnt.ft; // 정직원은 그 매장 자기 표 그대로 — 조정 대상 아님
  const total = new Array(34).fill(0), mate = new Array(34).fill(0);
  for (let i = 1; i <= 32; i++) {
    let v = (shape[i] || 0) * scale;
    if (floor && floor[i] > v) v = floor[i];
    const ft = ftCurve[i] || 0;
    total[i] = Math.max(v, ft);
    mate[i] = Math.max(0, total[i] - ft);
  }
  const hours = [];
  for (let h = 8; h <= 23; h++) {
    const a = 2 * (h - 8) + 1, b = a + 1;
    const avg = arr => (arr[a] + arr[b]) / 2;
    const row = { h, label: String(h).padStart(2, "0") + ":00", need: avg(total), cov: avg(ftCurve), mate: avg(mate) };
    if (row.need > 0) hours.push(row);
  }
  const mateMH = mate.slice(1, 33).reduce((a, v) => a + v, 0) / 2;
  const ftMH = ftCurve.slice(1, 33).reduce((a, v) => a + v, 0) / 2;
  // nMate는 이산 블록이 아니라 곡선이라 정확한 인원수가 없다 — 원표 인원수를 MH 비율로 환산한 근사치(표시용).
  const nMate = st.nMate ? Math.max(1, Math.round(st.nMate * (st.mateMH ? mateMH / st.mateMH : 1))) : 0;
  return { totMH: mateMH + ftMH, ftMH, mateMH, mealMH: st.mealMH, hours, totalCurve: total, mateCurve: mate, ftCurve,
            nFt: st.nFt, nMate, shapeCode: bestCode, shapeName: OT_DATA[bestCode]?.name || bestCode, idealTotMH, targetProd: base.prod };
}

// 상세·시프트판 조정 — 처음엔 "기존 사람들 교대 끝시간을 늘이거나 줄이는" 방식으로 했는데, 그 사람의
// 교대 끝자락이 꼭 바쁜 시간이라는 보장이 없어 "바쁠 때 증원"이 아니라 "한산할 때 그 사람 시간만 늘어나는"
// 문제가 있다는 피드백(2026-10-02) — 그래서 시간 늘리기 대신 사람 수 자체를 조정하는 방식으로 바꿨다.
// 적응형 필요곡선(need, stdAdaptiveCurve의 mateCurve)에서 기존 인원으로 못 덮는 구간을 찾아, 그 구간
// 그대로 파트타임 1명을 새로 추가하고(최소 1시간 미만은 오차로 무시, 한 번에 최대 3명), 반대로 기존
// 인원이 필요보다 많이 남으면 가장 짧은(=가장 지원적인) 교대부터 통째로 뺀다. 남아있는 사람들의 교대
// 시간 자체는 건드리지 않는다.
const STD_MIN_ADJUST_MH = 1;
function stdAdjustHeadcount(origBlocks, adaptive) {
  if (!adaptive) return origBlocks;
  const cellOf = (b, i) => b.slots.includes(i) ? (b.taskAt[i] || b.r) : null;
  const mateBlocks = origBlocks.filter(b => !b.ft);
  const cov0 = new Array(34).fill(0);
  for (let i = 1; i <= 32; i++) for (const b of mateBlocks) { const t = cellOf(b, i); if (t && t !== "밥차") cov0[i]++; }
  const need = adaptive.mateCurve;

  // 부족 구간 — 연속 구간별로 모아 각각 파트타임 1명 후보로 만든다.
  const gap = []; for (let i = 1; i <= 32; i++) gap[i] = Math.max(0, (need[i] || 0) - cov0[i]);
  const added = [];
  const rawRuns = []; let cur = null;
  for (let i = 1; i <= 32; i++) {
    if (gap[i] > 0.01) { if (!cur) cur = { start: i, end: i }; else cur.end = i; }
    else if (cur) { rawRuns.push(cur); cur = null; }
  }
  if (cur) rawRuns.push(cur);
  // 부족 구간이 길면(8h 넘으면) 한 사람에게 몰아주지 않고 여러 파트타임으로 쪼갠다.
  const MAX_BLOCK_SLOTS = 16;
  const runs = [];
  for (const r of rawRuns) {
    const len = r.end - r.start + 1;
    const nChunks = Math.ceil(len / MAX_BLOCK_SLOTS);
    const chunkLen = Math.ceil(len / nChunks);
    for (let c = 0; c < nChunks; c++) {
      const cs = r.start + c * chunkLen, ce = Math.min(r.end, cs + chunkLen - 1);
      if (ce >= cs) runs.push({ start: cs, end: ce });
    }
  }
  runs.sort((a, b) => (b.end - b.start) - (a.end - a.start));
  for (const run of runs.slice(0, 3)) {
    if ((run.end - run.start + 1) / 2 < STD_MIN_ADJUST_MH) continue;
    const slots = []; for (let i = run.start; i <= run.end; i++) slots.push(i);
    const taskAt = {}; slots.forEach(i => taskAt[i] = "증원(파트타임)");
    const ref = origBlocks.find(b => b.slots.includes(run.start)) || origBlocks.find(b => b.slots.includes(run.end));
    added.push({ p: ref ? ref.p : "", r: "증원(파트타임)", n: null, ft: false, slots, taskAt });
  }

  // 과잉 — 가장 짧은 교대부터, 빼도 목표(adaptive.mateMH) 밑으로 너무 많이 안 깎이는 선까지 통째로 제거.
  const removed = new Set();
  const blockMH = b => b.slots.filter(i => cellOf(b, i) !== "밥차").length / 2;
  let runningMH = mateBlocks.reduce((t, b) => t + blockMH(b), 0) + added.reduce((t, b) => t + b.slots.length / 2, 0);
  for (const b of mateBlocks.slice().sort((a, b2) => a.slots.length - b2.slots.length)) {
    if (runningMH <= adaptive.mateMH + 0.1) break;
    const bMH = blockMH(b);
    if (runningMH - bMH >= adaptive.mateMH - 1) { removed.add(b); runningMH -= bMH; }
  }
  return [...origBlocks.filter(b => b.ft || !removed.has(b)), ...added];
}

// ot-std.js의 stdMonthMH(표 그대로, flat)를 대신해 월 합계도 요일별 매출에 맞춘 값으로 집계한다 — "목표생산성
// 유지"를 월 단위로 보장하려면 캡(stdApplyCap) 입력 자체가 적응형이어야 한다. 기준(STD_BASE) 없는 매장은
// stdAdaptiveCurve가 null을 주므로 자동으로 표 그대로(flat) 폴백.
function stdMonthMHAdaptive(code, open, dailyOf, s) {
  let mMH = 0, mMHhol = 0, ftMH = 0, nWd = 0, nWe = 0;
  for (const x of open) {
    const k = stdDayKey(x);
    const A = dailyOf(x.hol ? s.hol : s.wd[x.wd]);
    const sm = stdAdaptiveCurve(code, k, A) || OT_STD[code][k].stats;
    if (x.hol) mMHhol += sm.mateMH; else mMH += sm.mateMH;
    ftMH += sm.ftMH;
    if (k === "weekend") nWe++; else nWd++;
  }
  return { mMH, mMHhol, ftMH, nWd, nWe };
}

$('loginForm').addEventListener('submit', async e => {
  e.preventDefault();
  $('loginError').hidden = true;
  const { data, error } = await sb.auth.signInWithPassword({
    email: $('loginEmail').value.trim(), password: $('loginPassword').value });
  if (error) { $('loginError').textContent = '로그인 실패: ' + error.message; $('loginError').hidden = false; return; }
  enterApp(data.user);
});
$('logoutBtn').onclick = async () => { await sb.auth.signOut(); location.reload(); };

// ---------- 내비게이션 (PRD §7 순서) ----------
// 화면별 첫 계산 여부 — 안 여는 화면은 계산하지 않는다 (속도). planBuilt: 계획 시뮬레이션 입력칸
let otIsPlanner = false, planBuilt = false; const viewDone = {};
async function ensurePlan() { planBuilt = true; await buildPlanInputs(); render(); }
function showView(v) {
  document.querySelectorAll('#otNav button').forEach(b => b.classList.toggle('on', b.dataset.view === v));
  for (const k of ['dash','presched','plan','feedback','actual','ref']) $('view-' + k).hidden = (k !== v && !(k === 'ref' && v === 'actual')); // 기준정보는 실적 입력 아래에 함께 표시 (2026-12-17)
  // M2 화면은 진입 시 로드 (ot-actuals.js)
  if (v === 'dash' && !viewDone.dash) { viewDone.dash = true; renderDash(); }
  if (v === 'actual' && otIsPlanner && !viewDone.ref) { viewDone.ref = true; renderRef(); }
  if (v === 'plan' && !planBuilt) ensurePlan();
  if (v === 'feedback' && typeof loadFeedback === 'function') loadFeedback();
  if (v === 'actual' && typeof initActualViews === 'function') initActualViews();
  if (v === 'presched' && typeof initPresched === 'function') initPresched();
}
document.querySelectorAll('#otNav button').forEach(b => {
  if (!b.disabled) b.onclick = () => showView(b.dataset.view);
});

// ---------- S1 전사 대시보드 (월 선택: 2026-08 실측 / 이후 달은 계획) ----------
function prodBand(p) { return p >= TARGET ? 'g' : p >= 60000 ? 'w' : 'c'; }

// ---------- 매장별 특이값(보정시간) — 기준정보에서 입력, ot_store_adjust ----------
// 보정시간(월)은 생산성 계산에서 그 매장의 월 총 근무시간(정직원+메이트)에 더해진다(음수 = 제외). 월 중에는 마지막 기록일 ÷ 그 달 일수로 일할 환산. 인건비액은 보정하지 않는다.
let OT_ADJ = {}; // { 매장코드: { note, hours } }
async function loadStoreAdjust() {
  OT_ADJ = {};
  try {
    const { data } = await sb.from('ot_store_adjust').select('store_code,note,adj_hours');
    (data || []).forEach(r => { OT_ADJ[r.store_code] = { note: r.note || '', hours: +r.adj_hours || 0 }; });
  } catch (e) { /* 테이블 접근 실패 시 보정 없이 진행 */ }
}
function otAdjHours(code, ym, lastIso) {
  const a = OT_ADJ[code]; if (!a || !a.hours || !lastIso) return 0;
  const [y, m] = ym.split('-').map(Number), dim = new Date(y, m, 0).getDate();
  return a.hours * Math.min(1, +lastIso.slice(8) / dim);
}

// 한 매장의 월 계획치(엔진과 동일 로직): 계획 총 MH·메이트 MH·예상 인건비율
function computeMonthPlan(code, ym, M, nfull, fullpay) {
  // 폐점 예정 매장: 폐점 후 달은 계획 없음, 폐점이 낀 달은 정직원 급여·인원을 영업 일수 비율로 줄인다(영업일만 계산되므로)
  const closeFrac = otCloseFrac(code, ym);
  if (closeFrac === 0) return { totMH: 0, ratio: 0, closed: true };
  const s = { ...OT_DATA[code], nfull };
  const att = attendance(s), holAtt = Math.max(...att);   // 출근 배치는 원래 정직원 수 기준 (일할 전 값)
  const sc = { ...s, nfull: nfull * closeFrac }, fullpayEff = fullpay * closeFrac; // 비용·연차만 영업 일수 비율로 줄인다
  const dates = monthDates(ym, s), open = dates.filter(x => !x.closed);
  if (OT_STD[code]) { // 표준 사용 계획표 적용 매장 — 표 + 인건비율 상한
    const sm = stdMonthMH(code, open);
    const cap = stdApplyCap(sc, M, fullpayEff, sm.mMH, sm.mMHhol);
    return { totMH: sm.ftMH + cap.mMH + cap.mMHhol + sc.nfull * 8, ratio: cap.ratio, std: true, capped: cap.capped, cutMH: cap.cutMH, structural: cap.structural, openDays: open.length };
  }
  const wsum = open.reduce((t, x) => t + (x.hol ? s.hol : s.wd[x.wd]), 0);
  let mMH = 0, mMHhol = 0, totMH = 0;
  const cache = {};
  for (const x of open) {
    const key = x.hol ? 'H' : x.wd;
    if (!(key in cache)) {
      const sh = shiftsFor(s, x.hol ? holAtt : att[x.wd]);
      const dc = dayCalc(s, M * (x.hol ? s.hol : s.wd[x.wd]) / wsum, sh, key);
      cache[key] = { mate: dc.mateMH, tot: dc.totMH };
    }
    totMH += cache[key].tot;
    if (x.hol) mMHhol += cache[key].mate; else mMH += cache[key].mate;
  }
  const leaveMH = sc.nfull * 8;
  const mateCost = (mMH + mMHhol * 1.5 + leaveMH) * s.effBase;
  const cost = mateCost + fullpayEff + sc.nfull * 100000 + M / 1.1 * 0.006;
  return { totMH: totMH + leaveMH, ratio: cost / (M / 1.1) * 100, openDays: open.length };
}

function buildDashMonthOptions() {
  const msel2 = $('dashMonth');
  if (!msel2 || msel2.options.length) return;
  const o0 = document.createElement('option');
  o0.value = '2026-08'; o0.textContent = '2026년 8월 (실측)';
  msel2.appendChild(o0);
  for (let y = 2026, m = 9;;) {
    const v = `${y}-${String(m).padStart(2, '0')}`;
    const o = document.createElement('option');
    o.value = v;
    if (dashActual.months.has(v)) {
      const dim = new Date(y, m, 0).getDate(), partial = dashActual.last.slice(0, 7) === v && +dashActual.last.slice(8) < dim;
      o.textContent = partial ? `${y}년 ${m}월 (누적 ~${m}/${+dashActual.last.slice(8)})` : `${y}년 ${m}월 (실측)`;
    } else o.textContent = `${y}년 ${m}월 (계획)`;
    msel2.appendChild(o);
    m++; if (m > 12) { m = 1; y++; } if (y === 2028) break;
  }
  // 기본 조회월 = 실적이 입력된 가장 최근 달(진행 중인 달), 없으면 8월 실측
  const acts = [...dashActual.months].sort();
  msel2.value = acts.length ? acts[acts.length - 1] : '2026-08';
  msel2.onchange = () => renderDash();
  const ssel = $('dashSort');
  if (ssel) ssel.onchange = () => renderDash();
}

// 전사 대시보드 정렬 — 매장순(브랜드 고정 순서)/생산성순/인건비율순(둘 다 내림차순)
const DASH_CODE_ORDER = Object.keys(OT_DATA);
function sortDashRows(rows) {
  const mode = $('dashSort') ? $('dashSort').value : 'code';
  const out = rows.slice();
  if (mode === 'prod') return out.sort((a, b) => b.prod - a.prod);
  if (mode === 'ratio') return out.sort((a, b) => (b.ratio ?? -1) - (a.ratio ?? -1));
  return out.sort((a, b) => DASH_CODE_ORDER.indexOf(a.code) - DASH_CODE_ORDER.indexOf(b.code));
}

// 매출·근태 실적이 모두 적재된 달 (2026-08은 시드 기반 실측 모드를 그대로 사용, 2026-09부터 DB 실적)
let dashActual = { months: new Set(), last: null };
async function loadActualCoverage() {
  dashActual = { months: new Set(), last: null };
  try {
    const [a, b] = await Promise.all([
      sb.from('ot_sales_daily').select('sales_date').order('sales_date', { ascending: false }).limit(1),
      sb.from('ot_labor_daily').select('work_date').order('work_date', { ascending: false }).limit(1)
    ]);
    const ls = a.data && a.data[0] && a.data[0].sales_date, ll = b.data && b.data[0] && b.data[0].work_date;
    if (ls && ll) {
      const last = ls < ll ? ls : ll; // 매출·근태가 모두 있는 마지막 일자
      dashActual.last = last;
      for (let y = 2026, m = 9; `${y}-${String(m).padStart(2, '0')}` <= last.slice(0, 7);) {
        dashActual.months.add(`${y}-${String(m).padStart(2, '0')}`);
        m++; if (m > 12) { m = 1; y++; }
      }
    }
  } catch (e) { /* 실패 시 계획 모드로 폴백 */ }
}

// 진행 중인 달 누적 실적 집계 (순수 함수: 매출·근태 일별 행 → 매장별 누적치). 매출·근태가 모두 있는 영업일만 집계.
function otMtdRows(ym, salesRows, laborRows, periodRows) {
  const [y, m] = ym.split('-').map(Number), dim = new Date(y, m, 0).getDate();
  const sBy = {}, lBy = {}, pBy = {};
  salesRows.forEach(r => { (sBy[r.store_code] = sBy[r.store_code] || {})[r.sales_date] = r; });
  laborRows.forEach(r => { (lBy[r.store_code] = lBy[r.store_code] || {})[r.work_date] = r; });
  (periodRows || []).forEach(r => { (pBy[r.store_code] = pBy[r.store_code] || []).push(r); });
  let sMax = '', lMax = '';
  salesRows.forEach(r => { if (r.sales_date > sMax) sMax = r.sales_date; });
  laborRows.forEach(r => { if (r.work_date > lMax) lMax = r.work_date; });
  const dataThrough = sMax && lMax ? (sMax < lMax ? sMax : lMax) : null; // 전 매장 기준 매출·근태가 모두 올라온 마지막 일자 (labor-calc.js lcStoreCost)
  const out = [];
  for (const [code, s0] of Object.entries(OT_DATA)) {
    const S = sBy[code], L = lBy[code];
    if (!S || !L) continue;
    let sales = 0, mate = 0, ft = 0, need = 0, n = 0, first = null, last = null, mOt = 0, fOt = 0, hasOt = false;   // mOt·fOt = 추가근무(OT) 시간 누적 (메이트·정직원)
    const dayRows = [];
    for (const x of monthDates(ym, s0)) {
      const sr = S[x.iso], lr = L[x.iso];
      if (!sr || !lr || sr.is_closed || !(+sr.total > 0)) continue;
      const A = +sr.total;
      dayRows.push({ iso: x.iso, mate_mh: +lr.mate_mh || 0, ft_mh: +lr.ft_mh || 0, sales: A });
      sales += A; mate += +lr.mate_mh || 0; ft += +lr.ft_mh || 0; n++;
      if (lr.mate_ot != null || lr.ft_ot != null) { hasOt = true; mOt += +lr.mate_ot || 0; fOt += +lr.ft_ot || 0; }
      if (!first) first = x.iso;
      last = x.iso;
      need += OT_STD[code] ? OT_STD[code][stdDayKey(x)].stats.totMH : needMHof(s0, A, x.hol ? 'H' : x.wd);
    }
    if (!n) continue;
    // 누적 인건비율 = 급여가 등록된 날짜까지의 인건비 ÷ 그 날짜까지의 순매출 — 메이트 실제 급여 + 정직원(맨파워 구성×직급단가+직책수당)·연차·퇴직을 (기준일÷월일수)로 환산 — labor-calc.js
    // (생산성·목표·초과시간은 급여와 무관하므로 마지막 근태일까지 전체 기간 그대로)
    const sf = staffFor(code, ym); // 업로드된 정직원 맨파워(없으면 8월 실측 구성)
    const attByDate = {};
    for (const iso of Object.keys(L)) attByDate[iso] = +L[iso].mate_mh || 0;
    const lc = lcStoreCost({ dim, eff: s0.eff, staff: sf, dayRows, attByDate, periods: pBy[code], dataThrough });
    const labor = lc.labor;
    const adjH = otAdjHours(code, ym, last), mh = mate + ft + adjH; // 보정시간(기준정보 특이값) 반영
    // 목표 인건비율(생산성 100%) = 이 매장이 목표(곡선) 생산성을 정확히 달성했을 때의 누적 인건비율.
    //   메이트 = 필요 총 MH(매출÷목표생산성 − 정직원 MH) × 시급단가(급여대장 ÷ 가산 반영 근무시간, 급여대장 없으면 실질시급), 정직원 고정비는 그대로. 기간은 누적 인건비율과 같음(급여 등록일까지).
    const cutI = lc.cutIso; let Sc = 0, ftc = 0;
    for (const d of dayRows) { if (d.iso > cutI) break; Sc += d.sales; ftc += d.ft_mh; }
    let mateC = 0, wAllC = 0;
    for (const iso of Object.keys(L)) { if (iso > cutI) continue; const mm = +L[iso].mate_mh || 0; mateC += mm; wAllC += mm * (OT_HOLIDAYS.has(iso) ? 1.5 : 1); }
    let payRate = s0.eff;
    if (lc.hasPay) {
      const lastIso = dayRows[dayRows.length - 1].iso, cov = new Set(), payLimit = dataThrough && dataThrough > lastIso ? dataThrough : lastIso;
      (pBy[code] || []).filter(p => p.period_end <= payLimit).forEach(p => { for (let d = p.period_start; d <= p.period_end; d = lcAddDay(d, 1)) cov.add(d); });
      let wCov = 0; for (const iso of Object.keys(L)) if (cov.has(iso)) wCov += (+L[iso].mate_mh || 0) * (OT_HOLIDAYS.has(iso) ? 1.5 : 1);
      if (wCov > 0) payRate = lc.payActual / wCov;
    }
    const tProd = prodTargetAt(sales / n / 1e6);
    const costTarget = lc.fixed + lc.leave + payRate * Math.max(0, Sc / tProd - ftc - otAdjHours(code, ym, cutI)) * (mateC > 0 ? wAllC / mateC : 1);
    // 목표생산성 = 그 매장 표준표(평일/주말, 없으면 72,000원/MH 엔진)를 9월 실제 매출에 그대로 적용했을 때
    // 나왔을 생산성(=매출÷필요MH) — "메이트 초과시간"도 이 기준(필요MH) 대비로 재정의한다(값은 동일, 관점만 전환:
    // 필요MH=필요총MH-FT 고정이므로 mh-need = mate-(need-ft) = 메이트 몫 초과분과 대수적으로 같다).
    // 목표생산성 = 브랜드 목표 곡선(labor-calc.js PROD_CURVE) — 이 기간 일평균 매출에 해당하는 값. 점수·목표 달성은 이 값 기준 (2026-10-28 "3번 방식").
    // 표준표를 실제 매출에 적용했을 때의 생산성은 tableProd로 남겨 둔다(참고·메이트 초과시간 계산은 그대로 표 기준 need).
    // 초과시간 = 실제 총 근무시간 − 목표 생산성(브랜드 목표 곡선, 점수와 같은 기준)에서 필요한 시간(매출 ÷ 목표 생산성).
    //   점수가 100% 이상이면 0 이하, 미만이면 양수 (2026-11-05 사용자: 표준 시간표 기준 → 목표 생산성 기준으로 변경). need(표준표 기준)는 tableProd 참고용으로만 남긴다.
    out.push({ code, name: s0.name, sales, mh, mate, ft, mateOt: mOt, ftOt: fOt, hasOt, prod: sales / mh, need, over: mh - sales / tProd,
               targetProd: prodTargetAt(sales / n / 1e6), tableProd: need ? sales / need : null, dailyX: sales / n / 1e6,
               ratio: labor / (lc.ratioSales / 1.1) * 100, labor, ratioSales: lc.ratioSales,
               costTarget, ratioTarget: costTarget / (lc.ratioSales / 1.1) * 100, seniorShift: lc.shift || 0, adjH, adjNote: OT_ADJ[code] ? OT_ADJ[code].note : '', cutIso: lc.cutIso, hasPay: lc.hasPay,
               days: n, first, last, std: !!OT_STD[code], eff: s0.eff,
               payDays: lc.actDays, estDays: lc.estDays, badPeriods: lc.bad });
  }
  return out; // 정렬은 렌더링 시점(sortDashRows)에서 적용 — 코드 순서 그대로 반환
}

// dashMonth/dashSort를 빠르게 연속 변경하면 먼저 시작한 비동기 요청이 나중에 끝나며 최신 결과를
// 옛날 결과로 덮어쓸 수 있다(경쟁 상태) — renderDash가 매 호출마다 올리는 dashReqId로 막는다.
let dashReqId = 0;
let dashChartData = null; // 산점도(ot-charts.js)에 넘길 {rows, label} — 표와 같은 행
// 누적 대시보드가 쓰는 3개 쿼리. 시작할 때 미리 요청해 두면(dashPre) 화면을 그릴 때 다시 받지 않는다.
let dashPre = null;
function dashQueries(ym) {
  const [y, m] = ym.split('-').map(Number);
  const start = `${ym}-01`, endEx = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
  return Promise.all([
    sb.from('ot_sales_daily').select('store_code,sales_date,total,is_closed').gte('sales_date', start).lt('sales_date', endEx).limit(1000),
    sb.from('ot_labor_daily').select('store_code,work_date,mate_mh,ft_mh,mate_ot,ft_ot').gte('work_date', start).lt('work_date', endEx).limit(1000),
    sb.from('ot_labor_periods').select('store_code,period_start,period_end,mate_pay,mate_mh').gte('period_start', start).lt('period_start', endEx).limit(1000)
  ]);
}
async function renderDashMTD(ym, myReq) {
  $('dashTable').innerHTML = '<p class="dnote" style="padding:8px 0">누적 실적 집계 중…</p>';
  const pre = dashPre && dashPre.ym === ym ? dashPre.p : null; dashPre = null; // 미리 받은 값은 한 번만 쓴다(이후 새로고침은 다시 받는다)
  const [sr, lr, pr] = await (pre || dashQueries(ym));
  if (myReq !== dashReqId) return; // 그 사이 더 최신 조회로 바뀜 — 이 결과는 버린다
  const rows = sortDashRows(otMtdRows(ym, sr.data || [], lr.data || [], pr.data || []));
  if (!rows.length) { $('dashTable').innerHTML = '<p class="dnote" style="padding:8px 0">이 달에 적재된 실적이 없습니다.</p>'; $('dashKpis').innerHTML = ''; return; }
  const last = rows.reduce((a, r) => r.last > a ? r.last : a, ''), first = rows.reduce((a, r) => !a || r.first < a ? r.first : a, '');
  $('dashSub').textContent = `${ym} 누적 실적 (${first.slice(5)}~${last.slice(5)}) — 입력된 매출·근태 실적 기준이며, 인건비율은 급여대장이 등록된 날짜까지 누적합니다. 행을 누르면 그 매장의 매장 피드백으로 이동합니다.`;
  dashChartData = { rows, label: `${+ym.slice(5)}월 누적 (~${last.slice(5).replace('-', '/')})` };
  const tSales = rows.reduce((t, r) => t + r.sales, 0), tMH = rows.reduce((t, r) => t + r.mh, 0);
  const tNeed = rows.reduce((t, r) => t + r.sales / r.targetProd, 0); // 목표(곡선) 생산성을 달성했다면 쓰는 총 MH
  const rCut = rows.reduce((a, r) => r.cutIso > a ? r.cutIso : a, ''); // 누적 인건비율 기준일 = 매장들의 급여 등록일 중 가장 늦은 날
  const hqCost = lcHqCost(new Date(+ym.slice(0, 4), +ym.slice(5, 7), 0).getDate(), rCut) + rows.reduce((t, r) => t + (r.seniorShift || 0), 0); // 본부 인건비 안분 + 선임점장 급여 이관분
  const tRatioSales = rows.reduce((t, r) => t + r.ratioSales, 0);
  const tLaborStores = rows.reduce((t, r) => t + r.labor, 0), tLabor = tLaborStores + hqCost, ratioTot = tLabor / (tRatioSales / 1.1) * 100;
  const nEst = rows.filter(r => !r.hasPay || r.estDays > 0).length;
  const nWarn = rows.filter(r => r.badPeriods.length).length; // 급여대장 시간이 출퇴근 기록과 ±20% 넘게 다른 매장 (참고 표시, 계산엔 그대로 사용)
  const nOk = rows.filter(r => r.targetProd != null && r.prod >= r.targetProd).length;
  const overRows = rows.filter(r => r.over > 0);
  const overMH = overRows.reduce((t, r) => t + r.over, 0), overCost = overRows.reduce((t, r) => t + r.over * r.eff, 0);
  const overPct = tLabor ? overCost / tLabor * 100 : 0;
  const score = (tNeed / tMH * 100).toFixed(0);
  const nCap = rows.filter(r => r.ratio > LABOR_CAP * 100).length;
  $('dashKpis').innerHTML =
    `<div><div class="k">전사 누적 매출 · 누적 인건비율 (${ym.slice(5)}월)</div><div class="v">${(tRatioSales / 1e8).toFixed(1)}억 <span style="font-size:15px;font-weight:700;color:var(--muted)">· ${ratioTot.toFixed(1)}%</span></div><div class="s">${rows.length}개 매장 · ${first.slice(5)}~${rCut.slice(5)} 급여 등록일까지 누적 · 인건비율 = (매장 인건비 + 본부 인건비 안분) ÷ 순매출${nEst ? ` · <span style="color:var(--crit)">급여대장 없어 추정 ${nEst}개점</span>` : ''}${nWarn ? ` · <span style="color:var(--warn)">급여대장·출퇴근 시간 차이 큰 매장 ${nWarn}곳(참고)</span>` : ''}</div></div>` +
    `<div><div class="k">전사 누적 생산성</div><div class="v">${won(tSales / tMH)} <span style="font-size:15px;font-weight:700;color:var(--good)">(${score}%)</span></div><div class="s">원/MH · 누적 ${won(tMH)}MH, 달성목표 기준 ${won(tNeed)}MH 환산치</div></div>` +
    `<div><div class="k">목표 달성 매장</div><div class="v">${nOk} / ${rows.length}</div><div class="s">누적 생산성 ≥ 매장별 목표생산성 · 인건비율 ${Math.round(LABOR_CAP * 100)}% 초과 ${nCap}곳</div></div>` +
    `<div><div class="k">과잉 투입 인건비 (누적)</div><div class="v" style="color:var(--crit)">+${won(overCost / 10000)}만원</div><div class="s">메이트 초과 +${won(overMH)}h · 인건비의 ${overPct.toFixed(1)}%</div></div>`;
  const maxOver = Math.max(...rows.map(r => Math.abs(r.over)), 1);
  // 브랜드(로운) 합계 행 — 생산성은 전 매장 합산, 인건비율은 본부 인건비 안분 포함, 목표 인건비율은 전 매장이 목표생산성을 달성했을 때
  const bTargetProd = tNeed > 0 ? tSales / tNeed : null, bSc = prodScore(tSales / tMH, bTargetProd);
  const bTargetRatio = (rows.reduce((t, r) => t + r.costTarget, 0) + hqCost) / (tRatioSales / 1.1) * 100, bOver = rows.reduce((t, r) => t + r.over, 0);
  // OT 열: 출퇴근 기록부에서 읽은 추가근무 시간(누적). 아직 OT를 읽어 저장하지 않은 기간은 — 로 표시 (출퇴근 기록부를 다시 올리면 채워짐)
  const otCells = r => r.hasOt ? `<td style="font-weight:600">${won(r.ftOt)}h</td><td style="font-weight:600">${won(r.mateOt)}h</td>` : '<td style="color:#bbb">—</td><td style="color:#bbb">—</td>';
  const rbOf = v => v > LABOR_CAP * 100 ? 'c' : v <= 24 ? 'g' : v <= 28 ? 'w' : 'c', scColOf = sc => !sc ? '' : sc.level === 'g' ? 'var(--good)' : sc.level === 'w' ? 'var(--warn)' : 'var(--crit)';
  // 생산성 점수 신호등 — 빨강 <90% / 초록 ≥100% / 사이 주황 (PROD_CURVE.lampRed·lampGreen)
  const lampTip = `생산성 점수 ${PROD_CURVE.lampRed}% 미만 빨강 · ${PROD_CURVE.lampGreen}% 이상 초록 · 사이 주황`;
  const lampDot = sc => sc ? `<span title="${lampTip} (점수 ${sc.raw.toFixed(1)}%)" style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${scColOf(sc)};vertical-align:middle;margin-right:5px"></span>` : '';
  // 1차목표 대비 (2026-12-18) — 목표 생산성(곡선)에서 필요한 시간 대비 실제 근무시간이 몇 % 많은지 + 그 시간.
  //   막대: −20% ~ +30%, 세로선 = 목표(0%). 구간 색은 점수 신호등과 같다(점수 100% 이상 = 초과 0% 이하 초록, 90% 미만 = 약 +11% 초과 빨강).
  const GB_MIN = -20, GB_MAX = 30, gbPos = p => (Math.max(GB_MIN, Math.min(GB_MAX, p)) - GB_MIN) / (GB_MAX - GB_MIN) * 100;
  const goalBar = (prod, target, over, sc) => {
    if (!sc || !(prod > 0) || !(target > 0)) return '<td>-</td>';
    const p = (target / prod - 1) * 100, col = scColOf(sc), z = gbPos(0), r = gbPos((100 / PROD_CURVE.lampRed - 1) * 100);
    const pTxt = (Math.round(p) > 0 ? '+' : '') + (Math.round(p) || 0) + '%', hTxt = (Math.round(over) > 0 ? '+' : '') + won(over) + 'h';
    return `<td title="목표 생산성 ${won(target)}원/MH 대비 근무시간 ${pTxt} (${hTxt})">` +
      `<div style="display:flex;justify-content:space-between;align-items:baseline;gap:6px"><b style="color:${col};font-size:12.5px">${pTxt}</b><span style="font-size:10.5px;color:var(--muted2)">${hTxt}</span></div>` +
      `<div style="position:relative;height:7px;margin-top:2px;border-radius:5px;background:linear-gradient(to right,#d5ead9 0 ${z}%,#fbe7a6 ${z}% ${r}%,#f8cbc6 ${r}% 100%)">` +
      `<span style="position:absolute;left:${z}%;top:-2px;width:2px;height:11px;margin-left:-1px;background:#6b6f76"></span>` +
      `<span style="position:absolute;left:${Math.max(4, Math.min(96, gbPos(p)))}%;top:-2px;width:11px;height:11px;margin-left:-5.5px;border-radius:50%;background:${col};border:2px solid #fff;box-shadow:0 0 0 1px #d9dbe0;box-sizing:border-box"></span></div></td>`;
  };
  let html = '<table class="mtd"><colgroup><col style="width:10%"><col style="width:5.5%"><col style="width:3.5%"><col style="width:6%"><col style="width:6.5%"><col style="width:6.5%"><col style="width:7.5%"><col style="width:10.5%"><col style="width:6.5%"><col style="width:5%"><col style="width:5%"><col style="width:8%"><col style="width:6%"><col style="width:13.5%"></colgroup>' +
    '<thead><tr><th>매장</th><th>점장</th><th>셀</th><th>누적<br>매출(억)</th><th title="매장 달성 가능 목표 — 잘 관리하는 매장이 그 매출에서 해낸 수준(일평균 매출 기준). 매장 칸에 마우스를 올리면 브랜드 최종 경영목표도 보입니다">달성목표<br>생산성</th><th>누적<br>생산성</th><th title="점 색 = 신호등: 생산성 점수 90% 미만 빨강 · 100% 이상 초록 · 사이 주황">생산성<br>점수</th><th title="목표 생산성에서 필요한 근무시간 대비 실제 근무시간이 몇 % 많은지(시간). 왼쪽(초록)일수록 좋음, 세로선 = 목표">1차목표<br>대비</th><th>누적<br>인건비율</th><th title="출퇴근 기록부의 근무시간 외 추가근무(OT, over time) — 정직원(관리자). 이번 달 누적">관리자<br>OT</th><th title="출퇴근 기록부의 근무시간 외 추가근무(OT, over time) — 메이트. 이번 달 누적">메이트<br>OT</th><th>메이트<br>초과시간</th><th title="그 매장이 목표생산성(100%)을 달성했을 때의 인건비율">목표<br>인건비율</th><th style="text-align:left" title="어느 요일유형·시간대 구간에서 시간을 더 쓰는지(월 기준 시간). 피어(같은 매출대 3개점) 대비를 먼저, 2개가 안 되면 목표(곡선) 대비로 채움, 가장 큰 1가지. 월 10시간 미만은 표시하지 않음">조치할 것</th></tr></thead><tbody>';
  html += `<tr style="background:var(--surface-1);font-weight:700"><td title="브랜드 합계 — 인건비율에는 본부 인건비 안분액 포함">로운 <span style="font-size:11px;font-weight:400;color:var(--muted2)">브랜드</span></td><td></td><td></td><td>${(tSales / 1e8).toFixed(2)}</td>` +
    `<td>${bTargetProd != null ? won(bTargetProd) : '-'}</td><td><b>${won(tSales / tMH)}</b></td><td>${lampDot(bSc)}${bSc ? `<b style="color:${scColOf(bSc)}">${bSc.shown.toFixed(0)}%</b>` : '-'}</td>` +
    goalBar(tSales / tMH, bTargetProd, bOver, bSc) +
    `<td><span class="band ${rbOf(ratioTot)}">${ratioTot.toFixed(1)}%</span></td>` +
    otCells(rows.some(r => r.hasOt) ? { hasOt: true, ftOt: rows.reduce((t, r) => t + (r.ftOt || 0), 0), mateOt: rows.reduce((t, r) => t + (r.mateOt || 0), 0) } : { hasOt: false }) +
    `<td style="color:${bOver > 0 ? 'var(--crit)' : 'var(--good)'};font-weight:700">${bOver > 0 ? '+' + won(bOver) : won(bOver)}h</td>` +
    `<td><b style="color:var(--ink,#111)">${bTargetRatio.toFixed(1)}%</b></td><td class="sg" data-code="*" style="text-align:left;font-size:12px;font-weight:400;white-space:nowrap">…</td></tr>`;
  for (const r of rows) {
    const w = Math.round(Math.abs(r.over) / maxOver * 50);
    const rb = r.ratio > LABOR_CAP * 100 ? 'c' : r.ratio <= 24 ? 'g' : r.ratio <= 28 ? 'w' : 'c';
    const capMark = r.ratio > LABOR_CAP * 100 ? ` title="상한 ${Math.round(LABOR_CAP * 100)}% 초과"` : '';
    const sc = prodScore(r.prod, r.targetProd), scLv = sc ? sc.level : 'c';
    const scCol = scLv === 'g' ? 'var(--good)' : scLv === 'w' ? 'var(--warn)' : 'var(--crit)';
    const scTxt = sc ? `<b style="color:${scCol}">${sc.shown.toFixed(0)}%</b>${sc.surplus > 0.5 ? ` <span style="font-size:11px;color:var(--muted2)">+${sc.surplus.toFixed(0)}% 여유</span>` : ''}` : '-';
    const overColor = r.over > 0 ? 'var(--crit)' : 'var(--good)';
    // 기준 열을 없애는 대신 매장명 툴팁으로 이관 — 급여 추정·시간차는 눈에 띄게 표식만 남김
    const basis = `${r.std ? '표준표' : '엔진'} ${r.days}일 · ` + (r.estDays ? `급여 추정 ${r.estDays}일` : `급여 실제 ~${r.cutIso.slice(5).replace('-', '/')}`) +
      (r.badPeriods.length ? ` · 급여대장 시간이 출퇴근 기록과 ±20% 넘게 다른 구간(계산엔 급여대장 그대로 사용): ${r.badPeriods.join(', ')}` : '');
    const adjFlag = r.adjH ? ` <span style="color:var(--muted2);font-size:11px" title="${adjEsc(r.adjNote || '특이값')} — 보정시간 ${r.adjH > 0 ? '+' : ''}${Math.round(r.adjH)}h(월 환산 누적)">보정 ${r.adjH > 0 ? '+' : ''}${Math.round(r.adjH)}h</span>` : '';
    const flag = (r.estDays ? ' <span style="color:var(--crit);font-size:11px">급여 추정</span>' : r.badPeriods.length ? ' <span style="color:var(--warn);font-size:11px">시간차 확인</span>' : '') + adjFlag;
    html += `<tr class="rowlink" data-code="${r.code}"><td title="${basis}">${r.name}${flag}</td><td>${adjEsc(leadOf(r.code, ym).lead_name || '-')}</td><td>${leadOf(r.code, ym).cell ? leadOf(r.code, ym).cell + '셀' : '-'}</td><td>${(r.sales / 1e8).toFixed(2)}</td>` +
      `<td title="브랜드 최종 경영목표 ${won(prodMgmtAt(r.dailyX))}원/MH (참고)">${r.targetProd != null ? won(r.targetProd) : '-'}</td><td><b>${won(r.prod)}</b></td><td>${lampDot(sc)}${scTxt}</td>` +
      goalBar(r.prod, r.targetProd, r.over, sc) +
      `<td><span class="band ${rb}"${capMark}>${r.ratio.toFixed(1)}%</span></td>` +
      otCells(r) +
      `<td style="color:${overColor};font-weight:700">${r.over > 0 ? '+' + won(r.over) : won(r.over)}h <span class="mini" style="width:${w}px;background:${overColor}"></span></td>` +
      `<td><span style="color:var(--ink,#111)" title="생산성 100% 달성 시 ${r.name} 인건비율">${r.ratioTarget.toFixed(1)}%</span></td><td class="sg" data-code="${r.code}" style="text-align:left;font-size:12px;white-space:nowrap">…</td></tr>`;
  }
  $('dashTable').innerHTML = html + '</tbody></table>';
  if (window.ocFillSuggest) ocFillSuggest(ym, myReq); // 제안 열은 시간대별 근태(ot-charts.js)를 불러온 뒤 채운다
}

async function renderDash() {
  const myReq = ++dashReqId;
  buildDashMonthOptions();
  const ym = $('dashMonth') ? $('dashMonth').value : '2026-08';

  if (ym === '2026-08') { // ---- 실측 모드 ----
    $('dashSub').textContent = '2026-08 실측(근태·매출) 기준 — 행을 누르면 그 매장의 매장 피드백으로 이동합니다.';
    const rows = sortDashRows(Object.entries(OT_DATA).filter(([, s]) => s.aug) // 실측 없는 신규점(동부산)은 실측 모드에서 제외
      .map(([code, s]) => {
      const need = monthNeedMH(code, '2026-08', s.augM); // 운영 제약 포함 필요 (피드백과 동일 산식)
      // 8월 실측 인건비 근사: 메이트(실근무MH×실질시급) + 정직원 급여 + 연차수당 + 퇴직(순매출 0.6%)
      const labor = s.aug.mmh * s.eff + s.fullpay + s.nfull * 100000 + s.augM / 1.1 * 0.006;
      const augOpen = monthDates('2026-08', s).filter(x => !x.closed).length;
      return { code, name: s.name, sales: s.augM, mh: s.aug.mh, dailyX: augOpen ? s.augM / augOpen / 1e6 : null,
               prod: s.aug.prod, need, over: s.aug.mh - need, needTheory: s.aug.need,
               labor, ratio: labor / (s.augM / 1.1) * 100 };
    }));
    dashChartData = { rows, label: '8월 실측' };
    const tSales = rows.reduce((t, r) => t + r.sales, 0);
    const tMH = rows.reduce((t, r) => t + r.mh, 0);
    const tOver = rows.reduce((t, r) => t + Math.max(0, r.over), 0);
    const nOk = rows.filter(r => r.prod >= TARGET).length;
    const laborTot = rows.reduce((t, r) => t + r.labor, 0);
    const ratioTot = laborTot / (tSales / 1.1) * 100;
    // 과잉 MH를 인건비액으로 환산(매장별 실질시급) — 줄였다면 그대로 이익이 됐을 금액
    const overCost = rows.reduce((t, r) => t + Math.max(0, r.over) * OT_DATA[r.code].eff, 0);
    const overPct = laborTot ? overCost / laborTot * 100 : 0;
    // 이론 여지: 순수 목표 환산(매출÷72,000, 제약 미포함) 대비
    const overTheory = rows.reduce((t, r) => t + Math.max(0, r.mh - r.needTheory), 0);
    const score = (tSales / tMH / TARGET * 100).toFixed(0);
    $('dashKpis').innerHTML =
      `<div><div class="k">전사 매출 · 인건비율 (8월)</div><div class="v">${(tSales/1e8).toFixed(1)}억 <span style="font-size:15px;font-weight:700;color:var(--muted)">· ${ratioTot.toFixed(1)}%</span></div><div class="s">17개 매장 · 인건비율 = 총 인건비 ÷ 순매출</div></div>` +
      `<div><div class="k">전사 생산성</div><div class="v">${won(tSales/tMH)} <span style="font-size:15px;font-weight:700;color:var(--good)">(${score}%)</span></div><div class="s">원/MH · 브랜드 생산성 점수, 목표 72,000</div></div>` +
      `<div><div class="k">목표 달성 매장</div><div class="v">${nOk} / ${rows.length}</div><div class="s">생산성 ≥ 72,000</div></div>` +
      `<div><div class="k">과잉 투입 인건비</div><div class="v" style="color:var(--crit)">+${won(overCost/10000)}만원</div><div class="s">+${won(tOver)} MH(운영 제약 반영) · 인건비의 ${overPct.toFixed(1)}% · 이론 여지 +${won(overTheory)} MH</div></div>`;
    const maxOver = Math.max(...rows.map(r => Math.abs(r.over)));
    let html = '<table><colgroup><col style="width:150px"><col style="width:80px"><col style="width:80px"><col style="width:90px"><col style="width:80px"><col style="width:90px"><col style="width:170px"><col style="width:90px"></colgroup>' +
      '<thead><tr><th>매장</th><th>매출(억)</th><th>총 MH</th><th>생산성(원/MH)</th><th>생산성 점수</th><th>인건비율</th><th>과잉 MH</th><th>밴드</th></tr></thead><tbody>';
    for (const r of rows) {
      const b = prodBand(r.prod);
      const rb = r.ratio > LABOR_CAP * 100 ? 'c' : r.ratio <= 24 ? 'g' : r.ratio <= 28 ? 'w' : 'c';
      const w = Math.round(Math.abs(r.over) / maxOver * 90);
      html += `<tr class="rowlink" data-code="${r.code}"><td>${r.name}</td><td>${(r.sales/1e8).toFixed(2)}</td>` +
        `<td>${won(r.mh)}</td><td><b>${won(r.prod)}</b></td><td><b>${(r.prod / TARGET * 100).toFixed(0)}%</b></td>` +
        `<td><span class="band ${rb}">${r.ratio.toFixed(1)}%</span></td>` +
        `<td>${r.over > 0 ? '+' + won(r.over) : won(r.over)} <span class="mini" style="width:${w}px;${r.over<=0?'background:var(--dark)':''}"></span></td>` +
        `<td><span class="band ${b}">${b==='g'?'목표권':b==='w'?'관리':'미달'}</span></td></tr>`;
    }
    $('dashTable').innerHTML = html + '</tbody></table>';
  } else if (dashActual.months.has(ym)) { // ---- 진행 중인 달: 누적 실적 ----
    await renderDashMTD(ym, myReq);
  } else { // ---- 계획 모드 ----
    $('dashSub').textContent = `${ym} 계획 기준 — 확정 저장된 월 계획이 있으면 그 값을, 없으면 매출 앱의 현재 예상매출(확정 예측 + 지금까지 실적)을, 그마저 없으면 8월 매출로 계산합니다. 실적이 적재되면(M2) 자동으로 실측으로 전환됩니다.`;
    $('dashTable').innerHTML = '<p class="dnote" style="padding:8px 0">계획 계산 중…</p>';
    // 확정 저장된 계획 불러오기 (없거나 실패해도 기본값으로 진행)
    let saved = {};
    try {
      const { data } = await sb.from('ot_plan_runs')
        .select('store_code,forecast_sales,staffing_snapshot,output').eq('ym', ym).eq('status', 'confirmed');
      (data || []).forEach(p => { saved[p.store_code] = p; });
    } catch (e) { /* 무시 */ }
    // 매출 앱의 "현재 예상매출"(landing) — 확정 예측(sf_forecast_runs)의 남은 날짜 예측 + 이미 지난 날짜는
    // 실적(ot_sales_daily)으로 대체. 매출 앱 브랜드 대시보드와 같은 계산(sales.js renderBrand)이라 숫자가 맞는다.
    const fcRun = SF_RUNS.find(r => r.ym === ym && r.kind === '확정');
    const actByCode = {};
    if (fcRun) {
      try {
        const [fy, fm] = ym.split('-').map(Number);
        const start = `${ym}-01`, endEx = fm === 12 ? `${fy + 1}-01-01` : `${fy}-${String(fm + 1).padStart(2, '0')}-01`;
        const { data } = await sb.from('ot_sales_daily').select('store_code,sales_date,total,is_closed')
          .gte('sales_date', start).lt('sales_date', endEx).limit(1000);
        (data || []).forEach(r2 => {
          if (r2.is_closed || !(+r2.total > 0)) return;
          (actByCode[r2.store_code] = actByCode[r2.store_code] || {})[r2.sales_date] = +r2.total;
        });
      } catch (e) { /* 실패 시 확정 예측만 사용 */ }
    }
    if (myReq !== dashReqId) return; // 그 사이 더 최신 조회로 바뀜 — 이 결과는 버린다
    function landingFor(code) {
      if (!fcRun || !fcRun.daily?.stores?.[code]) return null;
      const f = fcRun.daily.stores[code], act = actByCode[code] || {};
      let landing = 0;
      for (const d of Object.keys(f.daily)) landing += (act[d] != null ? act[d] : (f.daily[d] || 0));
      for (const d of Object.keys(act)) if (!(d in f.daily)) landing += act[d];
      return landing;
    }
    const rows = sortDashRows(Object.entries(OT_DATA).filter(([code]) => otCloseFrac(code, ym) > 0).map(([code, s]) => { // 폐점 후 달의 폐점 매장은 제외
      const p = saved[code];
      const live = landingFor(code);
      const M = p ? Number(p.forecast_sales) : (live != null ? live : s.augM);
      const sf = staffFor(code, ym); // 업로드된 정직원 맨파워(없으면 8월 실측 구성)
      const nfull = p?.staffing_snapshot?.nfull ?? sf.nfull;
      const fullpay = p?.staffing_snapshot?.fullpay ?? sf.fullpay;
      const plan = computeMonthPlan(code, ym, M, nfull, fullpay);
      const prod = M / plan.totMH;
      const stdTag = (plan.std ? (plan.capped ? '<br>표준표·상한 적용' : '<br>표준표') : '') + (!p && sf.srcYm ? '<br>정직원 맨파워' : '');
      const srcBase = p ? '확정 계획' : (live != null ? '매출예측 연동' : '8월 매출(기본값)');
      return { code, name: s.name, sales: M, mh: plan.totMH, prod, dailyX: plan.openDays ? M / plan.openDays / 1e6 : null,
               ratio: plan.std ? plan.ratio : (p?.output?.ratio ?? plan.ratio), src: srcBase + stdTag };
    }));
    dashChartData = { rows, label: `${+ym.slice(5)}월 계획` };
    const tSales = rows.reduce((t, r) => t + r.sales, 0);
    const tMH = rows.reduce((t, r) => t + r.mh, 0);
    const nOk = rows.filter(r => r.prod >= TARGET).length;
    const nSaved = rows.filter(r => r.src === '확정 계획').length;
    const wRatio = rows.reduce((t, r) => t + r.ratio * r.sales, 0) / tSales;
    $('dashKpis').innerHTML =
      `<div><div class="k">전사 예상매출 (${ym.slice(5)}월)</div><div class="v">${(tSales/1e8).toFixed(1)}억</div><div class="s">확정 계획 ${nSaved} / ${rows.length} 매장</div></div>` +
      `<div><div class="k">전사 계획 생산성</div><div class="v">${won(tSales/tMH)}</div><div class="s">원/MH · 목표 72,000</div></div>` +
      `<div><div class="k">목표 달성 매장</div><div class="v">${nOk} / ${rows.length}</div><div class="s">계획 생산성 ≥ 72,000</div></div>` +
      `<div><div class="k">전사 예상 인건비율</div><div class="v">${wRatio.toFixed(1)}%</div><div class="s">매출 가중평균</div></div>`;
    let html = '<table><colgroup><col style="width:150px"><col style="width:90px"><col style="width:85px"><col style="width:95px"><col style="width:80px"><col style="width:95px"><col style="width:90px"><col style="width:85px"></colgroup>' +
      '<thead><tr><th>매장</th><th>예상매출(억)</th><th>계획 MH</th><th>계획 생산성</th><th>생산성 점수</th><th>예상 인건비율</th><th>밴드</th><th>기준</th></tr></thead><tbody>';
    for (const r of rows) {
      const b = prodBand(r.prod);
      const rb = r.ratio <= 24 ? 'g' : r.ratio <= 28 ? 'w' : 'c';
      html += `<tr class="rowlink" data-code="${r.code}"><td>${r.name}</td><td>${(r.sales/1e8).toFixed(2)}</td>` +
        `<td>${won(r.mh)}</td><td><b>${won(r.prod)}</b></td><td><b>${(r.prod / TARGET * 100).toFixed(0)}%</b></td>` +
        `<td><span class="band ${rb}">${r.ratio.toFixed(1)}%</span></td>` +
        `<td><span class="band ${b}">${b==='g'?'목표권':b==='w'?'관리':'미달'}</span></td>` +
        `<td class="d" style="font-size:11px">${r.src}</td></tr>`;
    }
    $('dashTable').innerHTML = html + '</tbody></table>';
  }

  if (window.ocRenderScatter && myReq === dashReqId) ocRenderScatter(dashChartData); // 매출 대비 근무시간·인건비율 산점도 (ot-charts.js) — 위 표와 같은 행
  $('dashTable').querySelectorAll('tr.rowlink').forEach(tr => {
    tr.onclick = async () => {
      // 행 클릭 → 그 매장·그 달의 매장 피드백 (계획 시뮬레이션은 메뉴에서 뺐다, 2026-12-17)
      if (typeof buildFbControls === 'function') buildFbControls();
      const fsel = $('fbStore'), fmon = $('fbMonth'), mv = $('dashMonth') ? $('dashMonth').value : null;
      if (fsel && [...fsel.options].some(o => o.value === tr.dataset.code)) fsel.value = tr.dataset.code;
      if (fmon && mv && [...fmon.options].some(o => o.value === mv)) fmon.value = mv;
      showView('feedback');
    };
  });
}

// ---------- S5 기준정보 ----------
const otThisYm = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
function renderRef() {
  if (!gradeCost) return; // 단가 미로드(비-planner) 방어
  let gh = '<table><colgroup><col><col style="width:130px"><col style="width:120px"></colgroup><thead><tr><th>직급</th><th>월 표준 인건비(원)</th><th>월 직책수당(원)</th></tr></thead><tbody>';
  for (const g of GRADE_ORDER)
    gh += `<tr><td>${g}</td><td><input type="number" step="10000" data-grade="${g}" value="${gradeCost[g]}"></td>` +
      `<td><input type="number" step="10000" data-allow="${g}" value="${(gradeAllow && gradeAllow[g]) || 0}"></td></tr>`;
  $('gradeTable').innerHTML = gh + '</tbody></table>';
  $('gradeTable').querySelectorAll('input').forEach(inp => {
    inp.oninput = () => {
      if (inp.dataset.allow) { gradeAllow = gradeAllow || {}; gradeAllow[inp.dataset.allow] = +inp.value || 0; }
      else gradeCost[inp.dataset.grade] = +inp.value || 0;
      updateStaffSum(); render();
    };
  });
  let ch = '<table><colgroup><col style="width:110px"><col style="width:90px"><col style="width:80px"><col></colgroup>' +
    '<thead><tr><th>매장</th><th>실질시급</th><th>공휴일지수</th><th>정직원 구성(8월)</th></tr></thead><tbody>';
  for (const [code, s] of Object.entries(OT_DATA)) {
    if (otHidden(code, otThisYm())) continue;
    const st = OT_STAFF0[code] || {};
    const txt = GRADE_ORDER.filter(g => st[g]).map(g => `${g}${st[g] > 1 ? '×' + st[g] : ''}`).join(' · ');
    ch += `<tr><td>${s.name}</td><td>${won(s.effBase)}</td><td>×${s.hol.toFixed(2)}</td><td style="text-align:left;white-space:normal">${txt}</td></tr>`;
  }
  $('coeffTable').innerHTML = ch + '</tbody></table>';
  renderAdjTable();
}
// ---------- 기준정보: 매장별 특이값 입력표 ----------
const adjEsc = v => String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
function renderAdjTable() {
  const box = $('adjTable'); if (!box) return;
  let h = '<table><colgroup><col style="width:150px"><col><col style="width:150px"></colgroup><thead><tr><th>매장명</th><th>특이사항</th><th>보정시간(월, h)</th></tr></thead><tbody>';
  for (const [code, s] of Object.entries(OT_DATA)) {
    if (otHidden(code, otThisYm())) continue;
    const a = OT_ADJ[code] || { note: '', hours: 0 };
    h += `<tr><td>${s.name}</td><td><input type="text" data-adjnote="${code}" value="${adjEsc(a.note)}" placeholder="예) 반합 사용으로 조리 인원 증가" style="width:100%;height:32px;font-size:14px;padding:0 8px;text-align:left"></td>` +
      `<td><input type="number" step="1" data-adjh="${code}" value="${a.hours || ''}" placeholder="0"></td></tr>`;
  }
  box.innerHTML = h + '</tbody></table>';
}
$('saveAdjBtn').onclick = async () => {
  const msg = $('adjMsg'); msg.className = 'plan-msg'; msg.textContent = '저장 중…';
  const rows = [], del = [];
  for (const code of Object.keys(OT_DATA)) {
    if (!document.querySelector(`[data-adjnote="${code}"]`)) continue;   // 폐점으로 표에서 뺀 매장은 저장값을 그대로 둔다
    const note = (document.querySelector(`[data-adjnote="${code}"]`).value || '').trim(), hours = +document.querySelector(`[data-adjh="${code}"]`).value || 0;
    if (note || hours) rows.push({ store_code: code, note: note || null, adj_hours: hours, updated_at: new Date().toISOString() }); else del.push(code);
  }
  const r1 = rows.length ? await sb.from('ot_store_adjust').upsert(rows) : { error: null };
  const r2 = del.length ? await sb.from('ot_store_adjust').delete().in('store_code', del) : { error: null };
  const err = r1.error || r2.error;
  if (err) { msg.className = 'plan-msg err'; msg.textContent = 'DB 저장 실패(' + err.message + ')'; return; }
  OT_ADJ = {}; rows.forEach(r => { OT_ADJ[r.store_code] = { note: r.note || '', hours: r.adj_hours }; });
  msg.className = 'plan-msg ok'; msg.textContent = `저장됨 (${rows.length}개 매장) — 전사 대시보드·매장 피드백의 생산성에 반영됩니다`;
  renderDash();
};

$('saveGradesBtn').onclick = async () => {
  if (!gradeCost) return;
  const msg = $('gradeMsg'); msg.className = 'plan-msg'; msg.textContent = '저장 중…';
  const rows = GRADE_ORDER.map((g, i) => ({ grade: g, std_monthly_cost: gradeCost[g], allowance: (gradeAllow && gradeAllow[g]) || 0, sort: i }));
  const { error } = await sb.from('ot_grades').upsert(rows);
  if (error) { msg.className = 'plan-msg err'; msg.textContent = 'DB 저장 실패(' + error.message + ') — 이 세션에는 반영됨'; }
  else { msg.className = 'plan-msg ok'; msg.textContent = '저장됨'; }
};

// ---------- S2 계획: 입력 구성 ----------
const sel = $('store'), msel = $('month');
async function buildPlanInputs() {
  sel.innerHTML = '';
  for (const [code, s] of Object.entries(OT_DATA)) {
    const o = document.createElement('option'); o.value = code; o.textContent = '로운 ' + s.name + '점'; sel.appendChild(o);
  }
  msel.innerHTML = '';
  for (let y = 2026, m = 9;;) {
    const v = `${y}-${String(m).padStart(2, '0')}`;
    const o = document.createElement('option'); o.value = v; o.textContent = `${y}년 ${m}월`; msel.appendChild(o);
    m++; if (m > 12) { m = 1; y++; } if (y === 2028) break;
  }
  sel.value = 'RU019'; msel.value = defaultYm();
  otHideOptions(sel, c => otHidden(c, msel.value));
  loadStaff(sel.value);
  await syncMsalesFromForecast();
}
function defaultYm() { // 이번 달 (2026-10-02 사용자 피드백 — 처음 열면 다음 달이 아니라 지금 달로)
  const d = new Date();
  const v = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  return [...msel.options].some(o => o.value === v) ? v : msel.options[0].value;
}
function loadStaff(code, ym) {
  const r = rosterFor(code, ym || msel.value);
  staffCnt = r ? { ...r.counts } : { ...(OT_STAFF0[code] || {}) };
  staffSrcYm = r ? r.ym : null;
  const grid = $('staffGrid'); grid.innerHTML = '';
  for (const g of GRADE_ORDER) {
    const v = staffCnt[g] || 0;
    const d = document.createElement('div');
    d.className = 'sg' + (v ? ' nz' : '');
    d.innerHTML = `<div class="g">${g}</div><input type="number" min="0" max="9" step="1" value="${v}" data-g="${g}">`;
    d.querySelector('input').oninput = e => {
      staffCnt[g] = Math.max(0, Math.round(+e.target.value || 0));
      d.classList.toggle('nz', staffCnt[g] > 0);
      updateStaffSum(); render();
    };
    grid.appendChild(d);
  }
  updateStaffSum();
}
function staffTotals(code) {
  return calcStaffPay(code, staffCnt, { seed: !staffSrcYm }); // 맨파워 구성이면 월별 계산, 8월 실측 기본 구성이면 8월 보정 포함
}
function updateStaffSum() {
  // 합계·월급여 문구는 화면이 번잡하다는 피드백으로 제거 (2026-10-02) — staffTotals()는 render()가
  // 계속 그대로 쓰므로 계산에는 영향 없음. 구성의 출처(맨파워 업로드 vs 8월 실측 기본값)만 한 줄로 알려준다.
  const noStaff = !GRADE_ORDER.some(g => staffCnt[g] > 0);
  $('staffSum').innerHTML = staffSrcYm && noStaff
    ? `${staffSrcYm.replace('-', '년 ')}월 맨파워 현황에 이 매장이 없어 정직원 없음으로 계산합니다 — 값을 넣으면 이 시뮬레이션에만 반영됩니다`
    : staffSrcYm
    ? `${staffSrcYm.replace('-', '년 ')}월 맨파워(업로드) 기준 구성 — 값을 고치면 이 시뮬레이션에만 반영됩니다`
    : '8월 근태 실측 기본 구성 — 실적 입력에서 정직원 맨파워를 올리면 그 값으로 채워집니다';
}
async function onStoreChange() {
  await syncMsalesFromForecast();
  loadStaff(sel.value); render();
}
sel.onchange = onStoreChange;
msel.onchange = async () => {
  const before = sel.value;
  otHideOptions(sel, c => otHidden(c, msel.value));
  if (sel.value !== before) loadStaff(sel.value);
  await syncMsalesFromForecast();
  // 월을 바꿨을 때 적용되는 맨파워가 달라지면(다른 업로드 월 또는 기본값) 그 구성으로 다시 채운다. 같은 출처면 입력값 유지.
  const r = rosterFor(sel.value, msel.value);
  if ((r ? r.ym : null) !== staffSrcYm) loadStaff(sel.value);
  render();
};
$('msales').oninput = () => render();

// ---------- 엔진 (프로토타입 v8 이관 — PRD §5) ----------
let selDay = "5", sfDay = "5", expDay = "5";

function attendance(s) {
  const slots = s.nfull * 5, w = s.wd, sum = w.reduce((a, b) => a + b, 0);
  const raw = w.map(x => x / sum * slots);
  const base = raw.map(x => Math.min(s.nfull, Math.max(1, Math.floor(x))));
  let rem = slots - base.reduce((a, b) => a + b, 0);
  const order = raw.map((x, i) => [x - Math.floor(x), i]).sort((a, b) => b[0] - a[0]);
  for (const [, i] of order) { if (rem <= 0) break; if (base[i] < s.nfull) { base[i]++; rem--; } }
  return base;
}
const fmtH = h => `${Math.floor(h)}:${h % 1 ? "30" : "00"}`;
function shiftsFor(s, d) {
  const src = (s.ft && s.ft.length) ? s.ft : [[10, 19]];
  const list = src.slice(0, d);
  while (list.length < d) list.push(src[list.length % src.length]);
  const g = {};
  for (const [a, b] of list) { const k = a + "-" + b; g[k] = g[k] || [a, b, 0]; g[k][2]++; }
  return Object.values(g).sort((x, y) => x[0] - y[0]).map(([a, b, c]) => [`${fmtH(a)}~${fmtH(b)}`, a, b, c]);
}
const coverAt = (sh, h) => sh.reduce((t, [, a, b, c]) => t + c * Math.max(0, Math.min(b, h + 1) - Math.max(a, h)), 0);

function partSplit(need, h) {
  const p = { 카운터: 0, 프리버싱: 0, 프랩: 0, 콜파트: 0, 핫파트: 0, 육절기: 0, DMO: 0 };
  let rem = need;
  const fixed = [];
  if (h >= 9 && h < 12) fixed.push("육절기");
  if (h >= 9 && h < 14) fixed.push("프랩");
  if (h >= 10) fixed.push("카운터");
  if (h >= 11 && h < 20) fixed.push("DMO");
  for (const f of fixed) { if (rem >= 1) { p[f] = 1; rem -= 1; } }
  if (rem > 0) {
    const fb = Math.round(rem * 0.4 * 2) / 2, cl = Math.round(rem * 0.3 * 2) / 2;
    p["프리버싱"] += fb; p["콜파트"] += cl; p["핫파트"] += rem - fb - cl;
  }
  return p;
}
function pctFor(s, dow) {
  if (dow == null || dow === "H" || !s.din || !s.dinBase) return s.pct;
  const tgt = s.din[+dow], base = s.dinBase;
  const fD = tgt / base, fL = (1 - tgt) / (1 - base);
  const p = s.pct.map((v, i) => v * (i >= 7 ? fD : fL));
  const t = p.reduce((a, b) => a + b, 0) || 1;
  return p.map(v => v / t);
}
function dayCalc(s, A, shifts, dow) {
  let totMH = 0, mateMH = 0, rows = [];
  const pct = pctFor(s, dow);
  const hrs = [["09:00", 9, null]].concat(HOURS.map((h, i) => [h, 10 + i, pct[i]]));
  for (const [label, h, p] of hrs) {
    const need = p === null ? PREP : Math.max(MINP, Math.round(A * p / TARGET * 2) / 2);
    const cov = Math.min(need, coverAt(shifts, h));
    const mate = need - cov;
    totMH += need; mateMH += mate;
    rows.push({ label, need, cov, mate, prep: p === null, p });
  }
  return { rows, totMH, mateMH };
}
// 목표 기준 필요 MH (운영 제약 포함: 시간대 최소 2명 + 09시 준비 2명) — 대시보드·피드백 공통 (PRD §5.7)
function needMHof(s, daySales, dowKey) {
  const pct = pctFor(s, dowKey);
  let t = PREP;
  for (let i = 0; i < 12; i++) t += Math.max(MINP, Math.round(daySales * pct[i] / TARGET * 2) / 2);
  return t;
}
function monthNeedMH(code, ym, M) {
  const s = OT_DATA[code];
  const dates = monthDates(ym, s), open = dates.filter(x => !x.closed);
  const wsum = open.reduce((t, x) => t + (x.hol ? s.hol : s.wd[x.wd]), 0);
  const cache = {};
  let t = 0;
  for (const x of open) {
    const key = x.hol ? 'H' : x.wd;
    if (!(key in cache)) cache[key] = needMHof(s, M * (x.hol ? s.hol : s.wd[x.wd]) / wsum, key);
    t += cache[key];
  }
  return t;
}

function monthDates(ym, s) {
  const [y, m] = ym.split("-").map(Number);
  const n = new Date(y, m, 0).getDate(), out = [];
  for (let d = 1; d <= n; d++) {
    const dt = new Date(y, m - 1, d), wd = (dt.getDay() + 6) % 7;
    const iso = `${ym}-${String(d).padStart(2, "0")}`;
    // 유통점 공지 확정치가 있는 달은 그 날짜만 휴점 (규칙·전점휴무 무시 — 예: 해운대 2026-09-25 영업)
    const ov = s && s.code && OT_CLOSED_ACTUAL[ym] && OT_CLOSED_ACTUAL[ym][s.code];
    let closed = ov ? ov.includes(d) : OT_CLOSED_DATES.has(iso);
    if (!closed && !ov && s && s.closed && wd === s.closed.wd) {
      const nth = Math.ceil(d / 7), isLast = d + 7 > n;
      closed = s.closed.nth.includes(nth) || (s.closed.nth.includes(9) && isLast);
    }
    if (s && s.code && OT_CLOSE_FROM[s.code] && iso >= OT_CLOSE_FROM[s.code]) closed = true; // 폐점 이후 (ot-seed.js)
    if (s && s.code && OT_OPEN_FROM[s.code] && iso < OT_OPEN_FROM[s.code]) closed = true;   // 개점 전 (ot-seed.js OT_OPEN_FROM)
    out.push({ d, wd, hol: OT_HOLIDAYS.has(iso) && wd < 5 && !closed, closed, iso });
  }
  return out;
}

let lastResult = null; // 계획 확정 저장용 최근 산출

function render() {
  if (!sel.value) return;
  const s0 = OT_DATA[sel.value], M = +$('msales').value || s0.augM, ym = msel.value;
  // 폐점 예정 매장 — 폐점 후 달은 계획 없음, 폐점이 낀 달은 정직원 급여·연차를 영업 일수 비율로 줄인다(ot-seed.js OT_CLOSE_FROM)
  const closeFrac = otCloseFrac(sel.value, ym);
  if (closeFrac === 0) {
    $('ratio').textContent = '—'; $('ratioNote').textContent = OT_CLOSE_FROM[sel.value] ? `폐점 후 달 — ${OT_CLOSE_FROM[sel.value].slice(5).replace('-', '/')}부터 폐점이라 계획이 없습니다` : `개점 전 달 — ${(OT_OPEN_FROM[sel.value] || '').slice(5).replace('-', '/')} 오픈 예정이라 계획이 없습니다`;
    ['mateMH', 'mateWon', 'totCost'].forEach(id => { if ($(id)) $(id).textContent = '—'; });
    lastResult = null; $('planMsg').textContent = '';
    const hl0 = $('holLine'); hl0.hidden = false; hl0.innerHTML = `<div class="holline">${OT_CLOSE_FROM[sel.value] ? `이 매장은 ${OT_CLOSE_FROM[sel.value]}부터 폐점` : `이 매장은 ${OT_OPEN_FROM[sel.value]} 오픈 예정`} — 이 달은 영업일이 없습니다.</div>`;
    return;
  }
  const st0 = staffTotals(sel.value), nf = st0.nf, fullpay = st0.fullpay * closeFrac;
  const s = { ...s0, nfull: nf };
  const sc = { ...s, nfull: nf * closeFrac };   // 비용·연차 계산용(일할). 출근 배치(attendance)는 원래 인원 기준
  const att = attendance(s);
  const holAtt = Math.max(...att);
  const dates = monthDates(ym, s);
  const open = dates.filter(x => !x.closed);
  const wsum = open.reduce((t, x) => t + (x.hol ? s.hol : s.wd[x.wd]), 0);
  const dailyOf = idx => M * idx / wsum;

  const std = OT_STD[sel.value] || null; // 표준 사용 계획표 등록 매장이면 표 + 인건비율 상한
  let mMH = 0, mMHhol = 0, capInfo = null;
  if (std) {
    const sm = stdMonthMHAdaptive(sel.value, open, dailyOf, s);
    capInfo = stdApplyCap(sc, M, fullpay, sm.mMH, sm.mMHhol);
    mMH = capInfo.mMH; mMHhol = capInfo.mMHhol;
  } else {
    const cache = {};
    for (const x of open) {
      const key = x.hol ? "H" : x.wd;
      if (!(key in cache)) {
        const sh = shiftsFor(s, x.hol ? holAtt : att[x.wd]);
        cache[key] = dayCalc(s, dailyOf(x.hol ? s.hol : s.wd[x.wd]), sh, key).mateMH;
      }
      if (x.hol) mMHhol += cache[key]; else mMH += cache[key];
    }
  }
  const totMateMH = mMH + mMHhol;
  const leaveMH = sc.nfull * 8;
  const mateCost = (mMH + mMHhol * 1.5 + leaveMH) * s.effBase;
  const cost = mateCost + fullpay + sc.nfull * 100000 + M / 1.1 * 0.006;
  const ratio = cost / (M / 1.1) * 100;
  $('ratio').textContent = ratio.toFixed(1) + "%";
  const t = $('ratioTile'); t.classList.remove("g", "w", "c");
  let note;
  if (ratio <= 24) { t.classList.add("g"); note = "목표권 (24% 이하)"; }
  else if (ratio <= 28) { t.classList.add("w"); note = "관리 필요 (24~28%)"; }
  else { t.classList.add("c"); note = "목표 초과 (28% 이상)"; }
  if (capInfo && capInfo.capped) {
    t.classList.remove("g", "w"); t.classList.add("c");
    note = `상한 ${Math.round(LABOR_CAP * 100)}% 적용 — 표 원안 ${capInfo.ratioBefore.toFixed(1)}%에서 메이트 ${won(capInfo.cutMH)}h(${((1 - capInfo.scale) * 100).toFixed(0)}%) 감축` +
      (capInfo.structural ? " · 정직원 고정비만으로 상한 초과(구조적 적자)" : "");
  }
  $('ratioNote').textContent = note;
  $('basisChip').innerHTML = std
    ? `산출 기준: <b>표준 사용 계획표</b> (선임점장${std.weekday.verified && std.weekend.verified ? "" : " · 합계 대조 대기"}) · 인건비율 상한 ${Math.round(LABOR_CAP * 100)}%`
    : `산출 기준: <b>임시 기준 (엔진 · 72,000원/MH)</b> — 이 매장은 표준 사용 계획표 미등록`;
  $('mateMH').textContent = won(totMateMH + sc.nfull * 8);
  $('mateWon').textContent = "약 " + won(mateCost / 10000) + "만원";
  $('totCost').textContent = won(cost / 10000) + "만";

  lastResult = {
    store_code: sel.value, ym, forecast_sales: M,
    staffing: { ...staffCnt }, nfull: s.nfull, fullpay: Math.round(st0.fullpay), // 저장값은 일할 전(원래) 정직원 급여 — 대시보드가 다시 일할 계산한다
    ratio: +ratio.toFixed(2), mate_mh: Math.round(totMateMH + leaveMH),
    mate_cost: Math.round(mateCost), total_cost: Math.round(cost),
    daily_idx_sum: +wsum.toFixed(3),
    std: std ? { weekday_id: std.weekday.id, weekend_id: std.weekend.id, capped: capInfo.capped, cut_mh: Math.round(capInfo.cutMH), ratio_before: +capInfo.ratioBefore.toFixed(2) } : null
  };
  $('planMsg').textContent = '';

  const hols = dates.filter(x => x.hol), closedD = dates.filter(x => x.closed);
  const hl = $('holLine');
  let hlHtml = "";
  if (hols.length) hlHtml += `<div class="holline">이달 공휴일 ${hols.length}일 — ${hols.map(x => x.d + "일(" + WD[x.wd] + ")").join(", ")} · 공휴일지수 ×${s.hol.toFixed(2)} 적용</div>`;
  const closureDays = OT_CLOSE_FROM[sel.value] ? dates.filter(x => x.iso >= OT_CLOSE_FROM[sel.value]) : [];
  const otherClosed = closedD.filter(x => !closureDays.includes(x));
  if (otherClosed.length) hlHtml += `<div class="holline">휴점일 ${otherClosed.length}일 — ${otherClosed.map(x => x.d + "일(" + WD[x.wd] + ")").join(", ")} · 정기 휴점·명절 당일, 매출·인원 산정에서 제외</div>`;
  if (closureDays.length) hlHtml += `<div class="holline">폐점 예정 — ${OT_CLOSE_FROM[sel.value].slice(5).replace('-', '/')}부터 폐점(마지막 영업일 ${closureDays[0].d - 1}일). 이후 ${closureDays.length}일은 매출·인원에서 제외하고, 정직원 급여·연차는 영업 일수 비율(${Math.round(closeFrac * 100)}%)로 계산했습니다.</div>`;
  if (s.aug) hlHtml += `<div class="holline">8월 실측 — 총투입 ${won(s.aug.mh)}MH·생산성 ${won(s.aug.prod)}원/MH, 목표(72,000원/MH) 필요 ${won(s.aug.need)}MH 대비 <b>${s.aug.mh > s.aug.need ? "+" + won(s.aug.mh - s.aug.need) + "MH 과잉" : won(s.aug.need - s.aug.mh) + "MH 여유"}</b></div>`;
  hl.hidden = !hlHtml; hl.innerHTML = hlHtml;

  // 표준표 매장은 요일 하나씩 눌러보는 대신 월~일을 한 표로 한눈에 보여준다 — 아래서 직접 처리.
  $('days').hidden = !!std;
  $('ovLegacyCard').hidden = !!std;
  $('stdWeekCard').hidden = !std;
  $('ovHead').textContent = std ? "요일별 필요 인원 — 한눈에 보기" : "요일을 누르면 그날의 배치표";
  const types = WD.map((w, i) => ({ key: String(i), label: w, idx: s.wd[i], hd: false }));
  if (hols.length) types.push({ key: "H", label: "공휴일", idx: s.hol, hd: true });
  if (!std) {
    const box = $('days'); box.innerHTML = "";
    if (selDay === "H" && !hols.length) selDay = "5";
    for (const ty of types) {
      const b = document.createElement("button");
      b.setAttribute("role", "tab");
      if (String(selDay) === ty.key) b.classList.add("on");
      if (ty.hd) b.classList.add("hd");
      b.innerHTML = `<span class="d">${ty.label}</span><span class="m">${won(dailyOf(ty.idx) / 10000)}만</span>`;
      b.onclick = () => { selDay = ty.key; render(); };
      box.appendChild(b);
    }
  }

  $('tabDt').textContent = std ? "상세 (시간×직원)" : "상세 (시간×요일×파트)";
  $('tabSf').textContent = std ? "시프트판 (표준안)" : "시프트판";
  $('dHead').textContent = std ? (stdView === "adj" ? "시간 × 직원 배치 — 선임점장 표준안을 예상매출에 맞춰 조정한 안 (요일별)" : "시간 × 직원 배치 — 선임점장 표준안 원본 (요일별)") : "시간 × 요일 배치 — 요일을 누르면 파트별로 펼쳐집니다";
  $('sfHead').textContent = std ? (stdView === "adj" ? "표준 시프트판 — 예상매출 조정안" : "표준 시프트판 — 선임점장 표준안 원본, 이대로 스케줄에 옮기면 됩니다") : "요일별 시프트판 — 이대로 스케줄에 옮기면 됩니다";
  if (std) {
    renderStdOverview(std, s, fullpay, dailyOf);
    renderStdDetail(std, s, fullpay, dailyOf);
    renderStdShift(std, s, fullpay, dailyOf);
    return;
  }
  const cur = types.find(ty => String(selDay) === ty.key) || types[5];
  const A = dailyOf(cur.idx);
  $('dNote').textContent = "색이 진할수록 인원이 많은 시간. 파트 배분은 규칙 기반 초안 — 표준 사용 계획표 수집 후 실제값으로 교체됩니다.";
  $('sfNote').textContent = "빗금 = 휴게(8h·7h는 1시간, 6h·5h는 30분 — 급여 미지급). 필요 인원 곡선을 최소 인건비로 덮는 자동 초안입니다.";
  $('sfLegend').hidden = true;
  const curAtt = cur.key === "H" ? holAtt : att[+cur.key];
  const shifts = shiftsFor(s, curAtt);
  const dc = dayCalc(s, A, shifts, cur.key);
  $('daysum').innerHTML =`<b>${cur.label === "공휴일" ? "공휴일" : cur.label + "요일"}</b> · 예상 일매출 <b>${won(A / 10000)}만원</b> · 총 ${dc.totMH.toFixed(1)}인시 (메이트 ${dc.mateMH.toFixed(1)}인시)`;
  const maxNeed = Math.max(...dc.rows.map(r => r.need));
  const peakP = Math.max(...pctFor(s, cur.key));
  const tb = $('rows'); tb.innerHTML = "";
  for (const r of dc.rows) {
    const tr = document.createElement("tr");
    if (r.p === peakP) tr.className = "peak";
    tr.innerHTML = `<td class="hour">${r.label}${r.prep ? " 준비" : ""}</td>` +
      `<td>${r.need.toFixed(1)}</td><td>${r.cov.toFixed(1)}</td><td class="mate">${r.mate.toFixed(1)}</td>` +
      `<td class="barcell"><div class="bar"><span class="f" style="width:${r.cov / maxNeed * 100}%"></span><span class="m" style="width:${r.mate / maxNeed * 100}%"></span></div></td>`;
    tb.appendChild(tr);
  }
  const attTxt = WD.map((w, i) => `${w}${att[i]}`).join(" ");
  $('shiftNote').textContent = `정직원 ${s.nfull}명 중 이날 출근 ${curAtt}명 — ${shifts.map(x => `${x[0]} ×${x[3]}`).join(" · ")} (8월 실제 출퇴근대) · 주5일 기준 요일별 출근 [${attTxt}]`;

  renderDetail(s, types, att, holAtt, dailyOf, fullpay);
  renderShiftTab(s, types, att, holAtt, dailyOf, fullpay);
}

// ----- 시프트 자동 생성 -----
function smoothCurve(a) {
  const n = a.length, out = a.slice();
  for (let i = 0; i < n; i++) {
    let s = a[i] * 0.5, w = 0.5;
    if (i > 0) { s += a[i - 1] * 0.25; w += 0.25; }
    if (i < n - 1) { s += a[i + 1] * 0.25; w += 0.25; }
    out[i] = s / w;
  }
  const f = a.reduce((x, y) => x + y, 0) / (out.reduce((x, y) => x + y, 0) || 1);
  return out.map(v => v * f);
}
function mateCurve(dc) {
  const sm = smoothCurve(smoothCurve(dc.rows.map(r => r.need)));
  return sm.map((v, i) => Math.max(0, Math.round((v - dc.rows[i].cov) * 2) / 2));
}
function genShifts(mateNeed) {
  const rem = mateNeed.slice(), out = [];
  const types = [{ w: 8, slots: 9, maxS0: 4 }, { w: 7, slots: 8, maxS0: 5 }, { w: 6, slots: 6, maxS0: 7 }, { w: 5, slots: 5, maxS0: 8 }, { w: 4, slots: 4, maxS0: 9 }];
  let guard = 0;
  const tot = () => rem.reduce((a, b) => a + Math.max(0, b), 0);
  while (tot() > 1.5 && Math.max(...rem) > 0.5 && guard++ < 60) {
    let best = null;
    for (const t of types) {
      for (let s0 = 0; s0 <= t.maxS0; s0++) {
        let bi = -1;
        if (t.w >= 7) { bi = s0 + 1; for (let i = s0 + 1; i < s0 + t.slots - 1; i++) if (rem[i] < rem[bi]) bi = i; }
        let cov = 0, waste = 0;
        for (let i = s0; i < s0 + t.slots; i++) {
          if (i === bi) continue;
          const c = Math.min(1, Math.max(0, rem[i])); cov += c; waste += 1 - c;
        }
        const score = (cov - 0.45 * waste) / t.w;
        if (cov >= 1.5 && (!best || score > best.score + 1e-9 || (Math.abs(score - best.score) < 1e-9 && t.w > best.t.w))) best = { t, s0, bi, score };
      }
    }
    if (!best) break;
    out.push({ w: best.t.w, slots: best.t.slots, s0: best.s0, bi: best.bi });
    for (let i = best.s0; i < best.s0 + best.t.slots; i++) if (i !== best.bi) rem[i] -= 1;
  }
  return out;
}
function shiftLabel(sh) {
  const st = 9 + sh.s0;
  if (sh.w === 8) return `${st}:00~${st + 9}:00 (8h+휴게1h)`;
  if (sh.w === 7) return `${st}:00~${st + 8}:00 (7h+휴게1h)`;
  if (sh.w === 6) return `${st}:00~${st + 6}:30 (6h+휴게30분)`;
  if (sh.w === 5) return `${st}:00~${st + 5}:30 (5h+휴게30분)`;
  return `${st}:00~${st + 4}:00 (4h)`;
}
function renderShiftTab(s, types, att, holAtt, dailyOf, fullpay) {
  if (!types.some(t => t.key === sfDay)) sfDay = "5";
  const box = $('sfDays'); box.innerHTML = "";
  for (const ty of types) {
    const b = document.createElement("button");
    b.textContent = ty.label;
    if (ty.key === sfDay) b.classList.add("on");
    b.onclick = () => { sfDay = ty.key; render(); };
    box.appendChild(b);
  }
  const cur = types.find(t => t.key === sfDay) || types[5];
  const cnt = cur.key === "H" ? holAtt : att[+cur.key];
  const sh = shiftsFor(s, cnt), A = dailyOf(cur.idx);
  const dc = dayCalc(s, A, sh, cur.key);
  const ms = genShifts(mateCurve(dc));
  const grp = {};
  for (const m of ms) { const k = m.w + "-" + m.s0; (grp[k] = grp[k] || { ...m, n: 0 }).n++; }
  const rows = [];
  for (const [nm, a, b, c] of sh) rows.push({ lab: `정직원 ${nm} ×${c}`, cls: "f", s0: Math.round(a - 9), slots: Math.round(b - a), bi: -1 });
  for (const g of Object.values(grp).sort((x, y) => y.w - x.w || x.s0 - y.s0))
    rows.push({ lab: `메이트 ${g.w}h ×${g.n} · ${shiftLabel(g)}`, cls: "m" + g.w, s0: g.s0, slots: g.slots, bi: g.bi });
  let html = '<div class="gantt"><div class="ghead"></div>' +
    [...Array(13)].map((_, i) => `<div class="ghead">${9 + i}</div>`).join("");
  for (const r of rows) {
    html += `<div class="glab">${r.lab}</div>`;
    for (let i = 0; i < 13; i++) {
      const inSpan = i >= r.s0 && i < r.s0 + r.slots;
      let cls = "gc";
      if (inSpan) cls += i === r.bi ? " brk" : " " + r.cls;
      if (i === r.s0) cls += " st";
      if (i === r.s0 + r.slots - 1) cls += " en";
      html += `<div class="${cls}"></div>`;
    }
  }
  html += "</div>";
  $('ganttBox').innerHTML = html;
  const buildH = ms.reduce((t, m) => t + m.w, 0);
  const needH = dc.mateMH;
  const mult = cur.key === "H" ? 1.5 : 1;
  const mateWonD = buildH * s.effBase * mult;
  const costD = mateWonD + fullpay / 30.4 + s.nfull * 100000 / 30.4 + A / 1.1 * 0.006;
  $('sfSum').innerHTML =
    `<span>${cur.label === "공휴일" ? "공휴일" : cur.label + "요일"} 일매출 <b>${won(A / 10000)}만</b></span>` +
    `<span>필요 <b>${needH.toFixed(1)}h</b> → 시프트 구성 <b>${buildH}h</b> (과잉 ${Math.max(0, buildH - needH).toFixed(1)}h)</span>` +
    `<span>메이트 인건비 <b>${won(mateWonD)}원</b>${mult > 1 ? " (공휴일 ×1.5)" : ""}</span>` +
    `<span>이날 예상 인건비율 <b>${(costD / (A / 1.1) * 100).toFixed(1)}%</b></span>`;
  const cnts = { 8: 0, 7: 0, 6: 0, 5: 0, 4: 0 };
  for (let w = 0; w < 7; w++) {
    const shw = shiftsFor(s, att[w]);
    const d2 = dayCalc(s, dailyOf(s.wd[w]), shw, String(w));
    for (const m of genShifts(mateCurve(d2))) cnts[m.w]++;
  }
  const wh = [8, 7, 6, 5, 4].reduce((t, w) => t + cnts[w] * w, 0);
  const nLong = Math.max(0, Math.round((cnts[8] + cnts[7]) / 5));
  const nMid = (cnts[6] + cnts[5]) ? Math.max(1, Math.round((cnts[6] + cnts[5]) / 5)) : 0;
  const ultraCap = 0.3;
  const ultra4 = Math.round(cnts[4] * ultraCap), reg4 = cnts[4] - ultra4;
  const n4 = Math.ceil(reg4 / 5), nU = Math.ceil(ultra4 / 3);
  const save = Math.round(ultra4 * 4 * 0.2 * 10500 * 52 / 12 / 10000);
  const mixTxt = [8, 7, 6, 5, 4].filter(w => cnts[w]).map(w => `<b>${w}h ×${cnts[w]}</b>`).join(" · ");
  const am = s.augMix;
  $('mixBox').innerHTML =
    `주간 메이트 시프트: ${mixTxt} (주 ${wh}h)<br>` +
    `권장 계약 구성: <b>8h/7h 주5일 ${nLong}명</b>${nMid ? ` + <b>6h/5h 주5일 ${nMid}명</b>` : ""}${n4 ? ` + <b>4h 주5일 ${n4}명</b> (주20h, 주휴 발생)` : ""} + <b>4h 주3일 ${nU}명</b> (주12h 초단시간, 주휴 미발생)<br>` +
    `초단시간 배치(30% 기준)로 절감되는 주휴수당: <b>월 약 ${won(save)}만원</b>` +
    (am ? `<br>8월 실측: 메이트 <b>${am.n}명</b> 운용, 주15h미만 <b>${am.u}명(${am.p}%)</b> — 위 권장안과 비교해 보세요` : "");
}

function renderDetail(s, types, att, holAtt, dailyOf, fullpay) {
  if (!types.some(t => t.key === expDay)) expDay = "5";
  const hrs = [["09", 9]].concat(HOURS.map((h, i) => [h.slice(0, 2), 10 + i]));
  const days = types.map(ty => {
    const cnt = ty.key === "H" ? holAtt : att[+ty.key];
    const sh = shiftsFor(s, cnt);
    const A = dailyOf(ty.idx);
    const dc = dayCalc(s, A, sh, ty.key);
    return { ...ty, cnt, sh, A, dc };
  });
  const maxNeed = Math.max(...days.flatMap(d => d.dc.rows.map(r => r.need)));
  const heat = v => v <= 0 ? "" : `background:color-mix(in srgb,var(--heat) ${Math.min(70, Math.round(v / maxNeed * 70))}%,transparent)`;
  const heatP = v => v <= 0 ? "" : `background:color-mix(in srgb,var(--heat) ${Math.min(75, Math.round(10 + v * 17))}%,transparent)`;
  const SHORT = { 카운터: "카운", 프리버싱: "프리", 프랩: "프랩", 콜파트: "콜", 핫파트: "핫", 육절기: "육절", DMO: "DMO" };
  let h1 = '<tr><th rowspan="2">시간</th>', h2 = '<tr>';
  for (const d of days) {
    const exp = d.key === expDay;
    if (exp) {
      h1 += `<th class="day exp" colspan="${PARTS.length}" data-k="${d.key}">${d.label} ▾ · ${won(d.A / 10000)}만</th>`;
      h2 += PARTS.map(p => `<th>${SHORT[p]}</th>`).join("");
    } else {
      h1 += `<th class="day" rowspan="2" data-k="${d.key}">${d.label}<br><span style="font-weight:500">${won(d.A / 10000)}만</span></th>`;
    }
  }
  h1 += "</tr>"; h2 += "</tr>";
  let body = "";
  hrs.forEach(([lab, h], ri) => {
    let row = `<tr><td class="hr">${lab}시</td>`;
    for (const d of days) {
      const need = d.dc.rows[ri].need;
      if (d.key === expDay) {
        const ps = partSplit(need, h);
        row += PARTS.map(p => {
          const v = ps[p];
          return `<td class="${v ? "" : "z"}" style="${heatP(v)}">${v ? (v % 1 ? v.toFixed(1) : v) : "·"}</td>`;
        }).join("");
      } else {
        row += `<td style="${heat(need)}">${need % 1 ? need.toFixed(1) : need}</td>`;
      }
    }
    body += row + "</tr>";
  });
  $('dtable').innerHTML = `<table class="dtable"><thead>${h1}${h2}</thead><tbody>${body}</tbody></table>`;
  $('dtable').querySelectorAll("th.day").forEach(th => {
    th.onclick = () => { expDay = th.dataset.k; render(); };
  });
  const d = days.find(x => x.key === expDay) || days[5];
  const fullH = d.sh.reduce((t, [, a, b, c]) => t + (b - a) * c, 0);
  const mateWonD = d.dc.mateMH * s.effBase * (d.key === "H" ? 1.5 : 1);
  const costD = mateWonD + fullpay / 30.4 + s.nfull * 100000 / 30.4 + d.A / 1.1 * 0.006;
  $('dsum').innerHTML =
    `<span>${d.label === "공휴일" ? "공휴일" : d.label + "요일"} 일매출 <b>${won(d.A / 10000)}만</b></span>` +
    `<span>정직원 <b>${d.cnt}명 · ${fullH}h</b></span>` +
    `<span>메이트 <b>${d.dc.mateMH.toFixed(1)}h</b></span>` +
    `<span>메이트 인건비 <b>${won(mateWonD)}원</b></span>` +
    `<span>이날 예상 인건비율 <b>${(costD / (d.A / 1.1) * 100).toFixed(1)}%</b></span>`;
}

// ----- 표준 사용 계획표(F4) 화면 -----
// 화면 보기 방식 — 기본은 선임점장이 준 원본표 그대로. 'adj' = 요일별 예상매출에 맞춰 메이트를 늘리고 줄인 조정본(2026-10-02 설계).
let stdView = "orig";
function stdViewToggle() {
  const d = document.createElement("div"); d.className = "sfdays";
  [["orig", "원본표 그대로"], ["adj", "예상매출 조정본"]].forEach(([k, l]) => {
    const b = document.createElement("button"); b.textContent = l; if (stdView === k) b.classList.add("on");
    b.onclick = () => { stdView = k; render(); }; d.appendChild(b);
  });
  return d;
}
// 정직원(관리자) 칸의 홀/주방 구분 — 원본표에 파트가 적혀 있으면 그대로 쓰고, 비어 있으면 그 달 맨파워 현황의
// FOH(홀 관리자)·BOH(주방 관리자) 인원 비율로 배정한다. 관리자가 한 곳에만 있으면 전부 그쪽, 양쪽이면 비율대로(주방은 늦게 시작하는 칸부터).
function stdWithMgrParts(blocks, code, ym) {
  const fts = blocks.filter(b => b.ft), unset = fts.filter(b => !b.p);
  if (!unset.length) return blocks;
  const sd = sideFor(code, ym);
  if (!sd || sd.foh + sd.boh === 0) return blocks;
  const nBoh = sd.foh === 0 ? fts.length : sd.boh === 0 ? 0 : Math.round(fts.length * sd.boh / (sd.foh + sd.boh));
  const need = Math.max(0, Math.min(unset.length, nBoh - fts.filter(b => b.p === "주방").length));
  const order = unset.slice().sort((a, b) => a.slots[0] - b.slots[0]);
  const boh = new Set(order.slice(order.length - need));
  return blocks.map(b => (b.ft && !b.p) ? { ...b, p: boh.has(b) ? "주방" : "홀" } : b);
}
let stdDetDay = 0, stdSfDay = 0; // 요일 인덱스(0=월..6=일) — WD 배열과 동일 순서
const stdDayLabel = k => k === "weekend" ? "주말" : "평일";
function stdDayCost(sm, A, s, fullpay, hol) {
  const mate = sm.mateMH * s.effBase * (hol ? 1.5 : 1);
  const cost = mate + fullpay / 30.4 + s.nfull * 100000 / 30.4 + A / 1.1 * 0.006;
  return { mate, cost, ratio: cost / (A / 1.1) * 100 };
}
// 평일/주말 2버튼이 아니라 월~일 7버튼 — 요일마다 예상매출이 달라서 적응형 조정 결과도 요일별로 다르다.
function stdToggle7(curIdx, pick) {
  const d = document.createElement("div"); d.className = "sfdays";
  WD.forEach((label, idx) => {
    const b = document.createElement("button"); b.textContent = label;
    if (idx === curIdx) b.classList.add("on");
    b.onclick = () => pick(idx); d.appendChild(b);
  });
  return d;
}
// 개괄 — 요일 하나씩 눌러보는 대신 월~일을 표 하나에 한눈에 보여준다(2026-10-02 사용자 확정).
function renderStdOverview(std, s, fullpay, dailyOf) {
  const cols = WD.map((label, idx) => {
    const k = idx >= 5 ? "weekend" : "weekday";
    const A = dailyOf(s.wd[idx]);
    const adaptive = stdView === "adj" ? stdAdaptiveCurve(s.code, k, A) : null;
    const st = adaptive || std[k].stats;
    return { idx, label, k, A, st, curve: adaptive ? adaptive.totalCurve : st.cnt.all, dcst: stdDayCost(st, A, s, fullpay, false), adaptive };
  });
  const visSlots = [];
  for (let i = 1; i <= 32; i++) if (cols.some(c => (c.curve[i] || 0) > 0)) visSlots.push(i);
  let h = '<table class="dtable"><thead>' +
    '<tr><th class="hr">시간</th>' + cols.map(c => `<th>${c.label}</th>`).join("") + "</tr>" +
    '<tr><th class="hr">예상매출</th>' + cols.map(c => `<th class="d">${won(c.A / 10000)}만</th>`).join("") + "</tr>" +
    "</thead><tbody>";
  for (const i of visSlots) {
    h += `<tr><td class="hr">${stdSlotLabel(i)}</td>` + cols.map(c => `<td>${(c.curve[i] || 0).toFixed(1)}</td>`).join("") + "</tr>";
  }
  h += '<tr class="std-cost-row"><td class="hr">합계(총시간)</td>' + cols.map(c => `<td>${c.st.totMH.toFixed(1)}h</td>`).join("") + "</tr>";
  h += '<tr><td class="hr">생산성(원/MH)</td>' + cols.map(c => `<td>${won(c.A / c.st.totMH)}</td>`).join("") + "</tr>";
  h += '<tr><td class="hr">인건비율</td>' + cols.map(c => `<td${c.dcst.ratio > LABOR_CAP * 100 ? ' style="color:var(--crit)"' : ""}>${c.dcst.ratio.toFixed(1)}%</td>`).join("") + "</tr>";
  h += "</tbody></table>";
  $('stdWeekTable').innerHTML = h;
  $('stdWeekTable').insertBefore(stdViewToggle(), $('stdWeekTable').firstChild);
  $('stdWeekNote').textContent = cols.some(c => c.adaptive)
    ? "칸 = 그 요일·그 시간에 필요한 총인원(정직원+메이트). 요일별 예상매출에 맞춰 목표생산성을 유지하도록 조정된 값입니다(정직원은 고정, 메이트만 늘고 줄어듦). 합계=그 요일 하루 총 근무시간(MH)."
    : "칸 = 그 요일·그 시간에 필요한 총인원(정직원+메이트), 선임점장 표준안(평일/주말) 그대로입니다. 합계=그 요일 하루 총 근무시간(MH).";
}
// 원본 엑셀 표준안과 같은 모양 — 열 = 직원 1명(블록), 행 = 30분 슬롯. 셀 값 = 그 시간의 구체 업무(없으면 기본 역할).
// 정직원 먼저, 그다음 파트(홀→주방)·시작시간 순 — 시프트판과 동일 정렬로 두 탭이 서로 대응되게 한다.
function renderStdDetail(std, s, fullpay, dailyOf) {
  const dk = stdDetDay >= 5 ? "weekend" : "weekday";
  const plan = std[dk], st0 = plan.stats;
  const A = dailyOf(s.wd[stdDetDay]);
  const adaptive = stdView === "adj" ? stdAdaptiveCurve(s.code, dk, A) : null;
  let blocks = stdWithMgrParts(plan.blocks, s.code, msel.value).slice().sort(stdBlockSort);
  if (adaptive) blocks = stdAdjustHeadcount(blocks, adaptive);
  const cellText = (b, i) => b.slots.includes(i) ? stdShort(b.taskAt[i] || b.r) : "";

  // 정직원 / 홀 / 주방 묶음 — 같은 묶음의 첫 열에 굵은 구분선(gs)을 둔다.
  const grpOf = b => b.ft ? (b.p ? b.p + " 관리자" : "정직원") : (b.p ? b.p + " 메이트" : "기타");
  const gStart = blocks.map((b, i) => i === 0 || grpOf(b) !== grpOf(blocks[i - 1]));
  let grpRow = "";
  for (let i = 0; i < blocks.length;) {
    let j = i; while (j + 1 < blocks.length && !gStart[j + 1]) j++;
    grpRow += `<th colspan="${j - i + 1}" class="gs grp ${blocks[i].ft ? "ft" : "mate"}">${grpOf(blocks[i])}</th>`; i = j + 1;
  }
  const gc = i => gStart[i] ? " gs" : "";
  let h = '<table class="dtable dtable-emp"><thead>' +
    '<tr><th class="hr">구분</th><th class="hr">근무인원</th>' + grpRow + "</tr>" +
    '<tr><th class="hr">직책/역할</th><th class="hr"></th>' + blocks.map((b, i) => `<th class="${b.ft ? "ft" : "mate"}${gc(i)}">${stdShort(b.r)}</th>`).join("") + "</tr>" +
    '<tr><th class="hr">시간</th><th class="hr">인원(명)</th>' + blocks.map((b, i) => `<th class="${b.ft ? "ft" : "mate"}${gc(i)}">${b.n ? "직원" + b.n : (b.r === "증원(파트타임)" ? "증원" : "정직원")}</th>`).join("") + "</tr>" +
    "</thead><tbody>";
  // 근무인원 행은 조정된 블록에서 그대로 다시 센다 — 표시된 칸·합계·아래 금액 행이 항상 서로 일치하게.
  const cntAll = new Array(33).fill(0);
  for (let i = 1; i <= 32; i++) for (const b of blocks) { const t = cellText(b, i); if (t && t !== "밥차") cntAll[i]++; }
  for (let i = 1; i <= 32; i++) {
    h += `<tr><td class="hr">${stdSlotLabel(i)}</td><td class="hr">${cntAll[i] || 0}</td>` +
      blocks.map((b, bi) => {
        const t = cellText(b, i);
        if (!t) return `<td class="off${gc(bi)}"></td>`;
        const meal = t === "밥차";
        const cls = meal ? (b.ft ? "fmeal" : "meal") : (b.ft ? "slot-ft" : "slot-mate");
        return `<td class="${cls}${gc(bi)}">${t}</td>`;
      }).join("") + "</tr>";
  }
  // 금액 행 — 정직원(관리자)은 매장 평균 일급(월급합÷정직원수÷30.4), 메이트는 매장 평균 실질시급×근무시간
  // (식사/밥차 제외)으로 계산해 "하루에 얼마 쓰는지·매출대비 인건비율"을 바로 가늠할 수 있게 한다.
  const ftDaily = s.nfull ? fullpay / s.nfull / 30.4 : 0;
  let mateMH = 0;
  const blockCost = blocks.map(b => {
    if (b.ft) return ftDaily;
    let workSlots = 0;
    for (let i = 1; i <= 32; i++) { const t = cellText(b, i); if (t && t !== "밥차") workSlots++; }
    mateMH += workSlots / 2;
    return s.effBase * (workSlots / 2);
  });
  const totalCost = blockCost.reduce((a, c) => a + c, 0);
  h += `<tr class="std-cost-row"><td class="hr">금액</td><td class="hr">${won(totalCost)}</td>` +
    blocks.map((b, i) => `<td class="${b.ft ? "slot-ft" : "slot-mate"}${gc(i)}">${won(blockCost[i])}</td>`).join("") + "</tr>";
  h += "</tbody></table>";
  const box = $('dtable'); box.innerHTML = "";
  box.appendChild(stdViewToggle());
  box.appendChild(stdToggle7(stdDetDay, i => { stdDetDay = i; renderStdDetail(std, s, fullpay, dailyOf); }));
  const wrap = document.createElement("div"); wrap.innerHTML = h; box.appendChild(wrap);
  const nMateNow = blocks.filter(b => !b.ft).length;
  $('dsum').innerHTML = `<span>${WD[stdDetDay]}요일 표준안(${stdDayLabel(dk)} 기준)</span><span>정직원 <b>${st0.nFt}자리 · ${st0.ftMH.toFixed(1)}h</b></span>` +
    `<span>메이트 <b>${nMateNow}명 · ${mateMH.toFixed(1)}h</b></span><span>식사(밥차, 근무 제외) <b>${st0.mealMH.toFixed(1)}h</b></span>` +
    (adaptive ? `<span>목표생산성 ${won(adaptive.targetProd)}원/MH 유지 기준 조정됨 (원표 ${st0.nMate}명 → ${nMateNow}명)</span>` : `<span>※ 상단 월 인건비율·생산성은 예상매출 조정 기준으로 계산됩니다</span>`);
  $('dNote').textContent = adaptive
    ? `열 = 직원 1명(왼쪽부터 정직원·홀·주방, 시작시간 순 — 시프트판 탭과 동일 순서). 셀 = 그 시간 구체 업무(없으면 기본 역할). 밥차 = 직원 식사시간으로 근무·인건비에서 제외. 메이트는 원표 사람들의 교대 시간은 그대로 두고, 이 매장의 목표생산성(${won(adaptive.targetProd)}원/MH)을 유지하도록 필요한 시간대에 파트타임 인원을 통째로 추가/제외했습니다("증원(파트타임)" 칸). 성명·인원번호는 개인정보라 표시하지 않고 순번으로만 표기합니다.`
    : "열 = 직원 1명(정직원 → 홀 → 주방 묶음, 묶음 안에서는 시작시간 순 — 시프트판 탭과 동일 순서). 아래 '직원N'은 원본 템플릿의 직원 번호입니다. 셀 = 그 시간 구체 업무(없으면 기본 역할). 밥차 = 직원 식사시간으로 근무·인건비에서 제외. 성명은 개인정보라 표시하지 않습니다.";
}
function renderStdShift(std, s, fullpay, dailyOf) {
  const sk = stdSfDay >= 5 ? "weekend" : "weekday";
  const plan = std[sk], st = plan.stats;
  const btns = $('sfDays'); btns.innerHTML = "";
  WD.forEach((label, idx) => {
    const b = document.createElement("button"); b.textContent = label;
    if (idx === stdSfDay) b.classList.add("on");
    b.onclick = () => { stdSfDay = idx; render(); };
    btns.appendChild(b);
  });
  btns.appendChild(stdViewToggle());
  const A = dailyOf(s.wd[stdSfDay]);
  const adaptive = stdView === "adj" ? stdAdaptiveCurve(s.code, sk, A) : null;
  let rows = stdWithMgrParts(plan.blocks, s.code, msel.value).slice().sort(stdBlockSort);
  if (adaptive) rows = stdAdjustHeadcount(rows, adaptive);
  let html = '<div class="gantt g30"><div class="ghead"></div>' +
    [...Array(16)].map((_, i) => `<div class="ghead" style="grid-column:span 2">${8 + i}</div>`).join("");
  for (const b of rows) {
    const set = new Set(b.slots), first = b.slots[0], last = b.slots[b.slots.length - 1];
    const lab = `${b.ft ? "정직원 " : ""}${b.p} ${b.r}${b.n ? " #" + b.n : ""} · ${stdSlotLabel(first)}~${stdSlotLabel(last + 1)}`;
    html += `<div class="glab" title="${lab}">${lab}</div>`;
    for (let i = 1; i <= 32; i++) {
      let cls = "gc";
      if (set.has(i)) { const meal = b.taskAt[i] === "밥차"; cls += b.ft ? (meal ? " fmeal" : " f") : (meal ? " meal" : " m8"); }
      if (i === first) cls += " st";
      if (i === last) cls += " en";
      html += `<div class="${cls}"></div>`;
    }
  }
  $('ganttBox').innerHTML = html + "</div>";
  // 실제 조정된 블록에서 메이트 MH를 다시 세어 요약과 인건비율이 화면 그대로와 일치하게 한다.
  let mateMH = 0;
  for (const b of rows) if (!b.ft) for (const i of b.slots) if (b.taskAt[i] !== "밥차") mateMH += 0.5;
  const stAdj = { ...st, mateMH, totMH: st.ftMH + mateMH };
  const dcst = stdDayCost(stAdj, A, s, fullpay, false), over = dcst.ratio > LABOR_CAP * 100;
  $('sfSum').innerHTML =
    `<span>${stdDayLabel(stdSfDay)} 평균 일매출 <b>${won(A / 10000)}만</b></span>` +
    `<span>표 총 <b>${stAdj.totMH.toFixed(1)}h</b> (정직원 ${st.ftMH.toFixed(1)} + 메이트 ${mateMH.toFixed(1)})</span>` +
    `<span>생산성 <b>${won(A / stAdj.totMH)}원/MH</b></span>` +
    `<span>메이트 인건비 <b>${won(dcst.mate)}원</b></span>` +
    `<span>이날 예상 인건비율 <b${over ? ' style="color:var(--crit)"' : ""}>${dcst.ratio.toFixed(1)}%</b></span>` +
    (adaptive ? `<span>목표생산성 ${won(adaptive.targetProd)}원/MH 유지 기준 조정됨 (원표 ${st.nMate}명 → ${rows.filter(b => !b.ft).length}명)</span>` : "");
  $('mixBox').innerHTML = "표준 계획표 적용 매장은 선임점장 표준안의 개인별 시프트를 그대로 보여드리며, 계약 형태(주5일·초단시간) 가이드는 표시하지 않습니다.";
  $('sfNote').textContent = adaptive
    ? "한 줄 = 한 사람의 시프트. 진한 칸 = 정직원, 초록 = 메이트, 빗금 = 밥차(직원 식사시간 — 근무·인건비 제외). 원표 사람들의 교대 시간은 그대로 두고, 목표생산성 유지를 위해 필요한 시간대에 파트타임 인원을 통째로 추가/제외했습니다(\"증원(파트타임)\" 줄)."
    : "한 줄 = 한 사람의 시프트. 진한 칸 = 정직원, 초록 = 메이트, 빗금 = 밥차(직원 식사시간 — 근무·인건비 제외).";
  $('sfLegend').hidden = false;
}

// ----- 개괄/상세/시프트판 탭 -----
function showPlanTab(t) {
  for (const [id, wrap] of [["tabOv", "ovWrap"], ["tabDt", "dtWrap"], ["tabSf", "sfWrap"]]) {
    $(id).classList.toggle("on", id === t); $(wrap).hidden = (id !== t);
  }
}
$('tabOv').onclick = () => showPlanTab("tabOv");
$('tabDt').onclick = () => showPlanTab("tabDt");
$('tabSf').onclick = () => showPlanTab("tabSf");

// ---------- 월 계획 확정 저장 (plan_runs) ----------
$('savePlanBtn').onclick = async () => {
  if (!lastResult) return;
  const msg = $('planMsg'); msg.className = 'plan-msg'; msg.textContent = '저장 중…';
  const r = lastResult;
  const row = {
    store_code: r.store_code, ym: r.ym, forecast_sales: r.forecast_sales,
    staffing_snapshot: { staffing: r.staffing, nfull: r.nfull, fullpay: r.fullpay, grade_cost: gradeCost, grade_allow: gradeAllow },
    standard_plan_id: r.std ? r.std.weekday_id : null, // null = 임시 기준(엔진); 표준표 적용 시 평일표 id(주말표 id는 output.std)
    coeff_ym: '2026-08', engine_version: r.std ? ENGINE_VERSION + '-std' : ENGINE_VERSION,
    output: { ratio: r.ratio, mate_mh: r.mate_mh, mate_cost: r.mate_cost, total_cost: r.total_cost, ...(r.std ? { std: r.std } : {}) },
    status: 'confirmed', created_by: currentUser ? currentUser.id : null
  };
  const { error } = await sb.from('ot_plan_runs').upsert(row, { onConflict: 'store_code,ym' });
  if (error) { msg.className = 'plan-msg err'; msg.textContent = '저장 실패: ' + error.message; }
  else { msg.className = 'plan-msg ok'; msg.textContent = `${OT_DATA[r.store_code].name} ${r.ym} 계획 확정 저장됨 (인건비율 ${r.ratio}%)`; }
};

init();
