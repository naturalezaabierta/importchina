// Edge Function: rate-bs
// Obtiene la tasa oficial USD→VES, la guarda y la devuelve. Solo administradores.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

async function fetchBcv(): Promise<{ rate: number; source: string; date: string }> {
  const sources = [
    {
      url: "https://ve.dolarapi.com/v1/dolares/oficial",
      parse: (d: any) => ({ rate: Number(d?.promedio ?? d?.venta ?? 0), date: d?.fechaActualizacion ?? "" }),
      name: "BCV (dolarapi)",
    },
    {
      url: "https://pydolarve.org/api/v1/dollar?page=bcv",
      parse: (d: any) => ({
        rate: Number(d?.monitors?.bcv?.price ?? 0),
        date: d?.datetime ?? "",
      }),
      name: "BCV (pydolarve)",
    },
  ];

  for (const src of sources) {
    try {
      const res = await fetch(src.url, { headers: { accept: "application/json" } });
      if (!res.ok) continue;
      const data = await res.json();
      const parsed = src.parse(data);
      if (parsed.rate > 0) return { rate: parsed.rate, source: src.name, date: parsed.date };
    } catch {
      // probamos la siguiente fuente
    }
  }
  throw new Error("No se pudo obtener la tasa de ninguna fuente");
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  const auth = req.headers.get("Authorization") ?? "";
  if (!auth) return json({ error: "unauthorized" }, 401);

  const userClient = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_ANON_KEY")!,
    { global: { headers: { Authorization: auth } }, auth: { persistSession: false } },
  );

  const { data: userData } = await userClient.auth.getUser();
  const user = userData?.user;
  if (!user) return json({ error: "unauthorized" }, 401);

  const admin = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    { auth: { persistSession: false } },
  );

  const { data: adm } = await admin.from("admins").select("user_id").eq("user_id", user.id).maybeSingle();
  if (!adm) return json({ error: "forbidden" }, 403);

  try {
    const { rate, source, date } = await fetchBcv();
    const rounded = Math.round(rate * 100) / 100;
    const { error } = await admin
      .from("app_settings")
      .update({
        rate_bs: rounded,
        rate_updated_at: new Date().toISOString(),
        rate_source: source,
      })
      .eq("id", 1);
    if (error) throw error;
    return json({ rate: rounded, source, date });
  } catch (err) {
    return json({ error: "rate_unavailable", message: (err as Error).message }, 502);
  }
});
