/* Hand-drawn charts on <canvas>, devicePixelRatio aware. No chart library. */
(function () {
  "use strict";
  var C = { green: "#00d35a", red: "#ff453a", orange: "#ff9f0a", blue: "#0a84ff", yellow: "#ffd60a",
            ter: "rgba(235,235,245,0.3)", sec: "rgba(235,235,245,0.6)", track: "#2c2c2e" };
  var FONT = '600 13px "SF Pro Text", -apple-system, BlinkMacSystemFont, "Helvetica Neue", system-ui, sans-serif';
  var reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  function setup(canvas) {
    var dpr = window.devicePixelRatio || 1;
    var w = canvas.clientWidth, h = canvas.clientHeight;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    }
    var ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    return { ctx: ctx, w: w, h: h };
  }
  function ms(ts) { return new Date(ts).getTime(); }
  function ease(t) { return 1 - Math.pow(1 - t, 3); }

  // ---------------------------------------------------------------- Home line chart
  // data: {points:[[ts,v]], start, marks:[{ts,text,color}]}
  function line(canvas, data, prev) {
    var pts = (data.points || []).map(function (p) { return [ms(p[0]), +p[1]]; });
    var anim = !reduced && prev && prev.range === data.range && prev.points && pts.length > prev.points.length && prev.points.length > 1;
    var t0 = performance.now();
    var state = { range: data.range, points: data.points };
    function frame(now) {
      var k = anim ? Math.min(1, (now - t0) / 250) : 1;
      var mk = reduced ? 1 : Math.min(1, (now - t0) / 200);
      draw(canvas, pts, data, anim ? ease(k) : 1, mk, anim ? prev.points.length : pts.length);
      if (k < 1 || mk < 1) requestAnimationFrame(frame);
    }
    if (reduced) draw(canvas, pts, data, 1, 1, pts.length); else requestAnimationFrame(frame);
    return state;
  }

  function draw(canvas, pts, data, slide, markAlpha, oldLen) {
    var s = setup(canvas), ctx = s.ctx, w = s.w, h = s.h;
    var padL = 16, padR = 16, padB = 14, rowH = 17;
    var start = data.start != null ? +data.start : (pts.length ? pts[0][1] : null);
    var marks = data.marks || [];
    var padT = 18 + Math.min(3, marks.length) * 6;
    if (start == null) return;
    var vals = pts.map(function (p) { return p[1]; }).concat([start]);
    var lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals);
    if (hi - lo < Math.max(1e-9, Math.abs(start) * 0.004)) { var m = Math.max(Math.abs(start) * 0.004, 0.01); lo -= m; hi += m; }
    var span = hi - lo; lo -= span * 0.08; hi += span * 0.28;
    var x0 = pts.length ? pts[0][0] : 0, x1 = pts.length ? pts[pts.length - 1][0] : 1;
    if (x1 <= x0) x1 = x0 + 1;
    // slide: the new point moves in from the right edge over 250ms
    var xEnd = x1;
    if (slide < 1 && oldLen >= 2 && oldLen < pts.length) {
      var oldEnd = pts[oldLen - 1][0];
      xEnd = oldEnd + (x1 - oldEnd) * slide;
      if (xEnd <= x0) xEnd = x0 + 1;
    }
    function X(t) { return padL + (t - x0) / (xEnd - x0) * (w - padL - padR); }
    function Y(v) { return padT + (1 - (v - lo) / (hi - lo)) * (h - padT - padB); }
    // dashed start line
    ctx.save(); ctx.strokeStyle = C.ter; ctx.lineWidth = 1; ctx.setLineDash([3, 4]);
    ctx.beginPath(); ctx.moveTo(padL, Math.round(Y(start)) + 0.5); ctx.lineTo(w - padR, Math.round(Y(start)) + 0.5); ctx.stroke(); ctx.restore();
    if (pts.length < 2) return;
    ctx.save(); ctx.beginPath(); ctx.rect(0, 0, w, h); ctx.clip();
    // gradient fill under the line
    var g = ctx.createLinearGradient(0, padT, 0, h);
    g.addColorStop(0, "rgba(0,211,90,0.26)"); g.addColorStop(1, "rgba(0,211,90,0)");
    ctx.beginPath(); ctx.moveTo(X(pts[0][0]), Y(pts[0][1]));
    pts.forEach(function (p) { ctx.lineTo(X(p[0]), Y(p[1])); });
    ctx.lineTo(X(pts[pts.length - 1][0]), h); ctx.lineTo(X(pts[0][0]), h); ctx.closePath();
    ctx.fillStyle = g; ctx.fill();
    ctx.beginPath(); ctx.moveTo(X(pts[0][0]), Y(pts[0][1]));
    pts.forEach(function (p) { ctx.lineTo(X(p[0]), Y(p[1])); });
    ctx.strokeStyle = C.green; ctx.lineWidth = 2; ctx.lineJoin = "round"; ctx.lineCap = "round"; ctx.stroke();
    var last = pts[pts.length - 1];
    ctx.beginPath(); ctx.arc(X(last[0]), Y(last[1]), 4, 0, Math.PI * 2); ctx.fillStyle = C.green; ctx.fill();
    ctx.restore();
    // marks above the line, never overlapping: a later mark moves up a row
    ctx.font = FONT; ctx.textBaseline = "alphabetic";
    var placed = [];
    marks.forEach(function (mk) {
      var t = ms(mk.ts); if (t < x0) t = x0; if (t > x1) t = x1;
      var v = valueAt(pts, t), px = X(t), py = Y(v);
      var tw = ctx.measureText(mk.text).width, bx = Math.max(4, Math.min(w - 4 - tw, px - tw / 2));
      var row = 0, by;
      for (;;) {
        by = py - 10 - row * rowH;
        var box = { l: bx - 3, r: bx + tw + 3, t: by - 12, b: by + 3 };
        var hit = placed.some(function (o) { return box.l < o.r && box.r > o.l && box.t < o.b && box.b > o.t; });
        if (!hit || row > 12) { placed.push(box); break; }
        row++;
      }
      if (by < 12) by = 12;
      var col = C[mk.color] || C.sec;
      ctx.globalAlpha = markAlpha;
      ctx.fillStyle = col; ctx.beginPath(); ctx.arc(px, py, 3, 0, Math.PI * 2); ctx.fill();
      ctx.fillText(mk.text, bx, by);
      ctx.globalAlpha = 1;
    });
  }
  function valueAt(pts, t) {
    for (var i = 1; i < pts.length; i++) {
      if (pts[i][0] >= t) { var a = pts[i - 1], b = pts[i]; var f = b[0] === a[0] ? 1 : (t - a[0]) / (b[0] - a[0]); return a[1] + (b[1] - a[1]) * f; }
    }
    return pts[pts.length - 1][1];
  }

  // ---------------------------------------------------------------- Coin candles + volume + exit line
  function candles(canvas, list, exitLine) {
    var s = setup(canvas), ctx = s.ctx, w = s.w, h = s.h;
    list = list || [];
    var padL = 16, padR = 16, padT = 14, volH = Math.round(h * 0.2), gap = 8;
    var priceB = h - volH - gap;
    if (!list.length) return;
    var lo = Infinity, hi = -Infinity, vmax = 0;
    list.forEach(function (k) { lo = Math.min(lo, k.l); hi = Math.max(hi, k.h); vmax = Math.max(vmax, k.v || 0); });
    if (exitLine != null) { lo = Math.min(lo, exitLine); hi = Math.max(hi, exitLine); }
    if (hi - lo <= 0) { hi = hi * 1.01 + 1e-12; lo = lo * 0.99; }
    var sp = hi - lo; hi += sp * 0.06; lo -= sp * 0.06;
    function Y(v) { return padT + (1 - (v - lo) / (hi - lo)) * (priceB - padT); }
    var n = Math.max(list.length, 30), cw = (w - padL - padR) / n, bw = Math.max(1.5, Math.min(9, cw * 0.66));
    var off = n - list.length;
    list.forEach(function (k, i) {
      var cx = padL + (i + off + 0.5) * cw, upK = k.c >= k.o, col = upK ? C.green : C.red;
      ctx.strokeStyle = col; ctx.fillStyle = col; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(Math.round(cx) + 0.5, Y(k.h)); ctx.lineTo(Math.round(cx) + 0.5, Y(k.l)); ctx.stroke();
      var y1 = Y(Math.max(k.o, k.c)), y2 = Y(Math.min(k.o, k.c));
      ctx.fillRect(cx - bw / 2, y1, bw, Math.max(1, y2 - y1));
      if (vmax > 0 && k.v > 0) {
        var vh = (k.v / vmax) * volH;
        ctx.globalAlpha = 0.38; ctx.fillRect(cx - bw / 2, h - vh, bw, vh); ctx.globalAlpha = 1;
      }
    });
    if (exitLine != null) {
      var y = Math.round(Y(exitLine)) + 0.5;
      ctx.save(); ctx.strokeStyle = C.orange; ctx.lineWidth = 1.5; ctx.setLineDash([5, 4]);
      ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke(); ctx.restore();
      ctx.font = FONT; ctx.fillStyle = C.orange; ctx.textAlign = "right";
      ctx.fillText("Risk trailing stop", w - padR, y - 6); ctx.textAlign = "left";
    }
  }

  // ---------------------------------------------------------------- Analyst score ring 0-100
  function ring(canvas, score, greenFrom) {
    var s = setup(canvas), ctx = s.ctx, w = s.w, h = s.h;
    var r = Math.min(w, h) / 2 - 7, cx = w / 2, cy = h / 2;
    ctx.lineWidth = 10; ctx.lineCap = "round";
    ctx.strokeStyle = C.track; ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.stroke();
    if (score != null) {
      var f = Math.max(0, Math.min(100, score)) / 100;
      ctx.strokeStyle = score >= (greenFrom == null ? 70 : greenFrom) ? C.green : C.yellow;
      if (f > 0) { ctx.beginPath(); ctx.arc(cx, cy, r, -Math.PI / 2, -Math.PI / 2 + f * Math.PI * 2); ctx.stroke(); }
    }
    ctx.fillStyle = score == null ? C.ter : "#fff"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.font = '700 32px "SF Pro Display", -apple-system, BlinkMacSystemFont, "Helvetica Neue", system-ui, sans-serif';
    ctx.fillText(score == null ? "–" : String(Math.round(score)), cx, cy + 1);
  }

  window.DeskCharts = { line: line, candles: candles, ring: ring };
})();
