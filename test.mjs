/* test.mjs — 계산 규칙 시험 + 받은 데이터 점검.   실행: node test.mjs
   1) 작은 예시 입력으로 '함께 움직였나' 규칙을 확인한다 (분모·비교 불가·실패한 답 빼기).
   2) data.js(실제 API 응답)로 앞뒤가 맞는지 본다: 질문별 기록에서 센 언급 수가 matrix 의 언급 수를 넘지 않는지 등.
   3) data.js 에 API 키 모양 문자열이 없는지 본다. */
import fs from "node:fs";
import assert from "node:assert/strict";
import "./calc.js";

const C = globalThis.GRCalc;
let pass = 0;
const ok = (name, fn) => { fn(); pass++; console.log("  통과 —", name); };

// ---------- 1) 규칙 시험 (예시 입력) ----------
console.log("1) 규칙 시험");
const W1 = "2026-12-13", W2 = "2026-12-20";
const A = "ai/a", B = "ai/b", X = "ai/x";
const cat = {
  questions: [{ slug: "q1" }, { slug: "q2" }, { slug: "q3" }],
  qhist: {
    // 브랜드 b1: q1·q2 에서 추적, q3 에서는 상위 10 밖
    q1: { weeks: [W1, W2], models: [A, B, X], ents: [{ id: "b1" }, { id: "b2" }],
          pts: [[0, 0, 0, 0, null], [1, 0, 0, 1, 2], [0, 0, 1, 1, 1], [1, 0, 1, 1, 1], [1, 0, 2, 1, 3]] },
    q2: { weeks: [W1, W2], models: [A, B], ents: [{ id: "b1" }],
          pts: [[0, 0, 0, 0, null], [1, 0, 0, 1, 4], [0, 0, 1, 1, 2], [1, 0, 1, 0, null]] },
    q3: { weeks: [W1, W2], models: [A, B], ents: [{ id: "b2" }], pts: [[0, 0, 0, 1, 1], [1, 0, 0, 1, 1]] },
  },
  qres: {
    q1: { week: W2, answers: [{ m: A, status: "ok" }, { m: B, status: "ok" }, { m: X, status: "failed" }] },
    q2: { week: W2, answers: [{ m: A, status: "ok" }, { m: B, status: "ok" }] },
  },
};
ok("추적된 질문만 센다 (q3 은 상위 10 밖)", () => {
  const c = C.brandCells(cat, "b1", [A, B, X]);
  assert.equal(c.tracked, 2);
  assert.deepEqual([c.acc[W2][A].n, c.acc[W2][A].t], [2, 2]);
  assert.deepEqual([c.acc[W1][A].n, c.acc[W1][A].t], [0, 2]);
});
ok("이번 주 실패한 답은 분모에서 뺀다 (X)", () => {
  const c = C.brandCells(cat, "b1", [A, B, X]);
  assert.equal(c.acc[W2] && c.acc[W2][X], undefined);
});
ok("AI별 늘었나·줄었나·비교 불가", () => {
  const mv = C.moveTogether(cat, "b1", [A, B, X], W2, W1);
  const by = Object.fromEntries(mv.per.map(p => [p.m, p]));
  assert.equal(by[A].status, "up");   assert.deepEqual([by[A].prev, by[A].now], [0, 2]);
  assert.equal(by[B].status, "down"); assert.deepEqual([by[B].prev, by[B].now], [2, 1]);
  assert.equal(by[X].status, "na");   // 지난주 기록이 없고 이번 주는 실패 → 짝 없음
  assert.deepEqual([mv.comparable, mv.up, mv.down, mv.na], [2, 1, 1, 1]);
  assert.deepEqual(by[A].newly.map(x => x.slug), ["q1", "q2"]);
  assert.deepEqual(by[B].dropped.map(x => x.slug), ["q2"]);
});
ok("판정 문장: 한 곳만 같은 방향이면 'single'", () => {
  const mv = C.moveTogether(cat, "b1", [A, B, X], W2, W1);
  const v = C.verdict({ rank: 3, prev: 7 }, mv, m => m);
  assert.equal(v.tag, "single");
  assert.match(v.body, /비교할 수 있는 AI 2곳 중 1곳/);
});
ok("판정 문장: 지난주 순위가 없으면 'new', 그대로면 'flat'", () => {
  const mv = C.moveTogether(cat, "b1", [A, B], W2, W1);
  assert.equal(C.verdict({ rank: 5, prev: null }, mv, m => m).tag, "new");
  assert.equal(C.verdict({ rank: 5, prev: 5 }, mv, m => m).tag, "flat");
});
ok("여러 곳이 같은 방향이면 'together'", () => {
  const mv = { per: [{ m: A, status: "up" }, { m: B, status: "up" }, { m: X, status: "down" }], comparable: 3, up: 2, down: 1, same: 0 };
  assert.equal(C.verdict({ rank: 2, prev: 6 }, mv, m => m).tag, "together");
});
ok("추천 AI 수와 갈림 폭", () => {
  const c = C.consensus({ cells: [[32, 8], [32, 0], [0, 0], [32, 16]] });
  assert.deepEqual([c.recommending, c.comparable], [2, 3]);
  assert.equal(c.spread, 0.5);
});
ok("자기 회사 브랜드 알아보기", () => {
  assert.equal(C.isOwnBrand("anthropic/claude-haiku-5.5", "Claude"), true);
  assert.equal(C.isOwnBrand("openai/gpt-6-luna", "ChatGPT"), true);
  assert.equal(C.isOwnBrand("serpapi/google-ai-overview", "Google Gemini"), true);
  assert.equal(C.isOwnBrand("anthropic/claude-haiku-5.5", "ChatGPT"), false);
});

// ---------- 2) 실제 데이터 점검 ----------
console.log("2) data.js 점검 (GenRank API 실응답)");
const raw = fs.readFileSync(new URL("./data.js", import.meta.url), "utf8");
await import("./data.js");
const D = globalThis.GENRANK_DATA;
ok("data.js 에 API 키 모양 문자열이 없다", () => assert.equal(/grk_[A-Za-z0-9]{8,}/.test(raw), false));
ok("출처·수집 시각·AI 패널이 있다", () => {
  assert.equal(D.source, "GenRank.com");
  assert.ok(D.fetched_at && D.models.length >= 3 && D.run && D.run.status);
});
const models = D.models.map(m => m.id);
for (const key of D.showcase) {
  const cat2 = D.categories[key];
  if (!cat2) continue;
  ok(`${cat2.name}: 순위표가 1위부터 차례로`, () => {
    cat2.rankings.rows.forEach((r, i) => i && assert.ok(r.rank >= cat2.rankings.rows[i - 1].rank));
  });
  ok(`${cat2.name}: 질문별 기록에서 센 언급 ≤ matrix 언급 (같은 4주, 질문 일부만 셈)`, () => {
    const surf = cat2.matrix.surfaces.map(s => s.id);
    for (const row of cat2.matrix.rows) {
      const cells = C.brandCells(cat2, row.id, surf);
      surf.forEach((m, i) => {
        let n = 0;
        for (const w of Object.keys(cells.acc)) if (w >= cat2.matrix.window.from_week && w <= cat2.matrix.window.to_week) n += (cells.acc[w][m] || { n: 0 }).n;
        assert.ok(n <= row.cells[i][1], `${row.name} ${m}: ${n} > ${row.cells[i][1]}`);
      });
    }
  });
  ok(`${cat2.name}: 비교한 질문 수 ≤ 추적한 질문 수`, () => {
    for (const r of cat2.rankings.rows.slice(0, 15)) {
      const mv = C.moveTogether(cat2, r.id, models, cat2.rankings.week, cat2.rankings.prev_week);
      for (const p of mv.per) assert.ok(p.paired <= mv.tracked && p.now <= p.paired && p.prev <= p.paired);
      assert.equal(mv.up + mv.down + mv.same + mv.na, models.length);
    }
  });
}
console.log(`\n전부 통과: ${pass}건`);
