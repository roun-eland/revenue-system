// 로운 매출 — 추가판매(반반냄비·코스업). 주차별 업로드(발행 관리) → 월 표. sales.js 다음에 불러온다(sb·$·OT_DATA·salesHidden·ymLabel 사용).
// 주차 규칙은 원가·생산성과 동일(실사일 = 매주 월요일 + 월말, 화~월) — ot-actuals.js weekOptionsForMonth와 함께 고칠 것.

const AD_COURSE = /^RU06011[678]$|^RU25000[123]$/; // 와규&부채 코스, 양고기훠궈 코스
const AD_CHANGE = 'RU060025';                      // *냄비 변경
const AD_BANBAN_DIFF = 1000;                       // 육수 2가지 - 1가지 가격 차

// 추가판매에서만 쓰는 예외: 여기 적은 컷은 건너뛰어 다음 주차와 합친다 (2026-12-23 사용자: 11월 1주차 = 11/1~11/9)
const AD_SKIP_CUTS = ['2026-11-02'];

// 누적 선택율 신호등 (2026-12-28 사용자): low 미만 빨강 / high 이상 초록, 사이는 표시 없음
const AD_LAMP = { banban: { low: 45, high: 55 }, course: { low: 10, high: 15 } };

let adCache = {};

function adWeeks(ym) {
  const [year, month] = ym.split('-').map(Number);
  const isCut = d => d.getDay() === 1 || d.getDate() === new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  const end = new Date(year, month, 0), cuts = [];
  for (let d = new Date(year, month - 2, 1); d <= end; d.setDate(d.getDate() + 1)) if (isCut(d) && !AD_SKIP_CUTS.includes(dStr(d))) cuts.push(new Date(d));
  const weeks = [];
  for (let i = 1; i < cuts.length; i++) {
    if (cuts[i].getMonth() + 1 !== month || cuts[i].getFullYear() !== year) continue;
    const s = new Date(cuts[i - 1]); s.setDate(s.getDate() + 1);
    weeks.push({ start: dStr(s), end: dStr(cuts[i]) });
  }
  weeks.forEach((w, i) => { w.label = `${i + 1}주차`; w.range = `${w.start.slice(5).replace('-', '/')}~${w.end.slice(5).replace('-', '/')}`; });
  return weeks;
}

async function adLoad(ym, force) {
  if (!force && adCache[ym]) return adCache[ym];
  const weeks = adWeeks(ym);
  const { data, error } = await sb.from('sf_addon_weekly').select('*')
    .gte('period_end', weeks[0].end).lte('period_end', weeks[weeks.length - 1].end).limit(1000);
  if (error) throw error;
  return (adCache[ym] = data);
}

const adName = code => (OT_DATA[code] ? OT_DATA[code].name.replace(/\s*\(.*?\)/g, '').trim().split(' ').pop() + '점' : code);

// 화면과 엑셀이 같은 값을 쓰도록 표를 한 번에 만든다
function adModel(ym, data) {
  const weeks = adWeeks(ym);
  const by = {};
  data.forEach(r => { (by[r.store_code] = by[r.store_code] || {})[r.period_end] = r; });
  const codes = [...new Set([...Object.keys(OT_DATA).filter(c => !salesHidden(c, ym)), ...Object.keys(by)])].sort();
  const add = list => list.reduce((t, r) => {
    if (!r) return t;
    t.n++; t.adult += r.adult_qty; t.bq += r.banban_qty; t.ba += Number(r.banban_amt);
    if (r.course_qty > 0) { t.cAdult += r.adult_qty; t.cq += r.course_qty; t.ca += Number(r.course_amt); }
    return t;
  }, { n: 0, adult: 0, bq: 0, ba: 0, cAdult: 0, cq: 0, ca: 0 });
  // 셀 = [선택율, 금액]. 자료 없음 = null, 코스 미판매 = '-'
  const banban = t => (t.n && t.adult ? [t.bq / t.adult, t.ba] : [null, null]);
  const course = t => (!t.n ? [null, null] : t.cq ? [t.cq / t.cAdult, t.ca] : ['-', '-']);
  const line = lists => {
    const ts = lists.map(add);
    return { banban: ts.map(banban), course: ts.map(course) };
  };
  const rows = codes.map(c => {
    const per = weeks.map(w => [by[c] && by[c][w.end]]);
    return { code: c, name: adName(c), ...line([...per, per.flat()]) };
  });
  const perAll = weeks.map(w => codes.map(c => by[c] && by[c][w.end]));
  const total = { code: '', name: '합계', ...line([...perAll, perAll.flat()]) };
  return { weeks, rows, total };
}

const adRate = v => (v == null ? '' : v === '-' ? '-' : (v * 100).toFixed(1) + '%');
// 화면에 보이는(소수 1자리) 값으로 판정 — 44.96%가 '45.0%'로 보이면 빨강이 아니다
function adLampCell(v, { low, high }) {
  if (typeof v !== 'number') return adRate(v);
  const p = Number((v * 100).toFixed(1)), color = p < low ? 'var(--crit)' : p >= high ? 'var(--good)' : '';
  if (!color) return adRate(v);
  return `<span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${color};vertical-align:middle;margin-right:5px"></span><span style="color:${color}">${adRate(v)}</span>`;
}
const adAmt = v => (v == null ? '' : v === '-' ? '-' : Math.round(v / 10000).toLocaleString('ko-KR') + '만'); // 화면만 만원 단위(열 잘림 방지), 엑셀은 원 단위

async function renderAddon() {
  const ym = $('adMonth').value, box = $('adTable');
  box.innerHTML = '<div class="placeholder-box">불러오는 중…</div>';
  let data;
  try { data = await adLoad(ym, true); } catch (e) { box.innerHTML = `<div class="placeholder-box">불러오기 실패: ${e.message}</div>`; return; }
  if ($('adMonth').value !== ym) return;
  const m = adModel(ym, data);
  const done = m.weeks.filter(w => data.some(r => r.period_end === w.end));
  $('adNote').textContent = done.length
    ? `${ymLabel(ym)} 반영: ${done.map(w => `${w.label}(${w.range})`).join(', ')}`
    : `${ymLabel(ym)}은 아직 올린 주차가 없습니다. 발행 관리에서 업로드하세요.`;
  // 화면은 한눈에 보이도록 올린 주차 + 누적만 (엑셀은 전 주차)
  const show = [...m.weeks.map((w, i) => (done.includes(w) ? i : -1)).filter(i => i >= 0), m.weeks.length];
  const n = show.length;
  const heads = show.map(i => (i < m.weeks.length ? `${m.weeks[i].label} <small>${m.weeks[i].range}</small>` : '누적'));
  const cells = (list, lamp) => show.map((i, k) => {
    const sum = i === m.weeks.length ? ' sum' : '';
    return `<td class="${k ? 'g' : 'b'}${sum}">${sum ? adLampCell(list[i][0], lamp) : adRate(list[i][0])}</td><td class="${sum}">${adAmt(list[i][1])}</td>`;
  }).join('');
  const tr = (r, isTotal) => `<tr${isTotal ? ' class="tot"' : ''}><td class="nm">${r.name}</td>${cells(r.banban, AD_LAMP.banban)}${cells(r.course, AD_LAMP.course)}</tr>`;
  box.innerHTML = `
    <table class="ad">
      <thead>
        <tr><th rowspan="3">매장명</th><th colspan="${n * 2}" class="b">반반냄비</th><th colspan="${n * 2}" class="b">코스업</th></tr>
        <tr>${[...heads, ...heads].map((h, k) => `<th colspan="2" class="${k % n ? 'g' : 'b'}">${h}</th>`).join('')}</tr>
        <tr>${Array.from({ length: n * 2 }, (_, k) => `<th class="${k % n ? 'g' : 'b'}">선택율</th><th>금액</th>`).join('')}</tr>
      </thead>
      <tbody>${m.rows.map(r => tr(r)).join('')}${tr(m.total, true)}</tbody>
    </table>`;
}

async function adExport() {
  const ym = $('adMonth').value;
  const m = adModel(ym, await adLoad(ym)), n = m.weeks.length + 1;
  const heads = [...m.weeks.map(w => `${w.label}(${w.range})`), '누적'];
  const pad = k => Array(k).fill('');
  const aoa = [
    [`${ymLabel(ym)} 추가판매`],
    ['', '', '반반냄비', ...pad(n * 2 - 1), '코스업', ...pad(n * 2 - 1)],
    ['', '', ...[...heads, ...heads].flatMap(h => [h, ''])],
    ['매장코드', '매장명', ...Array.from({ length: n * 2 }, () => ['선택율', '금액']).flat()],
  ];
  for (const r of [...m.rows, m.total]) aoa.push([r.code, r.name, ...[...r.banban, ...r.course].flat().map(v => (v == null ? '' : v))]);
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  const merge = (r1, c1, r2, c2) => ({ s: { r: r1, c: c1 }, e: { r: r2, c: c2 } });
  ws['!merges'] = [merge(1, 2, 1, 1 + n * 2), merge(1, 2 + n * 2, 1, 1 + n * 4)];
  for (let i = 0; i < n * 2; i++) ws['!merges'].push(merge(2, 2 + i * 2, 2, 3 + i * 2));
  ws['!cols'] = [{ wch: 10 }, { wch: 14 }, ...Array.from({ length: n * 2 }, () => [{ wch: 9 }, { wch: 13 }]).flat()];
  for (let r = 4; r < aoa.length; r++) for (let c = 2; c < 2 + n * 4; c++) {
    const cell = ws[XLSX.utils.encode_cell({ r, c })];
    if (cell && cell.t === 'n') cell.z = c % 2 === 0 ? '0.0%' : '#,##0';
  }
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, '추가판매');
  XLSX.writeFile(wb, `추가판매_${ym}.xlsx`);
}

// ---------- 발행 관리: 주차별 업로드 ----------
function adParse(buf) {
  const wb = XLSX.read(buf, { type: 'array' });
  const a = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: '' });
  const hi = a.findIndex(r => r.includes('매장코드') && r.includes('메뉴코드'));
  if (hi < 0) throw new Error('"상세메뉴매출조회(매장별)" 파일이 아닙니다 (매장코드·메뉴코드 열 없음).');
  const col = name => { const i = a[hi].indexOf(name); if (i < 0) throw new Error(`"${name}" 열이 없습니다.`); return i; };
  const iS = col('매장코드'), iC = col('메뉴코드'), iN = col('메뉴명'), iQ = col('수량'), iA = col('매출금액');
  const num = v => Number(String(v).replace(/,/g, '')) || 0;
  const S = {};
  for (const r of a.slice(hi + 1)) {
    const code = String(r[iS]).trim(), menu = String(r[iC]).trim(), name = String(r[iN]);
    if (!/^RU\d+$/.test(code)) continue;
    const s = S[code] = S[code] || { store_code: code, adult_qty: 0, banban_qty: 0, banban_amt: 0, course_qty: 0, course_amt: 0 };
    const q = num(r[iQ]), amt = num(r[iA]);
    if (/육수[12]가지\s*샤브/.test(name) && /^RU2[2-6]/.test(menu)) { // 성인 샤브
      s.adult_qty += q;
      if (/육수2가지/.test(name)) { s.banban_qty += q; s.banban_amt += q * AD_BANBAN_DIFF; }
    } else if (menu === AD_CHANGE) { s.banban_qty += q; s.banban_amt += amt; }
    else if (AD_COURSE.test(menu)) { s.course_qty += q; s.course_amt += amt; }
  }
  const rows = Object.values(S).filter(s => s.adult_qty > 0);
  if (!rows.length) throw new Error('성인 샤브 메뉴를 찾지 못했습니다. 파일을 확인하세요.');
  return rows;
}

const adSum = (rows, k) => rows.reduce((t, r) => t + Number(r[k]), 0);

async function adUpload(file) {
  const msg = $('adUpMsg'), say = (t, cls) => { msg.textContent = t; msg.className = 'plan-msg' + (cls ? ' ' + cls : ''); };
  try {
    const ym = $('adUpMonth').value, week = adWeeks(ym).find(w => w.end === $('adUpWeek').value);
    say('파일 읽는 중…');
    const rows = adParse(await file.arrayBuffer());
    const saved = await adLoad(ym, true);
    const sig = list => ['adult_qty', 'banban_qty', 'course_qty'].map(k => adSum(list, k)).join('/');
    const twin = adWeeks(ym).find(w => w.end !== week.end && sig(saved.filter(r => r.period_end === w.end)) === sig(rows));
    const had = saved.some(r => r.period_end === week.end);
    const ok = confirm(`${ymLabel(ym)} ${week.label} (${week.range})\n\n매장 ${rows.length}곳 · 성인 ${adSum(rows, 'adult_qty').toLocaleString()}명 · 반반 ${adSum(rows, 'banban_qty').toLocaleString()} · 코스업 ${adSum(rows, 'course_qty').toLocaleString()}\n\n`
      + '파일에는 조회 기간이 없습니다. 위 주차 기간으로 조회한 파일이 맞나요?'
      + (twin ? `\n⚠ ${twin.label}에 저장된 수치와 똑같습니다. 같은 파일인지 확인하세요.` : '')
      + (had ? '\n이미 올린 주차입니다 — 교체합니다.' : ''));
    if (!ok) return say('취소했습니다.');
    say('저장 중…');
    const at = new Date().toISOString();
    const up = await sb.from('sf_addon_weekly').upsert(
      rows.map(r => ({ ...r, period_start: week.start, period_end: week.end, uploaded_at: at, uploaded_by: currentUser.id })),
      { onConflict: 'store_code,period_end' });
    if (up.error) throw up.error;
    const del = await sb.from('sf_addon_weekly').delete().eq('period_end', week.end)
      .not('store_code', 'in', `(${rows.map(r => r.store_code).join(',')})`);
    if (del.error) throw del.error;
    say(`저장 완료: ${ymLabel(ym)} ${week.label} · 매장 ${rows.length}곳`, 'ok');
    await adStatus();
    $('adMonth').value = ym;
  } catch (e) { say('실패: ' + e.message, 'err'); }
}

async function adStatus() {
  const ym = $('adUpMonth').value;
  let data;
  try { data = await adLoad(ym, true); } catch (e) { $('adUpStatus').textContent = '현황 불러오기 실패: ' + e.message; return; }
  if ($('adUpMonth').value !== ym) return;
  $('adUpStatus').innerHTML = adWeeks(ym).map(w => {
    const list = data.filter(r => r.period_end === w.end);
    const state = list.length
      ? `✔ 매장 ${list.length}곳 · 성인 ${adSum(list, 'adult_qty').toLocaleString()}명 (${new Date(list[0].uploaded_at).toLocaleDateString('ko-KR')} 업로드)`
      : '미업로드';
    return `${w.label} (${w.range}) — ${state}`;
  }).join('<br>');
}

function adInit() {
  const today = dStr(new Date()), cur = today.slice(0, 7);
  const yms = [];
  for (let ym = cur; ym >= '2026-09'; ym = shiftYm(ym, -1)) yms.push(ym);
  for (const id of ['adMonth', 'adUpMonth']) $(id).innerHTML = yms.map(y => `<option value="${y}">${ymLabel(y)}</option>`).join('');
  const fillWeeks = () => {
    const weeks = adWeeks($('adUpMonth').value);
    $('adUpWeek').innerHTML = weeks.map(w => `<option value="${w.end}">${w.label} (${w.range})</option>`).join('');
    const past = weeks.filter(w => w.end < today); // 기본 = 가장 최근에 끝난 주차
    $('adUpWeek').value = (past[past.length - 1] || weeks[0]).end;
  };
  fillWeeks();
  $('adUpMonth').onchange = () => { fillWeeks(); adStatus(); };
  $('adMonth').onchange = renderAddon;
  $('adExportBtn').onclick = () => adExport().catch(e => alert('다운로드 실패: ' + e.message));
  $('adUpBtn').onclick = () => $('adUpFile').click();
  $('adUpFile').onchange = e => { const f = e.target.files[0]; if (f) adUpload(f); e.target.value = ''; };
  document.querySelector('#sfNav button[data-view="admin"]').addEventListener('click', adStatus);
}
adInit();
