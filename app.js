/* Grok Bot desk app. Plain JS, no framework, no build step.
   Plan A: open {URL}#t={APP_TOKEN} once -> localStorage, /api/* + SSE.
   Plan B: open {URL}#d={DATA_PATH} once -> localStorage, polls /d/{DATA_PATH}/*.json (read-only).
   Every FOMO link comes from the server (links.py); this file never builds one. */
(function () {
  "use strict";
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var view = $("#view"), offRow = $("#offline"), toastEl = $("#toast");
  var reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var RANGES = ["LIVE", "1H", "4H", "1D", "1W", "ALL"];
  var AGENTS = ["scanner", "auditor", "analyst", "executor", "risk"];
  var COLORS = { scanner: "#64d2ff", auditor: "#64d2ff", analyst: "#ffd60a", executor: "#00d35a", risk: "#ff6b9a" };
  var POLL_MS = 15000;

  var S = { hosting: null, token: null, dp: null, cache: {}, last: null, fails: 0, retryAt: 0, retryTimer: null,
            range: localStorage.getItem("desk_range") || "LIVE", chartState: null, beam: {}, actRows: null, actNext: null,
            search: false, route: { name: "home" }, busy: false, authError: false };

  // ------------------------------------------------------------------ boot: #t= / #d=
  (function boot() {
    var h = location.hash || "";
    var m = h.match(/^#t=([^&]+)/), d = h.match(/^#d=([^&]+)/);
    if (m) { localStorage.setItem("desk_token", decodeURIComponent(m[1])); localStorage.removeItem("desk_dp"); }
    if (d) { localStorage.setItem("desk_dp", decodeURIComponent(d[1])); localStorage.removeItem("desk_token"); }
    if (m || d) history.replaceState(null, "", location.pathname + location.search + "#/home");
    S.token = localStorage.getItem("desk_token");
    S.dp = localStorage.getItem("desk_dp");
    S.hosting = S.token ? "A" : (S.dp ? "B" : null);
  })();

  // ------------------------------------------------------------------ helpers
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function safeUrl(u) { return /^https:\/\//.test(u || "") ? u : "#"; }
  function n2(v) { return Number(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function usd(v) { return v == null ? "n/a" : (v < 0 ? "-$" : "$") + n2(Math.abs(v)); }
  function compact(v) {
    if (v == null) return "n/a";
    var a = Math.abs(v);
    if (a >= 1e9) return "$" + (v / 1e9).toFixed(2) + "B";
    if (a >= 1e6) return "$" + (v / 1e6).toFixed(2) + "M";
    if (a >= 1e3) return "$" + (v / 1e3).toFixed(1) + "K";
    return "$" + n2(v);
  }
  function price(p) {
    if (p == null) return "n/a";
    if (p >= 1) return "$" + n2(p);
    var s = p.toFixed(12), dec = s.split(".")[1] || "", lead = dec.length - dec.replace(/^0+/, "").length;
    return "$" + p.toFixed(Math.min(12, lead + 4));
  }
  // big price: leading zeros as a subscript count ($0.0₃2884), so it fits at 66px
  function bigPrice(p) {
    if (p == null) return "n/a";
    if (p >= 0.001) return price(p);
    var dec = p.toFixed(14).split(".")[1], lead = dec.length - dec.replace(/^0+/, "").length;
    var sub = String(lead).split("").map(function (d) { return "₀₁₂₃₄₅₆₇₈₉".charAt(+d); }).join("");
    return "$0.0" + sub + dec.substr(lead, 4);
  }
  function pct(v) { return (v >= 0 ? "+" : "-") + Math.abs(v).toFixed(2) + "%"; }
  function hhmm(t) { var d = new Date(t); return ("0" + d.getHours()).slice(-2) + ":" + ("0" + d.getMinutes()).slice(-2); }
  function valCls(v) { v = String(v || ""); return v.charAt(0) === "+" ? "up" : (v.charAt(0) === "-" ? "down" : (v === "Skipped" ? "skip" : "")); }
  function toast(msg) {
    toastEl.textContent = msg; toastEl.hidden = false;
    clearTimeout(toast.t); toast.t = setTimeout(function () { toastEl.hidden = true; }, 2600);
  }
  function sk(h, extra) { return '<div class="sk" style="height:' + h + 'px;' + (extra || "") + '"></div>'; }
  var ICON = {
    back: '<svg viewBox="0 0 13 21"><path d="M11 2 2.5 10.5 11 19"/></svg>',
    search: '<svg viewBox="0 0 24 24"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 5 5"/></svg>',
    bell: '<svg viewBox="0 0 24 24"><path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15zM10 20.5a2 2 0 0 0 4 0"/></svg>',
    shield: '<svg viewBox="0 0 16 16"><path d="M8 1 2.5 3v4.3c0 3.4 2.3 6.4 5.5 7.7 3.2-1.3 5.5-4.3 5.5-7.7V3z"/></svg>'
  };

  // ------------------------------------------------------------------ data (plan A api / plan B files)
  var fileCache = {};
  function bFile(name) {
    return fetch("d/" + encodeURIComponent(S.dp) + "/" + name + "?_=" + Date.now(), { cache: "no-store" })
      .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); });
  }
  function get(path) {
    if (S.hosting === "A") {
      return fetch("/api/" + path, { headers: { Authorization: "Bearer " + S.token }, cache: "no-store" }).then(function (r) {
        if (r.status === 401) { S.authError = true; throw new Error("401"); }
        if (!r.ok) throw new Error("HTTP " + r.status);
        S.authError = false;
        return r.json();
      });
    }
    var m;
    if (path === "state") return bFile("state.json");
    if ((m = path.match(/^chart\?range=(\w+)/))) return bFile("chart.json").then(function (j) { return j[m[1]]; });
    if (/^activity/.test(path)) return path.indexOf("before=") > 0 ? Promise.resolve({ rows: [], next: null }) : bFile("activity.json");
    if ((m = path.match(/^coin\/(\w+)$/))) return bFile("coin/" + m[1] + ".json");
    if ((m = path.match(/^audit\/(\w+)$/))) return bFile("audit/" + m[1] + ".json");
    if ((m = path.match(/^agents\/(\w+)\/decisions$/))) {
      var now = Date.now();
      if (fileCache.agents && now - fileCache.agents.t < 5000) return Promise.resolve(fileCache.agents.j[m[1]]);
      return bFile("agents.json").then(function (j) { fileCache.agents = { t: now, j: j }; return j[m[1]]; });
    }
    if (path === "account") return bFile("account.json");
    if (path === "settings") return bFile("settings.json");
    return Promise.reject(new Error("no file for " + path));
  }
  function post(path, body) {
    if (S.hosting !== "A") return Promise.reject(new Error("Read-only on this link"));
    return fetch("/api/" + path, { method: "POST", headers: { Authorization: "Bearer " + S.token, "Content-Type": "application/json" },
      body: JSON.stringify(body || {}) }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok) throw new Error(j.error || ("HTTP " + r.status));
        return j;
      });
    });
  }

  // ------------------------------------------------------------------ router
  function parseRoute() {
    var h = (location.hash || "#/home").replace(/^#\/?/, "");
    var parts = h.split("/");
    var name = parts[0] || "home";
    if (["home", "agents", "activity", "account", "coin", "audit"].indexOf(name) < 0) name = "home";
    return { name: name, arg: parts[1] ? decodeURIComponent(parts[1]) : null };
  }
  var SCREENS = {
    home: { paths: function () { return ["state", "chart?range=" + S.range, "activity"]; }, render: renderHome, skeleton: skHome, poll: true },
    agents: { paths: function () { return ["state"].concat(AGENTS.map(function (a) { return "agents/" + a + "/decisions"; })); }, render: renderAgents, skeleton: skAgents, poll: true },
    activity: { paths: function () { return ["activity"]; }, render: renderActivity, skeleton: skList, poll: true },
    account: { paths: function () { return ["account", "settings"]; }, render: renderAccount, skeleton: skAccount, poll: false },
    coin: { paths: function (r) { return ["coin/" + r.arg]; }, render: renderCoin, skeleton: skCoin, poll: true },
    audit: { paths: function (r) { return ["audit/" + (r.arg || "latest")]; }, render: renderAudit, skeleton: skAudit, poll: true }
  };
  function navTo() {
    S.route = parseRoute();
    view.dataset.screen = "";
    S.chartState = null;
    if (S.route.name === "activity") { S.actRows = null; S.actNext = null; }
    if (S.route.name !== "coin") document.querySelector("main").classList.remove("has-cta");
    var tab = { coin: null, audit: null }[S.route.name] === undefined ? S.route.name : null;
    Array.prototype.forEach.call(document.querySelectorAll(".tab"), function (a) { a.classList.toggle("on", a.dataset.tab === tab); });
    window.scrollTo(0, 0);
    refresh(true);
  }
  window.addEventListener("hashchange", navTo);

  // ------------------------------------------------------------------ refresh / offline
  function cached(paths) { return paths.map(function (p) { return S.cache[p]; }); }
  function refresh(first) {
    if (!S.hosting) { renderNoLink(); return; }
    var scr = SCREENS[S.route.name], route = S.route, paths = scr.paths(route);
    var have = cached(paths);
    var all = have.every(function (x) { return x !== undefined; });
    if (first) { if (all) scr.render(have, route); else view.innerHTML = scr.skeleton(); }
    return Promise.all(paths.map(get)).then(function (data) {
      paths.forEach(function (p, i) { S.cache[p] = data[i]; });
      S.last = Date.now(); S.fails = 0; setOffline(false);
      if (S.route !== route) return;
      scr.render(data, route);
    }).catch(function (e) {
      if (S.route !== route) return;
      if (S.authError) { renderNoLink(true); return; }
      S.fails++; setOffline(true);
      // keep the last good numbers on screen
      if (!first && all) scr.render(have, route);
    });
  }
  function setOffline(on) {
    document.body.classList.toggle("is-offline", on);
    clearInterval(S.retryTimer);
    if (!on) { offRow.hidden = true; return; }
    var wait = Math.min(30, 5 * Math.pow(2, Math.max(0, S.fails - 1)));
    S.retryAt = Date.now() + wait * 1000;
    var tick = function () {
      var n = Math.max(0, Math.ceil((S.retryAt - Date.now()) / 1000));
      offRow.textContent = "Desk offline · retrying in " + n + "s · last update " + (S.last ? hhmm(S.last) : "never");
      offRow.hidden = false;
      if (n <= 0) { clearInterval(S.retryTimer); refresh(false); }
    };
    tick(); S.retryTimer = setInterval(tick, 1000);
  }
  setInterval(function () {
    var scr = SCREENS[S.route.name];
    if (S.hosting && scr.poll && !document.hidden && !offRow.hidden === false) refresh(false);
  }, POLL_MS);
  var sseTimer = null;
  function startSSE() {
    if (S.hosting !== "A" || !window.EventSource) return;
    var es = new EventSource("/api/stream?t=" + encodeURIComponent(S.token));
    ["scan", "audit_layer", "verdict", "signal", "fill", "exit", "balance"].forEach(function (ev) {
      es.addEventListener(ev, function () {
        var scr = SCREENS[S.route.name];
        if (!scr.poll) return;
        clearTimeout(sseTimer); sseTimer = setTimeout(function () { refresh(false); }, ev === "audit_layer" ? 150 : 500);
      });
    });
  }

  function renderNoLink(bad) {
    view.innerHTML = '<div class="nav"><div class="big">Grok Bot</div></div><div class="empty">' +
      (bad ? "This link's token was refused. Open your desk link with #t= once more." : "Open your desk link once (it ends in #t=… or #d=…) to sign this phone in.") + "</div>";
  }

  // ------------------------------------------------------------------ shared bits
  function paperPill(mode) { return mode === "PAPER" ? '<span class="pill paper">PAPER</span>' : ""; }
  function backBar(title, right) {
    return '<div class="nav"><a class="back" href="javascript:history.length>1?history.back():location.hash=\'#/home\'">' + ICON.back + '<span>Back</span></a>' +
      '<div class="title" style="justify-content:center">' + esc(title || "") + '</div>' + (right || '<span style="width:64px"></span>') + "</div>";
  }
  function actRow(r) {
    var href = r.mint ? (r.open === "coin" ? "#/coin/" + encodeURIComponent(r.mint) : "#/audit/" + encodeURIComponent(r.mint)) : "#/activity";
    var ic = { bought: "+", sold: "$", stopped: "−", rejected: "✕" }[r.kind] || "·";
    return '<a class="row" href="' + href + '"><div class="ico ' + esc(r.kind) + '">' + ic + '</div><div class="main"><div class="t">' + esc(r.title) +
      '</div><div class="s">' + esc(r.subtitle) + '</div></div><div class="v ' + valCls(r.value) + '">' + esc(r.value) + "</div></a>";
  }

  // ------------------------------------------------------------------ odometer
  function odometer(el, text) {
    var prev = el.dataset.v;
    el.dataset.v = text;
    var animate = !reduced && prev != null && prev !== text;
    var out = "", n = text.length;
    for (var i = 0; i < n; i++) {
      var ch = text.charAt(i);
      if (/\d/.test(ch)) {
        var pc = prev != null ? prev.charAt(prev.length - (n - i)) : "";
        var from = /\d/.test(pc) ? +pc : +ch;
        var col = "";
        for (var d = 0; d <= 9; d++) col += "<span>" + d + "</span>";
        out += '<span class="odo-ch"><span class="odo-col" data-to="' + ch + '" data-delay="' + ((n - 1 - i) * 30) +
          '" style="transform:translateY(' + (-(animate ? from : +ch) * 1.02) + 'em)">' + col + "</span></span>";
      } else out += "<span>" + esc(ch) + "</span>";
    }
    el.innerHTML = out;
    if (animate) {
      el.getBoundingClientRect();
      Array.prototype.forEach.call(el.querySelectorAll(".odo-col"), function (c) {
        c.style.transition = "transform 600ms cubic-bezier(0.22,1,0.36,1) " + c.dataset.delay + "ms";
        c.style.transform = "translateY(" + (-(+c.dataset.to) * 1.02) + "em)";
      });
    }
  }
  function fitBalance(el, pill) {
    var row = el.parentNode, avail = row.clientWidth - (pill ? pill.offsetWidth + 10 : 0);
    el.style.fontSize = "100px";
    var w = el.scrollWidth || 1;
    el.style.fontSize = Math.max(66, Math.min(100, Math.floor(100 * avail / w))) + "px";
  }

  // ------------------------------------------------------------------ HOME
  function skHome() {
    return '<div class="nav">' + sk(32, "width:32px;border-radius:16px") + '<div style="flex:1"></div></div>' +
      sk(84, "width:70%;margin-top:10px") + sk(22, "width:40%;margin-top:10px") + sk(230, "margin-top:18px") + sk(44, "margin-top:6px") +
      '<div class="sec-head"><h2>Agents</h2></div>' + sk(0, "width:calc(100vw - 32px);aspect-ratio:504/470;border-radius:calc(42*(100vw - 32px)/504)") +
      '<div class="sec-head"><h2>Activity</h2></div>' + sk(300);
  }
  function renderHome(d) {
    var st = d[0], ch = d[1], act = d[2];
    if (view.dataset.screen !== "home") {
      view.dataset.screen = "home";
      view.innerHTML =
        '<div class="nav"><a class="icon-btn" href="#/account" aria-label="Account"><span class="avatar">W</span></a>' +
        '<a class="title" href="#/agents">Grok Bot <span class="chev">›</span></a>' +
        '<button class="icon-btn" id="b-search" aria-label="Search">' + ICON.search + "</button>" +
        '<a class="icon-btn" id="b-bell" href="#/activity" aria-label="Notifications">' + ICON.bell + '<i class="dot" id="bell-dot" hidden></i></a></div>' +
        '<div id="searchbox" hidden><div class="search"><input id="q" placeholder="Name, symbol or mint" autocomplete="off" autocapitalize="off" spellcheck="false"></div><div id="qres" class="list"></div></div>' +
        '<div class="balance-row"><div class="balance" id="bal"></div><span id="paper"></span></div>' +
        '<div class="today" id="today"></div>' +
        '<div class="chart-wrap"><canvas id="line"></canvas><div class="chart-empty" id="chart-empty" hidden></div></div>' +
        '<div class="ranges" id="ranges">' + RANGES.map(function (r) { return '<button data-r="' + r + '"><span>' + r + "</span></button>"; }).join("") + "</div>" +
        '<div class="sec-head"><h2 id="ag-h"></h2></div><div class="carousel" id="car"></div>' +
        '<div class="sec-head"><h2>Activity</h2><a href="#/activity">See all</a></div><div id="act5"></div>';
      $("#ranges").addEventListener("click", function (e) {
        var b = e.target.closest("button"); if (!b) return;
        S.range = b.dataset.r; localStorage.setItem("desk_range", S.range); S.chartState = null; refresh(true);
      });
      $("#b-search").addEventListener("click", function () { var sb = $("#searchbox"); sb.hidden = !sb.hidden; if (!sb.hidden) $("#q").focus(); });
      $("#q").addEventListener("input", doSearch);
      $("#q").addEventListener("keydown", function (e) { if (e.key === "Enter") doSearch(e, true); });
      $("#b-bell").addEventListener("click", function () { localStorage.setItem("desk_seen", String(S.cache.state && S.cache.state.latestActivityId || 0)); });
    }
    // balance odometer + PAPER pill
    var bal = $("#bal"), paper = $("#paper");
    paper.innerHTML = paperPill(st.mode);
    odometer(bal, st.balance == null ? "$—" : usd(st.balance));
    fitBalance(bal, paper.firstChild);
    $("#today").innerHTML = st.todayPct == null ? '<span class="sec">Set your LIVE stack in Account</span>' :
      '<span class="' + (st.todayPct >= 0 ? "up" : "down") + '">' + pct(st.todayPct) + '</span><span class="sec">today</span>' +
      '<span class="pill mult">' + Number(st.multiplier).toFixed(2) + "×</span>";
    var seen = +(localStorage.getItem("desk_seen") || 0);
    $("#bell-dot").hidden = !(st.latestActivityId && st.latestActivityId > seen);
    // chart
    Array.prototype.forEach.call(document.querySelectorAll("#ranges button"), function (b) { b.classList.toggle("on", b.dataset.r === S.range); });
    S.chartState = window.DeskCharts.line($("#line"), ch, S.chartState);
    var ce = $("#chart-empty"); ce.hidden = !ch.empty || (ch.points || []).length > 1; ce.textContent = ch.empty || "";
    // agents carousel
    $("#ag-h").innerHTML = 'Agents <span class="ter">· ' + st.running + " running</span>";
    var car = $("#car"), sl = car.scrollLeft;
    car.innerHTML = st.agents.map(agentCard).join("");
    car.scrollLeft = sl;
    st.agents.forEach(function (a) { if (a.name === "analyst") window.DeskCharts.ring($("#ring"), a.last ? a.last.score : null, a.minScore); });
    // activity last 5
    var rows = (act.rows || []).slice(0, 5);
    $("#act5").innerHTML = rows.length ? '<div class="list">' + rows.map(actRow).join("") + "</div>" : '<div class="list"><div class="empty">Nothing yet tonight</div></div>';
  }
  function doSearch(e, go) {
    var q = $("#q").value.trim(), res = $("#qres");
    if (!q) { res.innerHTML = ""; return; }
    if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(q)) { if (go) location.hash = "#/coin/" + q; res.innerHTML = '<a class="row compact" href="#/coin/' + esc(q) + '"><div class="main"><div class="t">Open ' + esc(q.slice(0, 4) + "…" + q.slice(-4)) + "</div></div></a>"; return; }
    var seen = {}, hits = [], ql = q.toLowerCase();
    var pool = [];
    Object.keys(S.cache).forEach(function (k) {
      var v = S.cache[k]; if (!v) return;
      (v.rows || []).forEach(function (r) { if (r.mint) pool.push({ mint: r.mint, name: r.title.replace(/^(Bought|Sold|Stopped|Rejected) /, "") }); });
      (v.decisions || []).forEach(function (r) { pool.push({ mint: r.mint, name: r.name }); });
      (v.agents || []).forEach(function (a) { (a.feed || []).forEach(function (f) { pool.push({ mint: f.mint, name: f.name }); }); });
    });
    pool.forEach(function (p) { if (!seen[p.mint] && (String(p.name).toLowerCase().indexOf(ql) >= 0 || p.mint.indexOf(q) === 0)) { seen[p.mint] = 1; hits.push(p); } });
    res.innerHTML = hits.slice(0, 8).map(function (p) { return '<a class="row compact" href="#/coin/' + esc(p.mint) + '"><div class="main"><div class="t">' + esc(p.name) + '</div></div><span class="chev">›</span></a>'; }).join("") ||
      '<div class="row compact"><div class="main sec">No coin tonight matches. Paste the mint.</div></div>';
  }
  function agentCard(a) {
    var c = COLORS[a.name], st = a.status === "running" ? "" : a.status;
    var head = '<div class="who"><i style="background:' + c + '"></i>' + esc(a.title) + '<span class="st">' + esc(st) + "</span></div>";
    var body = "";
    if (a.name === "scanner") {
      body = a.feed.length ? a.feed.map(function (f) {
        return '<div class="feed-row ' + (f.killed ? "killed" : "passed") + '"><span class="n">' + esc(f.name) + '</span><span class="r">' + esc(f.reason) + "</span></div>";
      }).join("") : '<div class="empty-note">Listening for graduations</div>';
      return '<a class="acard" href="#/agents">' + head + '<div class="count">' + esc(a.countText) + '</div><div class="body">' + body + "</div></a>";
    }
    if (a.name === "auditor") {
      var l = a.last;
      var strips = (l ? l.strips : ["", "", "", "", "", "", "", ""]).map(function (s) { return "<b class=\"" + (s === "pass" ? "pass" : s === "fail" ? "fail" : "") + "\"></b>"; }).join("");
      body = '<div class="strips">' + strips + "</div>" +
        (l ? '<div class="big-line ' + (l.status === "cleared" ? "up" : l.status === "rejected" ? "down" : "sec") + '">' + esc(l.text) + '</div><div class="sec">' + esc(l.name) + "</div>"
           : '<div class="empty-note">No coin taken apart yet</div>');
      return '<a class="acard" href="' + (l ? "#/audit/" + encodeURIComponent(l.mint) : "#/audit/latest") + '">' + head + '<div class="count">' + esc(a.countText) +
        '</div><div class="body">' + body + '</div><div class="foot">' + esc(a.rejectedText) + "</div></a>";
    }
    if (a.name === "analyst") {
      var v = a.last;
      body = '<div class="ring-wrap"><canvas id="ring"></canvas><div>' + (v ? '<div class="big-line">' + esc(v.name) + '</div><div class="' + (v.passed ? "up" : "sec") + '">' +
        esc(v.passed ? "→ executor" : (a.mode === "rules" ? "Analyst (rules) · " : "Analyst · ") + v.reason) + "</div>" : '<div class="empty-note">Nothing scored yet</div>') + "</div></div>";
      return '<a class="acard" href="#/agents">' + head + '<div class="count">' + esc(a.countText) + '</div><div class="body">' + body +
        '</div><div class="foot">' + a.scored + " scored · " + esc(a.mode) + " mode</div></a>";
    }
    if (a.name === "executor") {
      var x = a.last;
      body = x ? '<div class="big-line">' + esc(x.sizeText) + '</div><div class="sec">' + esc(x.name) + '</div><div style="flex:1"></div>' +
        '<div class="bar"><i style="width:' + (x.progress != null ? x.progress : (x.status === "bought" ? 100 : 0)) + '%"></i></div><div class="' + (x.status === "bought" ? "up" : "sec") + '">' + esc(x.barText) + "</div>"
        : '<div class="empty-note">No push yet tonight</div>';
      return '<a class="acard" href="' + (x ? "#/coin/" + encodeURIComponent(x.mint) : "#/agents") + '">' + head + '<div class="count">' + esc(a.countText) + '</div><div class="body">' + body + "</div></a>";
    }
    // risk
    body = '<div class="big-line">' + (a.open ? a.open + " open" : "No open position") + "</div>" +
      (a.lastExit ? '<div class="sec">' + esc(a.lastExit) + (a.lastExitName ? " · " + esc(a.lastExitName) : "") + "</div>" : "");
    return '<a class="acard" href="#/agents">' + head + '<div class="count">' + esc(a.countText) + '</div><div class="body">' + body +
      '</div><div class="foot"><span class="pill mono red">' + esc(a.pills[0]) + '</span><span class="pill mono green">' + esc(a.pills[1]) + "</span></div></a>";
  }

  // ------------------------------------------------------------------ AGENTS TAB
  function skAgents() { var s = '<div class="nav"><div class="big">Agents</div></div>'; for (var i = 0; i < 5; i++) s += sk(260, "margin-bottom:12px;border-radius:16px"); return s; }
  function renderAgents(d) {
    view.dataset.screen = "agents";
    var st = d[0], ro = S.hosting !== "A";
    var html = '<div class="nav"><div class="big">Agents</div></div>';
    st.agents.forEach(function (a, i) {
      var dec = (d[i + 1] && d[i + 1].decisions) || [];
      var on = !a.paused, dis = ro || (a.locked && on);
      html += '<section class="agent-full" id="ag-' + a.name + '"><div class="hd"><span class="sdot ' + esc(a.status) + '"></span><span class="nm">' + esc(a.title) +
        '</span><span class="cnt">' + esc(a.countText === "Scoring" ? a.scored + " scored" : a.countText === "Guarding" ? a.open + " open" : a.countText) + "</span>" +
        '<span class="switch-hit"><button class="switch ' + (on ? "on" : "") + '" data-agent="' + a.name + '" aria-label="' + (on ? "Pause " : "Resume ") + esc(a.title) + '"' + (dis ? " disabled" : "") + "></button></span></div>" +
        '<div class="sec" style="font-size:15px">' + (a.status === "running" ? "Running" : a.status === "paused" ? "Paused" : "Down") + "</div>" +
        (a.locked ? '<div class="lock-note">Locked while a position is open</div>' : "") +
        (dec.length ? dec.map(function (x) {
          return '<div class="dec"><span class="tm">' + esc(x.time) + '</span><a class="cn" href="' + safeUrl(x.coin_url) + '" target="_blank" rel="noopener">' + esc(x.name) +
            '</a><span class="vr">' + esc(x.verdict) + (x.reason ? " · " + esc(x.reason) : "") + "</span></div>";
        }).join("") : '<div class="dec"><span></span><span class="sec">' + (a.name === "scanner" ? "Listening for graduations" : "Nothing yet tonight") + "</span></div>") +
        '<a class="linkbtn" href="#/account/' + (a.name === "analyst" ? "analyst" : a.name) + '">Settings</a></section>';
    });
    view.innerHTML = html;
    Array.prototype.forEach.call(view.querySelectorAll(".switch[data-agent]"), function (b) {
      b.addEventListener("click", function () {
        var on = b.classList.contains("on"), name = b.dataset.agent;
        post("agents/" + name + "/" + (on ? "pause" : "resume")).then(function (j) { toast(j.message); refresh(false); }).catch(function (e) { toast(e.message); });
      });
    });
  }

  // ------------------------------------------------------------------ ACTIVITY TAB
  function skList() { var s = '<div class="nav"><div class="big">Activity</div></div><div class="list">'; for (var i = 0; i < 8; i++) s += '<div class="row">' + sk(36, "width:36px;border-radius:18px") + '<div class="main">' + sk(16, "width:60%") + sk(13, "width:40%;margin-top:6px") + "</div></div>"; return s + "</div>"; }
  function renderActivity(d) {
    view.dataset.screen = "activity";
    var a = d[0];
    if (!S.actRows || S.actRows.length <= 30) { S.actRows = a.rows || []; S.actNext = a.next; }
    if (S.cache.state) localStorage.setItem("desk_seen", String(S.cache.state.latestActivityId || 0));
    view.innerHTML = '<div class="nav"><div class="big">Activity</div></div>' +
      (S.actRows.length ? '<div class="list">' + S.actRows.map(actRow).join("") + "</div>" + (S.actNext ? '<button class="more" id="more">Show more</button>' : "")
        : '<div class="list"><div class="empty">Nothing yet tonight</div></div>');
    var m = $("#more");
    if (m) m.addEventListener("click", function () {
      get("activity?before=" + S.actNext).then(function (j) { S.actRows = S.actRows.concat(j.rows); S.actNext = j.next; renderActivity([{ rows: S.actRows, next: S.actNext }]); })
        .catch(function () { toast("Desk offline"); });
    });
  }

  // ------------------------------------------------------------------ AUDITOR SCREEN
  function skAudit() { return backBar("Auditor") + '<div style="width:220px;margin:18px auto">' + sk(236, "border-radius:110px/22px") + "</div>" + sk(56) + '<div style="height:12px"></div>' + sk(8 * 52); }
  function renderAudit(d, route) {
    var a = d[0], key = a.mint || "none";
    var ro = S.hosting !== "A";
    if (!a.mint || !a.layers.length) {
      view.dataset.screen = "audit";
      var discs = ""; for (var i = 0; i < 8; i++) discs += '<div class="disc" style="top:' + (i * 27) + 'px;z-index:' + (8 - i) + '"></div>';
      view.innerHTML = backBar("Auditor") + '<div class="discs">' + discs + '</div><div class="empty">No coin taken apart yet</div>' + auditToggle(a.enabled, ro);
      bindAuditToggle();
      return;
    }
    var b = S.beam[key] || (S.beam[key] = { shown: reduced ? 8 : 0, running: false });
    if (view.dataset.screen !== "audit:" + key) {
      view.dataset.screen = "audit:" + key;
      var html = backBar(a.name, "") + '<div class="discs" id="discs">';
      for (var j = 0; j < 8; j++) html += '<div class="disc" id="disc' + j + '" style="top:' + (j * 27) + 'px;z-index:' + (8 - j) + '"></div>';
      html += '<div class="beam" id="beam" hidden></div></div><div id="banner"></div><div class="list" id="lrows"></div>' + auditToggle(a.enabled, ro) +
        '<a class="cta" style="position:static;margin-top:16px" href="' + safeUrl(a.button.url) + '" target="_blank" rel="noopener">' + esc(a.button.text) + "</a>";
      view.innerHTML = html;
      bindAuditToggle();
    }
    S.auditData = a;
    paintAudit(a, b);
    if (!b.running) stepBeam(key);
  }
  function auditToggle(on, ro) {
    return '<div class="list" style="margin-top:14px"><div class="row compact"><div class="main"><div class="t">Take apart before buying</div></div>' +
      '<span class="switch-hit"><button class="switch ' + (on ? "on" : "") + '" id="aud-tg"' + (ro ? " disabled" : "") + "></button></span></div></div>";
  }
  function bindAuditToggle() {
    var t = $("#aud-tg"); if (!t) return;
    t.addEventListener("click", function () { setAuditor(!t.classList.contains("on")); });
  }
  function setAuditor(on) {
    if (!on) {
      if (!confirm("Turn off the Auditor? Coins go to the Analyst without the 8 checks.")) return;
      if (!confirm("Are you sure? Every push will say \"Auditor off\" until you turn it back on.")) return;
    }
    post("settings", { key: "auditor.enabled", value: on }).then(function (j) { toast(j.changes[0].reply); S.cache = {}; view.dataset.screen = ""; refresh(true); })
      .catch(function (e) { toast(e.message); });
  }
  function paintAudit(a, b) {
    var L = a.layers, done = b.shown >= 8 || L.slice(0, b.shown).some(function (l) { return l.state === "fail"; });
    var failAt = -1;
    for (var i = 0; i < 8; i++) {
      var el = $("#disc" + i); if (!el) return;
      var l = L[i], cls = "disc";
      if (i < b.shown) { cls += l.state === "pass" ? " pass" : l.state === "fail" ? " fail" : " nc"; if (l.state === "fail") failAt = i; }
      else if (failAt >= 0 && i > failAt) cls += " nc";
      el.className = cls; el.textContent = i < b.shown ? (l.state === "pass" ? "✓" : l.state === "fail" ? "✕" : "") : "";
    }
    $("#lrows").innerHTML = L.map(function (l, i) {
      var shown = i < b.shown || (failAt >= 0 && i > failAt);
      var mk = shown ? (l.state === "pass" ? '<span class="mk ok">✓</span>' : l.state === "fail" ? '<span class="mk no">✕</span>' : '<span class="mk ter">–</span>') : '<span class="mk ter">·</span>';
      return '<div class="row compact lrow">' + mk + '<div class="main"><div class="t">' + esc(l.name) + '</div></div><div class="v">' + (shown ? esc(l.value) : "") + "</div></div>";
    }).join("");
    var ban = $("#banner");
    ban.innerHTML = done && a.banner ? '<div class="banner ' + esc(a.status) + '"><div class="b1">' + esc(a.banner) + '</div><div class="b2">' + esc(a.bannerSub) + "</div></div>"
      : (a.status === "running" ? '<div class="banner"><div class="b2">taking apart...</div></div>' : "");
  }
  function stepBeam(key) {
    var b = S.beam[key], a = S.auditData, beam = $("#beam");
    if (!a || a.mint !== key || !beam) { b.running = false; return; }
    var L = a.layers;
    if (b.shown >= 8 || L.slice(0, b.shown).some(function (l) { return l.state === "fail"; })) { beam.hidden = true; b.running = false; paintAudit(a, b); return; }
    var i = b.shown;
    if (L[i].state === "pending") { // the server hasn't sent this layer: the beam waits on it
      beam.hidden = false; beam.style.top = (i * 27 + 21) + "px"; b.running = false; return;
    }
    b.running = true; beam.hidden = false;
    requestAnimationFrame(function () { beam.style.top = (i * 27 + 21) + "px"; });
    setTimeout(function () {
      b.shown = i + 1; paintAudit(S.auditData, b);
      setTimeout(function () { stepBeam(key); }, 150);
    }, 350);
  }

  // ------------------------------------------------------------------ COIN SCREEN
  function skCoin() { return backBar("") + '<div class="coin-head">' + sk(40, "width:40px;border-radius:20px") + '<div style="flex:1">' + sk(20, "width:50%") + sk(14, "width:60%;margin-top:6px") + "</div></div>" +
    sk(70, "width:75%;margin-top:14px") + sk(18, "width:40%;margin-top:8px") + sk(260, "margin-top:16px") + '<div class="stats">' + sk(64) + sk(64) + sk(64) + sk(64) + "</div>"; }
  function renderCoin(d) {
    var c = d[0];
    view.dataset.screen = "coin";
    document.querySelector("main").classList.add("has-cta");
    var shield = c.shield ? '<span class="chip">' + ICON.shield + esc(c.shield) + "</span>" : "";
    var html = backBar("", '<span style="display:flex;gap:6px;align-items:center">' + paperPill(c.mode) + shield + "</span>") +
      '<div class="coin-head">' + (c.image ? '<img src="' + esc(safeUrl(c.image)) + '" alt="" referrerpolicy="no-referrer">' : '<div class="ph"></div>') +
      '<div><div class="nm">' + esc(c.name) + '</div><div class="sub">' + esc(c.subtitle) + "</div></div></div>" +
      '<div class="price" id="bigprice">' + esc(bigPrice(c.price)) + "</div>" +
      (c.sinceEntryPct != null ? '<div class="since ' + (c.sinceEntryPct >= 0 ? "up" : "down") + '">' + (c.sinceEntryPct >= 0 ? "▲ " : "▼ ") + Math.abs(c.sinceEntryPct).toFixed(2) + '% <span class="sec" style="font-weight:400">since entry</span></div>' : "") +
      '<div class="candles"><canvas id="cnd"></canvas>' + (c.candles.length ? "" : '<div class="chart-empty">Waiting for prices</div>') + "</div>" +
      '<div class="stats">' + stat("Market cap", compact(c.stats.marketCap)) + stat("Liquidity", compact(c.stats.liquidity)) +
      stat("24h volume", compact(c.stats.volume24h)) + stat("Holders", c.stats.holders == null ? "n/a" : Number(c.stats.holders).toLocaleString("en-US")) + "</div>";
    if (c.position) {
      html += '<div class="card"><div class="h">' + esc(c.position.text) + '</div>' +
        '<div class="kv"><span>Entry</span><b>' + esc(price(c.position.entry)) + "</b></div>" +
        (c.position.pnlUsd != null ? '<div class="kv"><span>Now</span><b class="' + (c.position.pnlUsd >= 0 ? "up" : "down") + '">' + (c.position.pnlUsd >= 0 ? "+" : "") + esc(usd(c.position.pnlUsd)) + "</b></div>" : "") + "</div>";
    }
    if (c.exit) {
      html += '<div class="card"><div class="h">Exit</div><div class="kv"><span>Stop line</span><b class="down">' + esc(c.exit.stopText) + '</b></div>' +
        '<div class="kv"><span>Trail line</span><b>' + esc(c.exit.trailText) + '</b></div><div class="kv"><span>Timeout</span><b>' + esc(c.exit.timeoutText) + "</b></div></div>";
    }
    html += '<a class="cta" href="' + safeUrl(c.button.url) + '" target="_blank" rel="noopener">' + esc(c.button.text) + "</a>";
    view.innerHTML = html;
    var bp = $("#bigprice"); bp.style.fontSize = "100px";
    var avail = view.clientWidth - 32, w = bp.getBoundingClientRect().width || 1;
    bp.style.fontSize = Math.max(66, Math.min(100, Math.floor(100 * avail / w))) + "px";
    window.DeskCharts.candles($("#cnd"), c.candles, c.exitLine);
  }
  function stat(k, v) { return '<div class="stat"><div class="k">' + esc(k) + '</div><div class="vv">' + esc(v) + "</div></div>"; }

  // ------------------------------------------------------------------ ACCOUNT TAB
  function skAccount() { return '<div class="nav"><div class="big">Account</div></div>' + sk(104) + '<div style="height:26px"></div>' + sk(104) + '<div style="height:26px"></div>' + sk(104) + '<div style="height:26px"></div>' + sk(400); }
  function renderAccount(d, route) {
    var acc = d[0], set = d[1], ro = acc.readOnly || S.hosting !== "A";
    if (document.activeElement && view.contains(document.activeElement) && document.activeElement.tagName === "INPUT") return;
    view.dataset.screen = "account";
    var live = acc.mode === "LIVE";
    var stackKey = live ? "desk.live_stack" : "desk.paper_start_stack", stackVal = live ? acc.liveStack : acc.paperStartStack;
    var t = acc.ticket || {};
    var standalone = (window.navigator.standalone === true) || (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches);
    var html = '<div class="nav"><div class="big">Account</div></div>' +
      '<div class="group-title">Desk</div><div class="list">' +
      '<div class="row compact"><div class="main"><div class="t">Mode</div></div><div class="seg" id="mode">' +
      '<button data-m="PAPER" class="' + (!live ? "on paper" : "") + '"' + (ro ? " disabled" : "") + '>PAPER</button><button data-m="LIVE" class="' + (live ? "on" : "") + '"' + (ro ? " disabled" : "") + ">LIVE</button></div></div>" +
      '<div class="row compact"><div class="main"><div class="t">' + (live ? "LIVE stack" : "PAPER start stack") + '</div><div class="s">Balance ' + esc(acc.balance == null ? "not set" : usd(acc.balance)) + "</div></div>" +
      '<input class="field" id="stack" inputmode="decimal" value="' + esc(stackVal == null ? "" : stackVal) + '" placeholder="$"' + (ro ? " disabled" : "") + "></div></div>" +
      (t.message ? '<div class="note" style="color:' + (t.status === "skip" ? "var(--red)" : "var(--orange)") + '">' + esc(t.message) + "</div>" : "") +
      (!live && !acc.fullPaperNight ? '<div class="note">LIVE unlocks after 1 full PAPER night.</div>' : "") +
      '<div class="group-title">FOMO</div><div class="list">' +
      '<a class="row compact" href="' + safeUrl(acc.profile_url) + '" target="_blank" rel="noopener"><div class="main"><div class="t">Your FOMO profile</div><div class="s">@' + esc(acc.fomo_handle) + '</div></div><span class="chev">›</span></a>' +
      '<button class="row compact" id="invite"><div class="main"><div class="t">Invite a friend</div><div class="s">10% off trading fees for life</div></div><span class="chev">›</span></button></div>' +
      '<div class="group-title">Notifications</div><div class="list">' +
      '<div class="row compact"><div class="main"><div class="t">Telegram</div></div><span class="' + (acc.telegram_connected ? "up" : "sec") + '">' + (acc.telegram_connected ? "Connected" : "Not connected") + "</span></div>" +
      (ro ? "" : '<button class="row compact" id="tgtest"' + (acc.telegram_connected ? "" : " disabled") + '><div class="main"><div class="t" style="color:var(--blue)">Send test push</div></div></button>') +
      (S.hosting === "B" ? '<div class="row compact"><div class="main"><div class="t">Enable notifications</div><div class="s">Telegram only on this link: no web push without the live server</div></div></div>'
        : (standalone ? '<button class="row compact" id="wp"><div class="main"><div class="t" style="color:var(--blue)">Enable notifications</div><div class="s">Web push on this iPhone</div></div></button>' : "")) +
      "</div>";
    set.groups.forEach(function (g) {
      html += '<div class="group-title" id="set-' + g.group + '">' + esc(g.title) + '</div><div class="list">' + g.items.map(function (it) { return settingRow(it, ro); }).join("") + "</div>";
    });
    html += '<div class="note" style="margin-bottom:12px">' + (ro ? "Read-only on this link." : "Every change is checked and written to the change log.") + "</div>";
    view.innerHTML = html;
    if (route && route.arg) { var tg = $("#set-" + route.arg); if (tg) tg.scrollIntoView(); }
    $("#mode").addEventListener("click", function (e) {
      var b = e.target.closest("button"); if (!b || b.disabled || b.classList.contains("on")) return;
      var body = { mode: b.dataset.m };
      if (b.dataset.m === "LIVE") {
        var typed = prompt("Type LIVE to switch. Money moves only when you tap Buy on FOMO and buy inside FOMO.");
        if (typed !== "LIVE") { toast("Still PAPER"); return; }
        body.confirm = "LIVE";
      }
      post("mode", body).then(function (j) { toast("Mode " + j.mode); reloadAccount(); }).catch(function (e) { toast(e.message); });
    });
    $("#stack").addEventListener("change", function (e) { saveSetting(stackKey, e.target.value.replace(/[$,\s]/g, "")); });
    $("#invite").addEventListener("click", function () {
      var url = acc.signup_url;
      if (navigator.share) navigator.share({ title: "FOMO", text: "New to FOMO?", url: url }).catch(function () {});
      else if (navigator.clipboard) navigator.clipboard.writeText(url).then(function () { toast("Link copied"); }, function () { toast(url); });
      else toast(url);
    });
    var tt = $("#tgtest"); if (tt) tt.addEventListener("click", function () { post("telegram/test").then(function () { toast("Test push sent"); }).catch(function (e) { toast(e.message); }); });
    var wp = $("#wp"); if (wp) wp.addEventListener("click", function () { enablePush(acc.vapid_public_key); });
    Array.prototype.forEach.call(view.querySelectorAll("[data-key]"), function (el) {
      var key = el.dataset.key;
      if (el.classList.contains("switch")) el.addEventListener("click", function () {
        var on = !el.classList.contains("on");
        if (key === "auditor.enabled") { setAuditor(on); return; }
        saveSetting(key, on);
      });
      else if (el.tagName === "BUTTON") el.addEventListener("click", function () { saveSetting(key, el.dataset.val); });
      else if (el.type === "range") {
        el.addEventListener("input", function () { var f = view.querySelector('input.field[data-key="' + key + '"]'); if (f) f.value = sliderValue(el); });
        el.addEventListener("change", function () { saveSetting(key, sliderValue(el)); });
      } else el.addEventListener("change", function () { saveSetting(key, el.value); });
    });
  }
  function settingRow(it, ro) {
    var dis = ro ? " disabled" : "", v = it.value;
    var top = '<div class="top"><div class="lab">' + esc(it.label) + "</div>";
    if (it.kind === "bool") return '<div class="set-row">' + top + '<button class="switch ' + (v ? "on" : "") + '" data-key="' + it.key + '"' + dis + "></button></div></div>";
    if (it.kind === "enum") return '<div class="set-row">' + top + '<div class="seg">' + it.choices.map(function (c) {
      return '<button data-key="' + it.key + '" data-val="' + esc(c) + '" class="' + (c === v ? "on" : "") + '"' + dis + ">" + esc(c) + "</button>"; }).join("") + "</div></div></div>";
    if (it.kind === "float" || it.kind === "int") {
      var hasV = v != null && v !== "";
      return '<div class="set-row">' + top + '<input class="field" data-key="' + it.key + '" inputmode="decimal" value="' + esc(hasV ? v : "") + '" placeholder="not set"' + dis + "></div>" +
        (isLog(it) ? '<input type="range" data-key="' + it.key + '" data-log="1" data-min="' + it.min + '" data-max="' + it.max + '" data-kind="' + it.kind + '" min="0" max="1000" step="1" value="' + Math.round(1000 * Math.log((hasV ? v : it.min) / it.min) / Math.log(it.max / it.min)) + '"' + dis + ">"
          : '<input type="range" data-key="' + it.key + '" min="' + it.min + '" max="' + it.max + '" step="' + (it.step || "any") + '" value="' + esc(hasV ? v : it.min) + '"' + dis + ">") +
        '<div class="rng">' + esc(it.range) + "</div></div>";
    }
    return '<div class="set-row">' + top + '<input class="field wide" data-key="' + it.key + '" value="' + esc(v == null ? "" : v) + '" autocapitalize="off" spellcheck="false"' + dis + "></div></div>";
  }
  function isLog(it) { return it.min > 0 && it.max / it.min >= 1000; }
  function sliderValue(el) {
    if (!el.dataset.log) return el.value;
    var lo = +el.dataset.min, hi = +el.dataset.max, v = lo * Math.exp(+el.value / 1000 * Math.log(hi / lo));
    v = v >= 1000 ? Math.round(v / 100) * 100 : v >= 10 ? Math.round(v) : Math.round(v * 100) / 100;
    if (el.dataset.kind === "int") v = Math.round(v);
    return String(Math.min(hi, Math.max(lo, v)));
  }
  function saveSetting(key, value) {
    post("settings", { key: key, value: value }).then(function (j) {
      var c = j.changes[0]; toast(c.ticket && c.ticket.message ? c.reply + " · " + c.ticket.message : c.reply); reloadAccount();
    }).catch(function (e) { toast(e.message); reloadAccount(); });
  }
  function reloadAccount() { if (document.activeElement) document.activeElement.blur(); refresh(false); }
  function b64u(s) { s = s.replace(/-/g, "+").replace(/_/g, "/"); while (s.length % 4) s += "="; var r = atob(s), a = new Uint8Array(r.length); for (var i = 0; i < r.length; i++) a[i] = r.charCodeAt(i); return a; }
  function enablePush(key) {
    if (!("serviceWorker" in navigator) || !window.PushManager || !key) { toast("Web push isn't available here"); return; }
    navigator.serviceWorker.register("sw.js").then(function (reg) {
      return Notification.requestPermission().then(function (p) {
        if (p !== "granted") throw new Error("Notifications not allowed");
        return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64u(key) });
      });
    }).then(function (sub) { return post("push", sub.toJSON()); }).then(function () { toast("Notifications on"); }).catch(function (e) { toast(e.message); });
  }

  // ------------------------------------------------------------------ go
  window.addEventListener("resize", function () { if (S.route.name === "home" && S.cache.state) { view.dataset.screen = ""; refresh(true); } });
  navTo();
  startSSE();
})();
