/* Graphiques sur <canvas>, sans dépendance. Un seul axe Y, grille discrète,
   traits 2 px, zone dégradée, réticule + infobulle au survol, légende dès 2 séries.
   Les couleurs viennent des variables CSS : le thème clair/sombre est suivi. */
import { h } from "./ui.js";

const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const charts = new Set();
export const redrawAll = () => charts.forEach((c) => c.draw());

function niceMax(v) {
  if (!isFinite(v) || v <= 0) return 1;
  const exp = Math.pow(10, Math.floor(Math.log10(v)));
  const f = v / exp;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * exp;
}

function withAlpha(color, a) {
  if (color.startsWith("#") && color.length === 7) {
    const n = parseInt(color.slice(1), 16);
    return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`;
  }
  return color;
}

/**
 * Courbes.
 * opts : {series:[{key,label,color:'--s1'}], yMax?, yMin?, format(v), xType:'time'|'index',
 *         area?:bool, threshold?:{value,label,color}, spike?:(v,row)=>bool, height?}
 */
export class LineChart {
  constructor(container, opts) {
    this.o = { xType: "time", area: true, ...opts };
    this.rows = [];
    this.hover = null;
    container.replaceChildren();
    if (opts.series.length > 1) {
      container.append(h("div", { class: "legend" }, opts.series.map((s) =>
        h("span", null, h("i", { style: { background: `var(${s.color})` } }), s.label))));
    }
    this.wrap = h("div", { class: "chart" + (opts.size ? " " + opts.size : "") });
    this.canvas = h("canvas", { attrs: { role: "img", "aria-label": opts.series.map((s) => s.label).join(", ") } });
    this.tip = h("div", { class: "chart-tip", hidden: true });
    this.empty = h("div", { class: "chart-empty", text: opts.emptyText || "Pas encore de données" });
    this.wrap.append(this.canvas, this.tip, this.empty);
    container.append(this.wrap);
    this.canvas.addEventListener("pointermove", (e) => this._move(e));
    this.canvas.addEventListener("pointerleave", () => { this.hover = null; this.tip.hidden = true; this.draw(); });
    this.ro = new ResizeObserver(() => this.draw());
    this.ro.observe(this.wrap);
    charts.add(this);
  }

  destroy() { this.ro.disconnect(); charts.delete(this); }

  setData(rows) { this.rows = rows || []; this.draw(); }

  _x(r, i) { return this.o.xType === "time" ? r.ts.getTime() : i; }

  _layout() {
    const w = this.wrap.clientWidth, hgt = this.wrap.clientHeight;
    const rows = this.rows;
    let ymax = this.o.yMax, ymin = this.o.yMin ?? 0;
    if (ymax == null) {
      let m = 0;
      for (const r of rows) for (const s of this.o.series) if (r[s.key] != null && r[s.key] > m) m = r[s.key];
      if (this.o.threshold) m = Math.max(m, this.o.threshold.value);
      ymax = niceMax(m * 1.12);
    }
    const ctx = this.canvas.getContext("2d");
    ctx.font = `500 11px ${css("--font")}`;
    let widest = 0;
    for (let i = 0; i <= 4; i++) widest = Math.max(widest, ctx.measureText(this.o.format(ymin + ((ymax - ymin) * i) / 4, true)).width);
    const g = { w, h: hgt, l: Math.ceil(widest) + 14, r: 8, t: 10, b: this.o.xType === "time" ? 24 : 10 };
    const n = rows.length;
    const x0 = n ? this._x(rows[0], 0) : 0, x1 = n ? this._x(rows[n - 1], n - 1) : 1;
    const span = Math.max(1, x1 - x0);
    return {
      g, ymax, ymin, x0, x1,
      X: (v) => g.l + ((v - x0) / span) * (g.w - g.l - g.r),
      Y: (v) => g.t + (1 - (Math.min(Math.max(v, ymin), ymax) - ymin) / (ymax - ymin || 1)) * (g.h - g.t - g.b),
    };
  }

  draw() {
    const w = this.wrap.clientWidth, hgt = this.wrap.clientHeight;
    if (!w || !hgt) return;
    const dpr = window.devicePixelRatio || 1;
    const cv = this.canvas;
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(hgt * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(hgt * dpr); }
    const ctx = cv.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, hgt);
    const L = this._layout(), g = L.g;
    const text2 = css("--text-3"), grid = css("--grid");
    ctx.font = `500 11px ${css("--font")}`;

    // grille + axe Y
    ctx.lineWidth = 1;
    ctx.textAlign = "right"; ctx.textBaseline = "middle";
    for (let i = 0; i <= 4; i++) {
      const v = L.ymin + ((L.ymax - L.ymin) * i) / 4, y = Math.round(L.Y(v)) + 0.5;
      ctx.strokeStyle = grid;
      ctx.setLineDash(i === 0 ? [] : [3, 4]);
      ctx.beginPath(); ctx.moveTo(g.l, y); ctx.lineTo(w - g.r, y); ctx.stroke();
      ctx.fillStyle = text2;
      ctx.fillText(this.o.format(v, true), g.l - 8, y);
    }
    ctx.setLineDash([]);

    // axe X (heures)
    if (this.o.xType === "time" && this.rows.length > 1) {
      ctx.textBaseline = "top";
      const span = L.x1 - L.x0, withDate = span > 20 * 3600e3;
      const ticks = Math.max(2, Math.min(6, Math.floor((w - g.l) / 100)));
      for (let i = 0; i <= ticks; i++) {
        const t = L.x0 + (span * i) / ticks, d = new Date(t);
        const lbl = withDate ? d.toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit" }) + " " + d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })
          : d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
        ctx.textAlign = i === 0 ? "left" : i === ticks ? "right" : "center";
        ctx.fillText(lbl, i === 0 ? g.l : i === ticks ? w - g.r : L.X(t), hgt - g.b + 8);
      }
    }

    // seuil
    if (this.o.threshold) {
      const y = Math.round(L.Y(this.o.threshold.value)) + 0.5;
      const col = css(this.o.threshold.color || "--crit");
      ctx.strokeStyle = withAlpha(col, 0.6); ctx.setLineDash([5, 5]);
      ctx.beginPath(); ctx.moveTo(g.l, y); ctx.lineTo(w - g.r, y); ctx.stroke(); ctx.setLineDash([]);
      ctx.fillStyle = col; ctx.textAlign = "right"; ctx.textBaseline = "bottom";
      ctx.fillText(this.o.threshold.label, w - g.r - 2, y - 3);
    }

    this.empty.hidden = this.rows.length > 1;
    if (this.rows.length < 2) return;

    // coupure si trou (machine éteinte)
    let step = Infinity;
    if (this.o.xType === "time") for (let i = 1; i < this.rows.length; i++) step = Math.min(step, this.rows[i].ts - this.rows[i - 1].ts);
    const gap = this.o.xType === "time" ? Math.max(step * 4, 30e3) : Infinity;

    for (const s of this.o.series) {
      const col = css(s.color);
      const segs = [];
      let cur = [], prevX = null;
      this.rows.forEach((r, i) => {
        const v = r[s.key], x = this._x(r, i);
        if (v == null || (prevX != null && x - prevX > gap)) { if (cur.length) segs.push(cur); cur = []; }
        if (v != null) cur.push([L.X(x), L.Y(v)]);
        prevX = x;
      });
      if (cur.length) segs.push(cur);

      for (const pts of segs) {
        if (this.o.area && this.o.series.length <= 2) {
          const grad = ctx.createLinearGradient(0, g.t, 0, hgt - g.b);
          grad.addColorStop(0, withAlpha(col, 0.28)); grad.addColorStop(1, withAlpha(col, 0));
          ctx.fillStyle = grad;
          ctx.beginPath(); ctx.moveTo(pts[0][0], hgt - g.b);
          for (const [x, y] of pts) ctx.lineTo(x, y);
          ctx.lineTo(pts[pts.length - 1][0], hgt - g.b); ctx.closePath(); ctx.fill();
        }
        ctx.strokeStyle = col; ctx.lineWidth = 2; ctx.lineJoin = "round"; ctx.lineCap = "round";
        ctx.beginPath();
        pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
        ctx.stroke();
      }

      // pics (saccades) : traits verticaux rouges
      if (this.o.spike) {
        ctx.strokeStyle = css("--crit"); ctx.lineWidth = 2;
        this.rows.forEach((r, i) => {
          const v = r[s.key];
          if (v != null && this.o.spike(v, r)) {
            const x = L.X(this._x(r, i));
            ctx.beginPath(); ctx.moveTo(x, hgt - g.b); ctx.lineTo(x, L.Y(v)); ctx.stroke();
          }
        });
      }
    }

    if (this.hover != null) {
      const r = this.rows[this.hover], x = Math.round(L.X(this._x(r, this.hover))) + 0.5;
      ctx.strokeStyle = css("--border-2"); ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x, g.t); ctx.lineTo(x, hgt - g.b); ctx.stroke();
      for (const s of this.o.series) {
        if (r[s.key] == null) continue;
        ctx.fillStyle = css(s.color); ctx.strokeStyle = css("--surface"); ctx.lineWidth = 2.5;
        ctx.beginPath(); ctx.arc(x, L.Y(r[s.key]), 5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      }
    }
  }

  _move(e) {
    if (this.rows.length < 2) return;
    const L = this._layout();
    const px = e.clientX - this.canvas.getBoundingClientRect().left;
    let best = 0, bd = Infinity;
    for (let i = 0; i < this.rows.length; i++) {
      const d = Math.abs(L.X(this._x(this.rows[i], i)) - px);
      if (d < bd) { bd = d; best = i; }
    }
    this.hover = best;
    const r = this.rows[best];
    const title = this.o.xType === "time"
      ? r.ts.toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "medium" })
      : (this.o.indexLabel ? this.o.indexLabel(best, r) : `#${best + 1}`);
    this.tip.replaceChildren(h("div", { class: "t", text: title }),
      ...this.o.series.map((s) => h("div", { class: "r" }, h("i", { style: { background: `var(${s.color})` } }), s.label,
        h("b", { text: r[s.key] == null ? "—" : this.o.format(r[s.key]) }))));
    this.tip.hidden = false;
    const tw = this.tip.offsetWidth, x = L.X(this._x(r, best));
    this.tip.style.left = (x + 14 + tw > L.g.w ? x - 14 - tw : x + 14) + "px";
    this.tip.style.top = "6px";
    this.draw();
  }
}

/** Histogramme vertical (ex. temps de jeu par semaine). rows : [{label, value, tip}] */
export class BarChart {
  constructor(container, { format, color = "--s1", emptyText } = {}) {
    this.o = { format, color };
    container.replaceChildren();
    this.wrap = h("div", { class: "chart" });
    this.canvas = h("canvas", { attrs: { role: "img" } });
    this.tip = h("div", { class: "chart-tip", hidden: true });
    this.empty = h("div", { class: "chart-empty", text: emptyText || "Pas encore de données" });
    this.wrap.append(this.canvas, this.tip, this.empty);
    container.append(this.wrap);
    this.rows = [];
    this.hover = null;
    this.canvas.addEventListener("pointermove", (e) => this._move(e));
    this.canvas.addEventListener("pointerleave", () => { this.hover = null; this.tip.hidden = true; this.draw(); });
    this.ro = new ResizeObserver(() => this.draw());
    this.ro.observe(this.wrap);
    charts.add(this);
  }
  destroy() { this.ro.disconnect(); charts.delete(this); }
  setData(rows) { this.rows = rows; this.draw(); }

  _geom() {
    const w = this.wrap.clientWidth, hgt = this.wrap.clientHeight;
    const max = niceMax(Math.max(1, ...this.rows.map((r) => r.value)) * 1.1);
    const ctx = this.canvas.getContext("2d");
    ctx.font = `500 11px ${css("--font")}`;
    const l = Math.ceil(ctx.measureText(this.o.format(max, true)).width) + 14;
    const g = { w, h: hgt, l, r: 6, t: 10, b: 24 };
    const n = Math.max(1, this.rows.length), slot = (w - g.l - g.r) / n;
    return { g, max, slot, bw: Math.max(4, Math.min(42, slot - 6)), Y: (v) => g.t + (1 - v / max) * (hgt - g.t - g.b) };
  }

  draw() {
    const w = this.wrap.clientWidth, hgt = this.wrap.clientHeight;
    if (!w || !hgt) return;
    const dpr = window.devicePixelRatio || 1, cv = this.canvas;
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(hgt * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(hgt * dpr); }
    const ctx = cv.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, w, hgt);
    const G = this._geom(), g = G.g;
    ctx.font = `500 11px ${css("--font")}`;
    ctx.textAlign = "right"; ctx.textBaseline = "middle";
    for (let i = 0; i <= 4; i++) {
      const v = (G.max * i) / 4, y = Math.round(G.Y(v)) + 0.5;
      ctx.strokeStyle = css("--grid"); ctx.setLineDash(i ? [3, 4] : []);
      ctx.beginPath(); ctx.moveTo(g.l, y); ctx.lineTo(w - g.r, y); ctx.stroke();
      ctx.fillStyle = css("--text-3"); ctx.fillText(this.o.format(v, true), g.l - 8, y);
    }
    ctx.setLineDash([]);
    this.empty.hidden = this.rows.some((r) => r.value > 0);
    const col = css(this.o.color);
    const every = Math.ceil(this.rows.length / Math.max(1, Math.floor((w - g.l) / 56)));
    this.rows.forEach((r, i) => {
      const cx = g.l + G.slot * (i + 0.5), y = G.Y(r.value), x = cx - G.bw / 2, bh = hgt - g.b - y;
      if (r.value > 0) {
        const grad = ctx.createLinearGradient(0, y, 0, hgt - g.b);
        grad.addColorStop(0, col); grad.addColorStop(1, withAlpha(col, this.hover === i ? 0.7 : 0.35));
        ctx.fillStyle = grad;
        const rad = Math.min(4, G.bw / 2, bh);
        ctx.beginPath();
        ctx.moveTo(x, hgt - g.b); ctx.lineTo(x, y + rad); ctx.quadraticCurveTo(x, y, x + rad, y);
        ctx.lineTo(x + G.bw - rad, y); ctx.quadraticCurveTo(x + G.bw, y, x + G.bw, y + rad); ctx.lineTo(x + G.bw, hgt - g.b);
        ctx.closePath(); ctx.fill();
      }
      if (i % every === 0) {
        ctx.fillStyle = css("--text-3"); ctx.textAlign = "center"; ctx.textBaseline = "top";
        ctx.fillText(r.label, cx, hgt - g.b + 8);
      }
    });
  }

  _move(e) {
    if (!this.rows.length) return;
    const G = this._geom();
    const px = e.clientX - this.canvas.getBoundingClientRect().left;
    const i = Math.max(0, Math.min(this.rows.length - 1, Math.floor((px - G.g.l) / G.slot)));
    this.hover = i;
    const r = this.rows[i];
    this.tip.replaceChildren(h("div", { class: "t", text: r.tip || r.label }), h("div", { class: "r" }, h("b", { text: this.o.format(r.value) })));
    this.tip.hidden = false;
    const cx = G.g.l + G.slot * (i + 0.5), tw = this.tip.offsetWidth;
    this.tip.style.left = Math.min(G.g.w - tw - 4, Math.max(4, cx - tw / 2)) + "px";
    this.tip.style.top = "4px";
    this.draw();
  }
}

/** Mini-courbe décorative (carte machine). */
export function sparkline(container, values, color = "--s1", max) {
  const cv = h("canvas", { style: { width: "100%", height: "100%", display: "block" }, attrs: { "aria-hidden": "true" } });
  container.replaceChildren(cv);
  requestAnimationFrame(() => {
    const w = container.clientWidth, hgt = container.clientHeight, dpr = window.devicePixelRatio || 1;
    if (!w || !hgt || values.length < 2) return;
    cv.width = w * dpr; cv.height = hgt * dpr;
    const ctx = cv.getContext("2d"); ctx.scale(dpr, dpr);
    const m = max ?? Math.max(1, ...values.filter((v) => v != null));
    const X = (i) => (i / (values.length - 1)) * w, Y = (v) => hgt - 2 - (Math.min(v, m) / m) * (hgt - 4);
    const col = css(color);
    const grad = ctx.createLinearGradient(0, 0, 0, hgt);
    grad.addColorStop(0, withAlpha(col, 0.35)); grad.addColorStop(1, withAlpha(col, 0));
    ctx.beginPath(); ctx.moveTo(0, hgt);
    values.forEach((v, i) => ctx.lineTo(X(i), Y(v ?? 0)));
    ctx.lineTo(w, hgt); ctx.closePath(); ctx.fillStyle = grad; ctx.fill();
    ctx.beginPath(); values.forEach((v, i) => (i ? ctx.lineTo(X(i), Y(v ?? 0)) : ctx.moveTo(X(i), Y(v ?? 0))));
    ctx.strokeStyle = col; ctx.lineWidth = 2; ctx.lineJoin = "round"; ctx.stroke();
  });
}

/** Libère les graphiques qui ne sont plus affichés (appelé à chaque navigation). */
export function pruneCharts() {
  for (const c of [...charts]) if (!c.canvas.isConnected) c.destroy();
}
