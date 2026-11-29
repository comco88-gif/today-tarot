// POST /api/reading — 카드로 AI 풀이를 만든다(Claude API).
// 키는 Vercel 환경변수 ANTHROPIC_API_KEY에서만 읽는다(SDK가 자동으로 읽음). 코드·저장소에 넣지 말 것.
// 응답은 NDJSON 스트림: 글이 만들어지는 대로 {"t":"조각"} 줄을 보내고, 끝나면 {"done":true},
// 도중에 실패하면 {"error":"코드"}. 시작 전에 실패하면 일반 JSON {"error":"코드"} + 상태 코드.
import Anthropic from "@anthropic-ai/sdk";
import { validate, buildPrompt, validateFollowup, buildFollowupPrompt, validateWeekly, buildWeeklyPrompt } from "./_lib.js";
import { supabaseEnv } from "./config.js";

const MODEL = process.env.CLAUDE_MODEL || "claude-sonnet-5-5";
const FIRST_TEXT_MS = 45000;   // 이 시간 안에 첫 글자가 안 오면 "AI가 바빠요" (먼저 생각하고 쓰기 시작하므로 여유를 둔다)
const TOTAL_MS = 85000;        // 전체 제한 (vercel.json maxDuration 90초 안쪽)

// 로그인(Supabase)은 필수: 로그인한 사람만, 하루 AI_DAILY_LIMIT번까지 풀이를 받는다.
const { url: SB_URL, key: SB_KEY } = supabaseEnv();
const DAILY = Number(process.env.AI_DAILY_LIMIT) || 3;

// 로그인 확인 + 오늘 횟수 1 올리기를 한 번에(supabase/schema.sql의 use_ai_quota). 문제없으면 null.
async function checkLogin(req) {
  if (!SB_URL || !SB_KEY) return "login_unavailable"; // 설정이 없으면 막는다 (로그인 필수)
  const auth = req.headers?.authorization || "";
  if (!/^Bearer \S+$/.test(auth)) return "login";
  try {
    const r = await fetch(`${SB_URL}/rest/v1/rpc/use_ai_quota`, {
      method: "POST",
      headers: { apikey: SB_KEY, Authorization: auth, "Content-Type": "application/json" },
      body: JSON.stringify({ max_per_day: DAILY }),
      signal: AbortSignal.timeout(8000),
    });
    if (r.status === 401 || r.status === 403) return "login";
    if (!r.ok) { console.error("quota check", r.status, (await r.text().catch(() => "")).slice(0, 200)); return "ai_error"; }
    return (await r.json()) === true ? null : "daily_limit";
  } catch (e) {
    console.error("quota check failed", e?.name, e?.message);
    return "ai_error";
  }
}

// 과부하·일시 오류는 SDK가 1번 자동 재시도한다.
// 값에 따옴표·공백·"ANTHROPIC_API_KEY=" 같은 글자가 붙어 있어도 키 부분(sk-ant-…)만 쓴다.
export const anthropicKey = () => { const v = String(process.env.ANTHROPIC_API_KEY || "").replace(/[^\x21-\x7E]/g, ""); const m = v.match(/sk-ant-[A-Za-z0-9]+-[A-Za-z0-9_-]+/); return m ? m[0] : v.replace(/^["'`]+|["'`]+$/g, ""); };
const API_KEY = anthropicKey();
// 다른 환경변수(ANTHROPIC_BASE_URL·ANTHROPIC_AUTH_TOKEN 등)가 끼어들지 않게 주소와 인증을 고정한다.
export const makeClient = (opts = {}) => new Anthropic({ apiKey: API_KEY, authToken: null, baseURL: process.env.ANTHROPIC_TEST_BASE_URL || "https://api.anthropic.com", ...opts });
const client = API_KEY ? makeClient({ maxRetries: 1 }) : null;

function errorCode(e) {
  if (e instanceof Anthropic.AuthenticationError) return "bad_key";     // 키가 틀렸거나 지워짐 (sk-ant-api03-… 이어야 함)
  if (e instanceof Anthropic.PermissionDeniedError) return "no_access"; // 키는 맞지만 이 모델·기능 권한이 없음
  if (e instanceof Anthropic.NotFoundError) return "no_model";          // CLAUDE_MODEL 이름이 틀림
  if (e instanceof Anthropic.RateLimitError) return "rate_limited";
  if (e instanceof Anthropic.InternalServerError) return "busy"; // 500·503·529(과부하)
  if (e instanceof Anthropic.APIUserAbortError || e instanceof Anthropic.APIConnectionTimeoutError) return "timeout";
  if (e instanceof Anthropic.APIError && e.status === 402) return "rate_limited"; // 크레딧 부족
  return "ai_error";
}
const STATUS = { bad_key: 503, no_access: 503, no_model: 503, login_unavailable: 503, login: 401, daily_limit: 429, no_key: 503, rate_limited: 429, busy: 503, timeout: 504, ai_error: 502, refused: 502, empty: 502 };

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return res.status(405).json({ error: "method" });
  if (!client) return res.status(503).json({ error: "no_key" });

  let body = req.body;
  if (typeof body === "string") { try { body = JSON.parse(body); } catch { body = null; } }
  // mode: 없으면 카드 풀이, "followup"은 한 가지 더 묻기, "weekly"는 주간 돌아보기. 모두 하루 횟수에 들어간다.
  const mode = body?.mode || "reading";
  const bad = mode === "followup" ? validateFollowup(body) : mode === "weekly" ? validateWeekly(body) : mode === "reading" ? validate(body) : "bad mode";
  if (bad) return res.status(400).json({ error: bad });
  const denied = await checkLogin(req);
  if (denied) return res.status(STATUS[denied]).json({ error: denied, ...(denied === "daily_limit" ? { limit: DAILY } : {}) });

  const card = d => ({ c: d.c, rev: d.rev });
  const base = b => ({ topic: b.topic, type: b.type, question: b.question.trim(), date: b.date, cards: b.cards.map(card) });
  const { system, user } =
    mode === "followup" ? buildFollowupPrompt({ ...base(body), reading: body.reading, history: body.history.map(h => ({ q: h.q.trim(), a: h.a })), ask: body.ask.trim() })
    : mode === "weekly" ? buildWeeklyPrompt({ week: body.week, items: body.items.map(it => ({ ...base(it), memo: (it.memo || "").trim() })) })
    : buildPrompt(base(body));

  const stream = client.beta.messages.stream({
    model: MODEL,
    max_tokens: 16000,
    // 쓰기 전에 고민·카드·자리를 엮어 생각하게 한다(적응형 thinking). medium: 품질과 속도의 균형.
    thinking: { type: "adaptive" },
    output_config: { effort: "medium" },
    // 안전 분류기가 거절하면 서버에서 다른 모델로 한 번 더 시도한다.
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    system,
    messages: [{ role: "user", content: user }],
  });

  let started = false, closed = false, text = "";
  const firstTimer = setTimeout(() => { if (!started) stream.abort(); }, FIRST_TEXT_MS);
  const totalTimer = setTimeout(() => stream.abort(), TOTAL_MS);
  res.on?.("close", () => { if (!res.writableEnded) { closed = true; stream.abort(); } });
  const send = obj => { if (!closed) res.write(JSON.stringify(obj) + "\n"); };

  try {
    for await (const ev of stream) {
      if (ev.type === "content_block_delta" && ev.delta.type === "text_delta" && ev.delta.text) {
        if (!started) {
          started = true;
          res.writeHead(200, { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store", "X-Accel-Buffering": "no" });
        }
        text += ev.delta.text;
        send({ t: ev.delta.text });
      }
    }
    const msg = await stream.finalMessage();
    let code = null;
    if (msg.stop_reason === "refusal") code = "refused";
    else if (!text.trim()) code = "empty";
    if (code) {
      console.error("claude", code, msg.stop_details?.category ?? "");
      if (!started) return res.status(STATUS[code]).json({ error: code });
      send({ error: code });
    } else {
      send({ done: true });
    }
    return res.end();
  } catch (e) {
    if (closed) return;
    const code = errorCode(e);
    console.error("claude error", code, e?.status ?? "", e?.message ?? e);
    if (!started) return res.status(STATUS[code]).json({ error: code });
    send({ error: code });
    return res.end();
  } finally {
    clearTimeout(firstTimer); clearTimeout(totalTimer);
  }
}
