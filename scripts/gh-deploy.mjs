// Publicación en GitHub vía API (sin git, por el problema de TLS local).
import fs from "node:fs";
import path from "node:path";

const TOKEN = process.env.GH_TOKEN;
const OWNER = "naturalezaabierta";
const REPO = "importchina";
const API = "https://api.github.com";

if (!TOKEN) {
  console.error("Falta GH_TOKEN");
  process.exit(1);
}

const H = {
  Authorization: `Bearer ${TOKEN}`,
  Accept: "application/vnd.github+json",
  "X-GitHub-Api-Version": "2022-11-28",
  "User-Agent": "cfs-deploy",
};

async function gh(p, init = {}) {
  const res = await fetch(API + p, { ...init, headers: { ...H, ...(init.headers || {}) } });
  const text = await res.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  return { status: res.status, body };
}

const files = [
  "index.html",
  "pedido.html",
  "admin/index.html",
  "admin/app.js",
  "admin/styles.css",
  "assets/config.js",
  "vendor/supabase.js",
  "README-SETUP.md",
  ".gitignore",
  "supabase/migrations/0001_init.sql",
  "supabase/migrations/0002_email_delivery.sql",
  "supabase/functions/get-download/index.ts",
  "supabase/functions/proof-upload/index.ts",
  "supabase/functions/send-delivery/index.ts",
  "supabase/functions/nowpayments-invoice/index.ts",
  "supabase/functions/nowpayments-webhook/index.ts",
  "supabase/functions/rate-bs/index.ts",
  "scripts/supabase-admin.mjs",
  "scripts/gh-deploy.mjs",
  "scripts/build-cover.mjs",
];

async function getSha(p) {
  const r = await gh(`/repos/${OWNER}/${REPO}/contents/${encodeURI(p)}`);
  return r.status === 200 ? r.body.sha : null;
}

async function putFile(p, content) {
  const sha = await getSha(p);
  const body = {
    message: `Publicar ${p}`,
    content: Buffer.from(content).toString("base64"),
    branch: "main",
  };
  if (sha) body.sha = sha;
  const r = await gh(`/repos/${OWNER}/${REPO}/contents/${encodeURI(p)}`, {
    method: "PUT",
    body: JSON.stringify(body),
  });
  return r.status;
}

async function delFile(p, message) {
  const sha = await getSha(p);
  if (!sha) return 404;
  const r = await gh(`/repos/${OWNER}/${REPO}/contents/${encodeURI(p)}`, {
    method: "DELETE",
    body: JSON.stringify({ message, sha, branch: "main" }),
  });
  return r.status;
}

const cmd = process.argv[2];

if (cmd === "check") {
  const me = await gh("/user");
  console.log("usuario:", me.status, me.body.login);
  const repo = await gh(`/repos/${OWNER}/${REPO}`);
  console.log("repo:", repo.status, repo.body.full_name, "private:", repo.body.private);
  console.log("permisos:", JSON.stringify(repo.body.permissions));
  const pages = await gh(`/repos/${OWNER}/${REPO}/pages`);
  console.log("pages:", pages.status, JSON.stringify(pages.body).slice(0, 300));
} else if (cmd === "publish") {
  for (const f of files) {
    if (!fs.existsSync(f)) {
      console.log("SKIP (no existe)", f);
      continue;
    }
    const status = await putFile(f, fs.readFileSync(f));
    console.log(status, f);
  }
  const del = await delFile("guia-china-freight-secrets.pdf", "Quitar PDF publico: se entrega por Supabase Storage");
  console.log(del, "guia-china-freight-secrets.pdf (borrado)");
} else if (cmd === "pages") {
  const pages = await gh(`/repos/${OWNER}/${REPO}/pages`);
  console.log("pages:", pages.status, JSON.stringify(pages.body));
  if (pages.status === 404) {
    const c = await gh(`/repos/${OWNER}/${REPO}/pages`, {
      method: "POST",
      body: JSON.stringify({ source: { branch: "main", path: "/" } }),
    });
    console.log("crear pages:", c.status, JSON.stringify(c.body).slice(0, 300));
  }
} else {
  console.log("check | publish | pages");
}
