// Edge Function: send-delivery
// Envía por correo el enlace de descarga cuando el pedido queda aprobado.
// Proveedores: Brevo (BREVO_API_KEY), Resend (RESEND_API_KEY) o SMTP tipo Gmail.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const BRAND = "China Freight Secrets";

function template(o: Record<string, any>, url: string, siteUrl: string, wa: string) {
  const amount = o.method === "pago_movil" && o.amount_bs
    ? `Bs ${Number(o.amount_bs).toLocaleString("es-VE", { minimumFractionDigits: 2 })}`
    : `US$${Number(o.amount_usd).toFixed(2)}`;

  return `<!doctype html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f4f7fb;font-family:Inter,Arial,Helvetica,sans-serif;color:#15243a">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f7fb;padding:24px 12px">
 <tr><td align="center">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:14px;overflow:hidden;border:1px solid #e3eaf2">
   <tr><td style="background:#071b3b;padding:22px 26px">
     <div style="color:#ffffff;font-size:15px;font-weight:800;letter-spacing:.06em">CHINA <span style="color:#ffc928">FREIGHT</span> SECRETS</div>
   </td></tr>
   <tr><td style="padding:28px 26px 8px">
     <div style="font-size:13px;color:#16835d;font-weight:800;text-transform:uppercase;letter-spacing:.08em">Pago confirmado</div>
     <h1 style="margin:8px 0 6px;font-size:24px;line-height:1.2;letter-spacing:-.02em">Tu guía está lista, ${escapeHtml(o.buyer_name)}</h1>
     <p style="margin:0 0 16px;color:#637187;font-size:15px;line-height:1.6">
       Verificamos tu pago del pedido <b style="color:#15243a">${escapeHtml(o.code)}</b> (${amount}) y ya puedes descargar el PDF.
     </p>
     <table role="presentation" cellpadding="0" cellspacing="0" style="margin:22px 0 8px"><tr><td style="border-radius:10px;background:#ffc928">
       <a href="${url}" style="display:inline-block;padding:15px 26px;font-size:15px;font-weight:900;color:#071b3b;text-decoration:none;border-radius:10px">DESCARGAR MI GUÍA (PDF)</a>
     </td></tr></table>
     <p style="margin:8px 0 0;color:#8a97a8;font-size:12px">Si el botón no funciona, copia este enlace en tu navegador:<br>
       <span style="word-break:break-all;color:#0874cf">${url}</span></p>
     <p style="margin:16px 0 0;color:#8a97a8;font-size:12px">El enlace es personal y vence en 7 días. Puedes volver a tu pedido cuando quieras en
       <a href="${siteUrl}/pedido.html?t=${o.access_token}" style="color:#0874cf">${siteUrl}/pedido.html</a>.</p>
   </td></tr>
   <tr><td style="padding:18px 26px 26px">
     <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-top:1px solid #eef2f7;padding-top:14px">
      <tr><td style="font-size:12px;color:#8a97a8;line-height:1.6">
        ¿Problemas con la descarga? Escríbenos por
        <a href="https://wa.me/${wa.replace(/\D/g, "")}?text=Hola%2C%20mi%20pedido%20${encodeURIComponent(o.code)}" style="color:#0874cf">WhatsApp</a>
        con tu código de pedido.<br>
        ${BRAND} · La guía del importador inteligente.
      </td></tr>
     </table>
   </td></tr>
  </table>
 </td></tr>
</table>
</body></html>`;
}

function escapeHtml(s: unknown) {
  return String(s ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));
}

async function sendBrevo(key: string, from: string, fromName: string, to: string, subject: string, html: string) {
  const res = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: { "api-key": key, "Content-Type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      sender: { email: from, name: fromName },
      to: [{ email: to }],
      subject,
      htmlContent: html,
    }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.message ?? `Brevo ${res.status}`);
  return "brevo";
}

async function sendResend(key: string, from: string, fromName: string, to: string, subject: string, html: string) {
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: `${fromName} <${from}>`, to: [to], subject, html }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.message ?? `Resend ${res.status}`);
  return "resend";
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  let payload: { order_id?: string; code?: string };
  try {
    payload = await req.json();
  } catch {
    return json({ error: "invalid_json" }, 400);
  }

  const admin = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    { auth: { persistSession: false } },
  );

  // Autorización: administrador con sesión o la propia service_role (webhook).
  const auth = req.headers.get("Authorization") ?? "";
  const bearer = auth.replace(/^Bearer\s+/i, "");
  const isService = bearer && bearer === Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!isService) {
    const userClient = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_ANON_KEY")!,
      { global: { headers: { Authorization: auth } }, auth: { persistSession: false } },
    );
    const { data: userData } = await userClient.auth.getUser();
    if (!userData?.user) return json({ error: "unauthorized" }, 401);
    const { data: adm } = await admin.from("admins").select("user_id").eq("user_id", userData.user.id).maybeSingle();
    if (!adm) return json({ error: "forbidden" }, 403);
  }

  let query = admin.from("orders").select("*").limit(1);
  if (payload.order_id) query = query.eq("id", payload.order_id);
  else if (payload.code) query = query.eq("code", payload.code);
  else return json({ error: "missing_order" }, 400);

  const { data: rows, error } = await query;
  const o = rows?.[0];
  if (error) return json({ error: "db_error", message: error.message }, 500);
  if (!o) return json({ error: "not_found" }, 404);
  if (o.status !== "approved") return json({ error: "not_approved", status: o.status }, 409);

  const brevo = Deno.env.get("BREVO_API_KEY");
  const resend = Deno.env.get("RESEND_API_KEY");
  if (!brevo && !resend) {
    await admin.from("orders").update({ delivery_email_error: "Sin proveedor de correo configurado" }).eq("id", o.id);
    return json(
      { error: "email_not_configured", message: "Falta configurar BREVO_API_KEY o RESEND_API_KEY." },
      503,
    );
  }

  const from = Deno.env.get("EMAIL_FROM") ?? Deno.env.get("SUPPORT_EMAIL") ?? "usacelular2016@gmail.com";
  const fromName = Deno.env.get("EMAIL_FROM_NAME") ?? BRAND;
  const siteUrl = (Deno.env.get("SITE_URL") ?? "").replace(/\/$/, "");
  const wa = Deno.env.get("SUPPORT_WHATSAPP") ?? "+584128925431";

  const bucket = Deno.env.get("PRODUCT_BUCKET") ?? "product";
  const file = Deno.env.get("PRODUCT_FILE") ?? "guia-china-freight-secrets.pdf";
  const signed = await admin.storage.from(bucket).createSignedUrl(file, 60 * 60 * 24 * 7, {
    download: "China-Freight-Secrets.pdf",
  });
  if (signed.error) {
    await admin.from("orders").update({ delivery_email_error: signed.error.message }).eq("id", o.id);
    return json({ error: "sign_error", message: signed.error.message }, 500);
  }

  const html = template(o, signed.data.signedUrl, siteUrl, wa);
  const subject = `Tu guía está lista · ${o.code}`;

  try {
    const provider = brevo
      ? await sendBrevo(brevo, from, fromName, o.email, subject, html)
      : await sendResend(resend!, from, fromName, o.email, subject, html);

    await admin
      .from("orders")
      .update({
        delivery_email_sent_at: new Date().toISOString(),
        delivery_email_to: o.email,
        delivery_email_error: null,
      })
      .eq("id", o.id);

    await admin.from("order_events").insert({
      order_id: o.id,
      type: "email_sent",
      message: `Enlace de descarga enviado a ${o.email} (${provider})`,
      actor: "system",
    });

    return json({ ok: true, provider, to: o.email });
  } catch (err) {
    const message = (err as Error).message;
    await admin.from("orders").update({ delivery_email_error: message }).eq("id", o.id);
    await admin.from("order_events").insert({
      order_id: o.id,
      type: "email_failed",
      message: `No se pudo enviar el correo: ${message}`,
      actor: "system",
    });
    return json({ error: "send_failed", message }, 502);
  }
});
