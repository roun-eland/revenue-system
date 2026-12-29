// 예상실적 — 전표(원가요소 단위) 기반 과거 실적 · 전표 업로드 (2026-11-03)
// pnl.js 보다 먼저 불러온다(최상위에서는 pnl.js 의 값을 쓰지 않고, 함수 안에서만 쓴다).
//  · 실적 추이 탭: 보기 대상(브랜드 실적표 / 브랜드·매장합계·법인안분·브랜드안분·매장별 전표 합계) + 계정 칸을 누르면 전표 내역
//  · 전표 업로드 탭: 엑셀 파일 또는 엑셀에서 복사해 붙여넣은 표(G/L 형식·원가요소 형식 모두) → gl_voucher (파일의 달만 교체, 딸려 온 전월 말일 줄은 파일의 달에 넣음 — gl_voucher.src_ym)
//  · 분류 규칙: 코스트센터가 store_info.cost_center 와 일치(끝 S 는 판관용 코스트센터) → 매장 / 그 밖의 비매장 중 텍스트에 EP → 법인 안분 / 나머지 → 브랜드 안분
//  · 인건비 계열(급여·퇴직급여·상여, gl_acct_map.hide_detail)은 업로드 때 전표번호·텍스트를 비우고 금액만 저장, 화면에서도 내역을 보여주지 않는다
//  · 식재료원가(전표 기준): 새 G/L 형식 달은 식재료 계정 합계(glFood), 예전 달은 식품매출원가(42010301) − 제조 비용 합의 파생 근사치 — 브랜드 실적표보다 월 25~340백만원 낮게 나온다

const GL_MFG = ['cogs.4.1', 'cogs.4.2', 'cogs.4.3.1', 'cogs.4.3.2', 'cogs.4.4.1', 'cogs.4.4.2', 'cogs.4.5', 'cogs.4.6', 'cogs.4.7.1', 'cogs.4.7.2', 'cogs.4.7.3', 'cogs.4.8', 'cogs.4.9', 'cogs.4.10', 'pay_ft', 'pay_pt', 'retire', 'cogs.3.3', 'cogs.5', 'cogs.7'];
const GL_NO_BELOW_OP = ['other', 'fin', 'pretax', 'tax_val', 'tax', 'net', 'true_net', 'true_ded'];   // 매장 단위에는 영업외·세금 이하를 보여주지 않는다
const GL_NO_TAX = ['tax_val', 'tax', 'net', 'true_net', 'true_ded'];                                      // 법인세는 추정식이라 전표 기준 표에는 넣지 않는다
const GL_PART_LABEL = { store: '매장', corp: '법인 안분', brand: '브랜드 안분' };

// 식재료원가(직영점원가) — 새 G/L 형식(2026-10~)에는 식재료원가 계정이 직접 들어온다:
//   leaf 'food'   = 원재료비_기타_FI · 반제품비_기타_FI (42910119·42910123 — 매장별로 EATS 사용금액과 ±0.5백만원 안에서 일치)
//   leaf 'food72' = 식자재원가_CK사내거래 · 당월제품제조원가 (72110436·72110397 — 금액이 거의 0)
// 그 계정이 있는 달은 합계가 곧 식재료원가다. 없는 달(예전 원가요소 추출)은 파생식 = 식품매출원가 − 제조 계정 − 72
// (식품매출원가가 제조비를 전부 품는다고 가정한 근사치라 EATS·실적표보다 매월 25~340백만원 낮게 나온다 — 그 달을 새 G/L 형식으로 다시 올리면 정확해진다)
function glFood(L, withMfg) {
  const direct = L.food || 0;
  if (direct) return direct + (L.food72 || 0);
  if (!withMfg) return L.food_gross || 0;
  return (L.food_gross || 0) - GL_MFG.reduce((t, c) => t + (L[c] || 0), 0) - (L.skip72 || 0) - (L.food72 || 0);
}

// 조회 API 는 한 번에 1000행까지만 준다 — 그보다 큰 집계(매장×월×계정 등)는 range 로 나눠 끝까지 읽는다 (2026-11-04: 이걸 안 해서 매장별 전표 일부가 빠져 수광비·감가상각이 낮게 나왔다)
// make(from, to) → .range(from, to) 가 붙은 조회. 반환 = 전체 행 배열. 순서가 흔들리지 않게 호출쪽에서 order 를 붙인다.
async function pageAll(make) {
  const out = [];
  for (let from = 0; ; from += 1000) {
    const r = await make(from, from + 999);
    if (r.error) throw r.error;
    const rows = r.data || [];
    for (const x of rows) out.push(x);
    if (rows.length < 1000) break;
  }
  return out;
}

// ---------- 메타(매핑·매장정보) ----------
async function loadGlMeta() {
  const [m, si] = await Promise.all([
    sb.from('gl_acct_map').select('leaf_code,hide_detail').limit(3000),
    sb.from('store_info').select('store_code,store_name,cost_center,extra').order('store_code')
  ]);
  if (m.error) throw m.error;
  if (si.error) throw si.error;
  const all = {}, hid = {};
  for (const r of m.data || []) { all[r.leaf_code] = true; if (!r.hide_detail) hid[r.leaf_code] = false; else if (!(r.leaf_code in hid)) hid[r.leaf_code] = true; }
  S.glLeaves = new Set(Object.keys(all).filter(c => PNL_BY[c]));        // 손익 계정에 걸리는 말단 (food_gross·skip72 등 보조 코드는 제외)
  S.glHidden = new Set(Object.keys(hid).filter(c => hid[c]));
  S.storeInfo = si.data || [];
  S.storeByCc = {};
  for (const r of S.storeInfo) if (r.cost_center) S.storeByCc[r.cost_center] = r.store_code;
  fillAcScope();
}
const glStoreName = r => (OT_DATA && OT_DATA[r.store_code] ? sname(r.store_code) : String(r.store_name || r.store_code).replace(/^로운(샤브 프리미엄)?\s*/, '')) + (r.extra && r.extra['상태'] === '폐점' ? ' (폐점)' : '');
function fillAcScope() {
  const sel = $('acScope'); if (!sel) return;
  const keep = S.acScope;
  sel.innerHTML = `<optgroup label="브랜드"><option value="sheet">브랜드 실적표 (받은 실적)</option><option value="all">브랜드 전체 (전표 합계)</option></optgroup>` +
    `<optgroup label="전표 기준"><option value="stores">매장 합계</option><option value="corp">법인 안분 (EP 배부)</option><option value="brand">브랜드 안분</option></optgroup>` +
    `<optgroup label="매장별 (전표)">${S.storeInfo.map(r => `<option value="${esc(r.store_code)}">${esc(r.store_code)} ${esc(glStoreName(r))}</option>`).join('')}</optgroup>`;
  sel.value = keep || 'sheet';
}
const acKind = () => S.acScope === 'sheet' ? 'sheet' : /^RU\d/.test(S.acScope) ? 'store' : S.acScope;

// ---------- 안분(법인·브랜드) 월 합계 + 전체 매장 월 순매출 — 매장·매장합계 보기의 안분비 줄에 쓴다 ----------
// 안분비 = 그 달 안분 전표 합계(손익 계정만) × (매장 순매출 ÷ 전체 매장 순매출) — 예상(매장 탭)과 같은 매출 비례 방식
async function loadGlAlloc() {
  if (S.glAlloc) return S.glAlloc;
  const [co, br, sl] = await Promise.all([
    pageAll((a, b) => sb.rpc('gl_monthly', { p_scope: 'corp', p_store: null }).order('ym').order('leaf').range(a, b)).then(data => ({ data })),
    pageAll((a, b) => sb.rpc('gl_monthly', { p_scope: 'brand', p_store: null }).order('ym').order('leaf').range(a, b)).then(data => ({ data })),
    sb.rpc('store_sales_monthly', { p_store: null })
  ]);
  for (const r of [co, br, sl]) if (r.error) throw r.error;
  const tot = rows => { const o = {}; for (const r of rows || []) if (PNL_BY[r.leaf] && !EST_ALLOC_SKIP.has(r.leaf)) o[r.ym] = (o[r.ym] || 0) + (+r.amount || 0); return o; };
  const net = {}; for (const r of sl.data || []) net[r.ym] = (+r.gross || 0) / 1.1;
  return (S.glAlloc = { corp: tot(co.data), brand: tot(br.data), net });
}

// ---------- 전표 합계 불러오기 ----------
// 원재료비 계정(leaf food)이 없는 달의 매장 식재료원가 = 자재 실사용액(원가 > 업로드 데이터). 역산값은 크게 틀렸고,
// 자재 사용액은 25년 12개월 브랜드 합계가 실적표 식재료원가와 ±0.4% 이내 (2026-12-04). { ym: { 매장코드: 금액 } }
async function loadStoreUsage(yms) {
  const C = S.storeUsage || (S.storeUsage = {});
  for (const ym of yms) {   // 한 달씩 순서대로 (material_usage 가 커서 동시에 부르지 않는다)
    if (C[ym]) continue;
    const { data, error } = await sb.rpc('pnl_store_cost_rate', { p_month: ym + '-01' });
    if (error) throw error;
    C[ym] = {};
    for (const r of data || []) C[ym][r.store_code] = +r.usage_amount || 0;
  }
  return C;
}
async function loadGlScope(key) {
  if (S.gl[key]) return S.gl[key];
  const kind = /^RU\d/.test(key) ? 'store' : key;
  const needSales = kind === 'all' || kind === 'stores' || kind === 'store';
  const store = kind === 'store' ? key : null;
  const [g, sl] = await Promise.all([
    pageAll((a, b) => sb.rpc('gl_monthly', { p_scope: kind, p_store: store }).order('ym').order('leaf').range(a, b)).then(data => ({ data })),
    needSales ? sb.rpc('store_sales_monthly', { p_store: kind === 'store' ? key : null }) : Promise.resolve({ data: [] }),
    kind === 'store' || kind === 'stores' ? loadGlAlloc() : Promise.resolve(null)
  ]);
  if (g.error) throw g.error;
  if (sl.error) throw sl.error;
  const byYm = {}, unmapped = {};
  for (const r of g.data || []) {
    (byYm[r.ym] = byYm[r.ym] || {})[r.leaf] = +r.amount;
    if (r.leaf === 'UNMAPPED') unmapped[r.ym] = +r.amount;
  }
  const gross = {}; for (const r of sl.data || []) gross[r.ym] = +r.gross;
  const yms = Object.keys(byYm).sort(), M = {}, usageYms = [];
  const usage = store || kind === 'stores' ? await loadStoreUsage(yms.filter(y => !byYm[y].food)) : null;
  for (const ym of yms) {
    const L = { ...byYm[ym] };
    L.food = glFood(L, kind === 'store' || kind === 'stores' || kind === 'all');
    const u = usage && !byYm[ym].food ? usage[ym] : null;
    if (u && Object.keys(u).length) {   // 그 달 자재 데이터가 있으면 사용액, 그 매장 사용이 없으면 0
      L.food = store ? u[store] || 0 : Object.values(u).reduce((t, v) => t + v, 0);
      usageYms.push(ym);
    }
    if (needSales) { const gr = gross[ym] || 0; L.gross_direct = gr; L.vat = gr - gr / 1.1; }
    // 브랜드 전체: 전표에 매출 계정(41×, leaf sales_gl — 대변이라 음수)이 있는 달은 전표 매출. 외형 = 순매출 × 1.1
    if (kind === 'all' && L.sales_gl) { const net = -L.sales_gl; L.gross_direct = net * 1.1; L.vat = net * 0.1; }
    // 새 G/L 형식 달(식재료 계정이 직접 있음)의 평가감(skip72)은 ④ 재고평가손실. 예전 달은 파생식에서 이미 뺀다
    if (byYm[ym].food) L['cogs.2.4'] = (L['cogs.2.4'] || 0) + (L.skip72 || 0);
    M[ym] = evalTree(L);
  }
  return (S.gl[key] = { yms, M, unmapped, usageYms });
}

const glDescend = (code, set) => { set.add(code); PNL_BY[code].children.forEach(c => glDescend(c, set)); return set; };
function glHiddenRows(kind) {
  const list = kind === 'sheet' ? [] : (kind === 'store' || kind === 'stores') ? GL_NO_BELOW_OP : GL_NO_TAX;
  const s = new Set(); list.forEach(c => glDescend(c, s)); return s;
}
const glLeavesOf = a => { const p = PNL_BY[a.code]; return p.children.length ? p.children.flatMap(c => glLeavesOf(PNL_BY[c])) : [p.code]; };
const glDrillable = a => S.glLeaves.size > 0 && glLeavesOf(a).some(c => S.glLeaves.has(c));

// ---------- 실적 추이 표 ----------
// 매장 아미스 연도 선택 (2026-12-29): 고르지 않았으면 예상 월의 연도를 보여 준다
const AC_YEARS = ['2024', '2025', '2026', '2027'];
const acYear = () => S.acYear || S.ym.slice(0, 4);
function renderAcYear() {
  const box = $('acYear'); if (!box) return;
  box.innerHTML = [...AC_YEARS.map(y => [y, y.slice(2) + '년']), ['all', '전체 연도']].map(([v, n]) => `<button type="button" data-y="${v}"${v === acYear() ? ' class="on"' : ''}>${n}</button>`).join('');
  box.querySelectorAll('button').forEach(b => { b.onclick = () => { S.acYear = b.dataset.y; renderAll(); }; });
}
// 보기 대상·연도·예상 월이 바뀌어 처음 그릴 때는 최근 월이 보이게 오른쪽 끝으로 (화면에 보일 때만)
function actScrollEnd() {
  const w = $('actualTable'), key = S.acScope + '|' + acYear() + '|' + S.ym;
  if (S.actKey === key || !w.offsetWidth || !w.querySelector('table')) return;
  w.scrollLeft = w.scrollWidth; S.actKey = key;
}

// 엑셀 내려받기: 지금 고른 보기 대상·연도·계정 보기를 그대로. 접어 둔 계정은 펼쳐서 담는다.
function actExcel() {
  const wrap = $('actualTable'), folded = S.folded, left = wrap.scrollLeft;
  if (!wrap.querySelector('table')) { setMsg('내려받을 표가 없습니다.', true); return; }
  S.folded = new Set();
  renderActual(S.C);
  const table = wrap.querySelector('table');
  const num = t => { const s = t.trim(); if (!s || s === '-') return null; const neg = /^\(.*\)$/.test(s); const v = Number(s.replace(/[(),%]/g, '')); return isFinite(v) ? (neg ? -v : v) : s; };
  const [top, ...heads] = [...table.querySelectorAll('thead tr:first-child th')].map(th => th.textContent.trim());
  const aoa = [['계정 · ' + top], []];
  heads.forEach((h, i) => { aoa[0].push(h, ''); aoa[1].push('액', '율'); });
  aoa[1].unshift('');
  for (const tr of table.querySelectorAll('tbody tr')) {
    const [first, ...tds] = tr.cells;
    const car = first.querySelector('.car'), pad = parseInt(first.style.paddingLeft, 10) || 6;
    const name = first.textContent.slice(car ? car.textContent.length : 0).trim();
    aoa.push([' '.repeat(Math.max(0, Math.round((pad - 6) / 14) * 2)) + name,
      ...tds.map((td, i) => { const v = num(td.textContent); return i % 2 && typeof v === 'number' ? v / 100 : v; })]);
  }
  S.folded = folded;
  renderActual(S.C);
  wrap.scrollLeft = left;
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 1, c: 0 } }, ...heads.map((h, i) => ({ s: { r: 0, c: 1 + i * 2 }, e: { r: 0, c: 2 + i * 2 } }))];
  ws['!cols'] = [{ wch: 36 }, ...heads.flatMap(() => [{ wch: 16 }, { wch: 8 }])];
  for (let r = 2; r < aoa.length; r++) for (let c = 1; c < aoa[r].length; c++) {
    const cell = ws[XLSX.utils.encode_cell({ r, c })];
    if (cell && cell.t === 'n') cell.z = c % 2 ? '#,##0;(#,##0)' : '0.0%';
  }
  const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, '매장아미스');
  const yr = acYear(), mode = { l1: '대분류', main: '주요계정', all: '전체계정' }[S.mode] || S.mode;
  XLSX.writeFile(wb, `로운_매장아미스_${acLabel()}_${yr === 'all' ? '전체연도' : yr + '년'}_${mode}.xlsx`.replace(/[\\/:*?"<>|]/g, ''));
}

function renderActual(C) {
  const kind = acKind();
  const wrap = $('actualTable'), note = $('actualNote');
  if (!wrap) return;
  renderAcYear();
  let cols = [], yms = [];
  if (kind === 'sheet') {
    yms = Object.keys(S.act).sort();
    cols = yms.map(y => ({ head: ymLabel(y), ym: y, M: S.act[y], est: false }));
  } else {
    const d = S.gl[S.acScope];
    if (!d) {
      wrap.innerHTML = '<p class="dnote" style="padding:12px">전표를 불러오는 중…</p>';
      loadGlScope(S.acScope).then(() => renderAll()).catch(e => { wrap.innerHTML = `<p class="dnote" style="padding:12px;color:var(--crit)">불러오지 못했습니다: ${esc(e.message || e)}</p>`; });
      note.innerHTML = ''; return;
    }
    yms = d.yms;
    cols = yms.map(y => ({ head: ymLabel(y), ym: y, M: d.M[y], est: false }));
    if (!yms.length) { wrap.innerHTML = '<p class="dnote" style="padding:12px">저장된 전표가 없습니다. "전표 업로드" 탭에서 올려 주세요.</p>'; note.innerHTML = ''; return; }
  }
  const estM = kind === 'sheet' || kind === 'all' ? C.brand : kind === 'stores' ? C.total : kind === 'store' ? C.store[S.acScope] : null;
  if (estM) cols.push({ head: `${+S.ym.slice(5)}월 예상`, ym: null, M: estM, est: true });
  const yr = acYear();
  if (yr !== 'all') cols = cols.filter(c => (c.ym || S.ym).startsWith(yr));
  if (!cols.length) { wrap.innerHTML = `<p class="dnote" style="padding:12px">${yr === 'all' ? '월별 실적이 아직 없습니다.' : yr.slice(2) + '년 자료가 없습니다.'}</p>`; note.innerHTML = ''; return; }
  // 받은 실적표는 백만원 단위 자료, 전표 합계·매장별 실적·안분비는 원 단위까지 보여 준다
  const div = kind === 'sheet' ? 1e6 : 1;
  const AW = kind === 'sheet' ? 64 : 112, PW = 56, W = 250 + cols.length * (AW + PW) + 20;   // 월마다 액 / 율(매출액 대비 %) 두 칸
  const withAlloc = kind === 'store' || kind === 'stores';
  if (withAlloc) {   // 열마다 안분비(음수) = −(안분 합계 × 매장 순매출 비율)
    const AL = S.glAlloc, ALE = C.AL, totE = C.total.sales || 0;
    for (const c of cols) {
      let sh = null, B = 0, Cp = 0;
      if (c.est) { if (ALE && totE) { sh = (c.M.sales || 0) / totE; B = ALE.brand; Cp = ALE.corp; } }
      else if (AL) { const tn = AL.net[c.ym] || 0; if (kind === 'stores') sh = 1; else if (tn) sh = (c.M.sales || 0) / tn; B = AL.brand[c.ym] || 0; Cp = AL.corp[c.ym] || 0; }
      c.al = sh == null ? null : { brand: -B * sh, corp: -Cp * sh };
    }
  }
  const hid = glHiddenRows(kind);
  const baseOf = c => (c.M.sales && Math.round(c.M.sales / 1e6)) ? c.M.sales : kind === 'store' ? 0 : (S.act[c.ym] && S.act[c.ym].sales) || 0;
  let h = `<table class="pnl act" style="width:100%;min-width:${W}px"><colgroup><col style="width:250px">${cols.map(() => `<col style="width:${AW}px"><col style="width:${PW}px">`).join('')}</colgroup><thead>` +
    `<tr><th rowspan="2">${esc(acLabel())} · ${div === 1 ? '원' : '백만원'}</th>${cols.map(c => `<th colspan="2" class="ctr${c.est ? ' est' : ''}">${c.head}</th>`).join('')}</tr>` +
    `<tr>${cols.map(c => `<th class="num sub2${c.est ? ' est' : ''}">액</th><th class="num sub2${c.est ? ' est' : ''}">율</th>`).join('')}</tr></thead><tbody>`;
  for (const a of visibleRows(S.mode).filter(x => !hid.has(x.code))) {
    const dr = glDrillable(a);
    h += `<tr class="${rowCls(a)}">${labelCell(a, S.mode, withAlloc && a.code === 'op' ? 'op_ex' : null)}` + cols.map(c => {
      const v = c.M[a.code], base = baseOf(c);
      const has = v != null && Math.round(v / div) !== 0;
      const amt = v == null ? '<span class="z">-</span>' : nf(v / div);
      const rt = has && base ? (v / base * 100).toFixed(1) + '%' : '';
      const click = S.planner && dr && !c.est && c.ym && v != null && v !== 0;   // 전표 내역 보기는 기획자만 (인건비 전표 보호 — 조회 전용 계정은 DB도 막음)
      return `<td class="num${c.est ? ' est' : ''}${click ? ' drl' : ''}"${click ? ` data-code="${a.code}" data-ym="${c.ym}" title="눌러서 전표 내역 보기"` : ''}>${amt}</td><td class="num r${c.est ? ' est' : ''}">${rt}</td>`;
    }).join('') + '</tr>';
  }
  if (withAlloc) {
    // 마지막(영업이익) 줄 바로 뒤에 붙인다 — 영업이익이 마지막 보이는 줄이다(영업외 이하는 숨김)
    const cell = (c, v, key) => { const base = baseOf(c), has = v != null && Math.round(v / div) !== 0; return `<td class="num${c.est ? ' est' : ''}">${v == null ? '<span class="z">-</span>' : nf(v / div)}</td><td class="num r${c.est ? ' est' : ''}">${has && base ? (v / base * 100).toFixed(1) + '%' : ''}</td>`; };
    let ex = '';
    if (!S.folded.has('op_ex')) for (const [n, key] of [['브랜드 안분비', 'brand'], ['법인 안분비', 'corp']]) ex += `<tr class="l1 lf ex"><td class="nm" style="padding-left:20px"><span class="car"></span>${n}</td>` + cols.map(c => cell(c, c.al ? c.al[key] : null)).join('') + '</tr>';
    ex += `<tr class="l1 sub key"><td class="nm" style="padding-left:6px"><span class="car"></span>안분 후 영업이익</td>` + cols.map(c => cell(c, c.al ? (c.M.op || 0) + c.al.brand + c.al.corp : null)).join('') + '</tr>';
    h += ex;
  }
  wrap.innerHTML = h + '</tbody></table>';
  actScrollEnd();
  wrap.querySelectorAll('td.drl').forEach(td => { td.onclick = () => openDrill(td.dataset.code, td.dataset.ym); });
  const li = [];
  if (kind === 'sheet') li.push('받은 브랜드 실적표(백만원)입니다. 칸을 누르면 같은 월의 전표 합계 내역을 볼 수 있습니다 (실적표와 반올림·분류 차이가 있을 수 있음).');
  else {
    const uy = (S.gl[S.acScope] || {}).usageYms || [];
    li.push(uy.length || kind === 'store' || kind === 'stores'
      ? `전표 합계 기준입니다. <b>식재료원가</b>는 원재료비 계정(42910119·42910123)이 있는 달은 그 합계입니다.${uy.length ? ` 계정이 없는 달(${ymLabel(uy[0])}~${ymLabel(uy[uy.length - 1])} 중 ${uy.length}개월)은 <b>자재 사용액 기준</b>이라 칸을 눌러 보는 전표 내역과 다를 수 있습니다.` : ''}`
      : '전표 합계 기준입니다. <b>식재료원가</b>는 원재료비 계정(42910119·42910123)이 있는 달만 정확합니다.');
    if (kind === 'store' || kind === 'stores') li.push('매출은 매출 앱(store_sales) 기준 순매출(÷1.1)입니다. 매장 단위에는 영업외·법인세를 넣지 않았습니다. <b>브랜드·법인 안분비</b>는 그 달 안분 전표 합계(법인 = 텍스트에 EP, 브랜드 = 그 밖의 비매장)를 매장 순매출 비율로 나눈 값이고, <b>안분 후 영업이익</b> = 영업이익 − 두 안분비입니다 (영업이익 줄을 누르면 안분비 줄이 접힙니다).');
    const un = Object.keys((S.gl[S.acScope] || {}).unmapped || {});
    if (un.length) li.push(`<span style="color:var(--crit)">계정 매핑이 없는 전표가 있습니다 (${un.join(', ')}) — gl_acct_map 에 추가해야 반영됩니다.</span>`);
  }
  li.push('급여·퇴직급여·상여 전표는 내역을 저장·표시하지 않고 금액만 둡니다.');
  note.innerHTML = '<ul>' + li.map(x => `<li>${x}</li>`).join('') + '</ul>';
}
function acLabel() {
  if (S.acScope === 'sheet') return '로운 브랜드 실적표';
  if (S.acScope === 'all') return '로운 전체 (전표)';
  if (S.acScope === 'stores') return '매장 합계 (전표)';
  if (S.acScope === 'corp') return '법인 안분 (전표)';
  if (S.acScope === 'brand') return '브랜드 안분 (전표)';
  const r = S.storeInfo.find(x => x.store_code === S.acScope);
  return r ? glStoreName(r) + ' (전표)' : S.acScope;
}

// ---------- 전표 내역 ----------
async function openDrill(code, ym) {
  const a = PNL_BY[code], kind = acKind();
  const scope = kind === 'sheet' ? 'all' : kind;
  const store = kind === 'store' ? S.acScope : null;
  const vl = glLeavesOf(a).filter(c => S.glLeaves.has(c));
  const shown = vl.filter(c => !S.glHidden.has(c));
  const box = $('glBody');
  $('glTitle').textContent = `${a.label} · ${ymLabel(ym)} · ${acLabel().replace(' (전표)', '')}`;
  $('glModal').hidden = false;
  if (!shown.length) { box.innerHTML = '<p class="dnote" style="margin:0">인건비 계열(급여·퇴직급여·상여)은 전표 내역을 표시하지 않습니다.</p>'; return; }
  box.innerHTML = '<p class="dnote" style="margin:0">불러오는 중…</p>';
  const { data, error } = await sb.rpc('gl_detail', { p_scope: scope, p_store: store, p_ym: ym, p_leaves: shown });
  if (error) { box.innerHTML = `<p class="dnote" style="margin:0;color:var(--crit)">불러오지 못했습니다: ${esc(error.message)}</p>`; return; }
  const rows = (data || []).slice().sort((x, y) => (+y.amount || 0) - (+x.amount || 0)), tot = rows.reduce((t, r) => t + (+r.amount || 0), 0);   // 금액 큰 순(부호 기준) — 가장 큰 금액이 맨 위, 마이너스(취소·대체)는 맨 아래
  const money = v => { const r = Math.round(v); return r < 0 ? '(' + Math.abs(r).toLocaleString('ko-KR') + ')' : r.toLocaleString('ko-KR'); };
  let h = `<p class="dnote" style="margin:0 0 8px">${rows.length.toLocaleString('ko-KR')}건 · 합계 ${money(tot)}원${rows.length >= 1000 ? ' · 금액 큰 순 1,000건까지만 표시' : ''}${vl.length > shown.length ? ' · 인건비 계열은 제외' : ''}</p>` +
    '<div class="glwrap"><table class="pnl small"><thead><tr><th>전기일</th><th>코스트센터</th><th>매장명</th><th>원가요소</th><th class="num">금액(원)</th><th>텍스트</th></tr></thead><tbody>';
  for (const r of rows) h += `<tr><td>${esc(r.posted)}</td><td>${esc(r.cost_center)} ${esc(GL_PART_LABEL[r.part] && r.part !== 'store' ? '· ' + GL_PART_LABEL[r.part] : '')}</td><td>${esc(r.cc_name || '')}</td><td>${esc(r.acct_name || r.acct_code)}</td><td class="num">${money(+r.amount)}</td><td>${esc(r.text || '')}</td></tr>`;
  box.innerHTML = h + '</tbody></table></div>';
}

// ---------- 전표 업로드 ----------
const GL_EP = /(^|[^A-Za-z])EP/i;
const U = { rows: [], file: '', existing: [], busy: false };
function glYmd(v) {
  if (v instanceof Date && !isNaN(v)) { const d = new Date(v.getTime() + 43200000); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`; }
  if (typeof v === 'number' && v > 20000 && v < 80000) return glYmd(new Date(Math.round((v - 25569) * 86400000)));   // 엑셀 날짜 일련번호
  const s = typeof v === 'string' ? v.trim() : '';
  const m = s.match(/^(\d{4})[-./](\d{1,2})[-./](\d{1,2})/) || s.match(/^(\d{4})(\d{2})(\d{2})$/);
  return m ? `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}` : null;
}
// 금액: 숫자 · "1,234" · "-1,234" · "(1,234)" · SAP 식 뒤 마이너스 "1,234-" 모두 허용
function glNum(v) {
  if (typeof v === 'number') return v;
  if (v == null) return NaN;
  let s = String(v).replace(/[,\s ]/g, '');
  if (!s) return NaN;
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  if (s.endsWith('-')) { neg = !neg; s = s.slice(0, -1); }
  const n = Number(s);
  return isFinite(n) ? (neg ? -Math.abs(n) : n) : NaN;
}
// 행렬(첫 시트 전체 또는 붙여넣은 표) → 행 목록. 머리글 줄을 찾아 열을 맞춘다.
//  · 옛 형식: 이름(=텍스트) · 전표 헤더 텍스트 · 원가 요소 · 원가요소이름 · Var 금액 · 코스트 센터 · 기능 영역 · 전표 번호 · 전기일
//  · 새 형식(G/L): 전표 번호 · 전기일 · 입력일 · G/L 계정 · 이름(=계정명) · 금액(현지 통화) · 텍스트 · 코스트 센터 · 손익 센터 · 기능 영역
//  반복된 머리글·합계 줄은 날짜·금액이 없어 자동으로 빠진다
function glRows(rows, name, out, skipped) {
  const cell = c => String(c == null ? '' : c).trim();
  let hi = rows.findIndex(r => r && r.some(c => cell(c) === '코스트 센터'));
  let col;
  if (hi >= 0) {
    const H = rows[hi].map(cell);
    const ix = k => H.findIndex(h => h === k);
    if (ix('G/L 계정') >= 0) {   // 새 형식 — 이름은 계정명, 텍스트는 표시용이자 법인 안분(EP) 판정용
      const amt = (i => i >= 0 ? i : H.findIndex(h => h.startsWith('금액')))(H.findIndex(h => h.startsWith('금액(')));
      col = { hdr: ix('텍스트'), text: ix('텍스트'), acct: ix('G/L 계정'), acctName: ix('이름'), amt, cc: ix('코스트 센터'), pc: ix('손익 센터'), ccName: -1, func: ix('기능 영역'), doc: ix('전표 번호'), date: ix('전기일') };
    } else {
      const amt = (i => i >= 0 ? i : H.findIndex(h => h.startsWith('금액')))(H.findIndex(h => h.startsWith('Var')));
      col = { hdr: ix('전표 헤더 텍스트'), text: ix('이름'), acct: ix('원가 요소'), acctName: ix('원가요소이름'), amt, cc: ix('코스트 센터'), ccName: ix('CO 오브젝트이름'), func: ix('기능 영역'), doc: ix('전표 번호'), date: ix('전기일') };
    }
  } else if (rows[0] && rows[0].length >= 10 && glYmd(rows[0][1])) {
    // 머리글 없이 데이터만 붙여넣은 경우 — 새 형식의 열 순서로 본다
    hi = -1;
    col = { doc: 0, date: 1, acct: 3, acctName: 4, amt: 5, text: 6, hdr: 6, cc: 7, pc: 8, func: 9, ccName: -1 };
  } else { skipped.noHeader.push(name); return; }
  if ([col.acct, col.amt, col.cc, col.func, col.date].some(v => v < 0)) { skipped.noHeader.push(name); return; }
  skipped.hasHeader = hi >= 0; skipped.nocc = skipped.nocc || 0; skipped.badRows = skipped.badRows || [];
  for (let i = hi + 1; i < rows.length; i++) {
    const r = rows[i]; if (!r || !r.some(c => cell(c) !== '')) continue;                 // 완전히 빈 줄
    if (cell(r[col.cc]) === '코스트 센터') continue;                                      // 중간에 반복된 머리글
    const posted = glYmd(r[col.date]), amt = glNum(r[col.amt]);
    let cc = cell(r[col.cc]);
    if (!posted || !isFinite(amt)) {
      if (cc === '') continue;                                                            // 날짜·금액·코스트센터가 모두 없는 줄(합계·소계 등)
      skipped.bad++; if (skipped.badRows.length < 5) skipped.badRows.push(r.slice(0, 10).map(cell).join(' | ')); continue;
    }
    // 코스트 센터가 비어 있는 전표(매출·영업외 등 손익센터만 있는 줄) — 버리면 행수·합계가 파일과 안 맞는다. 손익 센터로 대신하고, 그것도 없으면 '(없음)'
    if (cc === '') { skipped.nocc++; cc = col.pc >= 0 && cell(r[col.pc]) !== '' ? cell(r[col.pc]) : '(없음)'; }
    out.push({
      ym: posted.slice(0, 7), posted, doc: r[col.doc] == null || cell(r[col.doc]) === '' ? null : cell(r[col.doc]), cc, ccName: col.ccName >= 0 && r[col.ccName] != null ? cell(r[col.ccName]) : null,
      acct: cell(r[col.acct]), acctName: col.acctName >= 0 && r[col.acctName] != null ? cell(r[col.acctName]) : null, func: cell(r[col.func]),
      amount: amt,
      hdr: col.hdr >= 0 && r[col.hdr] != null ? cell(r[col.hdr]) : null,                    // 법인 안분(EP) 분류에만 쓴다 (옛 형식: 전표 헤더 텍스트, 새 형식: 텍스트)
      text: col.text >= 0 && r[col.text] != null ? cell(r[col.text]) || null : null          // 전표 내역에 보이는 텍스트 (옛 형식: '이름' 열, 새 형식: '텍스트' 열)
    });
  }
}
async function glParse(file) {
  const wb = XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: true });
  const out = [], skipped = { noHeader: [], bad: 0 };
  for (const name of wb.SheetNames) glRows(XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: true, defval: null }), name, out, skipped);
  return { rows: out, skipped };
}
// 엑셀에서 복사해 붙인 글자(탭으로 나뉜 표) → 행렬. 따옴표로 감싼 칸(줄바꿈·탭·큰따옴표 포함)을 처리한다
function glTsv(text) {
  const rows = []; let row = [], cur = '';
  const s = String(text).replace(/\r\n?/g, '\n'), N = s.length;
  // 칸이 따옴표로 시작하면, 칸 끝(따옴표 바로 뒤가 탭·줄바꿈·끝)에서 닫히는 경우에만 "감싼 칸"으로 본다. 닫히지 않으면 그냥 글자 — 줄이 통째로 합쳐지는 것을 막는다
  const quotedEnd = i => {
    for (let j = i + 1; j < N && j < i + 3000; j++) {
      if (s[j] !== '"') continue;
      if (s[j + 1] === '"') { j++; continue; }
      if (j + 1 === N || s[j + 1] === '\t' || s[j + 1] === '\n') return j;
      return -1;
    }
    return -1;
  };
  for (let i = 0; i < N; i++) {
    const ch = s[i];
    if (ch === '"' && cur === '') {
      const e = quotedEnd(i);
      if (e > 0) { cur = s.slice(i + 1, e).replace(/""/g, '"'); i = e; continue; }
    }
    if (ch === '\t') { row.push(cur); cur = ''; }
    else if (ch === '\n') { row.push(cur); cur = ''; rows.push(row); row = []; }
    else cur += ch;
  }
  if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
  return rows;
}
function glParseText(text) {
  const out = [], skipped = { noHeader: [], bad: 0 };
  const M = glTsv(text);
  glRows(M, '붙여넣은 내용', out, skipped);
  skipped.pasted = M.filter(r => r.some(c => String(c).trim() !== '')).length - (skipped.hasHeader ? 1 : 0);   // 표로 읽힌 데이터 줄 수(머리글 제외) — 읽은 전표 행수와 비교해 빠진 줄을 찾는다
  skipped.rawLines = String(text).split(/\r\n?|\n/).filter(x => x.trim() !== '').length;
  return { rows: out, skipped };
}
// 분류: 매장(코스트센터 일치) / 법인 안분(텍스트 EP) / 브랜드 안분
function glClassify(rows, storeByCc, hiddenPairs) {
  for (const r of rows) {
    const base = /^RU01S\d{4}S$/.test(r.cc) ? r.cc.slice(0, -1) : r.cc;
    r.store = storeByCc[base] || null;
    r.part = r.store ? 'store' : GL_EP.test(r.hdr || '') ? 'corp' : 'brand';   // EP 배부 표시는 전표 헤더 텍스트에 있다 (표시용 텍스트는 '이름' 열이라 따로 둔다)
    r.hide = hiddenPairs.has(r.acct + '|' + r.func);
  }
  return rows;
}
// 한 달 파일에는 전월 말일자 전표가 몇 줄 섞여 온다 (2026-12-04: 그 몇 줄이 전월 전체를 지웠다).
// 그 줄은 실적표처럼 파일의 달(ym)에 넣는다. 전기일(posted)은 그대로. src = 그 줄이 어느 달 파일에서 왔는지. "그 달 줄이 전부 말일자이고 다음 달 줄이 더 많은" 달은 다음 달 파일에 딸려 온 줄이다.
function glAssignSource(rows) {
  const by = {}; for (const r of rows) (by[r.ym] = by[r.ym] || []).push(r);
  const nextYm = y => { const [a, m] = y.split('-').map(Number); return m === 12 ? `${a + 1}-01` : `${a}-${String(m + 1).padStart(2, '0')}`; };
  const lastDate = y => { const [a, m] = y.split('-').map(Number); return `${y}-${String(new Date(a, m, 0).getDate()).padStart(2, '0')}`; };
  for (const [y, list] of Object.entries(by)) {
    const n = nextYm(y), stray = by[n] && by[n].length > list.length && list.every(r => r.posted === lastDate(y));
    for (const r of list) { r.src = stray ? n : y; r.ym = r.src; }
  }
  return rows;
}
const glKey = (r, doc, cc, acct) => [r.posted, doc || '', cc, acct, r.func || '', Math.round(+r.amount)].join('|');
// 지운 뒤에도 남아 있는 줄(다른 파일에서 온 줄)과 새 줄이 같은 전표면 한 번만 남긴다. 말일 전표는 "다음 달 파일에 딸려 온 쪽"(ym ≠ 전기월)이 이긴다.
// 반환 = { insert: 넣을 줄, dropIds: 지울 DB 줄 }
function glDedupe(rows, remain) {
  const pool = {};
  for (const x of remain) { const k = glKey(x, x.doc_no, x.cost_center, x.acct_code); (pool[k] = pool[k] || []).push(x); }
  const insert = [], dropIds = [], carried = (ym, posted) => ym !== String(posted).slice(0, 7);
  for (const r of rows) {
    const list = pool[glKey(r, r.hide ? null : r.doc, r.cc, r.acct)];
    if (list && list.length) {
      const x = list.pop();
      if (carried(x.ym, x.posted) && !carried(r.ym, r.posted)) continue;   // 이미 다음 달에 들어간 전표 → 넣지 않는다
      dropIds.push(x.id);
    }
    insert.push(r);
  }
  return { insert, dropIds };
}
async function glLoadPairs() {
  const { data, error } = await sb.from('gl_acct_map').select('acct_code,func,hide_detail').limit(3000);
  if (error) throw error;
  const known = new Set(), hidden = new Set();
  for (const r of data || []) { known.add(r.acct_code + '|' + r.func); if (r.hide_detail) hidden.add(r.acct_code + '|' + r.func); }
  return { known, hidden };
}
async function glChoose(file) {
  const msg = $('upMsg'), box = $('upPreview');
  $('upSave').disabled = true; U.rows = [];
  if (!file) { box.innerHTML = ''; msg.textContent = ''; return; }
  $('upPaste').value = '';
  await glShow(() => glParse(file), file.name, '엑셀을 읽는 중…');
}
// 엑셀에서 복사한 표를 붙여넣는 칸 — 붙여넣거나 "읽기"를 누르면 같은 미리보기가 나온다
async function glPasteRead() {
  const msg = $('upMsg'), box = $('upPreview'), t = $('upPaste').value;
  $('upSave').disabled = true; U.rows = [];
  if (!t.trim()) { box.innerHTML = ''; msg.textContent = ''; return; }
  $('upFile').value = '';
  await glShow(() => glParseText(t), '붙여넣은 내용', '붙여넣은 내용을 읽는 중…');
}
async function glShow(parse, label, wait) {
  const msg = $('upMsg'), box = $('upPreview');
  msg.textContent = wait; msg.className = 'plan-msg';
  await new Promise(r => setTimeout(r, 30));   // 안내 문구가 먼저 그려지게 한다 (8천 행은 잠깐 걸린다)
  try {
    const [parsed, pairs, ex] = await Promise.all([Promise.resolve().then(parse), glLoadPairs(), sb.rpc('gl_monthly', { p_scope: 'all', p_store: null })]);
    const skipped = parsed.skipped;
    // 로운 코스트센터는 RU 로 시작한다. 다른 법인(JB 등) 전표는 저장하지 않는다 ('(없음)' = 코스트센터·손익센터가 모두 빈 줄은 유지)
    const rows = parsed.rows.filter(r => /^RU/.test(r.cc) || r.cc === '(없음)');
    const other = parsed.rows.length - rows.length;
    if (!rows.length) { msg.textContent = '읽을 수 있는 전표 행이 없습니다. 머리글(코스트 센터·G/L 계정(또는 원가 요소)·금액·기능 영역·전기일)까지 포함해서 복사했는지 확인해 주세요.'; msg.className = 'plan-msg err'; box.innerHTML = ''; return; }
    glClassify(rows, S.storeByCc, pairs.hidden);
    glAssignSource(rows);
    const file = { name: label };
    U.rows = rows; U.file = file.name; U.existing = [...new Set(((ex && ex.data) || []).map(r => r.ym))];
    const yms = [...new Set(rows.map(r => r.ym))].sort();
    const by = {}; for (const y of yms) by[y] = { n: 0, amt: 0, store: 0, corp: 0, brand: 0 };
    for (const r of rows) { const b = by[r.ym]; b.n++; b.amt += r.amount; b[r.part]++; }
    const unmapped = {}; for (const r of rows) if (!pairs.known.has(r.acct + '|' + r.func)) { const k = r.acct + '|' + r.func; (unmapped[k] = unmapped[k] || { n: 0, name: r.acctName }).n++; }
    const nonStoreCc = {}; for (const r of rows) if (!r.store) nonStoreCc[r.cc] = r.ccName;
    const looksStore = Object.keys(nonStoreCc).filter(c => /^RU01S\d{4}S?$/.test(c));
    const hiddenN = rows.filter(r => r.hide).length;
    const money = v => Math.round(v / 1e6).toLocaleString('ko-KR');
    let h = `<p class="dnote" style="margin:0 0 8px"><b>${esc(file.name)}</b> — 전표 ${rows.length.toLocaleString('ko-KR')}행 · ${yms.length}개월 (${yms[0]} ~ ${yms[yms.length - 1]})${skipped.bad ? ` · <span style="color:var(--crit)">날짜·금액이 잘못돼 건너뛴 줄 ${skipped.bad}</span>` : ''}${skipped.noHeader.length ? ` · 머리글을 못 찾은 시트: ${esc(skipped.noHeader.join(', '))}` : ''}</p>` +
      '<div class="tblwrap"><table class="pnl small"><thead><tr><th>월</th><th class="num">행수</th><th class="num">합계(백만원)</th><th class="num">매장</th><th class="num">법인 안분</th><th class="num">브랜드 안분</th><th>저장 시</th></tr></thead><tbody>' +
      yms.map(y => { const b = by[y]; return `<tr><td>${y}</td><td class="num">${b.n.toLocaleString('ko-KR')}</td><td class="num">${money(b.amt)}</td><td class="num">${b.store.toLocaleString('ko-KR')}</td><td class="num">${b.corp.toLocaleString('ko-KR')}</td><td class="num">${b.brand.toLocaleString('ko-KR')}</td><td>${rows.some(r => r.ym === y && r.src === y) ? (U.existing.includes(y) ? '<span style="color:var(--crit)">기존 전표 교체</span>' : '신규') : '신규'}</td></tr>`; }).join('') + '</tbody></table></div>';
    const li = [];
    const carriedN = rows.filter(r => r.ym !== r.posted.slice(0, 7)).length;
    if (carriedN) li.push(`전월 말일자 전표 ${carriedN.toLocaleString('ko-KR')}행은 이 파일의 달에 넣습니다 (전월 전표는 지우지 않습니다).`);
    if (other) li.push(`<span style="color:var(--crit)">로운이 아닌 코스트센터(RU 로 시작하지 않음) 전표 ${other.toLocaleString('ko-KR')}행은 <b>제외</b>했습니다 — 저장되지 않습니다.</span>`);
    li.push(`매장 매칭 코스트센터 ${new Set(rows.filter(r => r.store).map(r => r.store)).size}개 매장 · 비매장 코스트센터 ${Object.keys(nonStoreCc).length}개는 안분(텍스트에 EP → 법인, 나머지 → 브랜드)`);
    li.push(`인건비 계열 ${hiddenN.toLocaleString('ko-KR')}행은 전표번호·텍스트를 비우고 금액만 저장합니다.`);
    if (skipped.pasted) li.push(`붙여넣은 줄 ${skipped.rawLines.toLocaleString('ko-KR')}개(머리글 포함) → 표로 읽힌 데이터 ${skipped.pasted.toLocaleString('ko-KR')}행 → 전표 ${parsed.rows.length.toLocaleString('ko-KR')}행${skipped.pasted !== parsed.rows.length ? ` <span style="color:var(--crit)">(${(skipped.pasted - parsed.rows.length).toLocaleString('ko-KR')}행이 빠짐 — 위 건너뛴 줄 참고)</span>` : ' — 모두 읽었습니다'}`);
    if (skipped.nocc) li.push(`코스트 센터가 비어 있는 전표 ${skipped.nocc.toLocaleString('ko-KR')}행은 손익 센터(없으면 '(없음)')로 대신해 포함했습니다 — 매출·영업외처럼 코스트센터 없이 손익센터로만 올라온 줄입니다. 계정 매핑이 없는 것은 아래에 표시됩니다.`);
    if (skipped.badRows && skipped.badRows.length) li.push(`<span style="color:var(--crit)">건너뛴 줄 예시: ${skipped.badRows.map(esc).join(' ⏎ ')}</span>`);
    if (looksStore.length) li.push(`<span style="color:var(--crit)">매장 코스트센터처럼 보이지만 매장정보(코스트센터)에 없는 것: ${esc(looksStore.join(', '))} — 매장정보에서 코스트센터를 맞춘 뒤 다시 올리거나, 이대로 저장하면 브랜드 안분으로 들어갑니다.</span>`);
    const um = Object.entries(unmapped);
    if (um.length) li.push(`<span style="color:var(--crit)">계정 매핑이 없는 원가요소 ${um.length}개 (기능영역별): ${esc(um.slice(0, 8).map(([k, v]) => `${k} ${v.name || ''}(${v.n}행)`).join(', '))}${um.length > 8 ? ' …' : ''} — 저장은 되지만 gl_acct_map 에 추가해야 손익 계정에 반영됩니다.</span>`);
    box.innerHTML = h + '<ul class="upnote">' + li.map(x => `<li>${x}</li>`).join('') + '</ul>';
    msg.textContent = ''; $('upSave').disabled = false;
  } catch (e) { msg.textContent = '읽기 실패: ' + (e.message || e); msg.className = 'plan-msg err'; }
}
async function glSave() {
  if (U.busy || !U.rows.length) return;
  U.busy = true; $('upSave').disabled = true;
  const msg = $('upMsg'), bar = $('upBar');
  const fail = t => { msg.textContent = t; msg.className = 'plan-msg err'; U.busy = false; $('upSave').disabled = false; };
  try {
    const yms = [...new Set(U.rows.map(r => r.ym))].sort();
    // 교체 대상 = 이 파일이 "자기 달"로 가진 달. 딸려 온 전월 줄의 달은 지우지 않고 더한다.
    const mains = [...new Set(U.rows.map(r => r.src))].sort();
    for (const y of mains) {   // 기존보다 줄 수가 크게 적으면 한 번 더 확인
      const { count, error } = await sb.from('gl_voucher').select('id', { count: 'exact', head: true }).or(`src_ym.eq.${y},and(src_ym.is.null,ym.eq.${y})`);
      if (error) return fail('기존 전표 확인 실패: ' + error.message);
      const mine = U.rows.filter(r => r.src === y).length;
      if (count && mine < count / 2 && !confirm(`${y} 전표가 지금 ${count.toLocaleString('ko-KR')}행인데 새 파일은 ${mine.toLocaleString('ko-KR')}행입니다. 그래도 교체할까요?`)) return fail('저장을 취소했습니다. 기존 전표는 그대로입니다.');
    }
    for (const [i, y] of mains.entries()) {
      msg.textContent = `기존 ${y} 전표 정리 중… (${i + 1}/${mains.length})`; msg.className = 'plan-msg';
      const a = await sb.from('gl_voucher').delete().eq('src_ym', y);
      if (a.error) return fail('기존 전표 삭제 실패: ' + a.error.message);
      const b = await sb.from('gl_voucher').delete().is('src_ym', null).eq('ym', y);
      if (b.error) return fail('기존 전표 삭제 실패: ' + b.error.message);
    }
    msg.textContent = '중복 확인 중…';
    // 겹칠 수 있는 건 월 말일자 전표뿐이다
    const ends = [...new Set(U.rows.map(r => r.posted))].filter(d => { const [a, m, day] = d.split('-').map(Number); return day === new Date(a, m, 0).getDate(); });
    const remain = ends.length ? await pageAll((a, b) => sb.from('gl_voucher').select('id,ym,posted,doc_no,cost_center,acct_code,func,amount').in('posted', ends).order('id').range(a, b)) : [];
    const { insert, dropIds } = glDedupe(U.rows, remain);
    for (let i = 0; i < dropIds.length; i += 200) {
      const { error } = await sb.from('gl_voucher').delete().in('id', dropIds.slice(i, i + 200));
      if (error) return fail('중복 전표 정리 실패: ' + error.message);
    }
    const rec = r => ({ ym: r.ym, src_ym: r.src, posted: r.posted, doc_no: r.hide ? null : r.doc, cost_center: r.cc, acct_code: r.acct, func: r.func, amount: r.amount, text: r.hide ? null : r.text, part: r.part, store_code: r.store });
    const N = insert.length, CH = 1000;
    for (let i = 0; i < N; i += CH) {
      const { error } = await sb.from('gl_voucher').insert(insert.slice(i, i + CH).map(rec));
      if (error) return fail(`저장 실패(${i + 1}행 부근): ${error.message} — 같은 파일을 다시 올리면 그 파일의 전표를 처음부터 교체합니다.`);
      bar.style.width = Math.round(Math.min(N, i + CH) / N * 100) + '%';
      msg.textContent = `저장 중… ${Math.min(N, i + CH).toLocaleString('ko-KR')} / ${N.toLocaleString('ko-KR')}`;
    }
    const names = {}; for (const r of U.rows) if (r.ccName) names[r.cc] = r.ccName;
    if (Object.keys(names).length) {   // 새 형식(G/L)에는 코스트센터 이름이 없다 — 그땐 기존 이름을 그대로 둔다
      const { error: e2 } = await sb.from('gl_cc_names').upsert(Object.entries(names).map(([cost_center, name]) => ({ cost_center, name })), { onConflict: 'cost_center' });
      if (e2) return fail('코스트센터 이름 저장 실패: ' + e2.message);
    }
    S.gl = {}; S.glAlloc = null;                 // 캐시 비우기 → 실적 추이가 새 전표로 다시 계산된다
    msg.textContent = `저장했습니다 — 전표 ${N.toLocaleString('ko-KR')}행 (${yms[0]} ~ ${yms[yms.length - 1]}). "실적 추이"에서 확인하세요.`; msg.className = 'plan-msg ok';
    U.rows = []; U.busy = false; $('upFile').value = ''; $('upPaste').value = '';
  } catch (e) { fail('저장 실패: ' + (e.message || e)); }
}
