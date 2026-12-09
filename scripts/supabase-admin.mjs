// Utilidad de administración de Supabase (solo uso local).
// Uso: node scripts/supabase-admin.mjs <projects|sql|keys|user|upload|whoami>
import fs from "node:fs";

const PAT = process.env.SUPABASE_PAT;
const REF = process.env.SUPABASE_REF;
const API = "https://api.supabase.com/v1";

if (!PAT) {
  console.error("Falta SUPABASE_PAT");
  process.exit(1);
}

const headers = { Authorization: `Bearer ${PAT}`, "Content-Type": "application/json" };

async function api(path, init = {}) {
  const res = await fetch(API + path, {
    ...init,
    headers: { ...headers, ...(init.headers || {}) },
  });
  const text = await res.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status} en ${path}: ${typeof body === "string" ? body.slice(0, 400) : JSON.stringify(body).slice(0, 800)}`);
    err.status = res.status;
    err.body = body;
    throw err;
  }
  return body;
}

const cmd = process.argv[2];

if (cmd === "projects") {
  const list = await api("/projects");
  for (const p of list) {
    console.log(`${p.id}\t${p.name}\t${p.status}\t${p.region}`);
  }
} else if (cmd === "whoami") {
  const me = await api("/profile");
  console.log(me.username || me.email || JSON.stringify(me));
} else if (cmd === "sql") {
  const file = process.argv[3];
  const query = fs.readFileSync(file, "utf8");
  const out = await api(`/projects/${REF}/database/query`, {
    method: "POST",
    body: JSON.stringify({ query }),
  });
  console.log(JSON.stringify(out).slice(0, 2000));
} else if (cmd === "keys") {
  const keys = await api(`/projects/${REF}/api-keys?reveal=true`);
  fs.writeFileSync("_keys.json", JSON.stringify(keys, null, 2));
  for (const k of keys) {
    console.log(`${k.type}\t${k.name}\t${String(k.api_key).slice(0, 16)}…\t${String(k.api_key).length} chars`);
  }
} else if (cmd === "user") {
  const [email, password] = process.argv.slice(3);
  const keys = JSON.parse(fs.readFileSync("_keys.json", "utf8"));
  const service = keys.find((k) => k.type === "secret") || keys.find((k) => k.name === "service_role");
  if (!service) throw new Error("No encontré la clave service_role en _keys.json");
  const url = `https://${REF}.supabase.co/auth/v1/admin/users`;
  const res = await fetch(url, {
    method: "POST",
    headers: { apikey: service.api_key, Authorization: `Bearer ${service.api_key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ email, password, email_confirm: true }),
  });
  const body = await res.json();
  console.log(res.status, JSON.stringify(body).slice(0, 600));
} else if (cmd === "config") {
  const keys = JSON.parse(fs.readFileSync("_keys.json", "utf8"));
  const anon =
    keys.find((k) => k.name === "anon" && k.type === "legacy") ||
    keys.find((k) => k.type === "publishable");
  const cfg = `/* Configuración pública del frontend (proyecto Supabase de producción). */
window.CFS_CONFIG = {
  SUPABASE_URL: "https://${REF}.supabase.co",
  SUPABASE_ANON_KEY: "${anon.api_key}",
  ADMIN_PATH: "admin/",
  PRODUCT_FILE: "guia-china-freight-secrets.pdf"
};
`;
  fs.writeFileSync("assets/config.js", cfg);
  console.log("assets/config.js escrito para", REF, "usando clave", anon.type);
} else if (cmd === "deploy") {
  const slug = process.argv[3];
  const entry = `supabase/functions/${slug}/index.ts`;
  if (!fs.existsSync(entry)) throw new Error("No existe " + entry);
  const fd = new FormData();
  fd.append("metadata", JSON.stringify({ entrypoint_path: "index.ts", name: slug, verify_jwt: false }));
  fd.append("file", new Blob([fs.readFileSync(entry)], { type: "application/typescript" }), "index.ts");
  const res = await fetch(`${API}/projects/${REF}/functions/deploy?slug=${slug}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${PAT}` },
    body: fd,
  });
  const text = await res.text();
  console.log(res.status, text.slice(0, 800));
  if (!res.ok) process.exitCode = 1;
} else if (cmd === "secrets") {
  const list = JSON.parse(fs.readFileSync(process.argv[3] || "_secrets.json", "utf8"));
  const body = Array.isArray(list) ? list : Object.entries(list).map(([name, value]) => ({ name, value: String(value) }));
  const out = await api(`/projects/${REF}/secrets`, { method: "POST", body: JSON.stringify(body) });
  console.log("secrets ok:", (Array.isArray(out) ? out : []).map((s) => s.name).join(", "));
} else if (cmd === "upload") {  const [bucket, dest, file] = process.argv.slice(3);
  const keys = JSON.parse(fs.readFileSync("_keys.json", "utf8"));
  const service = keys.find((k) => k.type === "secret") || keys.find((k) => k.name === "service_role");
  const url = `https://${REF}.supabase.co/storage/v1/object/${bucket}/${dest}`;
  const data = fs.readFileSync(file);
  const res = await fetch(url, {
    method: "POST",
    headers: {
      apikey: service.api_key,
      Authorization: `Bearer ${service.api_key}`,
      "Content-Type": "application/pdf",
      "x-upsert": "true",
    },
    body: data,
  });
  console.log(res.status, await res.text());
} else {
  console.log("Comandos: projects | whoami | sql <archivo> | keys | user <email> <pass> | upload <bucket> <destino> <archivo>");
}
