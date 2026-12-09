// Edge Function: get-download
// Entrega un enlace firmado y temporal al PDF cuando el pedido está aprobado.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });

const MAX_DOWNLOADS = 30;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  let payload: { token?: string; code?: string; email?: string };
  try {
    payload = await req.json();
  } catch {
    return json({ error: "invalid_json" }, 400);
  }

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    { auth: { persistSession: false } },
  );

  let query = supabase.from("orders").select("*").limit(1);
  if (payload.token) {
    query = query.eq("access_token", payload.token);
  } else if (payload.code && payload.email) {
    query = query.ilike("code", payload.code.trim()).ilike("email", payload.email.trim());
  } else {
    return json({ error: "missing_credentials" }, 400);
  }

  const { data: rows, error } = await query;
  if (error) return json({ error: "db_error", message: error.message }, 500);
  const order = rows?.[0];
  if (!order) return json({ error: "not_found", message: "Pedido no encontrado." }, 404);

  if (order.status !== "approved") {
    return json({ error: "not_paid", status: order.status, message: "El pago aún no está confirmado." }, 403);
  }
  if ((order.download_count ?? 0) >= MAX_DOWNLOADS) {
    return json({ error: "limit_reached", message: "Se alcanzó el límite de descargas. Escríbenos por WhatsApp." }, 429);
  }

  // Archivo del producto: variables de entorno o primer PDF del bucket privado.
  const bucket = Deno.env.get("PRODUCT_BUCKET") ?? "product";
  let filePath = Deno.env.get("PRODUCT_FILE") ?? "";

  if (!filePath) {
    const list = await supabase.storage.from(bucket).list("", { limit: 20 });
    if (list.error) return json({ error: "storage_error", message: list.error.message }, 500);
    const pdf = (list.data ?? []).find((f) => f.name.toLowerCase().endsWith(".pdf"));
    if (!pdf) return json({ error: "product_missing", message: "El PDF no está cargado." }, 503);
    filePath = pdf.name;
  }

  const signed = await supabase.storage.from(bucket).createSignedUrl(filePath, 300, {
    download: "China-Freight-Secrets.pdf",
  });
  if (signed.error) return json({ error: "sign_error", message: signed.error.message }, 500);

  await supabase
    .from("orders")
    .update({
      download_count: (order.download_count ?? 0) + 1,
      last_download_at: new Date().toISOString(),
    })
    .eq("id", order.id);

  return json({ url: signed.data.signedUrl, expires_in: 300 });
});
