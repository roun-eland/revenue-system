// 로운 생산성 — M2: 매장 피드백(S3) + 실적 입력(S4)
// ot.js 뒤에 로드되어 그 전역(엔진 함수·상수·sb)을 그대로 사용한다.
// 피드백 원칙(PRD §5.7): 필요 MH는 "실적 매출" 기준으로 재계산 — 매출 미달을 인력 과잉으로 오판하지 않는다.

const NOTE_TAGS = ['휴점', '공휴일', '우천', '행사', '결원', '교육', '기타'];
// 근태·급여 업로드용: 기록부의 매장명 → 코드 (동부산은 2026-09 편입으로 추가)
const STORE_NAME_MAP = [['신촌','RU019'],['청량리','RU025'],['평촌','RU029'],['수원터미널','RU030'],
  ['중앙로역','RU031'],['강서','RU032'],['일산','RU033'],['송파','RU034'],['순천','RU035'],
  ['괴정','RU037'],['야탑','RU038'],['광주역','RU039'],['동부산','RU046'],['수지','RU047'],['부산대','RU041'],
  ['동탄','RU042'],['의정부','RU043'],['해운대','RU044'],['광명','RU045']];
const FT_ROLE_SET = new Set(['점장','선임점장','부점장','매니저','캡틴','헤드','HIT','ST','TM','GM']);

// 필요 MH 산식(needMHof)은 ot.js에 공통 정의 — 운영 제약(최소 2명·준비 2명) 포함
// 시간대별 필요 인원 (히트맵용, 준비 09시 포함 13칸)
function needByHour(s, daySales, dowKey) {
  const pct = pctFor(s, dowKey);
  return [PREP].concat(pct.map(p => Math.max(MINP, Math.round(daySales * p / TARGET * 2) / 2)));
}

// ---------- S3 매장 피드백 ----------
function buildFbControls() {
  const st = $('fbStore'), mo = $('fbMonth');
  if (!st || st.options.length) return;
  for (const [code, s] of Object.entries(OT_DATA)) {
    const o = document.createElement('option'); o.value = code; o.textContent = '로운 ' + s.name + '점'; st.appendChild(o);
  }
  for (let y = 2026, m = 8;;) {
    const v = `${y}-${String(m).padStart(2, '0')}`;
    const o = document.createElement('option'); o.value = v; o.textContent = `${y}년 ${m}월`; mo.appendChild(o);
    m++; if (m > 12) { m = 1; y++; } if (y === 2028) break;
  }
  const now = new Date(), curYm = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  st.value = 'RU025';
  mo.value = [...mo.options].some(o => o.value === curYm) ? curYm : mo.options[0].value; // 당월이 기본 (2026-12-22 사용자 지시)
  st.onchange = loadFeedback; mo.onchange = loadFeedback;
}

async function loadFeedback() {
  buildFbControls();
  otHideOptions($('fbStore'), c => otHidden(c, $('fbMonth').value) || !!OT_CLOSE_FROM[c]); // 폐점 매장(신촌)은 피드백 목록에서 항상 숨김 (2026-12-17 사용자 지시)
  const code = $('fbStore').value, ym = $('fbMonth').value;
  const s = OT_DATA[code];
  const box = $('fbBody');
  box.innerHTML = '<p class="dnote">실적 불러오는 중…</p>';
  if (window.ocRenderFeedback) ocRenderFeedback(code, ym); // 표 점검 그래프 (ot-charts.js) — 기존 상세 화면과 별도로 위에 표시

  // 월 마지막 날을 정확히 계산 (9월을 '-31'로 조회하면 date 파싱 에러)
  const mdays = new Date(+ym.slice(0, 4), +ym.slice(5), 0).getDate();
  const from = ym + '-01', to = `${ym}-${String(mdays).padStart(2, '0')}`;
  // 피드백 기간: 완결된 주차(화~월)까지 — 월 중에는 "지난주까지"를 평가, 지난 달은 월 전체
  const now2 = new Date();
  const todayStr = `${now2.getFullYear()}-${String(now2.getMonth() + 1).padStart(2, '0')}-${String(now2.getDate()).padStart(2, '0')}`;
  const wksAll = weekOptionsForMonth(+ym.slice(0, 4), +ym.slice(5));
  const wksDone = wksAll.filter(w => w.periodEnd < todayStr);
  const cap = wksDone.length ? wksDone[wksDone.length - 1].periodEnd : to;
  const [sales, labor, monthly, plans, notes, periodsRes] = await Promise.all([
    sb.from('ot_sales_daily').select('*').eq('store_code', code).gte('sales_date', from).lte('sales_date', to).order('sales_date'),
    sb.from('ot_labor_daily').select('*').eq('store_code', code).gte('work_date', from).lte('work_date', to),
    sb.from('ot_labor_monthly').select('*').eq('store_code', code).eq('ym', ym).maybeSingle(),
    sb.from('ot_plan_runs').select('*').eq('store_code', code).eq('ym', ym).eq('status', 'confirmed').maybeSingle(),
    sb.from('ot_day_notes').select('*').eq('store_code', code).gte('note_date', from).lte('note_date', to),
    // 주차 급여 — 주차는 실사일(period_end)이 속한 달 기준, 월 경계를 넘지 않음
    sb.from('ot_labor_periods').select('*').eq('store_code', code).gte('period_end', from).lte('period_end', to),
  ]);
  if (sales.error) { box.innerHTML = `<p class="dnote">불러오기 실패: ${sales.error.message}</p>`; return; }
  if (!sales.data || !sales.data.length) {
    box.innerHTML = `<p class="dnote">${ym} 실적이 없습니다 — [실적 입력] 탭에서 일별매출을 먼저 올려주세요.</p>`;
    return;
  }

  const laborByDate = {}; (labor.data || []).forEach(r => { laborByDate[r.work_date] = r; });
  const notesByDate = {}; (notes.data || []).forEach(n => { (notesByDate[n.note_date] = notesByDate[n.note_date] || []).push(n); });
  const dowKeyOf = d => String((new Date(d + 'T00:00:00').getDay() + 6) % 7);

  // ---- 일별 계산 (완결 주차까지만 — 진행 중 주의 반쪽 데이터로 판단하지 않는다) ----
  const days = sales.data.filter(r => r.sales_date <= cap).map(r => {
    const dk = dowKeyOf(r.sales_date);
    const need = needMHof(s, Number(r.total), dk);
    const ld = laborByDate[r.sales_date];
    const used = ld ? (Number(ld.mate_mh) || 0) + (Number(ld.ft_mh) || 0) : null;
    return { date: r.sales_date, d: +r.sales_date.slice(8), dk, sales: Number(r.total), guests: r.guests,
             need, used, over: used != null ? used - need : null,
             prod: used ? Number(r.total) / used : null, byHour: ld ? ld.by_hour : null };
  });
  const actSales = days.reduce((t, x) => t + x.sales, 0);
  const actMH = days.reduce((t, x) => t + (x.used || 0), 0);
  const needMH = days.reduce((t, x) => t + x.need, 0);
  const over = actMH - needMH;
  const overCost = over * s.eff;
  const prod = actMH ? actSales / actMH : 0;

  // ---- 계획(목표) — 확정 계획 있으면 그 값, 없으면 기본값(8월 매출·현 구성) = 임시 기준 ----
  const p = plans.data;
  const planM = p ? Number(p.forecast_sales) : s.augM;
  const sfp = staffFor(code, ym); // 업로드된 정직원 맨파워(없으면 8월 실측 구성)
  const nfull = p?.staffing_snapshot?.nfull ?? sfp.nfull;
  const fullpay0 = p?.staffing_snapshot?.fullpay ?? sfp.fullpay;
  const plan = computeMonthPlan(code, ym, planM, nfull, fullpay0);
  const planRatio = p?.output?.ratio ?? plan.ratio;
  // 기간 계획 매출: 월 계획을 요일지수로 일할해 기간(월초~완결 주차 끝)만큼만 비교 — 월 중에도 달성률 100% 기준이 됨
  const mdAll = monthDates(ym, s).filter(x => !x.closed);
  const wAll = mdAll.reduce((t, x) => t + (x.hol ? s.hol : s.wd[x.wd]), 0);
  const wCap = mdAll.filter(x => x.iso <= cap).reduce((t, x) => t + (x.hol ? s.hol : s.wd[x.wd]), 0);
  const planPeriod = wAll ? planM * wCap / wAll : planM;
  const achieve = planPeriod ? actSales / planPeriod * 100 : 0;
  const capLabel = cap < to ? `${from.slice(5).replace('-', '/')}~${cap.slice(5).replace('-', '/')} · ${wksDone.length}주차까지` : '월 전체';

  // ---- 실적 인건비율 — 주차 급여(ot_labor_periods)가 있으면 그 기간 기준, 없으면 월 급여(8월) 기준 ----
  const monthDays = new Date(+ym.slice(0, 4), +ym.slice(5), 0).getDate();
  const periods = (periodsRes.data || []).slice().sort((a, b) => (a.period_start < b.period_start ? -1 : 1));
  const salesInRange = (a, b) => days.filter(x => x.date >= a && x.date <= b).reduce((t, x) => t + x.sales, 0);
  const dayCount = (a, b) => Math.round((new Date(b + 'T00:00:00') - new Date(a + 'T00:00:00')) / 86400000) + 1;
  let actRatio = null, ratioNote = '급여 실적 미입력 — 실적 입력 탭에서 주차 급여를 올려주세요';
  if (periods.length) {
    const covDays = periods.reduce((t, p) => t + dayCount(p.period_start, p.period_end), 0);
    const covSales = periods.reduce((t, p) => t + salesInRange(p.period_start, p.period_end), 0);
    if (covSales > 0) {
      const frac = covDays / monthDays;
      const lv = lcMateLeave(periods, monthDays, covDays), matePay = lv.regular + lv.accrued;   // 연차수당은 날짜만큼만
      const cost = matePay + fullpay0 * frac + nfull * 100000 * frac + covSales / 1.1 * 0.006;
      actRatio = cost / (covSales / 1.1) * 100;
      ratioNote = `계획 ${planRatio.toFixed(1)}% 대비 ${(actRatio - planRatio) >= 0 ? '+' : ''}${(actRatio - planRatio).toFixed(1)}%p · 급여 ${periods.length}주 반영 (${periods[0].period_start.slice(5)}~${periods[periods.length - 1].period_end.slice(5)}, 정직원 일할)`;
    }
  } else if (monthly.data && monthly.data.mate_pay != null) {
    const m = monthly.data;
    const cost = Number(m.mate_pay) + Number(m.ft_pay || fullpay0) + nfull * 100000 + actSales / 1.1 * 0.006;
    actRatio = cost / (actSales / 1.1) * 100;
    ratioNote = `계획 ${planRatio.toFixed(1)}% 대비 ${(actRatio - planRatio) >= 0 ? '+' : ''}${(actRatio - planRatio).toFixed(1)}%p`;
  }

  // ---- 요일 패턴 (과잉 평균) ----
  const dowAgg = Array.from({ length: 7 }, () => ({ n: 0, over: 0 }));
  days.forEach(x => { if (x.over != null) { dowAgg[+x.dk].n++; dowAgg[+x.dk].over += x.over; } });
  const worstDows = dowAgg.map((a, i) => ({ i, avg: a.n ? a.over / a.n : 0 }))
    .filter(x => x.avg > 3).sort((a, b) => b.avg - a.avg).slice(0, 3);

  // ---- 렌더 ----
  const kb = (v, band) => `<span class="band ${band}">${v}</span>`;
  let html = `<div class="kpis">
    <div><div class="k">매출 달성률 (${capLabel})</div><div class="v">${achieve.toFixed(0)}%</div><div class="s">실적 ${(actSales/1e8).toFixed(2)}억 / 기간 계획 ${(planPeriod/1e8).toFixed(2)}억 (월 계획 ${(planM/1e8).toFixed(1)}억 ${p ? '확정' : '기본값'} 요일지수 일할)</div></div>
    <div><div class="k">인건비율 (실적)</div><div class="v">${actRatio != null ? actRatio.toFixed(1) + '%' : '—'}</div><div class="s">${ratioNote}</div></div>
    <div><div class="k">생산성 (실적)</div><div class="v">${won(prod)} <span style="font-size:14px;font-weight:700;color:var(--good)">(${(prod/TARGET*100).toFixed(0)}%)</span></div><div class="s">원/MH · 목표 72,000</div></div>
    <div><div class="k">과잉 투입</div><div class="v" style="color:${over > 0 ? 'var(--crit)' : 'var(--good)'}">${over > 0 ? '+' : ''}${won(over)} MH</div><div class="s">실투입 ${won(actMH)} − 필요 ${won(needMH)} (실적 매출 기준) ≈ ${over > 0 ? won(overCost/10000) + '만원' : '여유'}</div></div>
  </div>`;

  // ---- 주차별 실적 (원가 자재사용량과 동일 주차: 화~월, 말일 마감) — 매주 확인용 ----
  const payByWeek = {};
  periods.forEach(p2 => { payByWeek[p2.period_start + '|' + p2.period_end] = p2; });
  const wkRows = weekOptionsForMonth(+ym.slice(0, 4), +ym.slice(5)).map(w => {
    const inW = days.filter(x => x.date >= w.periodStart && x.date <= w.periodEnd);
    if (!inW.length) return null;
    const wS = inW.reduce((t, x) => t + x.sales, 0);
    const wMH = inW.reduce((t, x) => t + (x.used || 0), 0);
    const wNeed = inW.reduce((t, x) => t + x.need, 0);
    const p2 = payByWeek[w.periodStart + '|' + w.periodEnd];
    let wRatio = null;
    if (p2 && wS > 0) {
      const frac = dayCount(w.periodStart, w.periodEnd) / monthDays;
      const lv = lcMateLeave([p2], monthDays, dayCount(w.periodStart, w.periodEnd));
      wRatio = (lv.regular + lv.accrued + fullpay0 * frac + nfull * 100000 * frac + wS / 1.1 * 0.006) / (wS / 1.1) * 100;
    }
    return { w, wS, wMH, wNeed, pay: p2 ? Number(p2.mate_pay) : null, wRatio, prod: wMH ? wS / wMH : null };
  }).filter(Boolean);
  if (wkRows.length) {
    const rc = v => v == null ? '' : v <= 24 ? 'color:var(--good);font-weight:700' : v <= 28 ? 'color:var(--warn);font-weight:700' : 'color:var(--crit);font-weight:700';
    html += `<div class="card" style="margin-bottom:14px"><h3 style="margin:0 0 8px">주차별 인건비율 — 매주 화요일 등록 기준</h3>
      <div class="tblwrap"><table><colgroup><col style="width:150px"><col style="width:95px"><col style="width:100px"><col style="width:85px"><col style="width:85px"><col style="width:95px"><col style="width:95px"></colgroup>
      <thead><tr><th>주차 (화~월)</th><th>매출(만)</th><th>메이트 급여(만)</th><th>투입 MH</th><th>필요 MH</th><th>생산성</th><th>인건비율</th></tr></thead><tbody>
      ${wkRows.map(r => `<tr><td>${r.w.label}</td><td>${won(r.wS / 10000)}</td>
        <td>${r.pay != null ? won(r.pay / 10000) : '<span style="color:var(--muted2)">미입력</span>'}</td>
        <td>${r.wMH ? r.wMH.toFixed(0) : '—'}</td><td>${r.wNeed.toFixed(0)}</td>
        <td>${r.prod ? won(r.prod) : '—'}</td>
        <td style="${rc(r.wRatio)}">${r.wRatio != null ? r.wRatio.toFixed(1) + '%' : '—'}</td></tr>`).join('')}
      </tbody></table></div>
      <p class="dnote">인건비율(주간) = (메이트 급여 + 정직원 급여·연차 일할 + 퇴직 0.6%) ÷ 주간 순매출. 메이트 연차수당(15일 급여에 반영)은 그 주 일수만큼만 넣습니다(급여 칸은 급여대장 금액 그대로). 밴드: <span class="band g">≤24%</span> <span class="band w">24~28%</span> <span class="band c">&gt;28%</span> · 급여 미입력 주는 실적 입력 탭에서 해당 주차를 올리면 채워집니다.</p></div>`;
  }

  if (worstDows.length)
    html += `<p class="dnote" style="margin:0 0 10px"><b style="color:var(--ink)">요일 패턴:</b> ${worstDows.map(w => `${WD[w.i]}요일 평균 +${w.avg.toFixed(0)}MH`).join(' · ')} 과잉 — 해당 요일 시프트 축소 검토 대상입니다.</p>`;

  // 문제일 상위 5 + 태깅
  const worst = days.filter(x => x.over != null).sort((a, b) => b.over - a.over).slice(0, 5).filter(x => x.over > 3);
  if (worst.length) {
    html += `<div class="card" style="margin-bottom:14px"><h3 style="margin:0 0 8px">과잉 상위 일자 — 원인을 태그로 남겨주세요</h3>
      <div class="tblwrap"><table><colgroup><col style="width:110px"><col style="width:85px"><col style="width:75px"><col style="width:75px"><col style="width:85px"><col style="width:95px"><col></colgroup>
      <thead><tr><th>일자</th><th>매출(만)</th><th>투입</th><th>필요</th><th>과잉</th><th>태그</th><th>메모</th></tr></thead><tbody>`;
    for (const x of worst) {
      const exist = (notesByDate[x.date] || []).map(n => `${n.tag}${n.memo ? '·' + n.memo : ''}`).join(', ');
      html += `<tr><td>${x.d}일(${WD[+x.dk]})</td><td>${won(x.sales/10000)}</td><td>${x.used.toFixed(0)}</td><td>${x.need.toFixed(0)}</td>
        <td style="color:var(--crit)"><b>+${x.over.toFixed(0)}</b></td>
        <td><select class="fb-tag" data-date="${x.date}" style="height:30px;padding:0 6px;font-size:12px"><option value="">선택</option>${NOTE_TAGS.map(t => `<option>${t}</option>`).join('')}</select></td>
        <td><input class="fb-memo" data-date="${x.date}" placeholder="${exist || '메모(선택)'}" style="height:30px;font-size:12px;padding:0 8px;width:100%"></td></tr>`;
    }
    html += `</tbody></table></div>
      <div class="plan-actions" style="margin:10px 0 0"><button id="fbSaveNotes" class="btn btn-sm" type="button">태그 저장</button><span class="plan-msg" id="fbNoteMsg"></span></div></div>`;
  }

  // 일별 캘린더 표
  html += `<div class="card" style="margin-bottom:14px"><h3 style="margin:0 0 8px">일별 매출·투입 vs 필요</h3>
    <div class="tblwrap"><table><colgroup><col style="width:95px"><col style="width:95px"><col style="width:75px"><col style="width:75px"><col style="width:85px"><col style="width:95px"><col></colgroup>
    <thead><tr><th>일자</th><th>매출(만)</th><th>투입 MH</th><th>필요 MH</th><th>Δ(과잉)</th><th>생산성</th><th class="barcell">투입/필요</th></tr></thead><tbody>`;
  const maxUsed = Math.max(...days.map(x => x.used || 0), 1);
  for (const x of days) {
    const oc = x.over == null ? '' : x.over > 5 ? 'color:var(--crit);font-weight:700' : x.over < -3 ? 'color:var(--good)' : '';
    const tags = (notesByDate[x.date] || []).map(n => n.tag).join(',');
    html += `<tr><td>${x.d}일(${WD[+x.dk]})${tags ? ` <span class="band w" style="font-size:10px">${tags}</span>` : ''}</td>
      <td>${won(x.sales/10000)}</td><td>${x.used != null ? x.used.toFixed(0) : '—'}</td><td>${x.need.toFixed(0)}</td>
      <td style="${oc}">${x.over != null ? (x.over > 0 ? '+' : '') + x.over.toFixed(0) : '—'}</td>
      <td>${x.prod ? won(x.prod) : '—'}</td>
      <td class="barcell"><div class="bar"><span class="f" style="width:${(x.need/maxUsed*100).toFixed(0)}%"></span><span class="m" style="width:${Math.max(0,((x.used||0)-x.need)/maxUsed*100).toFixed(0)}%;background:var(--crit)"></span></div></td></tr>`;
  }
  html += `</tbody></table></div><p class="dnote">바 = 필요(진회색) + 초과분(빨강). 필요 MH는 그날 실적 매출을 시간대 분포로 나눠 목표 생산성(72,000원/MH)으로 환산한 값(최소 2명 제약 포함).</p></div>`;

  // 요일×시간대 과잉 히트맵
  const hourAgg = Array.from({ length: 7 }, () => ({ n: 0, used: Array(13).fill(0), need: Array(13).fill(0) }));
  days.forEach(x => {
    if (!x.byHour) return;
    const a = hourAgg[+x.dk]; a.n++;
    const nb = needByHour(s, x.sales, x.dk);
    for (let i = 0; i < 13; i++) { a.used[i] += Number(hourIdx(x.byHour, 9 + i)) || 0; a.need[i] += nb[i]; }
  });
  let hh = '<tr><th>시간</th>' + WD.map(w => `<th>${w}</th>`).join('') + '</tr>';
  let hb = '';
  for (let i = 0; i < 13; i++) {
    hb += `<tr><td class="hr">${9 + i}시</td>`;
    for (let d = 0; d < 7; d++) {
      const a = hourAgg[d];
      const dv = a.n ? (a.used[i] - a.need[i]) / a.n : 0;
      const bg = dv > 0.5 ? `background:color-mix(in srgb,var(--crit) ${Math.min(55, Math.round(dv * 14))}%,transparent)` : dv < -0.5 ? 'background:#f3fbe7' : '';
      hb += `<td style="${bg}">${a.n ? (dv > 0 ? '+' : '') + dv.toFixed(1) : '·'}</td>`;
    }
    hb += '</tr>';
  }
  html += `<div class="card"><h3 style="margin:0 0 8px">요일 × 시간대 과잉 투입 (평균, 명)</h3>
    <div class="tblwrap"><table class="dtable"><thead>${hh}</thead><tbody>${hb}</tbody></table></div>
    <p class="dnote">붉을수록 필요 대비 초과 배치된 시간대(연두색 = 부족). 시프트 조정의 우선 대상입니다.</p></div>`;

  box.innerHTML = html;

  const saveBtn = $('fbSaveNotes');
  if (saveBtn) saveBtn.onclick = async () => {
    const rows = [];
    document.querySelectorAll('.fb-tag').forEach(sel2 => {
      if (!sel2.value) return;
      const memo = document.querySelector(`.fb-memo[data-date="${sel2.dataset.date}"]`)?.value || null;
      rows.push({ store_code: code, note_date: sel2.dataset.date, tag: sel2.value, memo, created_by: currentUser?.id });
    });
    const msg = $('fbNoteMsg');
    if (!rows.length) { msg.className = 'plan-msg err'; msg.textContent = '태그를 선택한 행이 없습니다.'; return; }
    const { error } = await sb.from('ot_day_notes').insert(rows);
    if (error) { msg.className = 'plan-msg err'; msg.textContent = '저장 실패: ' + error.message; }
    else { msg.className = 'plan-msg ok'; msg.textContent = `${rows.length}건 저장됨`; loadFeedback(); }
  };
}

// ---------- 주차 체계 (원가 app.js computeWeekOptionsForMonth와 동일 규칙 — 변경 시 반드시 함께 수정) ----------
// 실사일 = 매주 월요일 + 매달 말일. 한 주의 기간은 (직전 실사일+1일) ~ 이번 실사일 = 화~월, 월 경계를 넘지 않음.
// 주차 귀속은 실사일(period_end)이 속한 달 기준 — 자재사용량과 같은 날짜에 같은 주차로 등록한다.
function weekOptionsForMonth(year, month) {
  const fmt = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const isCutoffDay = d => d.getDay() === 1 || d.getDate() === new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  const scanStart = new Date(year, month - 2, 1);
  const scanEnd = new Date(year, month - 1, new Date(year, month, 0).getDate());
  const cutoffs = [];
  for (let d = new Date(scanStart); d <= scanEnd; d.setDate(d.getDate() + 1)) if (isCutoffDay(d)) cutoffs.push(new Date(d));
  const weeks = [];
  for (let i = 1; i < cutoffs.length; i++) {
    const end = cutoffs[i];
    if (end.getFullYear() !== year || end.getMonth() + 1 !== month) continue;
    const start = new Date(cutoffs[i - 1]);
    start.setDate(start.getDate() + 1);
    weeks.push({ periodStart: fmt(start), periodEnd: fmt(end) });
  }
  weeks.forEach((w, i) => { w.label = `${i + 1}주차 (${w.periodStart.slice(5)} ~ ${w.periodEnd.slice(5)})`; });
  return weeks;
}

// ---------- S4 실적 입력 (엑셀 업로드) ----------
function buildAcControls() {
  const mo = $('acYm');
  if (!mo || mo.options.length) return;
  for (let y = 2026, m = 8;;) {
    const v = `${y}-${String(m).padStart(2, '0')}`;
    const o = document.createElement('option'); o.value = v; o.textContent = `${y}년 ${m}월`; mo.appendChild(o);
    m++; if (m > 12) { m = 1; y++; } if (y === 2028) break;
  }
  const now = new Date();
  const cur = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  mo.value = [...mo.options].some(o => o.value === cur) ? cur : '2026-08';
  mo.onchange = buildPayWeekOptions;
  buildPayWeekOptions();
}
// 급여 주차 드롭다운 — 기본값은 오늘 기준 마지막으로 끝난(완결) 주차
function buildPayWeekOptions() {
  const wk = $('acPayWeek');
  if (!wk) return;
  const [y, m] = $('acYm').value.split('-').map(Number);
  const weeks = weekOptionsForMonth(y, m);
  wk.innerHTML = weeks.map(w => `<option value="${w.periodStart}|${w.periodEnd}">${w.label}</option>`).join('');
  const today = new Date(), tstr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  const done = weeks.filter(w => w.periodEnd < tstr);
  // 완결 주차가 있으면 마지막 완결 주차, 없으면(월초) 1주차
  const pick = done.length ? done[done.length - 1] : weeks[0];
  if (pick) wk.value = `${pick.periodStart}|${pick.periodEnd}`;
}
function sheetRows(file) {
  return new Promise((res, rej) => {
    const rd = new FileReader();
    rd.onload = e => {
      try {
        const wb = XLSX.read(e.target.result, { type: 'array' });
        res(XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: false, defval: '' }));
      } catch (err) { rej(err); }
    };
    rd.onerror = rej;
    rd.readAsArrayBuffer(file);
  });
}
const isCode = v => /^RU\d{3}$/.test(String(v).trim());
function normDate(v) { // '2026-08-01' / '2026.8.1' / 엑셀 시리얼 문자열
  const s = String(v).trim().replace(/\./g, '-').replace(/\s.*$/, '');
  const m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  return m ? `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}` : null;
}
const num = v => { const n = Number(String(v).replace(/,/g, '')); return isFinite(n) ? n : 0; };
function report(id, cls, txt) { const el = $(id); el.className = 'plan-msg ' + cls; el.innerHTML = txt; }
async function upsertChunks(table, rows, conflict) {
  for (let i = 0; i < rows.length; i += 200) {
    const { error } = await sb.from(table).upsert(rows.slice(i, i + 200), { onConflict: conflict });
    if (error) throw error;
  }
}

// 파일이 커버하는 날짜 범위 안에서는 파일이 진실 — 범위 내 기존 행 중 파일에 없는 날짜는 삭제.
// 누적 파일을 다시 올려도 중복 없이 최신본만 남고, 이후 휴점(0원)으로 정정된 날도 함께 정리된다.
async function cleanupStaleSales(out) {
  const byStore = {};
  out.forEach(r => { (byStore[r.store_code] = byStore[r.store_code] || new Set()).add(r.sales_date); });
  let removed = 0;
  for (const [code, dates] of Object.entries(byStore)) {
    const arr = [...dates].sort();
    const { data, error } = await sb.from('ot_sales_daily').delete()
      .eq('store_code', code).gte('sales_date', arr[0]).lte('sales_date', arr[arr.length - 1])
      .not('sales_date', 'in', `(${arr.join(',')})`)
      .select('sales_date');
    if (error) throw error;
    removed += (data || []).length;
  }
  return removed;
}

// ① 일별매출 — 두 포맷 지원:
//   (a) EATS 세로 포맷: 행 = 매장×일 (매장코드/날짜/런치/디너/합계/객수)
//   (b) 월별 와이드 포맷: 행 = 매장, 열 = 1~31일 합계 ('영업일수' 헤더, 파일명 YYMM.xlsx로 월 판별)
async function uploadSales(file) {
  report('acSalesMsg', '', '읽는 중…');
  try {
    const all = await sheetRows(file);
    if (all.some(r => r && r.some(c => String(c).includes('영업일수')))) return uploadSalesWide(file, all);
    const rows = all.filter(r => isCode(r[0]) && normDate(r[2]));
    if (!rows.length) throw new Error('매장코드(RUxxx)+날짜 형식의 행을 찾지 못했습니다 — EATS 일자별 매출 원본인지 확인해주세요.');
    const out = [], perStore = {}, badCodes = new Set();
    rows.forEach(r => {
      const code = String(r[0]).trim();
      if (!OT_DATA[code]) { badCodes.add(code); return; }
      const d = normDate(r[2]);
      out.push({ store_code: code, sales_date: d, lunch: num(r[5]), dinner: num(r[6]), total: num(r[7]), guests: num(r[10]) || null });
      perStore[code] = (perStore[code] || 0) + 1;
    });
    const tot = out.reduce((t, r) => t + r.total, 0);
    const removed = await cleanupStaleSales(out);
    await upsertChunks('ot_sales_daily', out, 'store_code,sales_date');
    report('acSalesMsg', 'ok', `저장됨: ${out.length}행 · ${Object.keys(perStore).length}개 매장 · 합계 ${(tot/1e8).toFixed(2)}억` +
      (removed ? ` · 구버전 ${removed}행 정리` : '') +
      (badCodes.size ? ` <span style="color:var(--warn)">(미등록 코드 제외: ${[...badCodes].join(',')})</span>` : ''));
  } catch (e) { report('acSalesMsg', 'err', '실패: ' + e.message); }
}

// ①-b 월별 와이드 포맷 파서 — total만 upsert(런치/디너/객수 키를 아예 보내지 않아
// 이미 상세가 들어있는 달을 덮어써도 그 컬럼들은 보존됨). 0원 일자 = 휴점으로 간주, 행 미생성.
async function uploadSalesWide(file, all) {
  const m = String(file.name || '').match(/(\d{2})(\d{2})/);
  if (!m || +m[2] < 1 || +m[2] > 12) throw new Error('와이드 포맷은 파일명이 YYMM.xlsx(예: 2401.xlsx)여야 대상 월을 알 수 있습니다.');
  const ym = `20${m[1]}-${m[2]}`;
  const daysInMonth = new Date(+('20' + m[1]), +m[2], 0).getDate();
  const out = [], badCodes = new Set(), warns = [];
  let nStores = 0;
  all.forEach(r => {
    const code = String(r[1] || '').trim();
    if (!/^RU\d{3}$/.test(code)) return;
    if (!OT_DATA[code]) { badCodes.add(code); return; }
    nStores++;
    let sum = 0;
    for (let d = 1; d <= daysInMonth; d++) {
      const v = num(r[4 + d]);
      if (v > 0) { out.push({ store_code: code, sales_date: `${ym}-${String(d).padStart(2, '0')}`, total: v }); sum += v; }
    }
    const declared = num(r[3]);
    if (declared && Math.abs(sum - declared) > 1) warns.push(`${code} 합계 불일치(${won(sum)}≠${won(declared)})`);
  });
  if (!out.length) throw new Error(`${ym}: 적재할 행이 없습니다.`);
  const removed = await cleanupStaleSales(out);
  await upsertChunks('ot_sales_daily', out, 'store_code,sales_date');
  const tot = out.reduce((t, r) => t + r.total, 0);
  report('acSalesMsg', warns.length ? 'err' : 'ok',
    `저장됨(${ym}): ${nStores}개 매장 · ${out.length}일행 · 합계 ${(tot/1e8).toFixed(2)}억` +
    (removed ? ` · 구버전 ${removed}행 정리` : '') +
    (badCodes.size ? ` · 미등록 코드 제외: ${[...badCodes].join(',')}` : '') +
    (warns.length ? ` · <b>검증 경고: ${warns.join(' / ')}</b>` : ''));
}

// ② 메이트 급여대장 (시간 단위 '분', 야간·추가는 ×0.5 가산이라 MH 제외, 휴일근무는 배수 ≥1.0인 행만 가산)
// 주차 단위 저장(ot_labor_periods) — 파일에 기간 정보가 없으므로 화면에서 고른 주차가 기간의 진실.
// 개인정보 비저장: 성명 등 텍스트 신원 컬럼은 아예 읽지 않고, 행 단위 값은 매장 합계로 접은 뒤 즉시 버린다.
async function uploadPayroll(file) {
  report('acPayMsg', '', '읽는 중…');
  try {
    const wkVal = $('acPayWeek') && $('acPayWeek').value;
    if (!wkVal) throw new Error('주차를 먼저 선택해주세요.');
    const [pStart, pEnd] = wkVal.split('|');
    const allPay = await sheetRows(file);
    const rows = allPay.filter(r => isCode(r[0]));
    if (!rows.length) throw new Error('매장코드(RUxxx) 행을 찾지 못했습니다 — 메이트 급여대장 원본인지 확인해주세요.');
    // 사번 → 직무(홀/주방) 대응: 머리글에서 '직무'·사번 열을 찾아 사번과 홀/주방만 저장한다 (성명 등은 읽지 않음)
    const pHdr = allPay.find(r => r.some(c => /직무/.test(String(c))));
    const pDuty = pHdr ? pHdr.findIndex(c => /직무/.test(String(c))) : -1;
    const pId = pHdr ? pHdr.findIndex(c => /사번|사용자\s*ID|직원\s*번호|인원\s*번호|^\s*ID\s*$/i.test(String(c))) : -1;
    const agg = {};
    rows.forEach(r => {
      const code = String(r[0]).trim();
      if (!OT_DATA[code]) return;
      const wage = num(r[10]);
      const nm = num(r[11]), npay = num(r[12]), hm = num(r[15]), hp = num(r[16]), total = num(r[24]);
      const w = wage || (nm > 0 ? npay / (nm / 60) : 0);
      const holH = (hm > 0 && w && (hp / (hm / 60)) / w >= 1.0) ? hm / 60 : 0;
      const a = (agg[code] = agg[code] || { pay: 0, mh: 0, n: 0 });
      a.pay += total; a.mh += nm / 60 + holH; a.n++;
    });
    let partMsg = '';
    if (pDuty >= 0 && pId >= 0) {
      const pm = new Map();
      rows.forEach(r => {
        const id = String(r[pId]).trim(), duty = String(r[pDuty]).trim();
        if (!/^\d{5,}$/.test(id) || !OT_DATA[String(r[0]).trim()]) return;
        const part = duty.includes('주방') && duty.includes('홀') ? null : duty.includes('주방') ? 'boh' : duty.includes('홀') ? 'foh' : null;   // '홀/주방' 겸직·'관리'는 구분하지 않는다
        if (part) pm.set(id, { emp_id: id, part, kind: 'mate', store_code: String(r[0]).trim(), updated_at: new Date().toISOString() });
      });
      if (pm.size) await upsertChunks('ot_person_part', [...pm.values()], 'emp_id');
      const nh = [...pm.values()].filter(x => x.part === 'foh').length;
      partMsg = ` · 홀/주방 대응표 갱신 ${pm.size}명 (홀 ${nh} · 주방 ${pm.size - nh}, 사번과 홀/주방만 저장)`;
    } else partMsg = ` · <span style="color:var(--warn)">머리글에서 ${pDuty < 0 ? '직무' : ''}${pDuty < 0 && pId < 0 ? '·' : ''}${pId < 0 ? '사번' : ''} 열을 찾지 못해 홀/주방 대응표는 갱신하지 않았습니다</span>`;
    const out = Object.entries(agg).map(([code, a]) => ({
      store_code: code, period_start: pStart, period_end: pEnd,
      mate_pay: Math.round(a.pay), mate_mh: +a.mh.toFixed(1), headcount: a.n,
      source: `업로드 ${new Date().toISOString().slice(0, 10)}` }));
    if (!out.length) throw new Error('등록된 매장의 행이 없습니다.');
    // 같은 주차 재업로드 = 교체 (주차가 고정 슬롯이라 기간이 어긋날 일이 없음)
    const { data: prev } = await sb.from('ot_labor_periods').select('store_code')
      .eq('period_start', pStart).eq('period_end', pEnd);
    await upsertChunks('ot_labor_periods', out, 'store_code,period_start,period_end');
    const totPay = out.reduce((t, r) => t + r.mate_pay, 0);
    const wkLabel = $('acPayWeek').selectedOptions[0].textContent;
    report('acPayMsg', 'ok', `저장됨 <b>${$('acYm').value} ${wkLabel}</b>: ${out.length}개 매장 · 인원 ${Object.values(agg).reduce((t,a)=>t+a.n,0)}명 · 급여 합계 ${(totPay/1e8).toFixed(2)}억` +
      (prev && prev.length ? ` · 기존 ${prev.length}개 매장 값 교체` : '') + ' · 성명 등 개인정보는 저장되지 않았습니다' + partMsg);
  } catch (e) { report('acPayMsg', 'err', '실패: ' + e.message); }
}

// ③ 출퇴근 기록부 → 일별·시간대별 투입 MH
async function uploadAtt(file) {
  report('acAttMsg', '', '읽는 중… (행이 많으면 수십 초 걸립니다)');
  try {
    const allRows = await sheetRows(file);
    const rows = allRows.filter(r => /^\d{5,}$/.test(String(r[0]).trim()) && normDate(r[4]));
    if (!rows.length) throw new Error('사용자ID+근무일 형식의 행을 찾지 못했습니다 — 출퇴근 기록부 원본인지 확인해주세요.');
    // 추가근무(OT, over time) 열 = 근무시간 외 추가로 일한 시간. 머리글에서 찾고, 머리글이 없으면 실근무(11번째 열) 바로 다음 열(12번째)을 쓴다
    const hdr = allRows.find(r => r.some(c => /근무일/.test(String(c))));
    let otIdx = hdr ? hdr.findIndex(c => /추가\s*근무|추가\s*시간|연장/.test(String(c))) : -1;
    const otFrom = otIdx >= 0 ? `머리글 "${String(hdr[otIdx]).trim()}"` : '12번째 열(머리글에서 못 찾아 기본 위치)';
    if (otIdx < 0) otIdx = 11;
    const toCode = name => { for (const [k, c] of STORE_NAME_MAP) if (String(name).includes(k)) return c; return null; };
    // ---- 홀/주방 구분: 사번 → 홀(foh)/주방(boh) 대응표. 메이트는 급여대장 업로드 때, 정직원은 아래 맨파워 현황 연결 때 쌓인다. 이름·연락처는 저장하지 않는다 ----
    const nameIdx = (() => { const i = hdr ? hdr.findIndex(c => /성명|이름/.test(String(c))) : -1; return i >= 0 ? i : 1; })();
    const partOf = new Map();
    for (let i = 0; ; i++) {
      const { data, error } = await sb.from('ot_person_part').select('emp_id,part').order('emp_id').range(i * 1000, i * 1000 + 999);
      if (error) throw error;
      (data || []).forEach(x => partOf.set(x.emp_id, x.part));
      if (!data || data.length < 1000) break;
    }
    // 정직원은 급여대장에 없어서, (선택) 맨파워 현황에서 매장+이름 → FOH/BOH를 읽어 이 파일의 사번과 이어 준다 (이름은 메모리에서만 쓰고 버린다)
    let rosterNote = '';
    const rf = $('acAttRoster') && $('acAttRoster').files && $('acAttRoster').files[0];
    if (rf) {
      const rr = parseRoster(await sheetRows(rf), new Set(Object.keys(OT_DATA)), { keepNames: true });
      if (rr.errors.length) rosterNote = ` · <span style="color:var(--warn)">맨파워 현황을 읽지 못해 정직원 연결은 건너뜀: ${rr.errors[0]}</span>`;
      else {
        const side = new Map(), ftNew = new Map();
        rr.stores.forEach(s => (s.people || []).forEach(p => side.set(s.code + '|' + p.name, p.side)));
        rows.forEach(r => {
          if (!FT_ROLE_SET.has(String(r[3]).trim())) return;
          const code = toCode(r[2]), sd = code ? side.get(code + '|' + String(r[nameIdx]).trim()) : null, id = String(r[0]).trim();
          if (sd && !ftNew.has(id)) ftNew.set(id, { emp_id: id, part: sd, kind: 'ft', store_code: code, updated_at: new Date().toISOString() });
        });
        if (ftNew.size) { await upsertChunks('ot_person_part', [...ftNew.values()], 'emp_id'); ftNew.forEach((v, id) => partOf.set(id, v.part)); }
        rosterNote = ` · 정직원 ${ftNew.size}명을 맨파워 현황의 홀/주방에 연결 (사번과 홀/주방만 저장)`;
      }
    }
    const knownIds = new Set(), unknownIds = new Set();
    const tmin = v => {
      const m = String(v).match(/(\d{1,2}):(\d{2})(?::\d{2})?$/);
      return m ? (+m[1]) * 60 + (+m[2]) : null;
    };
    const day = {};
    let skipped = 0;
    const badNames = {}; // 매핑 실패한 매장명 → 행수 (원인 확인용 — 매장명은 개인정보 아님)
    rows.forEach(r => {
      const code = toCode(r[2]);
      if (!code) { skipped++; const nm2 = String(r[2]).trim() || '(빈값)'; badNames[nm2] = (badNames[nm2] || 0) + 1; return; }
      const th = num(r[10]);
      if (th <= 0) return;
      const d = normDate(r[4]);
      const key = code + '|' + d;
      const o = (day[key] = day[key] || { code, d, mate: 0, ft: 0, mateOt: 0, ftOt: 0, hours: Array(16).fill(0), foh: Array(16).fill(0), boh: Array(16).fill(0) }); // 8~23시 (예전엔 9~21시 13칸이라 9시 이전·21시 이후 근무가 빠졌음)
      const bucket = FT_ROLE_SET.has(String(r[3]).trim()) ? 'ft' : 'mate';
      o[bucket] += th;
      const ot = Math.max(0, num(r[otIdx]));   // 추가근무(OT) — 정직원(관리자)·메이트로 나눠 합산
      if (ot > 0) o[bucket === 'ft' ? 'ftOt' : 'mateOt'] += ot;
      const empId = String(r[0]).trim(), part = partOf.get(empId), pa = part === 'foh' ? o.foh : part === 'boh' ? o.boh : null;
      (part ? knownIds : unknownIds).add(empId);
      const ai = tmin(r[6]), ao = tmin(r[8]);
      if (ai != null && ao != null && ao > ai) {
        const brk = num(r[13]);
        const span = (ao - ai) / 60;
        const f = span > 0 ? Math.max(0, (span - brk / 60) / span) : 0;
        for (let slot = 0; slot < 16; slot++) {
          const s0 = (8 + slot) * 60, s1 = (9 + slot) * 60;
          const v = Math.max(0, Math.min(ao, s1) - Math.max(ai, s0)) / 60 * f;
          o.hours[slot] += v;
          if (pa) pa[slot] += v;
        }
      }
    });
    const out = Object.values(day).map(o => ({
      store_code: o.code, work_date: o.d, mate_mh: +o.mate.toFixed(2), ft_mh: +o.ft.toFixed(2),
      mate_ot: +o.mateOt.toFixed(2), ft_ot: +o.ftOt.toFixed(2),
      by_hour: o.hours.map(x => +x.toFixed(2)),
      by_hour_foh: partOf.size ? o.foh.map(x => +x.toFixed(2)) : null, by_hour_boh: partOf.size ? o.boh.map(x => +x.toFixed(2)) : null }));
    await upsertChunks('ot_labor_daily', out, 'store_code,work_date');
    const sumOt = k => out.reduce((t, r) => t + r[k], 0);
    report('acAttMsg', 'ok', `저장됨: ${out.length}일분(매장×일) · 원본 ${rows.length}행 · 추가근무(OT, ${otFrom}) 정직원 ${Math.round(sumOt('ft_ot')).toLocaleString('ko-KR')}h · 메이트 ${Math.round(sumOt('mate_ot')).toLocaleString('ko-KR')}h` +
      (partOf.size ? ` · 홀/주방 구분 ${knownIds.size}/${knownIds.size + unknownIds.size}명${unknownIds.size ? ` (구분 못 한 ${unknownIds.size}명은 합계에만 포함 — 급여대장·맨파워 현황으로 연결하면 채워짐)` : ''}` : ' · <span style="color:var(--warn)">홀/주방 대응표가 비어 있어 홀/주방은 저장하지 않았습니다 (급여대장을 올리면 메이트가 채워짐)</span>') + rosterNote +
      (skipped ? ` · <span style="color:var(--warn)">매핑 실패 ${skipped}행 제외 — ${Object.entries(badNames).map(([n, c]) => `${n}(${c}행)`).join(', ')}</span>` : ''));
  } catch (e) { report('acAttMsg', 'err', '실패: ' + e.message); }
}

// ④ 정직원 맨파워 (월 1회) — "맨파워 현황" 엑셀을 직급별 인원수로만 접어 저장 (ot_staff_roster).
// 개인정보 비저장: 이름·전화번호는 파서 안에서 인원수를 세는 데만 쓰고 결과·DB에 남기지 않는다(ot-roster.js).
let rosterDraft = null;
function buildRosterYm() {
  const mo = $('acRosterYm');
  if (!mo || mo.options.length) return;
  for (let y = 2026, m = 8;;) {
    const v = `${y}-${String(m).padStart(2, '0')}`;
    const o = document.createElement('option'); o.value = v; o.textContent = `${y}년 ${m}월`; mo.appendChild(o);
    m++; if (m > 12) { m = 1; y++; } if (y === 2028) break;
  }
  const now = new Date();
  const cur = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  mo.value = [...mo.options].some(o => o.value === cur) ? cur : '2026-10';
  mo.onchange = () => { if (rosterDraft) renderRosterPreview(rosterDraft); };
}
async function readRosterFile(file) {
  report('acRosterMsg', '', '읽는 중…');
  $('acRosterSave').hidden = true;
  try {
    const rows = await sheetRows(file);
    const res = parseRoster(rows, new Set(Object.keys(OT_DATA)));
    if (res.errors.length) throw new Error(res.errors.join(' '));
    rosterDraft = res;
    renderRosterPreview(res);
    report('acRosterMsg', 'ok', `${res.stores.length}개 매장을 읽었습니다 — 아래 미리보기를 확인하고 <b>저장</b>을 눌러주세요 (아직 저장 전)`);
    $('acRosterSave').hidden = false;
  } catch (e) {
    rosterDraft = null; $('acRosterPreview').innerHTML = '';
    report('acRosterMsg', 'err', '실패: ' + e.message);
  }
}
function renderRosterPreview(res) {
  const ym = $('acRosterYm').value;
  const cols = ROSTER_GRADES.filter(g => res.stores.some(s => s.counts[g]));
  let h = '<div class="tblwrap"><table><thead><tr><th>매장</th>' + cols.map(g => `<th>${g}</th>`).join('') +
    `<th>합계</th><th>기존</th>${gradeCost ? '<th>월 급여 변화</th>' : ''}<th style="text-align:left">확인 사항</th></tr></thead><tbody>`;
  let dPay = 0;
  for (const s of res.stores) {
    const old = staffFor(s.code, ym);
    const cur = calcStaffPay(s.code, s.counts);
    const d = cur.fullpay - old.fullpay; dPay += d;
    h += `<tr><td>${OT_DATA[s.code].name}</td>` + cols.map(g => `<td>${s.counts[g] || ''}</td>`).join('') +
      `<td><b>${s.total}</b></td><td>${old.nfull}${old.srcYm ? '' : '*'}</td>` +
      (gradeCost ? `<td style="color:${d > 0 ? 'var(--crit)' : d < 0 ? 'var(--good)' : 'inherit'}">${d > 0 ? '+' : ''}${won(d / 10000)}만</td>` : '') +
      `<td style="text-align:left;white-space:normal;font-size:11px;color:var(--warn)">${s.warnings.join('<br>')}</td></tr>`;
  }
  // 이번 파일에 없는 영업 매장(예: 오픈 전 신규점)도 행으로 보여 어떤 인원으로 계산되는지 알 수 있게 한다
  const inFile = new Set(res.stores.map(s => s.code)), nCols = cols.length + 3 + (gradeCost ? 1 : 0);
  for (const code of Object.keys(OT_DATA)) {
    if (inFile.has(code) || otCloseFrac(code, ym) === 0) continue;
    const old = staffFor(code, ym);
    h += `<tr><td>${OT_DATA[code].name}</td><td colspan="${nCols}" style="text-align:left;white-space:normal;font-size:11px;color:var(--warn)">` +
      `이번 파일에 없음 — 저장하면 ${ym.replace('-', '년 ')}월부터 정직원 없음(0명)으로 계산됩니다 (현재: ${old.srcYm ? (old.nfull ? `${old.srcYm.replace('-', '년 ')}월 맨파워 ${old.nfull}명` : `${old.srcYm.replace('-', '년 ')}월 맨파워에 없음`) : `기본 구성 ${old.nfull}명(8월 실측)`}). 인원이 정해지면 파일에 이 매장 행을 넣어 다시 올려주세요.</td></tr>`;
  }
  h += '</tbody></table></div>';
  h += `<p class="dnote">* 기존 = 8월 근태 실측 기본 구성. ${gradeCost ? `전사 정직원 월 급여 합계 변화 <b>${dPay > 0 ? '+' : ''}${won(dPay / 10000)}만원</b> (직급 표준 인건비+직책수당 기준). ` : ''}` +
    `선택한 <b>${ym.replace('-', '년 ')}월</b>부터 다음 업로드 전까지 이어서 적용됩니다.</p>`;
  if (res.notes.length) h += `<p class="dnote" style="color:var(--warn)">${res.notes.join('<br>')}</p>`;
  $('acRosterPreview').innerHTML = h;
}
async function saveRoster() {
  if (!rosterDraft) return;
  const btn = $('acRosterSave'); btn.disabled = true;
  report('acRosterMsg', '', '저장 중…');
  try {
    const ym = $('acRosterYm').value;
    const rows = rosterToDbRows(ym, rosterDraft.stores);
    if (!rows.length) throw new Error('저장할 인원이 없습니다.');
    try { const { data: u } = await sb.auth.getUser(); const uid = u?.user?.id; if (uid) rows.forEach(r => { r.updated_by = uid; }); } catch (e) { /* 선택 정보 */ }
    await upsertChunks('ot_staff_roster', rows, 'ym,store_code,grade');
    // 홀 관리자(FOH)·주방 관리자(BOH) 인원 — 표준표 상세 화면의 관리자 홀/주방 구분용 (인원수만, 이름 없음)
    const sideRows = rosterToSideRows(ym, rosterDraft.stores);
    if (sideRows.length) {
      try { const { data: u } = await sb.auth.getUser(); const uid = u?.user?.id; if (uid) sideRows.forEach(r => { r.updated_by = uid; }); } catch (e) { /* 선택 정보 */ }
      await upsertChunks('ot_staff_roster_side', sideRows, 'ym,store_code');
    }
    // 같은 달·같은 매장에 예전에 올린 직급 중 이번 파일에 없는 직급(인원 0이 된 직급)은 정리
    const codes = rosterDraft.stores.map(s => s.code);
    const { data: prev } = await sb.from('ot_staff_roster').select('store_code,grade').eq('ym', ym).in('store_code', codes);
    const keep = new Set(rows.map(r => r.store_code + '|' + r.grade));
    for (const p of prev || []) if (!keep.has(p.store_code + '|' + p.grade))
      await sb.from('ot_staff_roster').delete().eq('ym', ym).eq('store_code', p.store_code).eq('grade', p.grade);
    // 점장 이름·셀 (전사 대시보드 표시용) — 다른 직원 이름은 저장하지 않는다
    const leads = rosterDraft.stores.filter(s => s.lead || s.cell).map(s => ({ ym, store_code: s.code, lead_name: s.lead, cell: s.cell }));
    let leadWarn = '';
    if (leads.length) { try { await upsertChunks('ot_store_lead', leads, 'ym,store_code'); } catch (e) { leadWarn = ' · <b>점장·셀 저장 실패</b>: ' + e.message; } }
    await loadRoster();
    const n = rosterDraft.stores.length;
    rosterDraft = null; $('acRosterPreview').innerHTML = ''; btn.hidden = true;
    report('acRosterMsg', 'ok', `저장됨: <b>${ym.replace('-', '년 ')}월</b>부터 ${n}개 매장 직급별 인원 — 계획 시뮬레이션·전사 대시보드에 반영됩니다 · 성명·전화번호는 저장되지 않았습니다${leadWarn}`);
    if (planBuilt) { loadStaff(sel.value); render(); }
    renderDash();
  } catch (e) { report('acRosterMsg', 'err', '실패: ' + e.message); }
  btn.disabled = false;
}

// ---------- 초기화 (ot.js showView에서 진입 시 호출) ----------
function initActualViews() {
  buildFbControls();
  buildAcControls();
  buildRosterYm();
  const rsave = $('acRosterSave');
  if (rsave && !rsave.dataset.bound) { rsave.dataset.bound = '1'; rsave.onclick = saveRoster; }
  const bind = (id, fn) => { const el = $(id); if (el && !el.dataset.bound) { el.dataset.bound = '1'; el.addEventListener('change', e => { if (e.target.files[0]) fn(e.target.files[0]); e.target.value = ''; }); } };
  bind('acSalesFile', uploadSales);
  bind('acPayFile', uploadPayroll);
  bind('acAttFile', uploadAtt);
  bind('acRosterFile', readRosterFile);
}

// ---- 탭 단위 엑셀 다운로드 — export-tables.js의 downloadTablesAsExcel 공용 헬퍼 사용 ----
// 계획 시뮬레이션은 하위탭(개괄/상세/시프트판) 중 "시프트판"(gantt)은 표가 아니라 커스텀 div라 못 받고,
// 지금 화면에 보이는 표(개괄 또는 상세)만 내려받는다.
$('dashExportBtn')?.addEventListener('click', () => {
  downloadTablesAsExcel($('view-dash'), `생산성대시보드_${$('dashMonth')?.value || ''}`);
});
$('planExportBtn')?.addEventListener('click', () => {
  downloadTablesAsExcel($('view-plan'), `계획시뮬레이션_${$('store')?.value || ''}_${$('month')?.value || ''}`);
});
$('fbExportBtn')?.addEventListener('click', () => {
  downloadTablesAsExcel($('view-feedback'), `매장피드백_${$('fbStore')?.value || ''}_${$('fbMonth')?.value || ''}`);
});
$('refExportBtn')?.addEventListener('click', () => {
  downloadTablesAsExcel($('view-ref'), '기준정보');
});
