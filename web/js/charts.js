/* Graphique linéaire minimal sur <canvas> : aucune dépendance externe.
   - un seul axe Y, grille discrète, traits de 2 px
   - réticule + infobulle au survol, légende dès 2 séries
   - les couleurs viennent des variables CSS (suivent le thème clair/sombre) */
(function () {
  "use strict";

  const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

  function niceMax(v) {
    if (!isFinite(v) || v <= 0) return 1;
    const exp = Math.pow(10, Math.floor(Math.log10(v)));
    const f = v / exp;
    const n = f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10;
    return n * exp;
  }

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  class LineChart {
    /**
     * @param {HTMLElement} container
     * @param {{series:{key:string,label:string,color:string}[], yMax?:number, format:(v:number)=>string}} opts
     */
    constructor(container, opts) {
      this.c = container;
      this.o = opts;
      this.rows = [];
      this.hover = null;
      container.replaceChildren();
      container.style.position = "relative";

      if (opts.series.length > 1) {
        const lg = el("div", "legend");
        for (const s of opts.series) {
          const sp = el("span");
          const i = el("i");
          i.style.background = `var(${s.color})`;
          sp.append(i, document.createTextNode(s.label));
          lg.append(sp);
        }
        container.append(lg);
      }
      this.canvas = el("canvas");
      this.canvas.setAttribute("role", "img");
      this.canvas.setAttribute("aria-label", opts.series.map((s) => s.label).join(", "));
      this.wrap = el("div");
      this.wrap.style.position = "relative";
      this.wrap.style.height = opts.series.length > 1 ? "calc(100% - 24px)" : "100%";
      this.wrap.append(this.canvas);
      this.tip = el("div", "chart-tip");
      this.tip.hidden = true;
      this.empty = el("div", "chart-empty", "Pas encore de données");
      this.wrap.append(this.tip, this.empty);
      container.append(this.wrap);

      this.canvas.addEventListener("pointermove", (e) => this._onMove(e));
      this.canvas.addEventListener("pointerleave", () => { this.hover = null; this.tip.hidden = true; this.draw(); });
      this.ro = new ResizeObserver(() => this.draw());
      this.ro.observe(this.wrap);
    }

    setData(rows) {
      this.rows = rows || [];
      this.draw();
    }

    _geom() {
      const w = this.wrap.clientWidth, h = this.wrap.clientHeight;
      return { w, h, l: this._left || 44, r: 10, t: 8, b: 22 };
    }

    _scales(g) {
      const rows = this.rows;
      const t0 = rows.length ? rows[0].ts.getTime() : Date.now() - 3600e3;
      const t1 = rows.length ? rows[rows.length - 1].ts.getTime() : Date.now();
      let ymax = this.o.yMax;
      if (ymax == null) {
        let m = 0;
        for (const r of rows) for (const s of this.o.series) if (r[s.key] != null && r[s.key] > m) m = r[s.key];
        ymax = niceMax(m * 1.1);
      }
      const span = Math.max(1, t1 - t0);
      return {
        t0, t1, ymax,
        x: (t) => g.l + ((t - t0) / span) * (g.w - g.l - g.r),
        y: (v) => g.t + (1 - Math.min(v, ymax) / ymax) * (g.h - g.t - g.b),
      };
    }

    draw() {
      const g = this._geom();
      if (!g.w || !g.h) return;
      const dpr = window.devicePixelRatio || 1;
      const cv = this.canvas;
      if (cv.width !== Math.round(g.w * dpr) || cv.height !== Math.round(g.h * dpr)) {
        cv.width = Math.round(g.w * dpr);
        cv.height = Math.round(g.h * dpr);
      }
      const ctx = cv.getContext("2d");
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, g.w, g.h);

      const textCol = css("--text-2"), gridCol = css("--grid");
      ctx.font = `11px ${css("--font") || "sans-serif"}`;
      // Marge gauche ajustée à l'étiquette Y la plus large.
      let sc = this._scales(g);
      let widest = 0;
      for (let i = 0; i <= 4; i++) widest = Math.max(widest, ctx.measureText(this.o.format((sc.ymax * i) / 4, true)).width);
      this._left = Math.ceil(widest) + 12;
      g.l = this._left;
      sc = this._scales(g);

      // Grille horizontale + graduations Y
      ctx.strokeStyle = gridCol;
      ctx.lineWidth = 1;
      ctx.fillStyle = textCol;
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      for (let i = 0; i <= 4; i++) {
        const v = (sc.ymax * i) / 4;
        const y = Math.round(sc.y(v)) + 0.5;
        ctx.beginPath(); ctx.moveTo(g.l, y); ctx.lineTo(g.w - g.r, y); ctx.stroke();
        ctx.fillText(this.o.format(v, true), g.l - 6, y);
      }

      // Graduations X (heures)
      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      const span = sc.t1 - sc.t0;
      const withDate = span > 20 * 3600e3;
      const ticks = Math.max(2, Math.min(6, Math.floor((g.w - g.l) / 90)));
      for (let i = 0; i <= ticks; i++) {
        const t = sc.t0 + (span * i) / ticks;
        const d = new Date(t);
        const lbl = withDate
          ? d.toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit" }) + " " + d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })
          : d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
        ctx.textAlign = i === 0 ? "left" : i === ticks ? "right" : "center";
        ctx.fillText(lbl, i === 0 ? g.l : i === ticks ? g.w - g.r : sc.x(t), g.h - g.b + 6);
      }

      this.empty.hidden = this.rows.length > 1;
      if (this.rows.length < 2) return;

      // Écart maximal avant de couper la ligne (machine éteinte, etc.)
      let step = Infinity;
      for (let i = 1; i < this.rows.length; i++) step = Math.min(step, this.rows[i].ts - this.rows[i - 1].ts);
      const gapLimit = Math.max(step * 4, 30e3);

      for (const s of this.o.series) {
        ctx.strokeStyle = css(s.color);
        ctx.lineWidth = 2;
        ctx.lineJoin = "round";
        ctx.lineCap = "round";
        ctx.beginPath();
        let pen = false, prevT = null;
        for (const r of this.rows) {
          const v = r[s.key];
          const t = r.ts.getTime();
          if (v == null || (prevT != null && t - prevT > gapLimit)) pen = false;
          if (v != null) {
            const x = sc.x(t), y = sc.y(v);
            pen ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
            pen = true;
          }
          prevT = t;
        }
        ctx.stroke();
      }

      // Réticule
      if (this.hover != null) {
        const r = this.rows[this.hover];
        const x = Math.round(sc.x(r.ts.getTime())) + 0.5;
        ctx.strokeStyle = textCol;
        ctx.globalAlpha = 0.5;
        ctx.beginPath(); ctx.moveTo(x, g.t); ctx.lineTo(x, g.h - g.b); ctx.stroke();
        ctx.globalAlpha = 1;
        for (const s of this.o.series) {
          if (r[s.key] == null) continue;
          ctx.fillStyle = css(s.color);
          ctx.strokeStyle = css("--surface");
          ctx.lineWidth = 2;
          ctx.beginPath(); ctx.arc(x, sc.y(r[s.key]), 4.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        }
      }
    }

    _onMove(e) {
      if (this.rows.length < 2) return;
      const g = this._geom();
      const sc = this._scales(g);
      const rect = this.canvas.getBoundingClientRect();
      const px = e.clientX - rect.left;
      // point le plus proche
      let best = 0, bd = Infinity;
      for (let i = 0; i < this.rows.length; i++) {
        const d = Math.abs(sc.x(this.rows[i].ts.getTime()) - px);
        if (d < bd) { bd = d; best = i; }
      }
      this.hover = best;
      const r = this.rows[best];
      const tip = this.tip;
      tip.replaceChildren(el("div", "t", r.ts.toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "medium" })));
      for (const s of this.o.series) {
        const row = el("div", "r");
        const i = el("i");
        i.style.background = `var(${s.color})`;
        row.append(i, document.createTextNode(`${s.label} : ${r[s.key] == null ? "—" : this.o.format(r[s.key])}`));
        tip.append(row);
      }
      tip.hidden = false;
      const tw = tip.offsetWidth;
      const x = sc.x(r.ts.getTime());
      tip.style.left = (x + 12 + tw > g.w ? x - 12 - tw : x + 12) + "px";
      tip.style.top = "4px";
      this.draw();
    }
  }

  window.LineChart = LineChart;
})();
