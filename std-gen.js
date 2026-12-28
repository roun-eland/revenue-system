// 로운 표준스케줄 V1 (2026-12-28): 주간 예상 매출·목표 시간·정직원 수로 요일별 근무조를 만들고, 사전 스케줄 진단의 요일·파트 목표로 쓴다.
// 기준은 일산점 스케줄을 만들 때 정한 규칙: 필수 파트 최소 1명, 파트 상한(핫·DMO 2 / 콜·프랩·육절기 1), 오픈 인원, 휴게, 정직원 주 5일×9h,
// 주말(공휴일 포함)은 생산성 128%까지(잘하는 매장 9~11월 실적 중간값), 평일은 남는 시간.
// 사용: stdGen({ days: [{ sales(원), wd(월=0), hol }...7], hours(주 목표 시간), foh, boh }) → { days: [{ mh, parts, shifts }], mh, over }
(function (root) {
  const WE_ACH = 1.28;
  const FT_PATTERNS = [[2, 3, 4, 5, 6], [0, 1, 4, 5, 6], [0, 3, 4, 5, 6], [1, 2, 4, 5, 6]];
  const SHAPE = { wd: [3, 5, 5.5, 6.5, 6.5, 6.5, 6, 5, 6, 6, 6, 5, 4], we: [4, 5, 6.5, 8.5, 9.5, 9, 8.5, 7.5, 8, 8, 8, 7, 5] }; // 9~22시 시간당 인원 모양
  const k = h => Math.round((h - 9) * 2);
  const paidOf = g => g - (g >= 8 ? 1 : g >= 4 ? 0.5 : 0);
  const sum = a => a.reduce((x, y) => x + y, 0);
  const mhOf = L => sum(L.map(x => x.paid));
  const make = (p, s, e, ft) => ({ p, a: k(s), b: k(e), start: s, end: e, ft: !!ft, br: e - s >= 8 ? 2 : e - s >= 4 ? 1 : 0, paid: paidOf(e - s), bs: null });
  const within = (x, i) => i >= x.a && i < x.b;
  const on = (x, i) => within(x, i) && !(x.bs != null && i >= x.bs && i < x.bs + x.br);
  const hallShare = s => (s < 450 ? 0.41 : s < 650 ? 0.46 : 0.52); // 19개 매장 표준표의 매출대별 홀 비중
  const capOf = (p, busy) => ((p === '핫' || p === 'DMO') && busy ? 2 : 1);

  function skeleton(day, foh, boh) {
    const { s, wd, we } = day, sep = we || s >= 700, L = [];
    const working = (n, offset) => Array.from({ length: n }, (_, i) => FT_PATTERNS[(i + offset) % 4]).filter(p => p.includes(wd)).length;
    const hf = working(foh, 0), kf = working(boh, 2);
    // 핫: 오픈조 + 저녁조
    L.push(kf >= 1 ? make('핫', 9, 19, true) : make('핫', 9, 18));
    L.push(kf >= 2 ? make('핫', 12, 22, true) : make('핫', 17.5, 22));
    for (let i = 2; i < kf; i++) L.push(make('핫', 10, 20, true));
    if (sep) L.push(make('콜', 9, 15), make('콜', 17, 21), make('야채', 10, 16), make('야채', 16, 21.5));
    else L.push(make('콜·야채', 9, 16), make('콜·야채', 16, 21.5));
    L.push(make('육절기', 10, 16), make('육절기', 16, 21.5), make('DMO', 11, 17), make('DMO', 17, 22));
    // 홀: 영업시간 내내 1명 이상, 주말 오픈 2명
    if (hf >= 2) { L.push(make('홀', 9, 19, true), make('홀', 12, 22, true)); for (let i = 2; i < hf; i++) L.push(make('홀', 10, 20, true)); }
    else if (hf === 1) L.push(make('홀', 12, 22, true), make('홀', 9, 16));
    else L.push(make('홀', 9, 16), make('홀', 13, 22));
    if (we) L.push(make('홀', 9, 16));
    return { L, sep };
  }

  // 시간대 모양에서 가장 모자란 곳을 메우는 근무조 1개
  function bestShift(day, L, sep, group, dayH) {
    const shape = SHAPE[day.we ? 'we' : 'wd'], tot = sum(shape), share = hallShare(day.s), busy = day.we || day.s >= 700;
    const h0 = Math.max(mhOf(L), dayH);
    const parts = group === '홀' ? ['홀'] : (sep ? ['핫', '콜', '육절기', '야채', 'DMO'] : ['핫', '콜·야채', '육절기', 'DMO']);
    const W = { '홀': 1, '핫': 1, '콜': 0.9, '콜·야채': 0.95, '육절기': 0.8, '야채': 0.7, DMO: 0.7 };
    let best = null;
    for (const p of parts) for (const len of [4, 4.5, 5, 5.5, 6, 7]) for (let st = 9; st + len <= 22 && st <= 18; st += 0.5) {
      if (p === 'DMO' && st < 11) continue;
      const a = k(st), b = k(st + len);
      let gain = 0, bad = false;
      for (let i = a; i < b; i++) {
        const all = shape[Math.floor(i / 2)] * h0 / tot;
        let need, have;
        if (p === '홀') { need = all * share; have = L.filter(x => x.p === '홀' && within(x, i)).length; }
        else {
          if (L.filter(x => x.p === p && within(x, i)).length >= capOf(p, busy)) { bad = true; break; }
          need = all * (1 - share); have = L.filter(x => x.p !== '홀' && within(x, i)).length;
        }
        gain += need - have > 0 ? Math.min(1, need - have) : -(have - need) * 0.6;
      }
      if (bad) continue;
      const score = gain / (b - a) * W[p];
      if (!best || score > best.score) best = { score, x: make(p, st, st + len) };
    }
    return best && best.x;
  }

  // 빈 파트를 옆 파트가 겸업으로 볼 수 있는지
  const PARTNER = { '핫': ['콜·야채', '콜', '야채'], '콜·야채': ['핫'], '콜': ['야채', '핫'], '야채': ['콜', '핫'], '육절기': ['DMO'], DMO: ['육절기'] };
  const REQ = { '핫': [9, 22], '콜·야채': [9, 21.5], '콜': [9, 21.5], '야채': [10, 21.5], '육절기': [10, 21.5], DMO: [11, 22] };
  const covered = (L, p, i) => { const h = 9 + i / 2, r = REQ[p]; return !r || h < r[0] || h >= r[1] || L.some(y => PARTNER[p].includes(y.p) && on(y, i)); };

  // 휴게: 점심·저녁 러시를 피하고 사람이 모자라지 않는 시간에
  function breaks(day, L, dayH) {
    const shape = SHAPE[day.we ? 'we' : 'wd'], tot = sum(shape);
    for (const x of L.slice().sort((a, b) => b.br - a.br || (b.b - b.a) - (a.b - a.a))) {
      if (!x.br) continue;
      let best = null;
      for (let s = x.a + 2; s + x.br <= x.b - 1; s++) {
        x.bs = s;
        let c = 0;
        for (let i = s; i < s + x.br; i++) {
          const h = 9 + i / 2;
          if ((h >= 12 && h < 13.5) || (h >= 18 && h < 19.5)) c += 30;
          const need = shape[Math.floor(i / 2)] * dayH / tot, have = L.filter(y => on(y, i)).length;
          if (have < need) c += (need - have) * 6;
          if (!L.some(y => y.p === x.p && on(y, i))) c += x.p === '홀' || !covered(L, x.p, i) ? 1000 : 12;
        }
        c += Math.abs((s + x.br / 2) - (x.a + x.b) / 2) * 0.5;
        if (!best || c < best.c) best = { s, c };
      }
      x.bs = best ? best.s : null;
    }
  }

  const PART_OF = { '홀': '홀', '핫': '핫', '콜·야채': '콜·프랩', '콜': '콜·프랩', '야채': '콜·프랩', '육절기': '육절기', DMO: 'DMO' };

  function stdGen({ days, hours, foh = 2, boh = 1 }) {
    const open = days.map((d, i) => ({ i, s: d.sales / 1e4, wd: d.wd, we: d.hol || d.wd >= 5 })).filter(d => d.s > 0);
    const out = days.map(() => ({ mh: 0, parts: {}, shifts: [] }));
    if (!open.length || !(hours > 0)) return { days: out, mh: 0, over: null };
    const wonPerH = sum(open.map(d => d.s)) * 1e4 / hours; // 주 목표 생산성
    open.forEach(d => { Object.assign(d, skeleton(d, foh, boh)); d.base = mhOf(d.L); });
    // 요일 목표: 주말은 128%, 평일은 남는 시간(금요일은 월~목보다 적지 않게)
    const wk = open.filter(d => !d.we), we = open.filter(d => d.we);
    we.forEach(d => d.h = Math.max(d.base, d.s * 1e4 / (wonPerH * WE_ACH)));
    const rest = Math.max(0, hours - sum(we.map(d => d.h)) - sum(wk.map(d => d.base)));
    const weight = d => Math.max(0, d.s - 150) + 50, wSum = sum(wk.map(weight));
    wk.forEach(d => d.h = d.base + rest * weight(d) / wSum);
    const fri = wk.find(d => d.wd === 4), mt = wk.filter(d => d.wd < 4);
    if (fri && mt.length) { const top = Math.max(...mt.map(d => d.h)); if (fri.h < top) { const diff = top - fri.h; fri.h = top; mt.forEach(d => d.h -= diff / mt.length); } }
    // 평일이 없는 주(연휴)에는 남는 시간을 주말에
    if (!wk.length) { const left = hours - sum(we.map(d => d.h)); if (left > 0) we.forEach(d => d.h += left / we.length); }
    for (const d of open) {
      for (let guard = 0; mhOf(d.L) + 2 < d.h && guard < 40; guard++) {
        const hall = sum(d.L.filter(x => x.p === '홀').map(x => x.paid)), g = hall / mhOf(d.L) < hallShare(d.s) ? '홀' : '주방';
        const n = bestShift(d, d.L, d.sep, g, d.h) || bestShift(d, d.L, d.sep, g === '홀' ? '주방' : '홀', d.h);
        if (!n || mhOf(d.L) + n.paid > d.h + 2.5) break;
        d.L.push(n);
      }
      breaks(d, d.L, d.h);
      const o = out[d.i];
      o.mh = mhOf(d.L);
      o.shifts = d.L;
      d.L.forEach(x => { const p = PART_OF[x.p]; o.parts[p] = (o.parts[p] || 0) + x.paid; });
    }
    const mh = sum(out.map(o => o.mh));
    return { days: out, mh, over: mh / hours - 1 };
  }

  root.stdGen = stdGen;
  if (typeof module !== 'undefined') module.exports = stdGen;
})(typeof window !== 'undefined' ? window : globalThis);
