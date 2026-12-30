// 로운 생산성 — 사전 스케줄 1단계 (2026-12-17): 스케줄 종합현황 + 업로드·매장진단 + 기준 안내
// 매장이 다음 주 스케줄을 실제 등록하기 전에 올리면 목표 시간과 비교해 적정/부적정을 판정한다. (승인·사유·이행 비교는 2·3단계)
//  · 1차 목표 = 목표 생산성 곡선(labor-calc.js prodTargetAt) 기준 허용 시간 = 주 예상 매출 ÷ 목표 생산성(일평균 매출 기준)
//  · 2차 목표 = 브랜드 최종 경영목표 곡선(prodMgmtAt)
//  · 판정: 1차 목표 대비 0% 이하 양호 / +10% 이하 개선필요 / +10~15% 즉시개선 / ±15% 이상 확인필요(승인 불가). 전주 사용시간은 참고 표시만
//  · 저장: ot_sched_weeks(주·예상 매출 수정값·업로드 시각) + ot_sched_days(일·홀/주방별 시간 합계 + parts: 파트별 시간, 정직원 포함 + shifts: 근무별 파트·시작·종료·정직원 여부). 사람 이름·사번은 저장하지 않는다.
// 요일·파트 목표 = 표준스케줄 V1(std-gen.js)이 만든 배치 비중 × 1차 허용 시간 (2026-12-28)
// 의존: std-gen.js(stdGen), ot.js(sb, $, won, SF_RUNS, OT_DATA), labor-calc.js(prodTargetAt, prodMgmtAt, lcAddDay), ot-seed.js(OT_CLOSE_FROM, OT_OPEN_FROM, otHidden), vendor/xlsx

const PS = { hiRed: 0.10, check: 0.15, weekDow: 1 /* 월요일 시작 */ };
const PS_ST = {
  bad:   { label: '즉시개선', c: '#b32d2d', bg: '#fdecea', ord: 1 },
  check: { label: '확인필요', c: '#6b3fb0', bg: '#efe8fa', ord: 0 },
  warn:  { label: '개선필요', c: '#b35a10', bg: '#fdf1e3', ord: 2 },
  good:  { label: '양호',     c: '#2d7a0b', bg: '#e6f5d6', ord: 3 },
  wait:  { label: '업로드 대기', c: '#555', bg: '#eee', ord: 4 },
  none:  { label: '미등록',   c: '#888', bg: '#f3f3f3', ord: 5 }
};
const PS_S = { week: null, tab: 'sum', store: null, data: null, parsed: { foh: null, boh: null } };
const psFmtD = s => `${+s.slice(5, 7)}/${+s.slice(8)}`;
const psDow = s => new Date(s + 'T00:00:00').getDay();
const psWd = s => '일월화수목금토'[psDow(s)];
const psPct = v => (v >= 0 ? '+' : '') + (v * 100).toFixed(0) + '%';
const psH = v => (v >= 0 ? '+' : '') + Math.round(v).toLocaleString('ko-KR') + 'h';
const psMedian = a => { const s = [...a].sort((x, y) => x - y), n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : 0; };
const psTodayStr = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const psMonday = s => lcAddDay(s, -((psDow(s) - PS.weekDow + 7) % 7));
const psWeekDates = ws => Array.from({ length: 7 }, (_, i) => lcAddDay(ws, i));

function psStores(ws) {
  const we = lcAddDay(ws, 6);
  return Object.keys(OT_DATA).filter(c => !otHidden(c, ws.slice(0, 7)) && !(OT_OPEN_FROM[c] && OT_OPEN_FROM[c] > we) && !(OT_CLOSE_FROM[c] && OT_CLOSE_FROM[c] <= ws));
}

// ---------- 데이터 로드 ----------
async function psLoad(ws) {
  const dates = psWeekDates(ws), prevStart = lcAddDay(ws, -7), recentFrom = lcAddDay(ws, -56);
  const [w, d, prev, rec, ros] = await Promise.all([
    sb.from('ot_sched_weeks').select('*').eq('week_start', ws),
    sb.from('ot_sched_days').select('*').gte('work_date', dates[0]).lte('work_date', dates[6]).limit(2000),
    sb.from('ot_labor_daily').select('store_code,work_date,mate_mh,ft_mh').gte('work_date', prevStart).lt('work_date', ws).limit(2000),
    sb.from('ot_sales_daily').select('store_code,sales_date,total').gte('sales_date', recentFrom).lt('sales_date', ws).limit(5000),
    sb.from('ot_staff_roster_side').select('ym,store_code,foh,boh').lte('ym', dates[6].slice(0, 7)).order('ym', { ascending: false }).limit(200)
  ]);
  if (w.error) throw new Error('ot_sched_weeks: ' + w.error.message);
  if (d.error) throw new Error('ot_sched_days: ' + d.error.message);
  const weeks = {}; (w.data || []).forEach(r => weeks[r.store_code] = r);
  const days = {}; (d.data || []).forEach(r => { ((days[r.store_code] = days[r.store_code] || {})[r.part] = days[r.store_code][r.part] || {})[r.work_date] = r; });
  const prevH = {}; (prev.data || []).forEach(r => prevH[r.store_code] = (prevH[r.store_code] || 0) + (+r.mate_mh || 0) + (+r.ft_mh || 0));
  const recent = {}; (rec.data || []).forEach(r => { if (+r.total > 0) ((recent[r.store_code] = recent[r.store_code] || {})[psDow(r.sales_date)] = recent[r.store_code][psDow(r.sales_date)] || []).push(+r.total); });
  const ft = {}; (ros.data || []).forEach(r => { if (!ft[r.store_code]) ft[r.store_code] = { foh: +r.foh || 0, boh: +r.boh || 0 }; });
  PS_S.data = { ws, dates, weeks, days, prevH, recent, ft };
}

// 일 예상 매출 = 매장이 고친 값 > 확정 예측 > 최근 같은 요일 중앙값
function psExpected(code, date) {
  const D = PS_S.data, ed = D.weeks[code] && D.weeks[code].exp_sales && D.weeks[code].exp_sales[date];
  if (ed != null && ed !== '') return { v: +ed, src: 'edit' };
  const ym = date.slice(0, 7), run = (typeof SF_RUNS !== 'undefined' ? SF_RUNS : []).find(r => r.ym === ym && r.kind === '확정');
  const f = run && run.daily && run.daily.stores && run.daily.stores[code] && run.daily.stores[code].daily && run.daily.stores[code].daily[date];
  if (f != null) return { v: +f, src: 'forecast' };
  const arr = D.recent[code] && D.recent[code][psDow(date)];
  if (arr && arr.length) return { v: psMedian(arr.slice(-4)), src: 'recent' };
  return { v: 0, src: 'none' };
}

// ---------- 표준스케줄 V1 ----------
// 매장 1곳의 요일별 목표: 1차 허용 시간을 V1 배치의 요일·파트 비중대로 나눈다. 정직원 수는 그 달 등록 인원(없으면 홀 2·주방 1).
function psStdPlan(code, exp, t1) {
  const D = PS_S.data, ft = D.ft[code] || { foh: 2, boh: 1 };
  const g = stdGen({ days: D.dates.map((d, i) => ({ sales: exp[i].v, wd: (psDow(d) + 6) % 7, hol: OT_HOLIDAYS.has(d) })), hours: t1, foh: ft.foh, boh: ft.boh });
  if (!g.mh) return null;
  const k = t1 / g.mh;
  const VP = { '콜·야채': '콜·프랩', '콜': '콜·프랩', '야채': '콜·프랩' };
  return { over: g.over, ft, days: g.days.map(o => ({ shifts: o.shifts.map(x => ({ p: VP[x.p] || x.p, s: x.start, e: x.end })), tgt: o.mh * k, parts: Object.fromEntries(Object.entries(o.parts).map(([p, h]) => [p, h * k])) })) };
}
const psDayTgt = (r, i) => (r.std ? r.std.days[i].tgt : 0);

// ---------- 적정스케줄 엑셀 (2026-12-30) ----------
// 선택한 주가 속한 달의 예상 매출로 생산성 100%가 나오는 시간대×파트 인원표(월~목 / 금 / 토~일)를 만든다.
// 묶음별 하루 평균 매출로 '표준 한 주'를 만들어 표준스케줄 V1을 돌리고, 표의 주 합계(월~목×4 + 금 + 토일×2)가
// 100% 시간을 넘지 않을 때까지 배정 시간을 조금씩 낮춘다. 공휴일은 토~일 묶음에 넣는다.
const PS_STD_COLS = ['홀', '핫', '콜·야채', '육절기', 'DMO'];
const PS_STD_GROUPS = [{ title: '월요일~목요일', days: [0, 1, 2, 3], n: 4 }, { title: '금요일', days: [4], n: 1 }, { title: '토요일~일요일', days: [5, 6], n: 2 }];
function psStdBuild(sales, ft) { // sales = [월~목, 금, 토일] 하루 평균 매출(원)
  const byDay = [0, 1, 2, 3, 4, 5, 6].map(wd => sales[wd < 4 ? 0 : wd === 4 ? 1 : 2]);
  const week = byDay.reduce((a, b) => a + b, 0), target = week / prodTargetAt(week / 7 / 1e6);
  let best = null;
  for (let f = 1; f >= 0.85; f -= 0.005) {
    const g = stdGen({ days: byDay.map((v, wd) => ({ sales: v, wd, hol: false })), hours: target * f, foh: ft.foh, boh: ft.boh });
    const reps = PS_STD_GROUPS.map(x => { // 묶음의 대표 요일 = 총 시간이 묶음 평균에 가장 가까운 날
      const list = x.days.map(i => g.days[i]), avg = list.reduce((t, o) => t + o.mh, 0) / list.length;
      return list.slice().sort((a, b) => Math.abs(a.mh - avg) - Math.abs(b.mh - avg))[0];
    });
    const hours = reps.reduce((t, o, i) => t + o.mh * PS_STD_GROUPS[i].n, 0);
    if (!best || hours < best.hours) best = { reps, hours, week, target };
    if (hours <= target) break; // 필수 인원 때문에 못 내려가면 가장 적은 안을 쓴다
  }
  return best;
}
// V1 대표일 → 묶음별 [13시간][5파트] 인원
function psStdV1Values(reps) {
  const colOf = p => (p === '콜' || p === '야채' ? '콜·야채' : p);
  // 30분 칸 i(9시=0)에 근무 중(휴게 제외)인지
  const on = (x, i) => i >= x.a && i < x.b && !(x.bs != null && i >= x.bs && i < x.bs + x.br);
  return reps.map(o => Array.from({ length: 13 }, (_, h) => PS_STD_COLS.map(c => o.shifts.filter(x => colOf(x.p) === c).reduce((t, x) => t + (on(x, h * 2) + on(x, h * 2 + 1)) / 2, 0))));
}
// 필수 인원만으로 100% 시간을 넘는 저매출 매장용: 9~11월 실제 시간대별 근무(출퇴근 기록)를 뼈대로 100% 시간 안에 맞춘다.
const PS_ACT_FROM = '2026-09-01', PS_ACT_TO = '2026-11-30';
// 시간대 총원을 파트로 나눔. 0.5 단위 = 30분 근무 또는 한 사람이 두 파트 겸업.
// 평일: 핫↔콜·야채, 육절기↔DMO 겸업. 주말: 콜은 겸업하지 않고 육절기↔DMO만.
function psStdSplit(n, hour, weekend, share) {
  const v = [0, 0, 0, 0, 0]; // 홀, 핫, 콜·야채, 육절기, DMO
  if (!(n > 0)) return v;
  const open = hour >= 10 && hour < 21;
  v[0] = Math.min(n, Math.max(open ? 1 : 0, Math.round(n * share * 2) / 2));
  const order = weekend ? [1, 1, 2, 2, 3, 4, 2, 2, 3, 4, 1, 1] : [1, 2, 3, 4, 2, 1, 3, 4];
  const usable = order.filter(c => !(c === 4 && hour < 11) && !(c === 3 && hour < 10));
  for (let u = Math.round((n - v[0]) * 2), i = 0; u > 0; u--, i++) v[usable[i % usable.length]] += 0.5;
  return v;
}
// curves = [월~목, 금, 토일]의 13시간 평균 총원, target = 주 100% 시간
function psStdActValues(curves, target, sales) {
  const n = PS_STD_GROUPS.map(x => x.n), week = curves.reduce((t, c, k) => t + c.reduce((a, b) => a + b, 0) * n[k], 0);
  const f = Math.min(1, target / week);
  const tot = curves.map(c => c.map(v => Math.round(v * f * 2) / 2));
  const sum = () => tot.reduce((t, c, k) => t + c.reduce((a, b) => a + b, 0) * n[k], 0);
  while (f < 1 && sum() > target) { // 반올림으로 넘친 만큼, 가장 많이 올림된 칸부터 0.5씩 뺀다
    let best = null;
    tot.forEach((c, k) => c.forEach((v, h) => { const over = v - curves[k][h] * f; if (v >= 0.5 && (!best || over > best.over)) best = { k, h, over }; }));
    tot[best.k][best.h] -= 0.5;
  }
  const values = tot.map((c, k) => c.map((v, h) => psStdSplit(v, 9 + h, k === 2, sales[k] < 4.5e6 ? 0.41 : sales[k] < 6.5e6 ? 0.46 : 0.52)));
  return { values, hours: sum(), actual: week };
}
async function psStdActCurves(code) {
  const { data, error } = await sb.from('ot_labor_daily').select('work_date,by_hour,mate_mh,ft_mh').eq('store_code', code).gte('work_date', PS_ACT_FROM).lte('work_date', PS_ACT_TO).limit(200);
  if (error) throw new Error(error.message);
  const sum = [0, 1, 2].map(() => Array(13).fill(0)), cnt = [0, 0, 0];
  for (const r of data || []) {
    if (!r.by_hour || !((+r.mate_mh || 0) + (+r.ft_mh || 0) > 0)) continue;
    const dow = psDow(r.work_date), k = OT_HOLIDAYS.has(r.work_date) || dow === 0 || dow === 6 ? 2 : dow === 5 ? 1 : 0;
    for (let h = 0; h < 13; h++) sum[k][h] += +hourIdx(r.by_hour, 9 + h) || 0;
    cnt[k]++;
  }
  return cnt.every(c => c >= 4) ? sum.map((c, k) => c.map(v => v / cnt[k])) : null;
}
function psStdTables(values) {
  return PS_STD_GROUPS.map((x, k) => {
    const rows = values[k].map((v, h) => [`${9 + h}~${10 + h}시`, ...v, v.reduce((a, b) => a + b, 0)]);
    const foot = ['근무시간', ...[1, 2, 3, 4, 5, 6].map(c => rows.reduce((t, r) => t + r[c], 0))];
    return [[x.title, '', '', '', '', '', ''], ['시간', ...PS_STD_COLS, '합계'], ...rows, foot];
  });
}
// 그 달 영업일의 묶음별 하루 평균 예상 매출 (확정 예측, 없으면 최근 같은 요일)
function psStdMonthSales(code, ym) {
  const last = new Date(+ym.slice(0, 4), +ym.slice(5), 0).getDate(), sum = [0, 0, 0], n = [0, 0, 0];
  for (let i = 1; i <= last; i++) {
    const d = `${ym}-${String(i).padStart(2, '0')}`, v = psExpected(code, d).v, dow = psDow(d);
    if (!(v > 0)) continue;
    const k = OT_HOLIDAYS.has(d) || dow === 0 || dow === 6 ? 2 : dow === 5 ? 1 : 0;
    sum[k] += v; n[k]++;
  }
  return n.every(x => x) ? sum.map((v, k) => v / n[k]) : null;
}
// 무료판 SheetJS는 셀 서식을 저장하지 못해, 만든 xlsx(zip)의 styles.xml과 시트 XML을 고쳐 넣는다.
// 2행 연보라 머리글, 16행 연두 합계, 3~16행 테두리·가운데 정렬, 7번째 칸(합계)은 굵게.
function psStyledBytes(wb) {
  const cfb = XLSX.CFB.read(new Uint8Array(XLSX.write(wb, { bookType: 'xlsx', type: 'array' })), { type: 'array' });
  const enc = new TextEncoder(), dec = new TextDecoder();
  const patch = (path, fn) => {
    const file = XLSX.CFB.find(cfb, path);
    file.content = enc.encode(fn(dec.decode(new Uint8Array(file.content))));
    file.size = file.content.length;
  };
  const font = b => `<font>${b ? '<b/>' : ''}<sz val="11"/><name val="맑은 고딕"/><family val="2"/></font>`;
  const fill = rgb => `<fill><patternFill patternType="solid"><fgColor rgb="${rgb}"/><bgColor indexed="64"/></patternFill></fill>`;
  const side = t => `<${t} style="thin"><color rgb="FFBFBFBF"/></${t}>`;
  const xf = (f, fi) => `<xf numFmtId="0" fontId="${f}" fillId="${fi}" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>`;
  patch('/xl/styles.xml', () => '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    `<fonts count="2">${font(false)}${font(true)}</fonts>` +
    `<fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>${fill('FFE4DFEC')}${fill('FFE2EFDA')}</fills>` +
    `<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border>${['left', 'right', 'top', 'bottom'].map(side).join('')}<diagonal/></border></borders>` +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    `<cellXfs count="5"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>${xf(1, 2)}${xf(0, 0)}${xf(1, 0)}${xf(1, 3)}</cellXfs>` +
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>');
  patch('/xl/worksheets/sheet1.xml', xml => xml.replace(/<c r="([A-Z]+)(\d+)"(?: s="\d+")?/g, (m, col, row) => {
    const r = +row, total = (col.charCodeAt(0) - 65) % 7 === 6;
    const style = r === 2 ? 1 : r === 16 ? 4 : r >= 3 && r <= 15 ? (total ? 3 : 2) : 0;
    return `<c r="${col}${row}" s="${style}"`;
  }));
  return XLSX.CFB.write(cfb, { fileType: 'zip', type: 'array' });
}
async function psStdDownload() {
  if (typeof XLSX === 'undefined') { alert('엑셀 라이브러리가 로드되지 않았습니다.'); return; }
  const code = PS_S.store, D = PS_S.data;
  if (!code || !D) { alert('매장을 먼저 선택해 주세요.'); return; }
  const ym = D.dates[3].slice(0, 7), sales = psStdMonthSales(code, ym); // 주의 목요일이 속한 달
  if (!sales) { alert('이 달의 예상 매출이 없어 적정스케줄을 만들 수 없습니다.'); return; }
  const ft = D.ft[code] || { foh: 2, boh: 1 }, name = OT_DATA[code].name;
  const r = psStdBuild(sales, ft);
  let values = psStdV1Values(r.reps), hours = r.hours, basis = null;
  if (r.hours > r.target * 1.005) { // 필수 인원 기준으로는 100%가 안 되는 매장
    let curves = null;
    try { curves = await psStdActCurves(code); } catch (e) { alert('실제 근무 기록을 불러오지 못했습니다: ' + e.message); return; }
    if (curves) {
      const act = psStdActValues(curves, r.target, sales);
      values = act.values; hours = act.hours;
      basis = `필수 인원 기준(${Math.round(r.hours)}h)은 100% 시간을 넘어, 2026년 9~11월 실제 시간대별 근무(주 ${Math.round(act.actual)}h)를 바탕으로 만들었습니다. 파트는 겸업 규칙으로 나눈 안입니다(평일 핫↔콜·야채, 육절기↔DMO / 주말 육절기↔DMO).`;
    }
  }
  const t = psStdTables(values);
  const aoa = t[0].map((_, i) => t.flatMap(x => x[i]));
  const man = v => Math.round(v / 1e4).toLocaleString('ko-KR');
  aoa.push([], [`${name} · ${+ym.slice(0, 4)}년 ${+ym.slice(5)}월 예상 매출 기준 · 하루 평균: 월~목 ${man(sales[0])}만원, 금 ${man(sales[1])}만원, 토·일 ${man(sales[2])}만원`],
    [`주간: 생산성 100% 시간 ${Math.round(r.target)}h, 이 표의 시간 ${Math.round(hours * 10) / 10}h (생산성 ${Math.round(r.target / hours * 100)}%) · 정직원 홀 ${ft.foh}명, 주방 ${ft.boh}명 포함 · 휴게 제외, 0.5는 30분 근무${basis ? ' 또는 두 파트 겸업' : ''}`]);
  if (basis) aoa.push([basis]);
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!cols'] = Array.from({ length: 21 }, () => ({ wch: 9.5 }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, '적정스케줄');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([new Uint8Array(psStyledBytes(wb))], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  a.download = `적정스케줄_${name}_${ym}.xlsx`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---------- 진단 ----------
function psDiag(code) {
  const D = PS_S.data, dates = D.dates;
  const exp = dates.map(d => psExpected(code, d));
  const salesWeek = exp.reduce((t, e) => t + e.v, 0), nOpen = exp.filter(e => e.v > 0).length;
  const x = nOpen ? salesWeek / nOpen / 1e6 : 0;
  const t1 = x > 0 ? salesWeek / prodTargetAt(x) : 0, t2 = x > 0 ? salesWeek / prodMgmtAt(x) : 0;
  const pd = D.days[code] || {}, hasFoh = !!pd.foh, hasBoh = !!pd.boh;
  const sumPart = p => dates.reduce((t, d) => { const r = pd[p] && pd[p][d]; return t + (r ? (+r.ft_h || 0) + (+r.mate_h || 0) + (+r.mate_ot_h || 0) : 0); }, 0);
  const foh = sumPart('foh'), boh = sumPart('boh'), plan = foh + boh;
  const otSum = ['foh', 'boh'].reduce((t, p) => t + dates.reduce((s, d) => s + (pd[p] && pd[p][d] ? +pd[p][d].mate_ot_h || 0 : 0), 0), 0);
  const prev = D.prevH[code] || 0;
  const gap = t1 > 0 && plan > 0 ? plan / t1 - 1 : null, wow = prev > 0 && plan > 0 ? plan / prev - 1 : null;
  let st = 'none', why = '';
  if (!hasFoh && !hasBoh) { st = 'none'; why = '스케줄 미업로드'; }
  else if (!hasFoh || !hasBoh) { st = 'wait'; why = (hasFoh ? '주방' : '홀') + ' 스케줄 업로드 대기'; }
  else if (t1 <= 0) { st = 'wait'; why = '예상 매출 없음'; }
  else if (gap <= -PS.check) { st = 'check'; why = `1차목표 대비 ${psPct(gap)} — 운영 불가 수준의 과소 스케줄`; }
  else if (gap >= PS.check) { st = 'check'; why = `1차목표 대비 ${psPct(gap)} — 과대 스케줄`; }
  else if (gap > PS.hiRed) { st = 'bad'; why = `1차목표 대비 ${psPct(gap)} (${psH(plan - t1)})`; }
  else if (gap > 0) { st = 'warn'; why = `1차목표 대비 ${psPct(gap)} (${psH(plan - t1)})`; }
  else { st = 'good'; why = `1차목표 대비 ${psPct(gap)} (${psH(plan - t1)})`; }
  const std = t1 > 0 ? psStdPlan(code, exp, t1) : null;
  const tF = std ? std.days.reduce((t, x) => t + (x.parts['홀'] || 0), 0) : 0, tB = std ? t1 - tF : 0;
  return { code, name: OT_DATA[code].name, std, exp, salesWeek, nOpen, x, t1, t2, hasFoh, hasBoh, foh, boh, plan, ot: otSum, prev, gap, wow, st, why,
    gF: hasFoh && t1 ? foh - tF : null, gB: hasBoh && t1 ? boh - tB : null, gAll: plan && t1 ? plan - t1 : null, fohAt: (D.weeks[code] || {}).foh_at, bohAt: (D.weeks[code] || {}).boh_at };
}

// ---------- 파트별 비교 (2026-12-28) ----------
// 목표 = 표준스케줄 V1의 파트별 시간. 정직원도 맡은 파트에 포함.
const PS_PARTS = ['홀', '핫', '콜·프랩', '육절기', 'DMO', '기타·마감'];
function psPartName(name) {
  const t = String(name || '');
  if (/홀/.test(t)) return '홀';
  if (/핫/.test(t)) return '핫';
  if (/콜|프랩|프렙|야채/.test(t)) return '콜·프랩';
  if (/육절|고기|육수/.test(t)) return '육절기';
  if (/DMO|디엠오/i.test(t)) return 'DMO';
  return '기타·마감';
}
function psPartDiag(code, r) {
  const D = PS_S.data, pd = D.days[code] || {};
  return D.dates.map((d, i) => {
    const rows = ['foh', 'boh'].map(p => pd[p] && pd[p][d]).filter(Boolean);
    const plan = {}; let hasParts = false;
    rows.forEach(x => { if (x.parts) { hasParts = true; for (const k in x.parts) plan[k] = (plan[k] || 0) + (+x.parts[k] || 0); } });
    const target = {};
    const sp = r.std && r.std.days[i];
    if (sp && sp.tgt) PS_PARTS.forEach(k => target[k] = sp.parts[k] || 0);
    return { d, plan, target: sp && sp.tgt ? target : null, hasParts };
  });
}
// ---------- 매장진단 화면 (2026-12-28 가독성 개편: 요약 → 파트별 → 요일별) ----------
// 판정은 종합현황과 같은 기준: 0% 이하 양호 / +10% 이하 개선필요 / +15% 미만 즉시개선 / ±15% 이상 확인필요
const psVerdict = (plan, tgt) => {
  if (!(tgt > 0)) return 'none';
  const g = plan / tgt - 1;
  return Math.abs(g) >= PS.check ? 'check' : g > PS.hiRed ? 'bad' : g > 0 ? 'warn' : 'good';
};
const PD_C = { good: '#0f9d4f', warn: '#d98200', bad: '#e0342f', check: '#7a4fd0', none: '#8a8f98' };
const PD_BG = { good: '#eaf8ef', warn: '#fff5e3', bad: '#fdeceb', check: '#f2edfc', none: '#f5f6f8' };
const PD_LABEL = { good: '양호', warn: '개선필요', bad: '즉시개선', check: '확인필요', none: '-' };
// 확인필요(±15%)는 넘치면 빨강, 모자라면 보라
const psTone = (v, plan, tgt) => (v === 'check' && plan > tgt ? 'bad' : v);
const psNumH = v => (Math.round(v * 2) / 2).toLocaleString('ko-KR');
const psGapH = v => (Math.round(v * 2) / 2 > 0 ? '+' : '') + psNumH(v) + 'h';

const psAch = (plan, tgt) => (plan > 0 && tgt > 0 ? Math.round(tgt / plan * 100) : null);

// 한눈에: 좋은 곳 / 넘치는 곳 / 부족한 곳
function psVerdictBoard(code, r, partDays) {
  if (!partDays.some(x => x.target && x.hasParts)) return '';
  const parts = PS_PARTS.map(k => ({ k, plan: partDays.reduce((t, x) => t + (x.plan[k] || 0), 0), tgt: partDays.reduce((t, x) => t + (x.target ? x.target[k] : 0), 0) })).filter(o => o.plan > 0 || o.tgt > 0);
  const days = PS_S.data.dates.map((d, i) => { const x = psDayState(code, r, partDays, i); return { k: `${psFmtD(d)}(${psWd(d)})`, plan: x.plan, tgt: x.tgt, state: x.state }; });
  const dayOf = st => days.filter(o => o.state === st);
  // 좋음 = 목표에서 ±10% 안
  const ok = o => o.tgt > 0 && Math.abs(o.plan / o.tgt - 1) <= PS.hiRed;
  const chips = (list, c, val) => list.length ? list.map(o => `<span class="pd-tag" style="color:${c};border-color:${c}55">${o.k}${val ? ` <b>${psGapH(o.plan - o.tgt)}</b>` : ''}</span>`).join('') : '<span class="pd-none">없음</span>';
  const line = (title, c, ps, ds, val) => `<div class="pd-line" style="border-left-color:${c};background:${c}0d"><strong style="color:${c}">${title}</strong><div><small>파트</small>${chips(ps, c, val)}</div><div><small>요일</small>${chips(ds, c, val)}</div></div>`;
  const over = l => l.filter(o => !ok(o) && o.plan > o.tgt).sort((a, b) => (b.plan - b.tgt) - (a.plan - a.tgt));
  const under = l => l.filter(o => !ok(o) && o.plan < o.tgt).sort((a, b) => (a.plan - a.tgt) - (b.plan - b.tgt));
  return `<div class="card pd-board">${line('잘 맞음', PD_C.good, parts.filter(ok), dayOf('ok'), false)}${line('사람이 많음', PD_C.bad, over(parts), dayOf('over'), true)}${line('사람이 부족', PD_C.check, under(parts), dayOf('short'), true)}${dayOf('mix').length ? line('배치 조정', PD_C.warn, [], dayOf('mix'), false) : ''}
    <p class="dnote" style="margin:4px 0 0">파트와 요일 총 시간은 목표의 ±10% 안이면 "잘 맞음"입니다. 총 시간은 맞아도 그날 어느 파트가 4시간 이상 어긋나면 "배치 조정"입니다.</p></div>`;
}

function psSummaryCard(r) {
  const st = PS_ST[r.st], has = r.plan > 0 && r.t1 > 0, v = has ? psVerdict(r.plan, r.t1) : 'none';
  const key = has ? v : 'none', gapPct = has ? Math.abs(r.gap * 100).toFixed(1) + '%' : '';
  // 1차 목표가 가운데(50%): 1차 목표의 70%~130% 구간을 보여준다
  const t = r.t1 || 1, pos = x => Math.max(0, Math.min(100, (x - t * 0.7) / (t * 0.6) * 100)).toFixed(1);
  const gauge = r.t1 ? `<div class="pd-gauge"><i style="width:${pos(r.t1)}%;background:#cdeeda"></i><i style="width:${pos(r.t1 * 1.15) - pos(r.t1)}%;background:#ffeaa8"></i><i style="flex:1;background:#ffd0cc"></i>
      ${r.plan ? `<span class="pd-dot" style="left:${pos(r.plan)}%;background:${PD_C[key]}"></span>` : ''}
      <span class="pd-tick" style="left:${pos(r.t2)}%">2차목표<br><b>${won(r.t2)}</b></span><span class="pd-tick" style="left:${pos(r.t1)}%">1차목표<br><b>${won(r.t1)}</b></span><span class="pd-tick" style="left:${pos(r.t1 * 1.15)}%">+15%<br><b>${won(r.t1 * 1.15)}</b></span></div>` : '';
  return `<div class="card pd-sum" style="border-left:5px solid ${has ? PD_C[key] : '#ccc'}">
    <div><span class="pd-pill" style="background:${has ? PD_C[key] : st.c}">${has ? PD_LABEL[key] : st.label}</span>
      <div class="pd-head">${has ? `목표 달성 <b class="pd-ach" style="color:${PD_C[key]}">${psAch(r.plan, r.t1)}%</b>` : r.why}</div>
      ${has ? `<div class="pd-sub" style="font-size:14px">1차목표 대비 <b style="color:${PD_C[key]}">${gapPct} ${r.plan > r.t1 ? '초과' : '절약'}</b> (${psGapH(r.plan - r.t1)}) · 100% 이상이면 목표 달성</div>` : ''}
      ${has && (!r.hasFoh || !r.hasBoh) ? `<div class="pd-sub">${r.why}</div>` : ''}</div>
    <div><div class="pd-nums"><span><small>스케줄 계획시간</small><b>${r.plan ? psNumH(r.plan) : '-'}</b>시간</span><span><small>1차목표</small><b style="color:#777">${r.t1 ? won(r.t1) : '-'}</b>시간</span><span><small>예상 주 매출</small><b>${(r.salesWeek / 1e8).toFixed(2)}</b>억</span></div>${gauge}</div></div>`;
}

function psReasonCard(r) {
  if (!PS_S.data.weeks[r.code] || r.st === 'none') return '';
  return `<div class="card" style="margin:0 0 14px"><div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:8px"><b>원인 요약</b>${psApprHtml(r)}</div>${psReasonHtml(r, 3)}</div>`;
}

// 파트별: 주 합계와 평일/주말 차이
function psPartSection(code, r) {
  const head = '<div class="card"><h3 class="pd-h">파트별 인력 진단 <small>주간 · 정직원+메이트</small></h3>';
  const none = t => head + `<p class="dnote">${t}</p></div>`;
  if (!r.hasFoh || !r.hasBoh) return { html: none('홀·주방 근무가 모두 저장되면 표시합니다.'), days: [] };
  const days = psPartDiag(code, r);
  if (!days.some(x => x.hasParts)) return { html: none('파트 정보가 없습니다. PartInfo(.up) 파일을 다시 올려 주세요.'), days };
  if (!days.some(x => x.target)) return { html: none('예상 매출이 없어 비교할 수 없습니다.'), days };
  const pd = PS_S.data.days[code] || {};
  const parts = PS_PARTS.map(k => {
    const o = { k, plan: 0, tgt: 0, wd: 0, we: 0 };
    days.forEach(x => {
      if (!x.target) return;
      const p = x.plan[k] || 0, t = x.target[k];
      o.plan += p; o.tgt += t; o[stdDayKey({ hol: OT_HOLIDAYS.has(x.d), wd: (psDow(x.d) + 6) % 7 }) === 'weekend' ? 'we' : 'wd'] += p - t;
    });
    return o;
  }).filter(o => o.plan > 0 || o.tgt > 0);
  const max = Math.max(1, ...parts.map(o => Math.abs(o.plan - o.tgt)));
  const row = o => {
    const g = o.plan - o.tgt, v = psVerdict(o.plan, o.tgt), c = psTone(v, o.plan, o.tgt), w = (Math.abs(g) / max * 50).toFixed(1);
    return `<div class="pd-row" style="background:${PD_BG[c]};border-color:${PD_C[c]}33"><b class="pd-nm">${o.k}</b><span><small>목표</small> ${psNumH(o.tgt)}h</span><span><small>계획</small> <b>${psNumH(o.plan)}h</b></span>
      <span class="pd-gap" style="color:${PD_C[c]}">${psGapH(g)}<small>${o.tgt > 0 ? `목표의 ${Math.round(o.plan / o.tgt * 100)}%` : ''}</small></span><span class="pd-bar"><i style="${g >= 0 ? 'left:50%' : `right:50%`};width:${w}%;background:${PD_C[c]}"></i></span><span class="pd-v" style="color:${PD_C[c]}">${PD_LABEL[v]}</span></div>`;
  };
  const otOf = p => days.reduce((t, x) => t + (+(((pd[p] || {})[x.d]) || {}).mate_ot_h || 0), 0);
  const group = (title, list, p) => {
    const ot = otOf(p), plan = list.reduce((t, o) => t + o.plan, 0) + ot, tgt = list.reduce((t, o) => t + o.tgt, 0), v = psVerdict(plan, tgt);
    return `<div class="pd-group"><div class="pd-gh"><b>${title}</b><span>목표 ${psNumH(tgt)}h</span><span>계획 <b>${psNumH(plan)}h</b></span><span style="color:${PD_C[psTone(v, plan, tgt)]};font-weight:700">${psGapH(plan - tgt)}</span>${ot ? `<span class="pd-note">메이트 OT ${psNumH(ot)}h 포함</span>` : ''}</div>${list.map(row).join('')}</div>`;
  };
  const over = parts.filter(o => o.plan - o.tgt >= 2).sort((a, b) => (b.plan - b.tgt) - (a.plan - a.tgt)).slice(0, 3);
  const under = parts.filter(o => o.tgt - o.plan >= 2).sort((a, b) => (a.plan - a.tgt) - (b.plan - b.tgt)).slice(0, 2);
  const where = o => { const sign = o.plan > o.tgt ? 1 : -1, wd = o.wd * sign, we = o.we * sign, big = wd >= we ? '평일' : '주말', val = Math.max(wd, we); return `${big}에 ${psNumH(val)}시간 ${sign > 0 ? '과다' : '부족'}`; };
  const issue = (o, i) => { const isOver = o.plan > o.tgt, c = isOver ? PD_C.bad : PD_C.check; return `<div class="pd-issue" style="border-color:${c}55"><em>0${i + 1}</em><div><b>${o.k}</b><span>${where(o)}</span></div><strong style="color:${c}">${psNumH(Math.abs(o.plan - o.tgt))}시간 ${isOver ? '과다' : '부족'}</strong></div>`; };
  const issues = [...over, ...under];
  return { days, html: `<div class="pd-cols">${head}<div class="pd-gl">홀</div>${group('홀 합계', parts.filter(o => o.k === '홀'), 'foh')}<div class="pd-gl">주방</div>${group('주방 합계', parts.filter(o => o.k !== '홀'), 'boh')}
      <p class="dnote">목표 = 로운 표준스케줄 V1이 이 매장의 예상 매출로 만든 파트별 시간을 1차 허용 시간에 맞춘 값입니다(정직원 홀 ${r.std.ft.foh}명·주방 ${r.std.ft.boh}명 기준). 마감·관리 근무는 기타·마감에 들어가며 따로 목표를 두지 않습니다.${r.std.over > 0.03 ? ` <b>이 매출에서는 필수 인원만 채워도 1차 목표보다 ${Math.round(r.std.over * 100)}% 많습니다.</b>` : ''}</p></div>
    <div class="card"><h3 class="pd-h">문제 발생 위치</h3>${issues.map(issue).join('') || '<p class="dnote">2시간 이상 차이 나는 파트가 없습니다.</p>'}</div></div>` };
}

// ---------- 요일별 설명 (2026-12-28): 몇 시간 차이 → 어디가 문제 → 어느 근무를 고칠지 ----------
const psClock = v => `${Math.floor(v)}:${String(Math.round((v % 1) * 60)).padStart(2, '0')}`;
const psPaid = g => g - (g >= 8 ? 1 : g >= 4 ? 0.5 : 0);
const psHeads = list => { const a = new Array(48).fill(0); for (const x of list) for (let i = Math.round(x.s * 2); i < Math.round(x.e * 2); i++) a[i]++; return a; };
const psSlotAvg = (a, from, to) => { let t = 0, n = 0; for (let i = Math.round(from * 2); i < Math.round(to * 2); i++) { t += a[i]; n++; } return n ? t / n : 0; };

// 넘치는 파트: 표준 배치보다 사람이 많은 시간대의 메이트 근무를 빼거나 줄인다
function psCut(part, over, actual, std) {
  const list = actual.filter(x => x.p === part).map(x => ({ ...x })), want = psHeads(std.filter(x => x.p === part)), out = [];
  for (let n = 0; n < 3 && over >= 1.5; n++) {
    const have = psHeads(list), excess = have.map((v, i) => v - want[i]);
    let best = null;
    list.forEach((x, j) => {
      if (x.ft || x.gone) return;
      const opts = [{ cut: x.h, from: x.s, to: x.e, ns: null }];
      for (let t = 1.5; x.e - x.s - t >= 4; t += 0.5) {
        const cut = x.h - psPaid(x.e - x.s - t); if (cut < 1.5) continue;
        opts.push({ cut, from: x.s, to: x.s + t, ns: x.s + t, ne: x.e }, { cut, from: x.e - t, to: x.e, ns: x.s, ne: x.e - t });
      }
      for (const o of opts) {
        if (o.cut > over + 1) continue;
        // 표준 배치에 사람이 있어야 하는 시간이 비게 되는 안은 제외
        let empties = false;
        for (let k = Math.round(o.from * 2); k < Math.round(o.to * 2); k++) if (want[k] >= 1 && have[k] <= 1) empties = true;
        if (empties) continue;
        const score = psSlotAvg(excess, o.from, o.to) + Math.min(o.cut, over) / over * 0.6;
        if (!best || score > best.score) best = { ...o, j, score };
      }
    });
    if (!best) break;
    const x = list[best.j], was = `${psClock(x.s)}~${psClock(x.e)}`;
    if (best.ns == null) { out.push(`<b>${part} 메이트 ${was}</b> 근무 1건 빼기 (-${psNumH(best.cut)}h)`); list.splice(best.j, 1); }
    else { out.push(`<b>${part} 메이트 ${was}</b> → ${psClock(best.ns)}~${psClock(best.ne)}로 줄이기 (-${psNumH(best.cut)}h)`); Object.assign(x, { s: best.ns, e: best.ne, h: x.h - best.cut, gone: true }); }
    over -= best.cut;
  }
  return { out, left: over };
}

// 모자란 파트: 표준 배치보다 사람이 적은 시간대에 근무를 늘리거나 새로 넣는다
function psAdd(part, under, actual, std) {
  const list = actual.filter(x => x.p === part).map(x => ({ ...x })), want = psHeads(std.filter(x => x.p === part)), out = [];
  for (let n = 0; n < 3 && under >= 1.5; n++) {
    const have = psHeads(list), lack = want.map((v, i) => v - have[i]);
    let best = null;
    const take = o => { if (o.add > under + 1 || o.add < 1.5) return; const score = psSlotAvg(lack, o.from, o.to) + Math.min(o.add, under) / under * 0.6; if (!best || score > best.score) best = { ...o, score }; };
    list.forEach((x, j) => {
      if (x.ft || x.done) return;
      for (let t = 1.5; t <= 4 && x.e - x.s + t <= 10; t += 0.5) {
        const add = psPaid(x.e - x.s + t) - x.h;
        if (x.e + t <= 22) take({ add, from: x.e, to: x.e + t, ns: x.s, ne: x.e + t, j });
        if (x.s - t >= 9) take({ add, from: x.s - t, to: x.s, ns: x.s - t, ne: x.e, j });
      }
    });
    for (let st = 9; st <= 18; st += 0.5) for (let len = 4; len <= 9 && st + len <= 22; len += 0.5) take({ add: psPaid(len), from: st, to: st + len, ns: st, ne: st + len, j: -1 });
    if (!best) break;
    if (best.j < 0) { out.push(`<b>${part} ${psClock(best.ns)}~${psClock(best.ne)}</b> 근무 1건 추가 (+${psNumH(best.add)}h)`); list.push({ p: part, s: best.ns, e: best.ne, h: best.add, done: true }); }
    else { const x = list[best.j]; out.push(`<b>${part} 메이트 ${psClock(x.s)}~${psClock(x.e)}</b> → ${psClock(best.ns)}~${psClock(best.ne)}로 늘리기 (+${psNumH(best.add)}h)`); Object.assign(x, { s: best.ns, e: best.ne, h: x.h + best.add, done: true }); }
    under -= best.add;
  }
  return { out, left: under };
}

// 하루 판정: 총 시간이 목표의 ±10%를 넘으면 줄여야 함·늘려야 함 / 안이면서 파트 차이 4h 이상이면 배치 조정 / 그 외 잘 짜임
function psDayState(code, r, partDays, i) {
  const D = PS_S.data, d = D.dates[i], pd = D.days[code] || {}, a = (pd.foh && pd.foh[d]) || {}, b = (pd.boh && pd.boh[d]) || {};
  const sumH = x => ['ft_h', 'mate_h', 'mate_ot_h'].reduce((t, k) => t + (+x[k] || 0), 0);
  const hall = sumH(a), kit = sumH(b), plan = hall + kit, tgt = psDayTgt(r, i), pr = partDays[i];
  const parts = pr && pr.target && pr.hasParts ? PS_PARTS.map(k => ({ k, g: (pr.plan[k] || 0) - pr.target[k], tgt: pr.target[k], plan: pr.plan[k] || 0 })).filter(x => Math.abs(x.g) >= 2) : [];
  const over = parts.filter(x => x.g > 0).sort((x, y) => y.g - x.g), under = parts.filter(x => x.g < 0).sort((x, y) => x.g - y.g);
  const diff = plan - tgt, full = r.hasFoh && r.hasBoh;
  const state = !(full && plan && tgt) ? 'wait' : diff / tgt > PS.hiRed ? 'over' : diff / tgt < -PS.hiRed ? 'short' : parts.some(x => Math.abs(x.g) >= 4) ? 'mix' : 'ok';
  return { d, a, b, hall, kit, plan, tgt, diff, over, under, state };
}
const PD_DAY = { over: ['bad', '줄여야 함'], short: ['check', '늘려야 함'], mix: ['warn', '배치 조정'], ok: ['good', '양호'], wait: ['none', '-'] };

function psDayCards(code, r, partDays) {
  return PS_S.data.dates.map((d, i) => {
    const e = r.exp[i], x = psDayState(code, r, partDays, i), [c, label] = PD_DAY[x.state];
    const hT = r.std ? r.std.days[i].parts['홀'] || 0 : 0;
    const head = { over: `${psNumH(x.diff)}시간 줄여야 합니다`, short: `${psNumH(-x.diff)}시간 늘려야 합니다`, mix: x.over.length && x.under.length ? '총 시간은 괜찮지만 배치를 바꿔야 합니다' : x.under.length ? `${x.under[0].k} 근무가 부족합니다` : x.over.length ? `${x.over[0].k} 근무가 많습니다` : '배치를 확인해 주세요', ok: '잘 짜였습니다', wait: r.hasFoh && r.hasBoh ? '근무 또는 예상 매출이 없습니다' : '업로드 대기' }[x.state];
    let body = '';
    if (x.state !== 'wait') {
      const say = (o, w) => `<b>${o.k} ${psNumH(Math.abs(o.g))}h ${w}</b> (목표 ${psNumH(o.tgt)}h, 계획 ${psNumH(o.plan)}h)`;
      const probs = [...x.over.slice(0, 2).map(o => say(o, '많음')), ...x.under.slice(0, 2).map(o => say(o, '부족'))];
      if (x.state !== 'ok' && probs.length) body += `<div class="pd-say"><em>문제</em><div>${probs.join(' · ')}</div></div>`;
      if (x.state !== 'ok') {
        const shifts = [...(x.a.shifts || []), ...(x.b.shifts || [])], std = r.std.days[i].shifts, todo = [];
        const min = x.state === 'mix' ? 2 : 4; // 총 시간이 넘치거나 모자란 날은 반대 방향은 큰 것만
        const cuts = x.over.filter(o => o.g >= (x.state === 'short' ? min : 2)).slice(0, 2), adds = x.under.filter(o => -o.g >= (x.state === 'over' ? min : 2)).slice(0, 2);
        if (shifts.length) {
          cuts.forEach(o => { const c2 = psCut(o.k, o.g, shifts, std); todo.push(...c2.out); if (!c2.out.length) todo.push(`${o.k} ${psNumH(o.g)}h 줄이기 — 메이트 근무만으로는 안 되어 정직원 근무 조정이 필요합니다`); });
          adds.forEach(o => todo.push(...psAdd(o.k, -o.g, shifts, std).out));
          body += `<div class="pd-say"><em>조정</em><ul>${todo.map(t => `<li>${t}</li>`).join('') || '<li>파트 차이가 작아 근무 1건 단위로 고칠 것은 없습니다.</li>'}</ul></div>`;
        } else {
          const words = [...cuts.map(o => `${o.k} ${psNumH(o.g)}h 줄이기`), ...adds.map(o => `${o.k} ${psNumH(-o.g)}h 늘리기`)];
          body += `<div class="pd-say"><em>조정</em><div>${words.join(' · ') || `전체 ${psNumH(Math.abs(x.diff))}h 조정`}<small> — 스케줄 파일을 다시 올리면 몇 시 근무를 고칠지 표시합니다.</small></div></div>`;
        }
      }
    }
    const ot = (p, v) => `<input type="number" class="ps-in" data-ot="${p}" data-d="${d}" min="0" step="0.5" value="${v.mate_ot_h || ''}" ${v.work_date ? '' : 'disabled title="먼저 스케줄을 올려 주세요"'}>`;
    const num = (name, t, v, has) => `<span class="pd-seg"><b>${name}</b> <small>목표</small> ${t ? psNumH(t) + 'h' : '-'} <small>계획</small> <b>${has ? psNumH(v) + 'h' : '-'}</b></span>`;
    return `<div class="pd-day" style="background:${PD_BG[c]};border-color:${PD_C[c]}44;border-left-color:${PD_C[c]}">
      <div class="pd-d1"><b class="pd-date">${psFmtD(d)} ${psWd(d)}</b><strong class="pd-title" style="color:${PD_C[c]}">${head}</strong><span class="pd-right"><span class="pd-pill" style="background:${PD_C[c]}">${label}</span></span></div>
      <div class="pd-d2"><span><small>예상매출</small> ${e.v ? Math.round(e.v / 10000).toLocaleString('ko-KR') + '만' : '-'}</span>${num('전체', x.tgt, x.plan, x.plan)}${num('홀', hT, x.hall, x.a.work_date)}${num('주방', x.tgt ? x.tgt - hT : 0, x.kit, x.b.work_date)}</div>
      ${body}
      <div class="pd-d3">예상매출 <input type="number" class="ps-in" data-sales="${d}" min="0" step="1" value="${Math.round(e.v / 10000) || ''}">만원 <em>${{ edit: '수정됨', forecast: '확정 예측', recent: '최근 평균', none: '-' }[e.src]}</em> <span>홀 메이트 OT ${ot('foh', x.a)}h</span><span>주방 메이트 OT ${ot('boh', x.b)}h</span></div></div>`;
  }).join('');
}

// ---------- 화면 뼈대 ----------
function psCss() {
  if (document.getElementById('psCss')) return;
  const s = document.createElement('style'); s.id = 'psCss';
  s.textContent = `.ps-tabs{display:flex;gap:6px;margin:0 0 14px;flex-wrap:wrap}.ps-tabs button{height:32px;padding:0 14px;border:1px solid var(--line);background:var(--surface);border-radius:16px;font-size:13px;cursor:pointer}
.ps-tabs button.on{background:#2f3030;color:#fff;border-color:#2f3030}.ps-cards{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin:0 0 14px}
.ps-card{border-radius:4px;padding:12px 14px;text-align:center;border:1px solid var(--line)}.ps-card b{display:block;font-size:24px}.ps-card span{font-size:12px}
.ps-bar{position:relative;height:16px;border-radius:8px;overflow:hidden;display:flex;margin:26px 0 30px}.ps-bar i{display:block;height:100%}
.ps-mk{position:absolute;top:-6px;width:3px;height:28px;background:#131518}.ps-tick{position:absolute;top:22px;font-size:11px;color:#555;transform:translateX(-50%);white-space:nowrap}
.ps-badge{display:inline-block;padding:2px 10px;border-radius:12px;font-size:12px;font-weight:700}.ps-t{width:100%;border-collapse:collapse;font-size:12.5px;table-layout:fixed}
.ps-t th{background:var(--surface-1,#f6f6f6);padding:6px 6px;text-align:right;font-weight:600;color:#555;border-bottom:1px solid var(--line);white-space:normal;vertical-align:bottom}.ps-t td{padding:7px 6px;text-align:right;border-bottom:1px solid #eee;word-break:keep-all}
.ps-t th.l,.ps-t td.l{text-align:left}.ps-t tr.rowlink{cursor:pointer}.ps-pos{color:#b32d2d;font-weight:700}.ps-neg{color:#2d7a0b;font-weight:700}
.ps-t input.ps-in{height:28px;width:92px;text-align:right;font-size:13px;font-weight:500;padding:0 6px}.ps-note{font-size:12px;color:#666;line-height:1.7}.ps-warn{background:#fff8d6;border:1px solid #e8d675;padding:8px 12px;border-radius:4px;font-size:12px;margin:0 0 12px}
.ps-appr{display:inline-block;padding:2px 8px;border-radius:4px;font-size:12px;font-weight:700;white-space:nowrap}.ps-t.ps-sum th,.ps-t.ps-sum td{padding-left:4px;padding-right:4px}
.ps-name{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px}
.ps-t tr.st-bad{background:#fef5f4}.ps-t tr.st-check{background:#f8f5fd}.ps-t tr.st-warn{background:#fef9f1}.ps-t tr.st-good{background:#f6fbf2}.ps-t tbody tr.rowlink:hover{filter:brightness(.98)}
.ps-abtn{height:26px;padding:0 12px;border:1px solid var(--line);background:#fff;border-radius:4px;font-size:12px;cursor:pointer}.ps-abtn.go{background:#2d7a0b;border-color:#2d7a0b;color:#fff;font-weight:700}
.ps-reason{width:100%;box-sizing:border-box;resize:vertical;border:1px solid var(--line);border-radius:4px;padding:5px 8px;font:inherit;font-size:13px;line-height:1.5;color:#333;background:#fff}.ps-why{font-size:13px;color:#555}
@media(max-width:840px){.ps-cards{grid-template-columns:1fr 1fr}}
.pd-ach{font-size:44px!important;vertical-align:-4px}.pd-board{margin:0 0 14px}.pd-line{display:grid;grid-template-columns:110px 300px minmax(0,1fr);gap:12px;align-items:center;border-left:5px solid;border-radius:8px;padding:10px 14px;margin-bottom:8px}
.pd-line strong{font-size:15px}.pd-line small{color:#8a8f98;font-size:12px;margin-right:8px}.pd-tag{display:inline-block;border:1px solid;background:#fff;border-radius:14px;padding:3px 10px;margin:2px 6px 2px 0;font-size:13px;font-weight:600;white-space:nowrap}.pd-none{color:#aaa;font-size:13px}
.pd-gap small{display:block;font-weight:400}
@media(max-width:900px){.pd-line{grid-template-columns:1fr}}
.pd-h{margin:0 0 12px;font-size:17px}.pd-h small{font-size:12px;font-weight:400;color:#888;margin-left:6px}
.pd-sum{display:grid;grid-template-columns:minmax(260px,1fr) 2fr;gap:28px;align-items:center;margin:0 0 14px}
.pd-pill{display:inline-block;padding:4px 16px;border-radius:16px;color:#fff;font-size:13px;font-weight:700;white-space:nowrap}
.pd-head{font-size:16px;font-weight:700;margin-top:12px}.pd-head b{font-size:28px;margin:0 4px}.pd-head small{color:#777;font-size:14px}.pd-sub{font-size:12px;color:#777;margin-top:6px}
.pd-nums{display:flex;gap:36px;flex-wrap:wrap;font-size:13px;color:#555}.pd-nums small{display:block;color:#777}.pd-nums b{font-size:28px;color:#16181d;margin-right:3px}
.pd-gauge{position:relative;display:flex;height:10px;margin:14px 0 42px;background:#eee;border-radius:5px}.pd-gauge i{display:block;height:100%}
.pd-dot{position:absolute;top:-5px;width:16px;height:16px;margin-left:-10px;border:2px solid #fff;border-radius:50%;box-shadow:0 0 0 1px #bbb}
.pd-tick{position:absolute;top:14px;transform:translateX(-50%);font-size:11px;color:#777;text-align:center;line-height:1.35;white-space:nowrap}.pd-tick b{color:#333}
.pd-cols{display:grid;grid-template-columns:minmax(0,2.3fr) minmax(240px,1fr);gap:14px;align-items:start}
.pd-gl{font-size:12px;color:#777;margin:10px 0 6px}.pd-group{border:1px solid var(--line);border-radius:10px;padding:8px}
.pd-gh{display:flex;gap:22px;align-items:baseline;flex-wrap:wrap;padding:8px 10px 10px;font-size:14px}.pd-note{font-size:12px;color:#888}
.pd-row{display:grid;grid-template-columns:1.3fr 1fr 1fr .9fr 2fr .8fr;gap:8px;align-items:center;padding:11px 12px;border:1px solid;border-radius:8px;margin-top:5px;font-size:14px;white-space:nowrap}
.pd-row small,.pd-day small{color:#8a8f98;font-size:12px}.pd-nm{font-size:15px}.pd-gap{font-weight:700;font-size:16px;text-align:right}.pd-v{font-weight:700;font-size:13px;text-align:right}
.pd-bar{position:relative;height:12px;background:#eceef2;border-radius:6px}.pd-bar i{position:absolute;top:0;height:12px;border-radius:6px}.pd-bar:after{content:'';position:absolute;left:50%;top:-4px;width:2px;height:20px;background:#aab}
.pd-issue{display:flex;gap:10px;align-items:center;border:1px solid;border-radius:10px;padding:12px;margin-bottom:10px}.pd-issue em{font-style:normal;color:#aaa;font-size:12px;font-weight:700}.pd-issue div{flex:1}.pd-issue b{display:block;font-size:15px}.pd-issue span{font-size:12px;color:#666}.pd-issue strong{font-size:15px;white-space:nowrap}
.pd-day{border:1px solid;border-left-width:5px;border-radius:10px;padding:12px 16px;margin-bottom:10px}
.pd-d1,.pd-d2,.pd-d3{display:flex;gap:18px;align-items:center;flex-wrap:wrap}.pd-d2{border-top:1px solid rgba(0,0,0,.07);margin-top:8px;padding-top:10px;gap:28px;font-size:14px}.pd-d3{margin-top:8px;font-size:12px;color:#777;gap:10px}.pd-d3 em{font-style:normal;font-size:11px}
.pd-d3 span{margin-left:12px}.pd-d3 input.ps-in{width:96px;height:28px;background:#fff;padding:0 6px;text-align:right;font-size:13px}
.pd-title{font-size:17px}.pd-say{display:flex;gap:12px;margin-top:8px;font-size:14px;line-height:1.7}.pd-say em{font-style:normal;color:#8a8f98;font-size:12px;min-width:30px;padding-top:2px}.pd-say ul{margin:0;padding-left:18px}.pd-say small{color:#8a8f98}
.pd-date{font-size:17px;min-width:78px}.pd-right{margin-left:auto}.pd-d1 .pd-right b{font-size:22px}.pd-chip{font-size:12px;font-weight:700;color:#b32d2d;background:#fff;border:1px solid #eee;border-radius:12px;padding:2px 10px}
@media(max-width:1100px){.pd-cols,.pd-sum{grid-template-columns:1fr}.pd-row{grid-template-columns:1.3fr 1fr 1fr 1fr .8fr}.pd-bar{display:none}}`;
  document.head.appendChild(s);
}
function psBuild() {
  const root = $('psRoot'); if (!root || root.dataset.built) return;
  root.dataset.built = '1'; psCss();
  const today = psTodayStr(), cur = psMonday(today), opts = [];
  for (let i = -3; i <= 4; i++) { const ws = lcAddDay(cur, i * 7); opts.push(`<option value="${ws}">${psFmtD(ws)}(월) ~ ${psFmtD(lcAddDay(ws, 6))}(일)${i === 1 ? ' · 다음 주' : i === 0 ? ' · 이번 주' : ''}</option>`); }
  root.innerHTML = `
    <div class="ps-tabs" id="psTabs"><button data-t="sum" class="on">스케줄 종합현황</button><button data-t="up">업로드 · 매장진단</button><button data-t="guide">기준 안내</button></div>
    <div class="plan-actions" style="margin:0 0 14px"><label class="fld" style="min-width:230px">주차<select id="psWeek">${opts.join('')}</select></label>
      <label class="fld" id="psStoreWrap" style="min-width:190px" hidden>매장<select id="psStore"></select></label>
      <button class="btn" type="button" id="psStdDl" style="align-self:flex-end" hidden>적정스케줄 다운받기 ⬇</button></div>
    <div id="psBody"></div>`;
  $('psWeek').value = lcAddDay(cur, 7); PS_S.week = $('psWeek').value;
  $('psWeek').onchange = () => { PS_S.week = $('psWeek').value; PS_S.parsed = { foh: null, boh: null }; psRefresh(); };
  $('psStore').onchange = () => { PS_S.store = $('psStore').value; PS_S.parsed = { foh: null, boh: null }; psRender(); };
  $('psStdDl').onclick = psStdDownload;
  $('psTabs').querySelectorAll('button').forEach(b => b.onclick = () => { PS_S.tab = b.dataset.t; psRender(); });
}
async function initPresched() {
  psBuild();
  if (!PS_S.data) await psRefresh(); else psRender();
}
async function psRefresh() {
  const body = $('psBody'); body.innerHTML = '<p class="dnote">불러오는 중…</p>';
  try { await psLoad(PS_S.week); } catch (e) { body.innerHTML = `<p class="plan-msg err">불러오지 못했습니다: ${e.message}</p>`; return; }
  const st = psStores(PS_S.week), sel = $('psStore');
  const keep = PS_S.store && st.includes(PS_S.store) ? PS_S.store : st[0];
  sel.innerHTML = st.map(c => `<option value="${c}">${OT_DATA[c].name}</option>`).join(''); sel.value = keep; PS_S.store = keep;
  psRender();
}
function psRender() {
  document.querySelectorAll('#psTabs button').forEach(b => b.classList.toggle('on', b.dataset.t === PS_S.tab));
  $('psStoreWrap').hidden = $('psStdDl').hidden = PS_S.tab !== 'up';
  if (!PS_S.data) return;
  if (PS_S.tab === 'sum') psRenderSum(); else if (PS_S.tab === 'up') psRenderUp(); else psRenderGuide();
}

// ---------- 원인 작성·승인 (2026-12-29) ----------
// 원인은 매장이 적고, 승인은 기획자만(DB 트리거가 막는다). 스케줄·예상 매출이 바뀌면 승인은 DB에서 풀린다.
const psEsc = v => String(v || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function psApprHtml(r) {
  const wk = PS_S.data.weeks[r.code];
  if (!wk || r.st === 'none' || r.st === 'wait') return '';
  const chip = (t, c, bg) => `<span class="ps-appr" style="color:${c};background:${bg}">${t}</span>`;
  if (r.st === 'check') return chip('수정 필요', '#6b3fb0', '#efe8fa');
  const btn = (on, t) => (otIsPlanner ? `<button type="button" class="ps-abtn${on ? ' go' : ''}" data-appr="${r.code}" data-on="${on ? 1 : ''}">${t}</button>` : '');
  return wk.approved_at ? chip('승인 완료', '#2d7a0b', '#e6f5d6') + btn(false, '취소') : chip('승인 대기', '#555', '#eee') + btn(true, '승인');
}
const psReasonHtml = (r, rows) => (PS_S.data.weeks[r.code] && r.st !== 'none'
  ? `<textarea class="ps-reason" data-reason="${r.code}" rows="${rows}" maxlength="1000">${psEsc(PS_S.data.weeks[r.code].reason)}</textarea>` : '');
function psBindAppr(rerender) {
  document.querySelectorAll('#psBody .ps-abtn, #psBody .ps-reason').forEach(el => el.onclick = e => e.stopPropagation());
  document.querySelectorAll('#psBody [data-appr]').forEach(b => b.onclick = async e => { e.stopPropagation(); b.disabled = true; await psSetAppr(b.dataset.appr, !!b.dataset.on); rerender(); });
  document.querySelectorAll('#psBody [data-reason]').forEach(t => t.onchange = () => psSaveReason(t));
}
async function psUpdWeek(code, patch) {
  const up = await sb.from('ot_sched_weeks').update(patch).eq('store_code', code).eq('week_start', PS_S.week).select();
  if (up.error || !up.data.length) return up.error ? up.error.message : '저장된 스케줄이 없습니다';
  PS_S.data.weeks[code] = up.data[0];
  return '';
}
async function psSetAppr(code, on) {
  const err = await psUpdWeek(code, { approved_at: on ? new Date().toISOString() : null });
  if (err) alert('승인 저장 실패: ' + err);
}
async function psSaveReason(t) {
  const err = await psUpdWeek(t.dataset.reason, { reason: t.value.trim() });
  t.style.borderColor = err ? '#b32d2d' : '#2d7a0b';
  if (err) alert('원인 저장 실패: ' + err);
}

// ---------- ① 종합현황 ----------
let psFilter = { st: 'all', q: '' };
function psRenderSum() {
  const ws = PS_S.week, rows = psStores(ws).map(psDiag);
  const cnt = k => rows.filter(r => r.st === k).length;
  const done = rows.filter(r => r.st !== 'none' && r.st !== 'wait' && r.t1 > 0);
  const bPlan = done.reduce((t, r) => t + r.plan, 0), bT1 = done.reduce((t, r) => t + r.t1, 0), bT2 = done.reduce((t, r) => t + r.t2, 0), bSales = rows.reduce((t, r) => t + r.salesWeek, 0);
  const g = bT1 ? bPlan / bT1 - 1 : null, axisMax = bT1 * 1.25 || 1, pos = v => Math.min(100, v / axisMax * 100).toFixed(1);
  const card = k => `<div class="ps-card" style="background:${PS_ST[k].bg};color:${PS_ST[k].c}"><b>${cnt(k)}</b><span>${PS_ST[k].label}</span></div>`;
  const bar = bT1 ? `<div class="ps-bar"><i style="width:${pos(bT1)}%;background:#cfe9bf"></i><i style="width:${pos(bT1 * 1.10) - pos(bT1)}%;background:#fbe7a8"></i><i style="width:${pos(bT1 * 1.15) - pos(bT1 * 1.10)}%;background:#f5c0b8"></i><i style="flex:1;background:#e3dcf3"></i>
      <span class="ps-mk" style="left:${pos(bPlan)}%"></span>
      <span class="ps-tick" style="left:${pos(bT2)}%">2차목표 ${won(bT2)}</span><span class="ps-tick" style="left:${pos(bT1)}%">1차목표 ${won(bT1)}</span><span class="ps-tick" style="left:${pos(bT1 * 1.10)}%;top:-20px">+10% ${won(bT1 * 1.10)}</span><span class="ps-tick" style="left:${pos(bT1 * 1.15)}%">확인필요선 +15%</span></div>` : '';
  const vis = rows.filter(r => (psFilter.st === 'all' || r.st === psFilter.st) && (!psFilter.q || r.name.includes(psFilter.q))).sort((a, b) => PS_ST[a.st].ord - PS_ST[b.st].ord || b.salesWeek - a.salesWeek);
  const gapCell = v => v == null ? '<span style="color:#bbb">-</span>' : `<span class="${v > 0.5 ? 'ps-pos' : v < -0.5 ? 'ps-neg' : ''}">${psH(v)}</span>`;
  const trs = vis.map(r => `<tr class="rowlink st-${r.st}" data-code="${r.code}"><td class="l"><div class="ps-name"><b>${r.name}</b>${psApprHtml(r)}</div></td><td><span class="ps-badge" style="background:${PS_ST[r.st].bg};color:${PS_ST[r.st].c}">${PS_ST[r.st].label}</span></td>
    <td>${r.hasFoh ? '홀 ✓' : '<span style="color:#bbb">홀 -</span>'} ${r.hasBoh ? '주방 ✓' : '<span style="color:#bbb">주방 -</span>'}</td>
    <td>${r.salesWeek ? (r.salesWeek / 1e6).toFixed(1) + '백만' : '-'}${r.exp.some(e => e.src === 'edit') ? ' <span style="font-size:10px;color:#b35a10">수정됨</span>' : ''}</td>
    <td>${r.t1 ? `<span style="color:#888;font-size:11px">2차 ${won(r.t2)}</span><br><b>1차 ${won(r.t1)}h</b>` : '-'}</td><td><b>${r.plan ? won(r.plan) + 'h' : '-'}</b></td>
    <td>${gapCell(r.gAll)}${r.gap != null ? `<br><span style="font-size:11px;color:#888">${psPct(r.gap)}</span>` : ''}</td><td>${gapCell(r.gB)}</td><td>${gapCell(r.gF)}</td>
    <td>${r.prev ? won(r.prev) + 'h' : '-'}</td><td class="l ps-why">${psReasonHtml(r, 2)}</td></tr>`).join('');
  $('psBody').innerHTML = `<p class="view-sub" style="margin-top:0">${psFmtD(ws)} ~ ${psFmtD(lcAddDay(ws, 6))} 주차 스케줄의 진단 결과를 매장별로 모아 봅니다. 행을 누르면 그 매장의 업로드·진단 화면으로 이동합니다.</p>
    <div class="ps-cards">${['bad', 'check', 'warn', 'good'].map(card).join('')}</div>
    <div class="card" style="margin:0 0 14px"><div style="display:flex;flex-wrap:wrap;gap:18px;align-items:baseline"><b>브랜드 합계 (업로드 완료 ${done.length}개점)</b>
      <span>계획 <b>${won(bPlan)}h</b> · 1차 목표 <b>${won(bT1)}h</b>${g != null ? ` · <b class="${g > 0 ? 'ps-pos' : 'ps-neg'}">${psPct(g)} (${psH(bPlan - bT1)})</b>` : ''}</span>
      <span style="color:#888;font-size:12px">전체 예상 주 매출 ${(bSales / 1e8).toFixed(2)}억 · 미등록 ${cnt('none')}곳 · 대기 ${cnt('wait')}곳</span></div>${bar || '<p class="dnote">업로드된 스케줄이 없습니다.</p>'}</div>
    <div class="plan-actions"><select id="psFSt" class="btn" style="height:30px"><option value="all">전체 상태</option>${Object.entries(PS_ST).map(([k, v]) => `<option value="${k}">${v.label}</option>`).join('')}</select>
      <input id="psFQ" placeholder="매장 검색" style="height:30px;width:140px" value="${psFilter.q}"></div>
    <div class="tblwrap"><table class="ps-t ps-sum" style="min-width:1050px"><colgroup><col style="width:19%"><col style="width:6.5%"><col style="width:7%"><col style="width:6.5%"><col style="width:6%"><col style="width:5.5%"><col style="width:5%"><col style="width:5%"><col style="width:5%"><col style="width:5%"><col style="width:29.5%"></colgroup>
    <thead><tr><th class="l">매장</th><th>상태</th><th>업로드</th><th>예상 매출</th><th>기준시간</th><th>계획시간</th><th title="계획 − 1차 목표">전체 Gap</th><th title="표준스케줄 V1의 주방 목표 대비">주방 Gap</th><th title="표준스케줄 V1의 홀 목표 대비">홀 Gap</th><th title="바로 앞 주의 실제 근무시간(정직원+메이트)">전주 사용</th><th class="l">원인 요약</th></tr></thead><tbody>${trs || '<tr><td class="l" colspan="11" style="color:#888">조건에 맞는 매장이 없습니다.</td></tr>'}</tbody></table></div>
    <p class="dnote">기준시간 = 주 예상 매출 ÷ 목표 생산성(일평균 매출 기준). 홀·주방 Gap의 기준은 표준스케줄 V1의 홀·주방 비중입니다. 예상 매출은 확정 예측(없으면 최근 4주 같은 요일 중앙값)을 쓰며, 매장이 고친 값은 "수정됨"으로 표시합니다.</p>`;
  $('psFSt').value = psFilter.st;
  $('psFSt').onchange = () => { psFilter.st = $('psFSt').value; psRenderSum(); };
  $('psFQ').oninput = e => { psFilter.q = e.target.value.trim(); clearTimeout(psRenderSum._t); psRenderSum._t = setTimeout(() => { psRenderSum(); const q = $('psFQ'); q.focus(); q.setSelectionRange(q.value.length, q.value.length); }, 250); };
  document.querySelectorAll('#psBody tr.rowlink').forEach(tr => tr.onclick = () => { PS_S.store = tr.dataset.code; $('psStore').value = tr.dataset.code; PS_S.tab = 'up'; psRender(); });
  psBindAppr(psRenderSum);
}

// ---------- ② 업로드·매장진단 ----------
function psRenderUp() {
  const code = PS_S.store, ws = PS_S.week; if (!code) { $('psBody').innerHTML = '<p class="dnote">매장이 없습니다.</p>'; return; }
  const r = psDiag(code), D = PS_S.data, pd = D.days[code] || {};
  const badge = (on, label) => `<span class="ps-badge" style="background:${on ? '#e6f5d6' : '#eee'};color:${on ? '#2d7a0b' : '#555'}">${label} ${on ? '업로드됨' : '미업로드'}</span>`;
  const upBox = `<div class="card"><h3 style="margin:0 0 6px">스케줄 업로드 ${badge(r.hasFoh, '홀')} ${badge(r.hasBoh, '주방')}</h3>
    <p class="dnote" style="margin:0 0 8px">파일 하나를 올리면 홀·주방 근무를 나눠 저장합니다. 홀·주방 파일이 따로면 하나씩 올리면 됩니다(파일에 없는 쪽은 그대로 둡니다). 같은 주를 다시 올리면 덮어씁니다(메이트 OT는 유지).</p>
    <input type="file" id="psFile" accept=".up,.xlsx,.xls,.csv"><p class="plan-msg" id="psMsg" style="margin-top:8px"></p><div id="psPrev"></div></div>`;
  const ps = psPartSection(code, r);
  const done = r.hasFoh && r.hasBoh, at = [r.fohAt, r.bohAt].filter(Boolean).sort().pop();
  const atText = at ? new Date(at).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }) : '';
  const reup = done ? `<div class="plan-actions" style="margin:0 0 12px"><button class="btn" type="button" id="psReupBtn">스케줄 수정 업로드</button><span class="dnote">${atText ? `마지막 업로드 ${atText}` : ''}</span></div><div id="psReup" hidden>${upBox}</div>` : upBox;
  $('psBody').innerHTML = `<div class="ps-warn">임시 양식입니다. 로운 실제 스케줄 엑셀 양식을 받으면 읽는 부분만 바꿉니다. 사람 이름·사번은 읽지도 저장하지도 않습니다. 메이트 OT는 엑셀에 쓰지 말고 아래 요일별 칸에 직접 입력하세요.</div>
    ${reup}${psSummaryCard(r)}${psReasonCard(r)}${psVerdictBoard(code, r, ps.days)}${ps.html}
    <h3 class="pd-h" style="margin-top:22px">요일별 인력 진단 <small>${r.name} · 주 1차 목표 ${r.t1 ? won(r.t1) : '-'}h를 표준스케줄 V1의 요일 배치대로 나눈 값</small></h3>
    ${psDayCards(code, r, ps.days)}
    <p class="plan-msg" id="psDayMsg"></p><p class="dnote">예상 매출 칸을 고치면 바로 저장됩니다(비우면 예측값으로 돌아감). 계획 시간은 정직원(OT 포함)+메이트+메이트 OT입니다.</p>`;
  psBindAppr(psRenderUp);
  const rb = $('psReupBtn'); if (rb) rb.onclick = () => { const box = document.getElementById('psReup'); box.hidden = !box.hidden; };
  $('psFile').onchange = e => psPick(e.target.files[0]);
  document.querySelectorAll('#psBody input[data-sales]').forEach(i => i.onchange = () => psSaveSales(i.dataset.sales, i.value));
  document.querySelectorAll('#psBody input[data-ot]').forEach(i => i.onchange = () => psSaveOt(i.dataset.ot, i.dataset.d, i.value));
}
function psTemplate() {
  const ws = PS_S.week, rows = [['날짜', '파트(홀/주방)', '정직원 시간(OT 포함)', '메이트 시간']];
  for (const d of psWeekDates(ws)) { rows.push([d, '홀', '', '']); rows.push([d, '주방', '', '']); }
  const wb = XLSX.utils.book_new(), sh = XLSX.utils.aoa_to_sheet(rows); sh['!cols'] = [{ wch: 12 }, { wch: 14 }, { wch: 22 }, { wch: 14 }];
  XLSX.utils.book_append_sheet(wb, sh, '사전스케줄'); XLSX.writeFile(wb, `사전스케줄_양식_${ws}.xlsx`);
}
function psParseDate(v, ws) {
  if (v == null || v === '') return null;
  if (typeof v === 'number' && v > 30000) { const d = new Date(Math.round((v - 25569) * 86400000)); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`; }
  const s = String(v).trim(); let m;
  if ((m = s.match(/^(\d{4})[-./](\d{1,2})[-./](\d{1,2})/))) return `${m[1]}-${String(m[2]).padStart(2, '0')}-${String(m[3]).padStart(2, '0')}`;
  if ((m = s.match(/^(\d{1,2})[/.-](\d{1,2})(?:\D|$)/))) return `${ws.slice(0, 4)}-${String(m[1]).padStart(2, '0')}-${String(m[2]).padStart(2, '0')}`;
  return null;
}
const psNum = v => { const n = parseFloat(String(v == null ? '' : v).replace(/[^\d.\-]/g, '')); return isFinite(n) ? n : 0; };
// 출근·퇴근: 9 / 16.5 / "09:30" / "0930" / 엑셀 시각(0~1) → 시(소수)
function psTime(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return v > 0 && v < 1 ? Math.round(v * 48) / 2 : v;
  const t = String(v).trim(); let m;
  if ((m = t.match(/^(\d{1,2}):(\d{2})/)) || (m = t.match(/^(\d{2})(\d{2})$/))) return +m[1] + +m[2] / 60;
  const n = parseFloat(t); return isFinite(n) ? n : null;
}
function psPick(file) {
  const msg = $('psMsg'), prev = $('psPrev'); if (!file) return;
  msg.className = 'plan-msg'; msg.textContent = '읽는 중…'; prev.innerHTML = '';
  const rd = new FileReader();
  rd.onload = e => {
    try {
      const wb = XLSX.read(e.target.result, { type: 'array' }), rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true, defval: '' });
      const ws = PS_S.week, set = new Set(psWeekDates(ws)), out = { foh: {}, boh: {} }, noPartRows = []; let skipped = 0, srcNote = '';
      const add = (part, d, v, ft, nm, from, to) => {
        const o = out[part][d] = out[part][d] || { ft: 0, mate: 0, parts: nm == null ? null : {}, shifts: [] };
        if (ft) o.ft += v; else o.mate += v;
        if (nm != null) { const k = psPartName(nm); o.parts[k] = (o.parts[k] || 0) + v; if (from != null && to > from) o.shifts.push({ p: k, s: from, e: to, h: v, ft: ft ? 1 : 0 }); }
      };
      const pi = rows.findIndex(r => r.includes('매장코드') && r.includes('근무시간'));
      if (pi >= 0) {
        // 애슐리 스케줄링 도구가 만드는 PartInfo_*.up (#파트정보_업로드): 행 = 사람×일. 이름·아이디 열은 읽지 않는다(저장 금지).
        const h = rows[pi].map(c => String(c)), ix = n => h.indexOf(n), iD = ix('일자'), iT = ix('근무구분'), iAm = ix('오전파트'), iPm = ix('오후파트'), iH = ix('근무시간'), iS = ix('매장코드'), iIn = ix('출근'), iOut = ix('퇴근');
        const cls = p => !p ? '' : /홀/.test(p) ? 'foh' : 'boh', isFt = t => /정직원|정규|직원|관리/.test(t) && !/메이트|알바|파트타임/.test(t);
        const codes = new Set();
        for (const r of rows.slice(pi + 1)) {
          const hr = psNum(r[iH]); if (!(hr > 0)) continue;
          const d = psParseDate(r[iD], ws); if (!d) continue;
          if (!set.has(d)) { skipped++; continue; }
          if (iS >= 0 && r[iS] !== '' && r[iS] !== 0) codes.add(String(r[iS]));
          const am = String(r[iAm] || '').trim(), pm = String(r[iPm] || '').trim(), ca = cls(am), cp = cls(pm);
          const sh = am && pm ? [[ca, hr / 2, am], [cp, hr / 2, pm]] : am ? [[ca, hr, am]] : pm ? [[cp, hr, pm]] : [['', hr, '']];
          const ft = isFt(String(r[iT] || '').trim());
          const a = iIn >= 0 ? psTime(r[iIn]) : null, b = iOut >= 0 ? psTime(r[iOut]) : null, timed = a != null && b != null && b > a;
          // 오전·오후 파트가 다르면 근무를 반으로 나눠 적는다
          const mid = timed ? Math.round((a + b)) / 2 : null;
          // 오전·오후가 같은 파트면 근무 1건
          if (sh.length > 1 && ca === cp && psPartName(am) === psPartName(pm)) sh.splice(0, 2, [ca, hr, am]);
          sh.forEach(([c, v, nm], j) => {
            const from = !timed ? null : sh.length > 1 && j ? mid : a, to = !timed ? null : sh.length > 1 && !j ? mid : b;
            if (c) add(c, d, v, ft, nm, from, to); else noPartRows.push([d, v, ft, from, to]);
          });
        }
        srcNote = ' · PartInfo(.up) 형식' + (codes.size ? ' · 파일 매장코드 ' + [...codes].join(',') : '');
      } else {
        const hi = rows.findIndex(r => r.some(c => /날짜|일자/.test(String(c)))); if (hi < 0) throw new Error('"날짜" 열이 있는 머리글 행을 찾지 못했습니다');
        const h = rows[hi].map(c => String(c)), ix = re => h.findIndex(c => re.test(c));
        const iD = ix(/날짜|일자/), iP = ix(/파트/), iF = ix(/정직원/), iM = ix(/^메이트(?!.*OT)/i);
        if (iF < 0 && iM < 0) throw new Error('"정직원 시간" 또는 "메이트 시간" 열을 찾지 못했습니다');
        for (const r of rows.slice(hi + 1)) {
          const d = psParseDate(r[iD], ws); if (!d) continue;
          if (!set.has(d)) { skipped++; continue; }
          const ft = iF >= 0 ? psNum(r[iF]) : 0, mate = iM >= 0 ? psNum(r[iM]) : 0; if (!(ft + mate > 0)) continue;
          const part = iP >= 0 && /^주방/.test(String(r[iP]).trim()) ? 'boh' : 'foh';
          if (ft) add(part, d, ft, true, null); if (mate) add(part, d, mate, false, null);
        }
      }
      // 파트가 안 적힌 근무는 한 번만 센다 — 파일에 근무가 더 많은 쪽(없으면 홀)
      const size = p => Object.values(out[p]).reduce((t, o) => t + o.ft + o.mate, 0), main = size('boh') > size('foh') ? 'boh' : 'foh';
      noPartRows.forEach(([d, v, ft, from, to]) => add(main, d, v, ft, '', from, to));
      const has = ['foh', 'boh'].filter(p => Object.keys(out[p]).length), label = { foh: '홀', boh: '주방' };
      if (!has.length) throw new Error(`이 주차(${psFmtD(ws)}~${psFmtD(lcAddDay(ws, 6))}) 날짜의 근무가 없습니다`);
      PS_S.parsed = { foh: has.includes('foh') ? out.foh : null, boh: has.includes('boh') ? out.boh : null };
      msg.className = 'plan-msg ok'; msg.textContent = `${has.map(p => `${label[p]} ${won(size(p))}h`).join(' · ')}를 읽었습니다${srcNote}${has.length < 2 ? ` · ${label[has[0]]} 근무만 있습니다(다른 쪽은 그대로 둡니다)` : ''}${noPartRows.length ? ` · 파트 미지정 ${noPartRows.length}건은 ${label[main]}에 포함` : ''}${skipped ? ` · 다른 주차 ${skipped}행 제외` : ''}`;
      const cell = (p, d, k) => (out[p][d] ? `${won(out[p][d][k])}h` : '-');
      prev.innerHTML = `<table class="ps-t" style="margin-top:8px"><thead><tr><th class="l">날짜</th><th>홀 정직원</th><th>홀 메이트</th><th>주방 정직원</th><th>주방 메이트</th></tr></thead><tbody>${psWeekDates(ws).map(d => `<tr><td class="l">${psFmtD(d)}(${psWd(d)})</td><td>${cell('foh', d, 'ft')}</td><td>${cell('foh', d, 'mate')}</td><td>${cell('boh', d, 'ft')}</td><td>${cell('boh', d, 'mate')}</td></tr>`).join('')}</tbody></table>
        <div class="plan-actions" style="margin:10px 0 0"><button class="btn btn-sm" type="button" id="psSave">스케줄 저장</button></div>`;
      $('psSave').onclick = () => psSaveParsed();
    } catch (err) { PS_S.parsed = { foh: null, boh: null }; msg.className = 'plan-msg err'; msg.textContent = err.message; }
  };
  rd.readAsArrayBuffer(file);
}
async function psSaveParsed() {
  const code = PS_S.store, ws = PS_S.week, parsed = PS_S.parsed, msg = $('psMsg'), has = ['foh', 'boh'].filter(p => parsed[p]); if (!has.length) return;
  msg.className = 'plan-msg'; msg.textContent = '저장 중…';
  try {
    const now = new Date().toISOString(), dates = psWeekDates(ws);
    for (const part of has) {
      const old = (PS_S.data.days[code] || {})[part] || {}, out = parsed[part];
      const rows = Object.keys(out).map(d => ({ store_code: code, work_date: d, part, ft_h: out[d].ft, mate_h: out[d].mate, parts: out[d].parts, shifts: out[d].shifts.length ? out[d].shifts : null, mate_ot_h: old[d] ? +old[d].mate_ot_h || 0 : 0, updated_at: now }));
      const del = await sb.from('ot_sched_days').delete().eq('store_code', code).eq('part', part).gte('work_date', dates[0]).lte('work_date', dates[6]); if (del.error) throw del.error;
      const ins = await sb.from('ot_sched_days').insert(rows); if (ins.error) throw ins.error;
    }
    const wk = PS_S.data.weeks[code] || { store_code: code, week_start: ws, exp_sales: {} };
    const up = await sb.from('ot_sched_weeks').upsert({ store_code: code, week_start: ws, exp_sales: wk.exp_sales || {}, foh_at: parsed.foh ? now : wk.foh_at || null, boh_at: parsed.boh ? now : wk.boh_at || null, updated_at: now, updated_by: (typeof currentUser !== 'undefined' && currentUser && currentUser.email) || null }, { onConflict: 'store_code,week_start' }); if (up.error) throw up.error;
    PS_S.parsed = { foh: null, boh: null }; await psLoad(ws); psRender();
  } catch (e) { msg.className = 'plan-msg err'; msg.textContent = '저장 실패: ' + (e.message || e); }
}
async function psSaveSales(date, val) {
  const code = PS_S.store, ws = PS_S.week, wk = PS_S.data.weeks[code] || { exp_sales: {} }, es = { ...(wk.exp_sales || {}) };
  if (val === '' || val == null) delete es[date]; else es[date] = Math.round(+val * 10000); // 화면은 만원 단위, 저장은 원
  const msg = $('psDayMsg');
  const up = await sb.from('ot_sched_weeks').upsert({ store_code: code, week_start: ws, exp_sales: es, foh_at: wk.foh_at || null, boh_at: wk.boh_at || null, updated_at: new Date().toISOString() }, { onConflict: 'store_code,week_start' });
  if (up.error) { msg.className = 'plan-msg err'; msg.textContent = '저장 실패: ' + up.error.message; return; }
  await psLoad(ws); psRender();
}
async function psSaveOt(part, date, val) {
  const code = PS_S.store, msg = $('psDayMsg'), row = ((PS_S.data.days[code] || {})[part] || {})[date]; if (!row) return;
  const up = await sb.from('ot_sched_days').update({ mate_ot_h: val === '' ? 0 : +val, updated_at: new Date().toISOString() }).eq('store_code', code).eq('work_date', date).eq('part', part);
  if (up.error) { msg.className = 'plan-msg err'; msg.textContent = '저장 실패: ' + up.error.message; return; }
  await psLoad(PS_S.week); psRender();
}

// ---------- ③ 기준 안내 ----------
function psRenderGuide() {
  const eg = x => `${x}백만 → 1차 ${won(prodTargetAt(x))}원/h · 2차 ${won(prodMgmtAt(x))}원/h`;
  $('psBody').innerHTML = `<div class="card" style="max-width:860px"><h3 style="margin:0 0 8px">스케줄 진단이란</h3>
    <p class="ps-note">매장이 올린 주간 스케줄의 <b>총 사용 시간</b>이 그 주 예상 매출에 비해 적정한지 진단합니다. 직급·시급·가산수당이 반영된 실제 인건비율은 별도로 관리합니다.</p>
    <h3 style="margin:16px 0 8px">기준선</h3>
    <table class="ps-t"><colgroup><col style="width:22%"><col style="width:78%"></colgroup><thead><tr><th class="l">기준</th><th class="l">의미</th></tr></thead><tbody>
      <tr><td class="l"><b>2차 목표</b></td><td class="l">브랜드 최종 경영목표 곡선으로 계산한 시간(도전 목표). 화면에는 참고로 표시합니다.</td></tr>
      <tr><td class="l"><b>1차 목표</b></td><td class="l">지금 목표 생산성 곡선(잘 관리하는 매장이 해낸 수준)으로 계산한 시간. 판정의 기준입니다. 허용 시간 = 주 예상 매출 ÷ 목표 생산성(일평균 매출 기준).</td></tr>
      <tr><td class="l"><b>+10% 선</b></td><td class="l">1차 목표의 110%. 이 선을 넘으면 즉시개선입니다(애슐리의 최소허들에 해당).</td></tr>
      <tr><td class="l"><b>확인필요 선</b></td><td class="l">1차 목표 대비 ±15% 이상. 실제 운영이 어려운 과소·과대 스케줄로 보고 수정 후 다시 올려야 합니다(승인 불가).</td></tr></tbody></table>
    <h3 style="margin:16px 0 8px">상태</h3>
    <p class="ps-note">${['good', 'warn', 'bad', 'check', 'wait', 'none'].map(k => `<span class="ps-badge" style="background:${PS_ST[k].bg};color:${PS_ST[k].c}">${PS_ST[k].label}</span>`).join(' ')}<br>
      양호 = 1차 목표 이하 · 개선필요 = 0~+10% · 즉시개선 = +10~15% · 확인필요 = ±15% 이상 · 업로드 대기 = 홀·주방 중 한쪽만 업로드 · 미등록 = 스케줄 없음</p>
    <h3 style="margin:16px 0 8px">목표 생산성 예시 (일평균 매출 기준)</h3><p class="ps-note">${[3, 5, 7, 10].map(eg).join('<br>')}</p>
    <h3 style="margin:16px 0 8px">요일·파트 목표 (표준스케줄 V1)</h3><p class="ps-note">· 주 1차 목표 시간을 이 매장의 예상 매출·정직원 수로 만든 표준 배치대로 요일과 파트에 나눕니다.<br>· 파트 상한: 핫·DMO 2명, 콜·프랩·육절기 1명. 필수 파트는 영업시간 중 1명 이상(겸업 허용).<br>· 주말·공휴일은 생산성 128%까지(잘하는 매장 2026년 9~11월 실적 중간값), 평일은 남는 시간입니다.</p><h3 style="margin:16px 0 8px">입력 규칙</h3><p class="ps-note">· 홀·주방 스케줄을 각각 올립니다(둘 다 올라야 승인 대상이 됩니다 — 승인은 다음 단계).<br>· 메이트 OT는 엑셀에 쓰지 않고 업로드 후 일간 표에서 직접 입력합니다.<br>· 사람 이름·사번은 저장하지 않고 일·파트별 시간 합계만 저장합니다.<br>· 예상 매출은 확정 예측이 기본이며 매장이 고칠 수 있습니다.</p></div>`;
}
