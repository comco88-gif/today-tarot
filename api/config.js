// GET /api/config — 브라우저가 로그인(Supabase)에 쓸 공개 설정을 준다. 로그인은 필수라, 설정이 없으면 앱이 로그인 준비 안내를 띄운다.
// 주소와 공개용 키(anon 또는 publishable)는 페이지에 나가도 되는 값이다. service_role / secret 키는 절대 쓰지 말 것.
// Supabase 연결 화면이 보여 주는 NEXT_PUBLIC_… 이름으로 넣어도 읽는다.
// LOGIN_PROVIDERS: 보여줄 로그인 버튼 (쉼표로 구분, 기본 "google"). 예: "google,kakao"
const KNOWN = ["google", "kakao"];
export const supabaseEnv = () => ({
  url: (() => { const v = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "").trim(); try { return v ? new URL(v).origin : ""; } catch { return "bad"; } })(), // 뒤에 /rest/v1 등이 붙어도 주소만 쓴다
  key: cleanKey(process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || ""),
});
// 복사할 때 딸려 온 보이지 않는 문자(공백·제로폭 문자·따옴표 등)를 뺀다. 키는 ASCII라 이런 문자가 있으면 브라우저가 헤더로 못 보낸다.
// 키 앞뒤에 이름표·괄호 같은 글이 붙어 있어도 키 모양(sb_publishable_… 또는 eyJ…로 시작하는 anon 키)만 골라낸다.
function cleanKey(v) {
  const s = String(v).replace(/[^\x21-\x7E]/g, "");
  const m = s.match(/sb_publishable_[A-Za-z0-9_-]+|sb_secret_[A-Za-z0-9_-]+|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/);
  return m ? m[0] : s.replace(/^["'`]+|["'`]+$/g, "");
}
export default function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  const { url, key } = supabaseEnv();
  if (!url || !key) return res.status(200).json({ error: "not_configured", missing: [!url && "SUPABASE_URL", !key && "SUPABASE_ANON_KEY"].filter(Boolean) });
  if (!/^https?:\/\//.test(url)) return res.status(200).json({ error: "bad_url" });
  if (key.length < 30) return res.status(200).json({ error: "short_key", length: key.length }); // 키가 잘려 있음(예: 가려진 ●●● 부분을 복사함)
  if (/^sb_secret_/.test(key) || /service_role/.test(key)) return res.status(200).json({ error: "secret_key" }); // 비밀 키를 잘못 넣은 경우 내보내지 않는다
  const providers = (process.env.LOGIN_PROVIDERS || "google").split(",").map(s => s.trim().toLowerCase()).filter(p => KNOWN.includes(p));
  res.status(200).json({ url, key, providers: providers.length ? providers : ["google"] });
}
