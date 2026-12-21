/* fetch.mjs — GenRank.com API v2 에서 화면에 쓸 데이터를 받아 data.js 로 저장한다.

   실행:  GENRANK_API_KEY=grk_... node fetch.mjs
   - Node 18 이상, 외부 패키지 없음 (내장 fetch).
   - 키는 환경변수로만 받는다. 파일·로그 어디에도 쓰지 않는다.
   - 분당 한도를 넘지 않게 호출 사이를 띄우고, 429·503 이면 Retry-After 만큼 기다린다.
   - 하루·한 달 한도가 바닥나면 거기서 멈추고, 못 받은 카테고리는 이전 data.js 의 값을 그대로 둔다
     (그 카테고리에는 fresh:false 와 이전 수집 시각이 남는다).
   - 키가 없으면 아무것도 부르지 않고 기존 data.js 를 그대로 둔다 (GitHub Actions 에 키를 안 넣었을 때).

   쓰는 API (전부 GET, language=ko):
     /runs, /models, /categories                         — 측정 주차·AI 패널·전체 카테고리 목록
     /categories/{key}/rankings | matrix | history | questions
     /questions/{slug}/history   — 질문별·AI별·주별 언급 여부와 순위 (상위 10개 브랜드)
     /questions/{slug}/results   — 이번 주 AI별 답변 원문과 거기서 뽑힌 브랜드 순서
*/
import fs from "node:fs";

const BASE = "https://www.genrank.com/api/v2";
const LANG = "ko";
const KEY = process.env.GENRANK_API_KEY || "";
const GAP_MS = Number(process.env.GR_GAP_MS || 2200);   // 분당 30건 한도 → 2.2초 간격이면 27건
const OUT = new URL("./data.js", import.meta.url);

// 자세히 보여 줄 카테고리 (키는 /categories 의 key). 늘리면 호출 수가 카테고리당 약 4 + 질문 수×2 건 늘어난다.
export const SHOWCASE = [
  "software-ai-assistants",
  "products-food-coffee",
  "products-electronics-phones",
  "services-financial-banks",
  "products-food-instant",
  "software-ecommerce-shopping",
  "products-electronics-computers",
  "services-travel-airlines",
];

const sleep = ms => new Promise(r => setTimeout(r, ms));
class QuotaError extends Error {}

let calls = 0;
let quota = { day: null, month: null };
const staleSeen = [];

async function get(path, params = {}) {
  const url = new URL(BASE + path);
  url.searchParams.set("language", LANG);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
  for (let attempt = 0; attempt < 4; attempt++) {
    await sleep(GAP_MS);
    const r = await fetch(url, { headers: { Authorization: `Bearer ${KEY}`, Accept: "application/json" } });
    calls++;
    quota = { day: r.headers.get("x-quota-remaining"), month: r.headers.get("x-quota-month-remaining") };
    if (r.status === 429 || r.status === 503) {
      const body = await r.json().catch(() => ({}));
      if (body.code === "QUOTA_EXCEEDED") throw new QuotaError(body.error || "quota exceeded");
      const wait = Number(r.headers.get("retry-after") || 30);
      console.log(`  ${r.status} ${body.code || ""} — ${wait}초 기다림`);
      await sleep(Math.min(wait, 120) * 1000);
      continue;
    }
    if (!r.ok) {
      const body = await r.json().catch(() => ({}));
      throw new Error(`${r.status} ${body.code || ""} ${path}`);
    }
    const stale = r.headers.get("x-genrank-stale");
    if (stale) staleSeen.push({ path, at: stale });
    return r.json();
  }
  throw new Error(`재시도 끝 ${path}`);
}

function readPrevious() {
  try {
    const txt = fs.readFileSync(OUT, "utf8");
    return JSON.parse(txt.slice(txt.indexOf("{"), txt.lastIndexOf("}") + 1));
  } catch { return null; }
}

// ---------- 모양 줄이기 (화면이 쓰는 것만) ----------
const shortModel = m => ({ id: m.model_id, name: m.name, provider: m.provider, weight: m.weight });

function shapeCategoryList(body) {
  return body.categories.map(c => ({
    k: c.key, n: c.name_ko, l: c.level, p: c.parent_key, q: c.questions, b: c.brands,
    top: (c.leaders || []).map(x => x.name),
  }));
}

function shapeQuestionHistory(body) {
  const ents = body.entities.map(e => ({ id: e.id, name: e.name }));
  const idx = new Map(ents.map((e, i) => [e.id, i]));
  const weeks = [...new Set(body.points.map(p => p.week_start))].sort();
  const models = [...new Set(body.points.map(p => p.model_id).filter(Boolean))].sort();
  // 점 하나 = [주 번호, 브랜드 번호, AI 번호, 언급 1/0, 순위|null]
  const pts = body.points.filter(p => p.model_id && idx.has(p.entity_id)).map(p => [
    weeks.indexOf(p.week_start), idx.get(p.entity_id), models.indexOf(p.model_id), p.mentioned ? 1 : 0, p.rank ?? null,
  ]);
  return { weeks, models, ents, pts };
}

function shapeQuestionResults(body) {
  return {
    week: body.week_start,
    v: body.methodology_version,
    answers: (body.responses || []).map(r => ({
      m: r.model_id,
      status: r.status,
      at: r.measured_at,
      text: r.response_text || "",
      ents: (r.entities || []).map(e => [e.rank, e.name, e.id]),
      cites: (r.citations || []).length,
      domains: [...new Set((r.citations || []).map(c => c.domain).filter(Boolean))].slice(0, 5),
    })),
  };
}

async function fetchCategory(key) {
  const detail = await get(`/categories/${key}`);
  const rk = await get(`/categories/${key}/rankings`, { limit: 30 });
  const mx = await get(`/categories/${key}/matrix`, { limit: 15 });
  const hs = await get(`/categories/${key}/history`, { weeks: 8, top: 10 });
  const qs = await get(`/categories/${key}/questions`, { limit: 200 });
  const active = qs.questions.filter(q => q.status === "active" && !q.region_id);

  const cat = {
    key,
    name: detail.category.name_ko,
    path: (detail.ancestors || []).map(a => a.name_ko),
    fetched_at: new Date().toISOString(),
    fresh: true,
    rankings: {
      week: rk.week_start, prev_week: rk.previous_week, v: rk.methodology_version, total: rk.total,
      rows: rk.rankings.map(r => ({ id: r.id, name: r.name, rank: r.rank, prev: r.previous_rank, score: r.score })),
    },
    matrix: {
      window: mx.window,
      surfaces: mx.surfaces.map(s => ({ id: s.model_id, name: s.name, role: s.role, weight: s.weight })),
      rows: mx.rows.map(r => ({ id: r.id, name: r.name, rank: r.rank, cells: r.cells.map(c => [c.trials, c.mentions]) })),
    },
    history: {
      weeks: hs.weeks.map(w => [w.week_start, w.methodology_version]),
      ents: hs.entities.map(e => ({ id: e.id, name: e.name, now: e.current_rank })),
      pts: hs.points.map(p => [p.week_start, p.entity_id, p.rank]),
    },
    questions: active.map(q => ({ slug: q.slug, text: q.text, intent: q.intent })),
    qhist: {},
    qres: {},
  };
  for (const q of active) {
    cat.qhist[q.slug] = shapeQuestionHistory(await get(`/questions/${q.slug}/history`, { weeks: 4 }));
    cat.qres[q.slug] = shapeQuestionResults(await get(`/questions/${q.slug}/results`));
  }
  return cat;
}

async function main() {
  if (!KEY) {
    console.log("GENRANK_API_KEY 가 없어 아무것도 부르지 않았습니다. 기존 data.js 를 그대로 씁니다.");
    return;
  }
  const prev = readPrevious();
  const started = new Date().toISOString();
  const runs = await get("/runs", { weeks: 4 });
  const models = await get("/models");
  const cats = await get("/categories");

  const out = {
    source: "GenRank.com",
    source_note: "Source: GenRank.com — https://www.genrank.com",
    api_version: cats.meta?.api_version || "v2",
    fetched_at: started,
    run: runs.runs.find(r => r.scope === "national") || null,
    runs: runs.runs.map(r => ({ week: r.week_start, scope: r.scope, status: r.status, done: r.completed_at })),
    models: models.models.map(shortModel),
    retired: (models.retired || []).map(m => ({ id: m.model_id, name: m.name })),
    methodology: cats.meta?.methodology_version || null,
    all_categories: shapeCategoryList(cats),
    showcase: SHOWCASE,
    categories: {},
    calls: 0,
    quota_left: null,
    stale: [],
    errors: [],
  };

  let stop = false;
  for (const key of SHOWCASE) {
    if (stop) {
      if (prev?.categories?.[key]) out.categories[key] = { ...prev.categories[key], fresh: false };
      continue;
    }
    try {
      console.log(`카테고리 ${key} …`);
      out.categories[key] = await fetchCategory(key);
    } catch (e) {
      out.errors.push({ key, error: String(e.message || e) });
      console.log(`  실패: ${e.message}`);
      if (prev?.categories?.[key]) out.categories[key] = { ...prev.categories[key], fresh: false };
      if (e instanceof QuotaError) stop = true;
    }
  }
  out.calls = calls;
  out.quota_left = quota;
  out.stale = staleSeen;

  const tmp = new URL("./data.js.tmp", import.meta.url);
  fs.writeFileSync(tmp, "// fetch.mjs 가 GenRank.com API 응답으로 만든 파일입니다. 직접 고치지 마세요. Source: GenRank.com\n"
    + "globalThis.GENRANK_DATA = " + JSON.stringify(out) + ";\n", "utf8");
  fs.renameSync(tmp, OUT);
  const fresh = Object.values(out.categories).filter(c => c.fresh).length;
  console.log(`끝: API 호출 ${calls}건, 새로 받은 카테고리 ${fresh}/${SHOWCASE.length}, 오늘 남은 호출 ${quota.day ?? "?"}`);
}

main().catch(e => { console.error("중단:", e.message); process.exit(1); });
