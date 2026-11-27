// Repassador (Cloudflare Worker) para a API de chaves de voo da DJI.
// A API da DJI não aceita chamadas diretas de páginas web (CORS); este Worker
// recebe o pedido do app, acrescenta a sua API key (guardada como segredo) e devolve a resposta.
//
// Variáveis no painel da Cloudflare (Settings > Variables and Secrets):
//   DJI_API_KEY      (Secret)  -> a "SDK key" do seu app em developer.dji.com
//   ALLOWED_ORIGINS  (Text)    -> https://gabrielgordin.github.io   (separe vários com vírgula)

const DJI_ENDPOINT = "https://dev.dji.com/openapi/v1/flight-records/keychains";

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    const allowed = (env.ALLOWED_ORIGINS || "https://gabrielgordin.github.io")
      .split(",").map((s) => s.trim()).filter(Boolean);
    const okOrigin = allowed.includes(origin);
    const cors = {
      "Access-Control-Allow-Origin": okOrigin ? origin : allowed[0],
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Max-Age": "86400",
      Vary: "Origin",
    };
    const json = (obj, status = 200) =>
      new Response(JSON.stringify(obj), { status, headers: { ...cors, "Content-Type": "application/json" } });

    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (request.method !== "POST") return json({ error: "Use POST. Repassador de chaves DJI funcionando." }, 405);
    if (!okOrigin) return json({ error: "Origem não autorizada: " + (origin || "(nenhuma)") }, 403);
    if (!env.DJI_API_KEY) return json({ error: "DJI_API_KEY não configurada no Worker." }, 500);

    const body = await request.text();
    if (body.length > 200000 || !body.includes("keychainsArray")) return json({ error: "Pedido inválido." }, 400);

    const r = await fetch(DJI_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Api-Key": env.DJI_API_KEY },
      body,
    });
    return new Response(await r.text(), { status: r.status, headers: { ...cors, "Content-Type": "application/json" } });
  },
};
