// GET /api/health — 설정 점검용. 비밀 값은 절대 내보내지 않고, 있는지·모양이 맞는지·실제로 통하는지만 알려 준다.
import Anthropic from "@anthropic-ai/sdk";
import { supabaseEnv } from "./config.js";
import { anthropicKey, makeClient } from "./reading.js";

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  const raw = process.env.ANTHROPIC_API_KEY || "";
  const key = anthropicKey();
  const model = process.env.CLAUDE_MODEL || "claude-sonnet-5-5";
  const ai = {
    키_있음: !!key,
    키_모양: !key ? "없음" : /^sk-ant-(api\d\d|usr)-/.test(key) ? "정상(" + key.slice(0, 10) + "…)" : /^sk-ant-admin/.test(key) ? "관리자(Admin) 키라 풀이에 못 씀 — 일반 API 키가 필요" : "API 키 모양이 아님 (" + key.slice(0, 10).replace(/[^\w-]/g, "?") + "…)",
    키_끝_4자리: key ? key.slice(-4) : "",  // Claude Console의 API Keys 목록에 보이는 끝자리와 비교용
    키_길이: key.length,
    다른_ANTHROPIC_변수: Object.keys(process.env).filter(k => /^ANTHROPIC_/.test(k) && k !== "ANTHROPIC_API_KEY"),
    다른_글자_섞임: raw.trim() !== key,
    모델: model,
  };
  if (key) {
    try {
      const m = await makeClient({ maxRetries: 0, timeout: 8000 }).models.retrieve(model);
      ai.연결_확인 = "성공 (" + (m.display_name || m.id) + ")";
    } catch (e) {
      ai.연결_확인 = e instanceof Anthropic.AuthenticationError ? "실패: 키가 틀렸거나 삭제됨 (401)"
        : e instanceof Anthropic.PermissionDeniedError ? "실패: 권한 없음 (403)"
        : e instanceof Anthropic.NotFoundError ? "실패: 모델 이름이 틀림 (404)"
        : "실패: " + (e?.status || e?.name || "알 수 없음");
    }
  }
  const sb = supabaseEnv();
  res.status(200).json({
    AI: ai,
    로그인: { 주소: sb.url || "없음", 키_길이: sb.key.length, 버튼: (process.env.LOGIN_PROVIDERS || "google") },
    하루_AI_횟수: Number(process.env.AI_DAILY_LIMIT) || 20,
  });
}
