/* ============================================================================
   Panel de ventas · China Freight Secrets
   SPA sin build: Supabase Auth + PostgREST + Storage.
   ========================================================================== */
(function () {
  "use strict";

  var cfg = window.CFS_CONFIG || {};
  var configured = !!window.supabase && cfg.SUPABASE_URL && !/TU-PROYECTO/.test(cfg.SUPABASE_URL) &&
    cfg.SUPABASE_ANON_KEY && !/TU_ANON_KEY/.test(cfg.SUPABASE_ANON_KEY);

  var $ = function (id) { return document.getElementById(id); };
  var sb = configured ? window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY) : null;

  var state = {
    user: null,
    admin: false,
    orders: [],
    settings: null,
    view: "resumen",
    filters: { q: "", status: "", method: "", from: "", to: "" },
    page: 1,
    pageSize: 25,
    selected: null,
    channel: null,
    settingsLoaded: false
  };

  var STATUS = {
    pending: { text: "Pendiente", cls: "pending" },
    verifying: { text: "En verificación", cls: "verifying" },
    approved: { text: "Aprobado", cls: "approved" },
    rejected: { text: "Rechazado", cls: "rejected" },
    expired: { text: "Expirado", cls: "expired" }
  };

  // ------------------------------------------------------------------ utils
  function usd(n) { return "US$" + Number(n || 0).toFixed(2); }
  function bsf(n) {
    return "Bs " + Number(n || 0).toLocaleString("es-VE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  function fmt(iso) {
    if (!iso) return "—";
    return new Date(iso).toLocaleString("es-VE", { dateStyle: "medium", timeStyle: "short" });
  }
  function fmtShort(iso) {
    if (!iso) return "";
    return new Date(iso).toLocaleDateString("es-VE", { day: "2-digit", month: "2-digit" });
  }
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  var toastTimer = null;
  function toast(msg, type) {
    var t = $("toast");
    t.textContent = msg;
    t.className = "toast show" + (type ? " " + type : "");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.className = "toast"; }, 3200);
  }
  function err(el, msg) {
    if (!el) return;
    el.textContent = msg || "";
    el.classList.toggle("show", !!msg);
  }
  function ok(el, msg) {
    if (!el) return;
    el.textContent = msg || "";
    el.classList.toggle("show", !!msg);
    if (msg) setTimeout(function () { el.classList.remove("show"); }, 4000);
  }
  function debounce(fn, ms) {
    var t;
    return function () {
      var args = arguments, ctx = this;
      clearTimeout(t);
      t = setTimeout(function () { fn.apply(ctx, args); }, ms);
    };
  }
  function digits(s) { return String(s || "").replace(/\D/g, ""); }
  function waLink(phone, text) {
    var d = digits(phone);
    if (d.length === 11 && d.charAt(0) === "0") d = "58" + d.slice(1);
    return "https://wa.me/" + d + "?text=" + encodeURIComponent(text || "");
  }
  function basePath() {
    var href = location.href.split("#")[0].split("?")[0];
    return href.replace(/admin\/.*$/, "");
  }
  function orderLink(o) {
    return basePath() + "pedido.html?t=" + o.access_token;
  }

  // ------------------------------------------------------------------- auth
  function showLogin(message) {
    $("boot").hidden = true;
    $("appView").hidden = true;
    $("loginView").hidden = false;
    if (message) err($("loginError"), message);
  }

  function showBoot() {
    $("loginView").hidden = true;
    $("appView").hidden = true;
    $("boot").hidden = false;
  }

  function showApp() {
    $("boot").hidden = true;
    $("loginView").hidden = true;
    $("appView").hidden = false;
    $("whoami").textContent = state.user ? state.user.email : "—";
  }

  async function init() {
    if (!configured) {
      showLogin("Falta configurar assets/config.js con la URL y la clave anónima de Supabase.");
      return;
    }
    sb.auth.onAuthStateChange(function (evt, session) {
      if (evt === "PASSWORD_RECOVERY") {
        toast("Define tu nueva contraseña en Ajustes → Seguridad");
      }
    });
    var res = await sb.auth.getSession();
    var session = res.data && res.data.session;
    if (!session) { showLogin(); return; }
    await enter(session.user);
  }

  async function enter(user) {
    showBoot();
    var chk = await sb.from("admins").select("user_id").eq("user_id", user.id).maybeSingle();
    if (chk.error || !chk.data) {
      await sb.auth.signOut();
      showLogin("Esta cuenta no tiene acceso al panel.");
      return;
    }
    state.user = user;
    state.admin = true;
    showApp();
    await loadAll();
    subscribe();
  }

  $("loginForm").addEventListener("submit", async function (e) {
    e.preventDefault();
    err($("loginError"), "");
    var email = $("loginEmail").value.trim();
    var pass = $("loginPass").value;
    if (!email || !pass) return err($("loginError"), "Escribe tu correo y contraseña.");
    var btn = $("loginBtn");
    btn.disabled = true;
    btn.textContent = "ENTRANDO…";
    var res = await sb.auth.signInWithPassword({ email: email, password: pass });
    btn.disabled = false;
    btn.textContent = "ENTRAR AL PANEL";
    if (res.error) {
      var m = /invalid login credentials/i.test(res.error.message)
        ? "Correo o contraseña incorrectos." : res.error.message;
      return err($("loginError"), m);
    }
    await enter(res.data.user);
  });

  $("forgotBtn").addEventListener("click", async function () {
    var email = $("loginEmail").value.trim();
    if (!email) return err($("loginError"), "Escribe tu correo primero.");
    var res = await sb.auth.resetPasswordForEmail(email, { redirectTo: basePath() + "admin/" });
    if (res.error) return err($("loginError"), res.error.message);
    err($("loginError"), "");
    toast("Te enviamos un correo para restablecer la contraseña", "ok");
  });

  $("logoutBtn").addEventListener("click", async function () {
    if (state.channel) sb.removeChannel(state.channel);
    await sb.auth.signOut();
    location.reload();
  });

  // ------------------------------------------------------------------- data
  async function loadAll() {
    var res = await Promise.all([
      sb.from("orders").select("*").order("created_at", { ascending: false }).limit(2000),
      sb.from("app_settings").select("*").eq("id", 1).single()
    ]);
    if (res[0].error) toast("No se pudieron cargar los pedidos: " + res[0].error.message, "err");
    state.orders = res[0].data || [];
    if (res[1].data) state.settings = res[1].data;
    renderAll();
  }

  async function loadOrders() {
    var res = await sb.from("orders").select("*").order("created_at", { ascending: false }).limit(2000);
    if (!res.error) {
      state.orders = res.data || [];
      renderAll();
    }
  }

  function subscribe() {
    if (state.channel) return;
    state.channel = sb.channel("orders-live")
      .on("postgres_changes", { event: "*", schema: "public", table: "orders" }, debounce(function () {
        loadOrders();
      }, 900))
      .subscribe();
  }

  // ---------------------------------------------------------------- render
  function renderAll() {
    renderKpis();
    renderChart();
    renderBreakdown();
    renderRecent();
    renderStatus();
    renderTable();
    if (state.settings && !state.settingsLoaded) renderSettings();
    var pending = state.orders.filter(function (o) {
      return o.status === "pending" || o.status === "verifying";
    }).length;
    var badge = $("pendingBadge");
    badge.textContent = pending > 99 ? "99+" : String(pending);
    badge.hidden = pending === 0;
  }

  function monthStart() {
    var d = new Date();
    return new Date(d.getFullYear(), d.getMonth(), 1);
  }

  function renderKpis() {
    var start = monthStart();
    var month = state.orders.filter(function (o) { return new Date(o.created_at) >= start; });
    var approved = month.filter(function (o) { return o.status === "approved"; });
    var revenue = approved.reduce(function (s, o) { return s + Number(o.amount_usd || 0); }, 0);
    var prevStart = new Date(start.getFullYear(), start.getMonth() - 1, 1);
    var prev = state.orders.filter(function (o) {
      var d = new Date(o.created_at);
      return d >= prevStart && d < start && o.status === "approved";
    });
    var prevRevenue = prev.reduce(function (s, o) { return s + Number(o.amount_usd || 0); }, 0);

    $("kpiRevenue").textContent = usd(revenue);
    $("kpiRevenueSub").textContent = prevRevenue > 0
      ? (revenue >= prevRevenue ? "▲ " : "▼ ") + Math.abs(Math.round(((revenue - prevRevenue) / prevRevenue) * 100)) + "% vs. mes anterior"
      : approved.length + " ventas este mes";

    $("kpiOrders").textContent = String(month.length);
    $("kpiOrdersSub").textContent = approved.length + " aprobados · " + (month.length - approved.length) + " en curso";

    var pend = state.orders.filter(function (o) { return o.status === "pending" || o.status === "verifying"; });
    $("kpiPending").textContent = String(pend.length);
    $("kpiPending").style.color = pend.length ? "var(--red)" : "var(--ink)";

    var from30 = new Date(Date.now() - 30 * 86400000);
    var last30 = state.orders.filter(function (o) { return new Date(o.created_at) >= from30; });
    var conv = last30.length ? Math.round((last30.filter(function (o) { return o.status === "approved"; }).length / last30.length) * 100) : 0;
    $("kpiConv").textContent = conv + "%";
  }

  function renderChart() {
    var days = 14, data = [];
    var today = new Date();
    today.setHours(0, 0, 0, 0);
    for (var i = days - 1; i >= 0; i--) {
      var d = new Date(today);
      d.setDate(today.getDate() - i);
      var next = new Date(d);
      next.setDate(d.getDate() + 1);
      var dayOrders = state.orders.filter(function (o) {
        var t = new Date(o.created_at);
        return t >= d && t < next;
      });
      data.push({
        date: d,
        revenue: dayOrders.filter(function (o) { return o.status === "approved"; })
          .reduce(function (s, o) { return s + Number(o.amount_usd || 0); }, 0),
        count: dayOrders.length
      });
    }
    var maxR = Math.max(1, Math.max.apply(null, data.map(function (x) { return x.revenue; })));
    var maxC = Math.max(1, Math.max.apply(null, data.map(function (x) { return x.count; })));
    var W = 640, H = 190, pad = 10, baseline = H - 26, top = 12;
    var slot = (W - pad * 2) / days;
    var bw = Math.min(13, slot * 0.3);
    var svg = "";
    for (var g = 0; g <= 3; g++) {
      var y = top + ((baseline - top) * g) / 3;
      svg += '<line x1="' + pad + '" y1="' + y.toFixed(1) + '" x2="' + (W - pad) + '" y2="' + y.toFixed(1) + '" stroke="#eef2f7" stroke-width="1"/>';
    }
    data.forEach(function (d, i) {
      var cx = pad + slot * i + slot / 2;
      var rh = d.revenue > 0 ? Math.max(3, (d.revenue / maxR) * (baseline - top - 4)) : 0;
      var ch = d.count > 0 ? Math.max(3, (d.count / maxC) * (baseline - top - 4) * 0.55) : 0;
      if (rh > 0) {
        svg += '<rect x="' + (cx - bw - 1).toFixed(1) + '" y="' + (baseline - rh).toFixed(1) + '" width="' + bw + '" height="' + rh.toFixed(1) + '" rx="3" fill="#0874cf"><title>' + usd(d.revenue) + "</title></rect>";
      }
      if (ch > 0) {
        svg += '<rect x="' + (cx + 1).toFixed(1) + '" y="' + (baseline - ch).toFixed(1) + '" width="' + bw + '" height="' + ch.toFixed(1) + '" rx="3" fill="#ffc928"><title>' + d.count + " pedidos</title></rect>";
      }
      if (i % 2 === 0) {
        svg += '<text x="' + cx.toFixed(1) + '" y="' + (H - 8) + '" text-anchor="middle" font-size="10" fill="#8a97a8">' +
          d.date.getDate() + "/" + (d.date.getMonth() + 1) + "</text>";
      }
    });
    $("chart").innerHTML = svg;
  }

  function renderBreakdown() {
    var from = new Date(Date.now() - 30 * 86400000);
    var last = state.orders.filter(function (o) { return new Date(o.created_at) >= from; });
    var groups = {
      pago_movil: { label: "Pago Móvil", count: 0, revenue: 0 },
      crypto: { label: "Criptomonedas", count: 0, revenue: 0 }
    };
    last.forEach(function (o) {
      var g = groups[o.method] || (groups[o.method] = { label: o.method, count: 0, revenue: 0 });
      g.count++;
      if (o.status === "approved") g.revenue += Number(o.amount_usd || 0);
    });
    var max = Math.max(1, groups.pago_movil.revenue, groups.crypto.revenue);
    var html = "";
    ["pago_movil", "crypto"].forEach(function (k) {
      var g = groups[k];
      var pct = Math.round((g.revenue / max) * 100);
      html += '<div class="bd-row"><div class="bd-top"><span>' + esc(g.label) + ' · ' + g.count + ' pedidos</span><b>' + usd(g.revenue) + '</b></div>' +
        '<div class="bar"><i class="' + (k === "crypto" ? "y" : "") + '" style="width:' + Math.max(pct, 2) + '%"></i></div></div>';
    });
    $("breakdown").innerHTML = html;
  }

  function renderRecent() {
    var recent = state.orders.slice(0, 6);
    if (!recent.length) {
      $("recent").innerHTML = '<div class="muted" style="font-size:.86rem">Todavía no hay pedidos.</div>';
      return;
    }
    $("recent").innerHTML = recent.map(function (o) {
      var s = STATUS[o.status] || STATUS.pending;
      return '<div class="mini-row" data-id="' + o.id + '">' +
        '<div><div class="c mono">' + esc(o.code) + '</div><div class="s">' + esc(o.buyer_name) + ' · ' + fmtShort(o.created_at) + '</div></div>' +
        '<div style="text-align:right"><div class="a">' + usd(o.amount_usd) + '</div><div class="s">' + s.text + "</div></div>" +
        "</div>";
    }).join("");
    Array.prototype.forEach.call($("recent").querySelectorAll(".mini-row"), function (row) {
      row.addEventListener("click", function () {
        var o = state.orders.find(function (x) { return x.id === row.getAttribute("data-id"); });
        if (o) openDrawer(o);
      });
    });
  }

  async function renderStatus() {
    var s = state.settings;
    if (!s) return;
    var pdf = state.productFile;
    if (!pdf) {
      try {
        var list = await sb.storage.from("product").list("", { limit: 10 });
        var files = (list.data || []).filter(function (f) { return /\.pdf$/i.test(f.name); });
        pdf = files.length ? files[0].name : "⚠️ No cargado";
        state.productFile = pdf;
      } catch (e) { pdf = "—"; }
    }
    var rows = [
      ["Precio activo", usd(s.price_usd)],
      ["Tasa", Number(s.rate_bs) > 0 ? bsf(s.rate_bs) : "⚠️ Sin tasa"],
      ["Pago Móvil", s.pm_enabled ? "Activo" : "Desactivado"],
      ["Cripto", s.crypto_enabled ? (s.nowpayments_enabled ? "Activo" : "Activo (sin pasarela)") : "Desactivado"],
      ["PDF del producto", pdf],
      ["Pedidos cargados", String(state.orders.length)]
    ];
    $("storeStatus").innerHTML = rows.map(function (r) {
      return '<div class="r"><span>' + r[0] + "</span><b>" + esc(r[1]) + "</b></div>";
    }).join("");
  }

  // ----------------------------------------------------------------- table
  function filtered() {
    var f = state.filters;
    var q = f.q.trim().toLowerCase();
    return state.orders.filter(function (o) {
      if (f.status && o.status !== f.status) return false;
      if (f.method && o.method !== f.method) return false;
      if (f.from && new Date(o.created_at) < new Date(f.from + "T00:00:00")) return false;
      if (f.to && new Date(o.created_at) > new Date(f.to + "T23:59:59")) return false;
      if (!q) return true;
      return [o.code, o.buyer_name, o.email, o.phone, o.reference]
        .some(function (v) { return String(v || "").toLowerCase().indexOf(q) !== -1; });
    });
  }

  function renderTable() {
    var list = filtered();
    var pages = Math.max(1, Math.ceil(list.length / state.pageSize));
    if (state.page > pages) state.page = pages;
    var start = (state.page - 1) * state.pageSize;
    var slice = list.slice(start, start + state.pageSize);

    $("ordersBody").innerHTML = slice.map(function (o) {
      var s = STATUS[o.status] || STATUS.pending;
      var amount = o.method === "pago_movil" && o.amount_bs ? bsf(o.amount_bs) : usd(o.amount_usd);
      return '<tr data-id="' + o.id + '">' +
        '<td class="mono">' + esc(o.code) + "</td>" +
        '<td class="nowrap muted">' + fmt(o.created_at) + "</td>" +
        "<td><div>" + esc(o.buyer_name) + '</div><div class="muted" style="font-size:.78rem">' + esc(o.email) + "</div></td>" +
        "<td>" + (o.method === "pago_movil" ? "Pago Móvil" : "Cripto") + "</td>" +
        '<td class="amount">' + amount + "</td>" +
        '<td class="muted nowrap" style="max-width:180px;overflow:hidden;text-overflow:ellipsis">' + esc(o.reference || "—") + "</td>" +
        '<td><span class="pill ' + s.cls + '"><span class="dot"></span>' + s.text + "</span></td>" +
        "</tr>";
    }).join("");

    $("emptyOrders").hidden = list.length !== 0;
    $("pagerInfo").textContent = list.length
      ? "Mostrando " + (start + 1) + "–" + Math.min(start + state.pageSize, list.length) + " de " + list.length
      : "Sin resultados";
    $("prevPage").disabled = state.page <= 1;
    $("nextPage").disabled = state.page >= pages;

    Array.prototype.forEach.call($("ordersBody").querySelectorAll("tr"), function (tr) {
      tr.addEventListener("click", function () {
        var o = state.orders.find(function (x) { return x.id === tr.getAttribute("data-id"); });
        if (o) openDrawer(o);
      });
    });
  }

  // ---------------------------------------------------------------- drawer
  function openDrawer(o) {
    state.selected = o;
    $("overlay").hidden = false;
    $("drawer").hidden = false;
    renderDrawer();
  }
  function closeDrawer() {
    state.selected = null;
    $("overlay").hidden = true;
    $("drawer").hidden = true;
  }
  $("overlay").addEventListener("click", closeDrawer);
  $("closeDrawer").addEventListener("click", closeDrawer);

  async function renderDrawer() {
    var o = state.selected;
    if (!o) return;
    var s = STATUS[o.status] || STATUS.pending;
    $("dCode").textContent = o.code;
    $("dDate").textContent = "Creado " + fmt(o.created_at);
    $("dPill").className = "pill " + s.cls;
    $("dPillText").textContent = s.text;

    var rows = [
      ["Comprador", esc(o.buyer_name)],
      ["Correo", '<a href="mailto:' + esc(o.email) + '">' + esc(o.email) + "</a>"],
      ["WhatsApp", o.phone ? '<a href="' + waLink(o.phone, "Hola " + o.buyer_name + ", te escribo por tu pedido " + o.code) + '" target="_blank" rel="noopener">' + esc(o.phone) + "</a>" : "—"],
      ["Método", o.method === "pago_movil" ? "Pago Móvil" : "Criptomonedas"],
      ["Monto", usd(o.amount_usd)],
      ["Monto Bs", o.amount_bs ? bsf(o.amount_bs) : "—"],
      ["Tasa aplicada", o.rate_bs ? bsf(o.rate_bs) : "—"],
      ["Referencia", esc(o.reference || "—")],
      ["Aprobado", o.approved_at ? fmt(o.approved_at) : "—"],
      ["Descargas", String(o.download_count || 0)],
      ["IP", esc(o.ip || "—")]
    ];
    if (o.crypto_status) rows.push(["Estado cripto", esc(o.crypto_status)]);
    if (o.crypto_invoice_url) rows.push(["Factura cripto", '<a href="' + esc(o.crypto_invoice_url) + '" target="_blank" rel="noopener">Abrir pasarela</a>']);
    if (o.delivery_email_sent_at) rows.push(["Correo enviado", fmt(o.delivery_email_sent_at)]);
    if (o.delivery_email_error) rows.push(["Error de correo", '<span style="color:#b3261e">' + esc(o.delivery_email_error) + "</span>"]);

    var html = '<div class="kv">' + rows.map(function (r) {
      return '<div class="r"><span>' + r[0] + "</span><b>" + r[1] + "</b></div>";
    }).join("") + "</div>";

    if (o.proof_path && o.method === "pago_movil") {
      html += '<div class="proof" id="proofBox"><div class="ph"><span>Comprobante</span><span class="spinner" style="border-color:#cdd9e6;border-top-color:#0874cf"></span></div></div>';
    }

    html += '<div class="section-title" style="margin-top:6px">Nota interna</div>' +
      '<textarea id="dNote" placeholder="Ej.: transferencia verificada en el banco a las 10:32">' + esc(o.admin_note || "") + "</textarea>";

    html += '<div class="section-title" style="margin-top:16px">Historial</div><div class="timeline" id="dTimeline"><div class="muted" style="font-size:.82rem">Cargando…</div></div>';

    $("dBody").innerHTML = html;
    renderFoot(o);

    if (o.proof_path && o.method === "pago_movil") {
      try {
        var signed = await sb.storage.from("proofs").createSignedUrl(o.proof_path, 600);
        var box = $("proofBox");
        if (!box) return;
        if (signed.error) throw signed.error;
        var isImg = /\.(jpe?g|png|webp)$/i.test(o.proof_path);
        box.innerHTML = isImg
          ? '<img src="' + signed.data.signedUrl + '" alt="Comprobante de pago"><div class="ph"><span>Comprobante</span><a class="btn ghost sm" href="' + signed.data.signedUrl + '" target="_blank" rel="noopener">Abrir</a></div>'
          : '<div class="ph"><span>Comprobante PDF</span><a class="btn ghost sm" href="' + signed.data.signedUrl + '" target="_blank" rel="noopener">Abrir PDF</a></div>';
      } catch (e) {
        var b = $("proofBox");
        if (b) b.innerHTML = '<div class="ph"><span>No se pudo cargar el comprobante</span></div>';
      }
    }

    try {
      var ev = await sb.from("order_events").select("*").eq("order_id", o.id).order("created_at", { ascending: false });
      var tl = $("dTimeline");
      if (!tl) return;
      if (ev.error || !ev.data || !ev.data.length) {
        tl.innerHTML = '<div class="muted" style="font-size:.82rem">Sin eventos.</div>';
      } else {
        tl.innerHTML = ev.data.map(function (e) {
          var cls = /approved/.test(e.type) ? "g" : /rejected/.test(e.type) ? "r" : "";
          return '<div class="tl"><span class="pt ' + cls + '"></span><div class="txt">' + esc(e.message || e.type) +
            "<small>" + fmt(e.created_at) + "</small></div></div>";
        }).join("");
      }
    } catch (e) {}
  }

  function renderFoot(o) {
    var actions = [];
    if (o.status !== "approved") {
      actions.push('<button class="btn green full" data-act="approve">✓ Aprobar y habilitar descarga</button>');
    } else {
      actions.push('<button class="btn green full" data-act="whatsapp">📲 Enviar mi guía por WhatsApp</button>');
      if (state.settings && state.settings.email_enabled) {
        actions.push('<button class="btn ghost sm" data-act="resend">✉ Reenviar por correo</button>');
      }
    }
    if (o.status === "pending") {
      actions.push('<button class="btn ghost sm" data-act="verifying">Marcar en verificación</button>');
    }
    if (o.status !== "rejected") {
      actions.push('<button class="btn red sm" data-act="reject">Rechazar pago</button>');
    }
    actions.push('<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">' +
      '<button class="btn ghost sm" data-act="copy">Copiar enlace</button>' +
      '<button class="btn ghost sm" data-act="proof">Descargar PDF</button>' +
      "</div>");
    $("dFoot").innerHTML = actions.join("");
    Array.prototype.forEach.call($("dFoot").querySelectorAll("[data-act]"), function (b) {
      b.addEventListener("click", function () { act(b.getAttribute("data-act")); });
    });
  }

  async function act(action) {
    var o = state.selected;
    if (!o) return;
    var note = $("dNote") ? $("dNote").value.trim() : "";
    try {
      if (action === "approve") {
        await updateOrder({ status: "approved", admin_note: note || null }, "Venta aprobada. La descarga está habilitada.");
        if (state.settings && state.settings.email_enabled) await emailOrder(state.selected);
      } else if (action === "whatsapp") {
        var texto = "Hola " + o.buyer_name + ", confirmamos tu pago de " +
          (o.method === "pago_movil" && o.amount_bs ? bsf(o.amount_bs) : usd(o.amount_usd)) +
          ". Aquí tienes tu guía China Freight Secrets:\n" + orderLink(o) +
          "\n\nEl enlace es personal: puedes abrirlo cuando quieras para descargar el PDF.";
        if (o.phone && digits(o.phone).length >= 7) {
          window.open(waLink(o.phone, texto), "_blank");
        } else {
          await navigator.clipboard.writeText(texto);
          toast("Este pedido no tiene WhatsApp. Copié el mensaje con el enlace.", "ok");
        }
      } else if (action === "resend") {
        await emailOrder(state.selected);
      } else if (action === "reject") {
        if (!confirm("¿Rechazar el pago del pedido " + o.code + "? El comprador no podrá descargar.")) return;
        await updateOrder({ status: "rejected", admin_note: note || null }, "Pedido rechazado.");
      } else if (action === "verifying") {
        await updateOrder({ status: "verifying", admin_note: note || null }, "Pedido marcado en verificación.");
      } else if (action === "copy") {
        await navigator.clipboard.writeText(orderLink(o));
        toast("Link copiado: " + orderLink(o), "ok");
      } else if (action === "proof") {
        var list = await sb.storage.from("product").list("", { limit: 10 });
        var files = (list.data || []).filter(function (f) { return /\.pdf$/i.test(f.name); });
        if (!files.length) return toast("Sube el PDF al bucket 'product' primero.", "err");
        var url = await sb.storage.from("product").createSignedUrl(files[0].name, 120);
        if (url.error) throw url.error;
        window.open(url.data.signedUrl, "_blank");
      }
    } catch (e) {
      toast("Error: " + (e.message || "no se pudo completar"), "err");
    }
  }

  async function emailOrder(o) {
    if (!o) return;
    try {
      var session = (await sb.auth.getSession()).data.session;
      var res = await fetch(cfg.SUPABASE_URL + "/functions/v1/send-delivery", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          apikey: cfg.SUPABASE_ANON_KEY,
          Authorization: "Bearer " + session.access_token
        },
        body: JSON.stringify({ order_id: o.id })
      });
      var body = await res.json().catch(function () { return {}; });
      if (!res.ok) throw new Error(body.message || body.error || "No se pudo enviar el correo");
      toast("Correo enviado a " + body.to, "ok");
      await loadOrders();
      state.selected = state.orders.find(function (x) { return x.id === o.id; }) || state.selected;
      renderDrawer();
    } catch (e) {
      toast("Aprobado, pero el correo falló: " + (e.message || "error"), "err");
    }
  }

  async function updateOrder(patch, message) {    var o = state.selected;
    var res = await sb.from("orders").update(patch).eq("id", o.id).select("*").single();
    if (res.error) throw res.error;
    state.selected = res.data;
    var idx = state.orders.findIndex(function (x) { return x.id === o.id; });
    if (idx >= 0) state.orders[idx] = res.data;
    toast(message, "ok");
    renderAll();
    renderDrawer();
  }

  // -------------------------------------------------------------- settings
  function renderSettings() {
    var s = state.settings;
    if (!s) return;
    $("sProduct").value = s.product_name || "";
    $("sPrice").value = s.price_usd || "";
    $("sRegular").value = s.regular_price_usd || "";
    $("sOfferEnd").value = s.offer_ends_at ? String(s.offer_ends_at).slice(0, 10) : "";
    $("sRate").value = s.rate_bs || "";
    $("rateInfo").textContent = s.rate_updated_at
      ? "Actualizada " + fmt(s.rate_updated_at) + (s.rate_source ? " · " + s.rate_source : "")
      : "Sin actualizar";
    $("sBank").value = s.pm_bank || "";
    $("sPhone").value = s.pm_phone || "";
    $("sId").value = s.pm_id || "";
    $("sHolder").value = s.pm_holder || "";
    $("sConcept").value = s.pm_concept || "";
    $("sPmEnabled").checked = !!s.pm_enabled;
    $("sCryptoEnabled").checked = !!s.crypto_enabled;
    $("sNowpayments").checked = !!s.nowpayments_enabled;
    $("sWhatsapp").value = s.support_whatsapp || "";
    $("sEmail").value = s.support_email || "";
    $("sEmailEnabled").checked = !!s.email_enabled;
    $("sWindow").value = s.download_window_hours || 72;
    state.settingsLoaded = true;
  }

  $("settingsForm").addEventListener("submit", async function (e) {
    e.preventDefault();
    err($("settingsError"), "");
    var patch = {
      product_name: $("sProduct").value.trim() || "China Freight Secrets",
      price_usd: Number($("sPrice").value) || 0,
      regular_price_usd: Number($("sRegular").value) || 0,
      offer_ends_at: $("sOfferEnd").value ? $("sOfferEnd").value + "T23:59:59-04:00" : null,
      rate_bs: Number($("sRate").value) || 0,
      pm_bank: $("sBank").value.trim(),
      pm_phone: $("sPhone").value.trim(),
      pm_id: $("sId").value.trim(),
      pm_holder: $("sHolder").value.trim(),
      pm_concept: $("sConcept").value.trim(),
      pm_enabled: $("sPmEnabled").checked,
      crypto_enabled: $("sCryptoEnabled").checked,
      nowpayments_enabled: $("sNowpayments").checked,
      support_whatsapp: $("sWhatsapp").value.trim(),
      support_email: $("sEmail").value.trim(),
      email_enabled: $("sEmailEnabled").checked,
      download_window_hours: Number($("sWindow").value) || 72
    };
    if (patch.price_usd <= 0) return err($("settingsError"), "El precio debe ser mayor que cero.");
    var btn = $("saveSettingsBtn");
    btn.disabled = true;
    btn.textContent = "GUARDANDO…";
    var res = await sb.from("app_settings").update(patch).eq("id", 1).select("*").single();
    btn.disabled = false;
    btn.textContent = "GUARDAR AJUSTES";
    if (res.error) return err($("settingsError"), res.error.message);
    state.settings = res.data;
    state.settingsLoaded = false;
    renderSettings();
    ok($("settingsOk"), "Ajustes guardados. La tienda ya los está usando.");
    renderStatus();
  });

  $("fetchRateBtn").addEventListener("click", async function () {
    var btn = $("fetchRateBtn");
    btn.disabled = true;
    btn.textContent = "Consultando…";
    try {
      var session = (await sb.auth.getSession()).data.session;
      var r = await fetch(cfg.SUPABASE_URL + "/functions/v1/rate-bs", {
        method: "POST",
        headers: { apikey: cfg.SUPABASE_ANON_KEY, Authorization: "Bearer " + session.access_token }
      });
      var body = await r.json();
      if (!r.ok || !body.rate) throw new Error(body.message || body.error || "sin tasa");
      $("sRate").value = body.rate;
      toast("Tasa actualizada: " + bsf(body.rate) + " (" + (body.source || "BCV") + "). Recuerda guardar.", "ok");
    } catch (e) {
      toast("No se pudo obtener la tasa: " + e.message, "err");
    } finally {
      btn.disabled = false;
      btn.textContent = "Traer tasa BCV";
    }
  });

  $("changePassBtn").addEventListener("click", async function () {
    err($("passError"), "");
    var p = $("newPass").value;
    if (p.length < 8) return err($("passError"), "La contraseña debe tener al menos 8 caracteres.");
    var res = await sb.auth.updateUser({ password: p });
    if (res.error) return err($("passError"), res.error.message);
    $("newPass").value = "";
    ok($("passOk"), "Contraseña actualizada.");
  });

  // ------------------------------------------------------------------- views
  function setView(view) {
    state.view = view;
    ["resumen", "pedidos", "ajustes"].forEach(function (v) {
      $("view-" + v).hidden = v !== view;
    });
    Array.prototype.forEach.call(document.querySelectorAll(".nav-item[data-view]"), function (b) {
      b.classList.toggle("active", b.getAttribute("data-view") === view);
    });
    var titles = { resumen: "Resumen", pedidos: "Pedidos", ajustes: "Ajustes" };
    $("viewTitle").textContent = titles[view];
    $("viewMeta").textContent = view === "pedidos"
      ? state.orders.length + " pedidos en total"
      : "Actualizado " + new Date().toLocaleTimeString("es-VE", { hour: "2-digit", minute: "2-digit" });
    $("sidebar").classList.remove("open");
  }

  Array.prototype.forEach.call(document.querySelectorAll(".nav-item[data-view]"), function (b) {
    b.addEventListener("click", function () { setView(b.getAttribute("data-view")); });
  });
  $("menuBtn").addEventListener("click", function () { $("sidebar").classList.toggle("open"); });
  $("refreshBtn").addEventListener("click", async function () {
    $("refreshBtn").textContent = "↻ …";
    await loadAll();
    $("refreshBtn").textContent = "↻ Actualizar";
    toast("Datos actualizados", "ok");
  });

  // --------------------------------------------------------------- filters
  $("q").addEventListener("input", debounce(function () {
    state.filters.q = $("q").value;
    state.page = 1;
    renderTable();
  }, 200));
  ["fStatus", "fMethod", "fFrom", "fTo"].forEach(function (id) {
    $(id).addEventListener("change", function () {
      state.filters.status = $("fStatus").value;
      state.filters.method = $("fMethod").value;
      state.filters.from = $("fFrom").value;
      state.filters.to = $("fTo").value;
      state.page = 1;
      renderTable();
      $("viewMeta").textContent = filtered().length + " resultados";
    });
  });
  $("clearFilters").addEventListener("click", function () {
    $("q").value = ""; $("fStatus").value = ""; $("fMethod").value = ""; $("fFrom").value = ""; $("fTo").value = "";
    state.filters = { q: "", status: "", method: "", from: "", to: "" };
    state.page = 1;
    renderTable();
  });
  $("prevPage").addEventListener("click", function () { if (state.page > 1) { state.page--; renderTable(); } });
  $("nextPage").addEventListener("click", function () { state.page++; renderTable(); });

  $("exportBtn").addEventListener("click", function () {
    var list = filtered();
    if (!list.length) return toast("No hay pedidos para exportar", "err");
    var head = ["Codigo", "Fecha", "Nombre", "Email", "WhatsApp", "Metodo", "MontoUSD", "MontoBs", "Referencia", "Estado", "Aprobado"];
    var rows = list.map(function (o) {
      return [o.code, fmt(o.created_at), o.buyer_name, o.email, o.phone || "", o.method, o.amount_usd, o.amount_bs || "", o.reference || "", o.status, o.approved_at ? fmt(o.approved_at) : ""];
    });
    var csv = [head].concat(rows).map(function (r) {
      return r.map(function (v) { return '"' + String(v == null ? "" : v).replace(/"/g, '""') + '"'; }).join(",");
    }).join("\r\n");
    var blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8" });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "pedidos-china-freight-" + new Date().toISOString().slice(0, 10) + ".csv";
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
  });

  // ------------------------------------------------------------- new sale
  function openSale() {
    $("saleOverlay").hidden = false;
    $("saleDrawer").hidden = false;
    $("mAmount").value = state.settings ? state.settings.price_usd : "";
  }
  function closeSale() {
    $("saleOverlay").hidden = true;
    $("saleDrawer").hidden = true;
    err($("saleError"), "");
    $("saleForm").reset();
  }
  $("newSaleBtn").addEventListener("click", openSale);
  $("closeSale").addEventListener("click", closeSale);
  $("saleOverlay").addEventListener("click", closeSale);

  $("saleForm").addEventListener("submit", async function (e) {
    e.preventDefault();
    err($("saleError"), "");
    var name = $("mName").value.trim();
    var email = $("mEmail").value.trim().toLowerCase();
    var amount = Number($("mAmount").value) || 0;
    if (name.length < 2) return err($("saleError"), "Escribe el nombre del comprador.");
    if (!/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(email)) return err($("saleError"), "Correo inválido.");
    if (amount <= 0) return err($("saleError"), "El monto debe ser mayor que cero.");

    var method = $("mMethod").value;
    var code = "CFS-" + crypto.randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase();
    var rate = state.settings ? Number(state.settings.rate_bs) : 0;
    var payload = {
      code: code,
      buyer_name: name,
      email: email,
      phone: $("mPhone").value.trim() || null,
      method: method,
      amount_usd: amount,
      amount_bs: method === "pago_movil" && rate > 0 ? Math.round(amount * rate * 100) / 100 : null,
      rate_bs: method === "pago_movil" ? rate : null,
      reference: $("mRef").value.trim() || null,
      status: "approved",
      approved_at: new Date().toISOString(),
      reviewed_by: state.user.id,
      ip: "manual"
    };
    var btn = $("saleBtn");
    btn.disabled = true;
    btn.textContent = "REGISTRANDO…";
    var res = await sb.from("orders").insert(payload).select("*").single();
    if (res.error) {
      btn.disabled = false;
      btn.textContent = "REGISTRAR Y APROBAR";
      return err($("saleError"), res.error.message);
    }
    await sb.from("order_events").insert({ order_id: res.data.id, type: "created", message: "Venta registrada manualmente", actor: state.user.email });
    btn.disabled = false;
    btn.textContent = "REGISTRAR Y APROBAR";
    closeSale();
    toast("Venta registrada y aprobada: " + code, "ok");
    await loadAll();
    openDrawer(res.data);
  });

  // ------------------------------------------------------------------- boot
  init();
})();
