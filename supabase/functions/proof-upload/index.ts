// Edge Function: proof-upload
// Emite una URL firmada para subir el comprobante de un pedido concreto.
// Evita que cualquiera pueda escribir en el bucket privado.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const EXT = new Set(["jpg", "jpeg", "png", "webp", "pdf"]);

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  let payload: { token?: string; code?: string; email?: string; ext?: string };
  try {
    payload = await req.json();
  } catch {
    return json({ error: "invalid_json" }, 400);
  }

  const ext = String(payload.ext ?? "jpg").toLowerCase();
  if (!EXT.has(ext)) return json({ error: "invalid_type" }, 400);
  if (!payload.token && !(payload.code && payload.email)) return json({ error: "missing_token" }, 400);

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    { auth: { persistSession: false } },
  );

  let query = supabase.from("orders").select("id, status").limit(1);
  if (payload.token) query = query.eq("access_token", payload.token);
  else query = query.ilike("code", payload.code!.trim()).ilike("email", payload.email!.trim());

  const { data: rows } = await query;
  const order = rows?.[0];

  if (!order) return json({ error: "not_found" }, 404);
  if (["approved", "rejected", "expired"].includes(order.status)) {
    return json({ error: "order_closed" }, 409);
  }

  const path = `${crypto.randomUUID()}.${ext}`;
  const { data, error } = await supabase.storage.from("proofs").createSignedUploadUrl(path);
  if (error) return json({ error: "storage_error", message: error.message }, 500);

  return json({ path, token: data.token, signed_url: data.signedUrl });
});
