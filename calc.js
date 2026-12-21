/* calc.js — 화면(index.html)과 시험(test.mjs)이 함께 쓰는 계산.
   브라우저에서는 <script src="calc.js">, Node 에서는 import "./calc.js" 로 읽는다 (globalThis.GRCalc).
   입력은 fetch.mjs 가 만든 data.js 의 모양 그대로다. 숫자를 지어내지 않는다:
   값이 없으면 '비교 불가'로 두고 분모에서 뺀다. */
(function (root) {
  "use strict";

  // ---------- AI 이름·회사 ----------
  function modelName(data, id) {
    const m = (data.models || []).find(x => x.id === id) || (data.retired || []).find(x => x.id === id);
    return m ? m.name : id;
  }
  function surfaceProvider(id) {
    const s = String(id).toLowerCase();
    if (s.startsWith("openai/")) return "openai";
    if (s.startsWith("anthropic/")) return "anthropic";
    if (s.startsWith("google/") || s.includes("/google-")) return "google";
    if (s.includes("naver")) return "naver";
    if (s.includes("bing") || s.startsWith("microsoft/")) return "microsoft";
    return null;
  }
  const OWN = {
    openai: /chatgpt|openai|^gpt/i,
    anthropic: /claude|anthropic/i,
    google: /gemini|google|bard/i,
    naver: /클로바|clova|naver|네이버/i,
    microsoft: /copilot|microsoft|bing/i,
  };
  // 이 AI(답한 쪽)가 자기 회사 브랜드를 말한 것인가
  function isOwnBrand(modelId, brandName) {
    const p = surfaceProvider(modelId);
    return !!p && OWN[p].test(String(brandName));
  }

  // ---------- 브랜드 × AI × 주: 질문 몇 개에서 언급됐나 ----------
  // 질문별 기록(qhist)은 그 질문의 상위 10개 브랜드만 담는다. 브랜드가 그 질문의 상위 10 밖이면
  // 그 질문은 '추적 안 됨'으로 두고 분모에 넣지 않는다.
  // 이번 주 답이 실패·빈 답(results.status ≠ ok)인 칸도 분모에서 뺀다.
  function brandCells(cat, brandId, modelIds) {
    const acc = {};
    const weeks = new Set();
    let tracked = 0;
    for (const q of cat.questions || []) {
      const h = cat.qhist && cat.qhist[q.slug];
      if (!h) continue;
      h.weeks.forEach(w => weeks.add(w));
      const ei = h.ents.findIndex(e => e.id === brandId);
      if (ei < 0) continue;
      tracked++;
      const res = cat.qres && cat.qres[q.slug];
      for (const [wi, e, mi, men, rank] of h.pts) {
        if (e !== ei) continue;
        const w = h.weeks[wi], m = h.models[mi];
        if (!modelIds.includes(m)) continue;
        if (res && res.week === w) {
          const a = res.answers.find(x => x.m === m);
          if (a && a.status !== "ok") continue;
        }
        const byW = acc[w] || (acc[w] = {});
        const c = byW[m] || (byW[m] = { n: 0, t: 0, items: [] });
        c.t++;
        if (men) c.n++;
        c.items.push({ slug: q.slug, mentioned: !!men, rank: rank });
      }
    }
    return { weeks: [...weeks].sort(), acc: acc, tracked: tracked, questions: (cat.questions || []).length };
  }

  // ---------- 지난주 → 이번 주, AI별로 언급이 늘었나 ----------
  // 같은 질문끼리만 짝지어 비교한다 (두 주 모두 기록이 있는 질문). 짝이 하나도 없으면 그 AI는 '비교 불가'.
  function moveTogether(cat, brandId, modelIds, wNow, wPrev) {
    const cells = brandCells(cat, brandId, modelIds);
    const per = [];
    for (const m of modelIds) {
      const a = ((cells.acc[wNow] || {})[m] || { items: [] }).items;
      const b = ((cells.acc[wPrev] || {})[m] || { items: [] }).items;
      const prevBy = new Map(b.map(x => [x.slug, x]));
      let now = 0, prev = 0, paired = 0;
      const newly = [], dropped = [];
      for (const x of a) {
        const y = prevBy.get(x.slug);
        if (!y) continue;
        paired++;
        if (x.mentioned) now++;
        if (y.mentioned) prev++;
        if (x.mentioned && !y.mentioned) newly.push({ slug: x.slug, rank: x.rank });
        if (!x.mentioned && y.mentioned) dropped.push({ slug: x.slug, rank: y.rank });
      }
      const status = paired === 0 ? "na" : now > prev ? "up" : now < prev ? "down" : "same";
      per.push({ m: m, now: now, prev: prev, paired: paired, delta: now - prev, status: status, newly: newly, dropped: dropped });
    }
    const count = s => per.filter(p => p.status === s).length;
    return {
      per: per,
      comparable: per.filter(p => p.status !== "na").length,
      up: count("up"), down: count("down"), same: count("same"), na: count("na"),
      tracked: cells.tracked, questions: cells.questions,
    };
  }

  // ---------- 한 문장 판정 (관측만 말하고, 원인·기여도는 말하지 않는다) ----------
  function verdict(row, mv, nameOf) {
    const names = st => mv.per.filter(p => p.status === st).map(p => nameOf(p.m));
    const base = `비교할 수 있는 AI ${mv.comparable}곳 중 ${mv.up}곳에서 언급이 늘고, ${mv.down}곳에서 줄고, ${mv.same}곳은 같았습니다.`;
    if (!row) return { tag: "none", head: "이번 주 순위표에 없습니다.", body: base };
    if (row.prev == null) return { tag: "new", head: `이번 주 ${row.rank}위로 새로 들어왔습니다 (지난주와 비교할 순위 없음).`, body: base };
    const moved = row.prev - row.rank;
    if (moved === 0) return { tag: "flat", head: `종합 순위는 ${row.rank}위 그대로입니다.`, body: base };
    const dir = moved > 0 ? "올랐" : "내려갔";
    const head = `종합 순위 ${row.prev}위 → ${row.rank}위 (${Math.abs(moved)}계단 ${dir}습니다).`;
    const same = moved > 0 ? mv.up : mv.down;
    const opp = moved > 0 ? mv.down : mv.up;
    const sideNames = names(moved > 0 ? "up" : "down");
    let tag, body;
    if (mv.comparable === 0) { tag = "na"; body = "AI별로 비교할 질문 기록이 없습니다."; }
    else if (same >= 2 && same > opp) { tag = "together"; body = `${base} 여러 AI에서 같은 방향으로 움직였습니다 (${sideNames.join(", ")}).`; }
    else if (same === 1) { tag = "single"; body = `${base} 같은 방향으로 움직인 AI는 ${sideNames[0]} 한 곳입니다. 그 AI의 답부터 보세요.`; }
    else { tag = "none"; body = `${base} AI별 언급 수는 순위와 같은 방향으로 움직이지 않았습니다. 언급된 자리(순서)나 경쟁 브랜드의 변화를 보세요.`; }
    return { tag: tag, head: head, body: body };
  }

  // ---------- 4주 동안 AI별 추천 비율 (matrix) ----------
  function consensus(row) {
    const rates = row.cells.map(([t, n]) => (t > 0 ? n / t : null));
    const ok = rates.filter(r => r !== null);
    return {
      rates: rates,
      recommending: row.cells.filter(([t, n]) => t > 0 && n > 0).length,
      comparable: ok.length,
      spread: ok.length ? Math.max(...ok) - Math.min(...ok) : 0,
    };
  }

  // 상위 브랜드 중 AI끼리 가장 크게 갈린 브랜드
  function mostSplit(cat) {
    let best = null;
    for (const r of cat.matrix.rows) {
      const c = consensus(r);
      if (c.comparable < 2) continue;
      if (!best || c.spread > best.c.spread) best = { row: r, c: c };
    }
    return best;
  }

  // 지난주보다 가장 많이 오른 상위 15위 안 브랜드 (없으면 1위).
  // modelIds 를 주면 AI별로 셀 수 있는 질문이 3개 이상인 브랜드를 먼저 고른다 (근거가 적은 브랜드를 첫 화면에 세우지 않게, 없으면 2개 이상, 그다음 아무 브랜드).
  function pickFocus(cat, modelIds) {
    const rows = cat.rankings.rows.filter(r => r.rank <= 15);
    const riseOf = r => (r.prev == null ? 0 : r.prev - r.rank);
    const best = list => list.reduce((b, r) => (riseOf(r) > 0 && (!b || riseOf(r) > riseOf(b)) ? r : b), null);
    if (modelIds) {
      const tracked = new Map(rows.map(r => [r.id, brandCells(cat, r.id, modelIds).tracked]));
      for (const min of [3, 2]) {
        const b = best(rows.filter(r => tracked.get(r.id) >= min));
        if (b) return b;
      }
    }
    return best(rows) || rows[0] || null;
  }

  // 종합 순위 주별 기록 (history)
  function rankSeries(cat, entityId) {
    return cat.history.pts.filter(p => p[1] === entityId).map(p => ({ w: p[0], rank: p[2] }))
      .sort((a, b) => (a.w < b.w ? -1 : 1));
  }

  // 질문 하나에 AI들이 같은 브랜드를 1위로 꼽았나
  function topPicks(res) {
    const ok = res.answers.filter(a => a.status === "ok");
    const firsts = ok.map(a => (a.ents.find(e => e[0] === 1) || a.ents[0] || [null, null])[1]).filter(Boolean);
    const distinct = [...new Set(firsts)];
    return { answered: ok.length, firsts: firsts, distinct: distinct.length };
  }

  const pct = (n, t) => (t > 0 ? Math.round((100 * n) / t) : null);

  const api = { modelName, surfaceProvider, isOwnBrand, brandCells, moveTogether, verdict, consensus, mostSplit, pickFocus, rankSeries, topPicks, pct };
  root.GRCalc = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
