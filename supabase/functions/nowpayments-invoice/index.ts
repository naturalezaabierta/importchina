// Edge Function: nowpayments-invoice
// Crea la factura de NOWPayments para un pedido cripto y devuelve la URL de pago.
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

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  const apiKey = Deno.env.get("NOWPAYMENTS_API_KEY");
  if (!apiKey) {
    return json({ error: "gateway_not_configured", message: "La pasarela cripto no está configurada." }, 503);
  }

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
  if (payload.token) query = query.eq("access_token", payload.token);
  else if (payload.code && payload.email) query = query.ilike("code", payload.code).ilike("email", payload.email);
  else return json({ error: "missing_credentials" }, 400);

  const { data: rows, error } = await query;
  if (error) return json({ error: "db_error", message: error.message }, 500);
  const order = rows?.[0];
  if (!order) return json({ error: "not_found" }, 404);
  if (order.method !== "crypto") return json({ error: "not_crypto_order" }, 400);
  if (order.status === "approved") return json({ error: "already_paid" }, 409);
  if (order.crypto_invoice_url) return json({ invoice_url: order.crypto_invoice_url, reused: true });

  const origin = req.headers.get("origin") ?? Deno.env.get("SITE_URL") ?? "";
  const backUrl = origin ? `${origin.replace(/\/$/, "")}/pedido.html?t=${order.access_token}` : undefined;

  const body: Record<string, unknown> = {
    price_amount: Number(order.amount_usd),
    price_currency: "usd",
    order_id: order.code,
    order_description: "China Freight Secrets - Guía PDF",
    ipn_callback_url: `${Deno.env.get("SUPABASE_URL")}/functions/v1/nowpayments-webhook`,
    success_url: backUrl,
    cancel_url: backUrl,
  };

  const res = await fetch("https://api.nowpayments.io/v1/invoice", {
    method: "POST",
    headers: { "x-api-key": apiKey, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.invoice_url) {
    return json(
      { error: "gateway_error", message: data?.message ?? "NOWPayments rechazó la solicitud.", details: data },
      502,
    );
  }

  await supabase
    .from("orders")
    .update({
      crypto_invoice_id: String(data.id ?? ""),
      crypto_invoice_url: data.invoice_url,
      crypto_status: "waiting",
      crypto_currency: data.pay_currency ?? null,
      crypto_amount: data.pay_amount ?? null,
    })
    .eq("id", order.id);

  await supabase.from("order_events").insert({
    order_id: order.id,
    type: "crypto_invoice",
    message: "Factura cripto creada en NOWPayments",
    actor: "system",
  });

  return json({ invoice_url: data.invoice_url, invoice_id: data.id ?? null });
});
