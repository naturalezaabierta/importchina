// Edge Function: nowpayments-webhook
// Recibe el IPN de NOWPayments, verifica la firma y actualiza el pedido.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function sortDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortDeep);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = sortDeep((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

async function hmacSha512Hex(secret: string, message: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-512" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(message));
  return Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  const raw = await req.text();
  let payload: Record<string, any>;
  try {
    payload = JSON.parse(raw);
  } catch {
    return json({ error: "invalid_json" }, 400);
  }

  const secret = Deno.env.get("NOWPAYMENTS_IPN_SECRET");
  const signature = req.headers.get("x-nowpayments-sig") ?? "";
  let verified = false;

  if (secret && signature) {
    const expected = await hmacSha512Hex(secret, JSON.stringify(sortDeep(payload)));
    verified = signature.toLowerCase() === expected.toLowerCase();
  }

  // Respaldo: si la firma no coincide (por ejemplo, secreto IPN rotado),
  // se confirma el pago consultando la API de NOWPayments con nuestra clave.
  if (!verified && payload.payment_id) {
    const apiKey = Deno.env.get("NOWPAYMENTS_API_KEY");
    if (apiKey) {
      try {
        const res = await fetch(`https://api.nowpayments.io/v1/payment/${payload.payment_id}`, {
          headers: { "x-api-key": apiKey },
        });
        if (res.ok) {
          const real = await res.json();
          if (String(real.order_id) === String(payload.order_id)) {
            payload = { ...payload, ...real };
            verified = true;
          }
        }
      } catch {
        // sin respaldo disponible
      }
    }
  }

  if (!verified) return json({ error: "invalid_signature" }, 401);

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    { auth: { persistSession: false } },
  );

  const orderCode = String(payload.order_id ?? "").trim();
  if (!orderCode) return json({ ok: true, ignored: "no_order_id" });

  const { data: rows } = await supabase.from("orders").select("*").eq("code", orderCode).limit(1);
  const order = rows?.[0];
  if (!order) return json({ ok: true, ignored: "order_not_found" });

  const paymentStatus = String(payload.payment_status ?? "").toLowerCase();
  const paid = ["finished", "confirmed"].includes(paymentStatus);

  const patch: Record<string, unknown> = {
    crypto_status: paymentStatus,
    crypto_amount: payload.actually_paid ?? payload.price_amount ?? order.crypto_amount,
    crypto_currency: payload.pay_currency ?? order.crypto_currency,
  };

  if (paid) {
    patch.status = "approved";
    patch.approved_at = order.approved_at ?? new Date().toISOString();
  } else if (["failed", "refunded", "expired"].includes(paymentStatus) && order.status !== "approved") {
    patch.status = "expired";
  }

  await supabase.from("orders").update(patch).eq("id", order.id);

  // Si el pago cripto confirma, envía el correo con el enlace de descarga.
  if (paid) {
    try {
      const { data: settings } = await supabase
        .from("app_settings")
        .select("email_enabled")
        .eq("id", 1)
        .maybeSingle();
      if (settings?.email_enabled) {
        await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/send-delivery`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}`,
          },
          body: JSON.stringify({ order_id: order.id }),
        });
      }
    } catch {
      // el correo se puede reenviar desde el panel
    }
  }

  await supabase.from("order_events").insert({
    order_id: order.id,
    type: `crypto_${paymentStatus || "update"}`,
    message: paid
      ? "Pago cripto confirmado por NOWPayments"
      : `Estado cripto: ${paymentStatus || "sin estado"}`,
    actor: "nowpayments",
  });

  return json({ ok: true });
});
