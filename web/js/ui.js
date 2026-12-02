/* Boîte à outils d'interface. Aucune donnée n'est jamais insérée en HTML :
   tout passe par textContent / createElement (pas de XSS possible). */

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

/** Crée un élément. props : {class, text, on:{evt}, attrs, style, dataset, ...propriétés DOM} */
export function h(tag, props, ...children) {
  const e = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === "class") e.className = v;
      else if (k === "text") e.textContent = v;
      else if (k === "on") for (const [ev, fn] of Object.entries(v)) e.addEventListener(ev, fn);
      else if (k === "attrs") for (const [a, av] of Object.entries(v)) e.setAttribute(a, av);
      else if (k === "style") Object.assign(e.style, v);
      else if (k === "dataset") Object.assign(e.dataset, v);
      else e[k] = v;
    }
  }
  append(e, children);
  return e;
}
/** Remplace le contenu en ignorant null/false (contrairement à Element.replaceChildren). */
export function fill(e, ...children) { e.replaceChildren(); append(e, children); return e; }
/** Ajoute des enfants en ignorant null/false (contrairement à Element.append). */
export function put(e, ...children) { append(e, children); return e; }
function append(e, children) {
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    e.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

// ---------------------------------------------------------------- icônes (SVG en DOM)
const SVGNS = "http://www.w3.org/2000/svg";
const ICONS = {
  pulse: ["M3 12h4l3-8 4 16 3-8h4"],
  grid: ["M4 4h7v7H4z", "M13 4h7v7h-7z", "M4 13h7v7H4z", "M13 13h7v7h-7z"],
  gamepad: ["M6 11h4", "M8 9v4", "M15 12h.01", "M18 10h.01", "M17.3 5H6.7a4 4 0 0 0-3.95 3.4L2 14.5A2.5 2.5 0 0 0 6.4 16.5L8 15h8l1.6 1.5a2.5 2.5 0 0 0 4.4-2L21.25 8.4A4 4 0 0 0 17.3 5z"],
  trophy: ["M8 21h8", "M12 17v4", "M7 4h10v5a5 5 0 0 1-10 0z", "M17 5h3v2a3 3 0 0 1-3 3", "M7 5H4v2a3 3 0 0 0 3 3"],
  bell: ["M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9", "M10.3 21a1.94 1.94 0 0 0 3.4 0"],
  layers: ["M12 2 2 7l10 5 10-5z", "m2 17 10 5 10-5", "m2 12 10 5 10-5"],
  shield: ["M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z", "m9 12 2 2 4-4"],
  contrast: ["M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z", "M12 3v18", "M12 3a9 9 0 0 1 0 18z"],
  logout: ["M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4", "m16 17 5-5-5-5", "M21 12H9"],
  cpu: ["M6 6h12v12H6z", "M9 9h6v6H9z", "M9 2v4", "M15 2v4", "M9 18v4", "M15 18v4", "M2 9h4", "M2 15h4", "M18 9h4", "M18 15h4"],
  gpu: ["M2 7h20v10H2z", "M6 17v3", "M10 17v3", "M14 17v3", "M18 17v3", "M8 12a2 2 0 1 0 0-.01", "M16 12a2 2 0 1 0 0-.01"],
  temp: ["M14 4v10.5a4 4 0 1 1-4 0V4a2 2 0 0 1 4 0z", "M12 12v5"],
  memory: ["M3 7h18v10H3z", "M7 7v10", "M11 7v10", "M15 7v10", "M3 11h-1", "M22 11h-1"],
  fan: ["M12 12a2 2 0 1 0 0-.01", "M12 10C12 5 14 3 16.5 3.5S19 7 15 9", "M14 12c5 0 7 2 6.5 4.5S17 19 15 15", "M12 14c0 5-2 7-4.5 6.5S5 17 9 15", "M10 12c-5 0-7-2-6.5-4.5S7 5 9 9"],
  bolt: ["M13 2 3 14h9l-1 8 10-12h-9z"],
  wifi: ["M5 12.55a11 11 0 0 1 14 0", "M1.4 9a16 16 0 0 1 21.2 0", "M8.5 16.1a6 6 0 0 1 7 0", "M12 20h.01"],
  ethernet: ["M4 4h16v12H4z", "M8 16v4h8v-4", "M8 8v3", "M12 8v3", "M16 8v3"],
  globe: ["M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20z", "M2 12h20", "M12 2a15 15 0 0 1 0 20", "M12 2a15 15 0 0 0 0 20"],
  disk: ["M22 12H2", "M5.5 5.1 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.5-6.9A2 2 0 0 0 16.8 4H7.2a2 2 0 0 0-1.7 1.1z", "M6 16h.01", "M10 16h.01"],
  wrench: ["M14.7 6.3a4 4 0 0 0 5 5L22 14l-8 8-2.3-2.3a4 4 0 0 0-5-5L2 10l8-8z"],
  list: ["M8 6h13", "M8 12h13", "M8 18h13", "M3 6h.01", "M3 12h.01", "M3 18h.01"],
  sliders: ["M4 21v-7", "M4 10V3", "M12 21v-9", "M12 8V3", "M20 21v-5", "M20 12V3", "M2 14h4", "M10 8h4", "M18 16h4"],
  play: ["M6 4l14 8-14 8z"],
  clock: ["M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20z", "M12 6v6l4 2"],
  alert: ["M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z", "M12 9v4", "M12 17h.01"],
  check: ["M20 6 9 17l-5-5"],
  info: ["M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20z", "M12 16v-4", "M12 8h.01"],
  x: ["M18 6 6 18", "M6 6l12 12"],
  back: ["m15 18-6-6 6-6"],
  refresh: ["M21 12a9 9 0 1 1-3-6.7L21 8", "M21 3v5h-5"],
  trash: ["M3 6h18", "M8 6V4h8v2", "M19 6l-1 14H6L5 6"],
  gauge: ["M12 14l4-4", "M3.3 19a10 10 0 1 1 17.4 0"],
  rocket: ["M4.5 16.5c-1.5 1.3-2 5-2 5s3.7-.5 5-2c.7-.8.7-2.1-.1-2.9a2.2 2.2 0 0 0-2.9-.1z", "M12 15l-3-3a22 22 0 0 1 2-4A13 13 0 0 1 22 2c0 2.7-.8 7.5-6 11a22 22 0 0 1-4 2z", "M9 12H4s.6-3 2-4c1.6-1.1 5 0 5 0", "M12 15v5s3-.6 4-2c1.1-1.6 0-5 0-5"],
  flame: ["M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.4-.5-2-1-3-1.1-2.1-.2-4 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.2.4-2.3 1-3.3.4 1.4 1.4 2.8 2.5 2.8z"],
  sparkles: ["M12 3l1.9 5.8L20 11l-6.1 2.2L12 19l-1.9-5.8L4 11l6.1-2.2z"],
  download: ["M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4", "m7 10 5 5 5-5", "M12 15V3"],
  user: ["M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2", "M12 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8z"],
  seal: ["M12 2l2.4 1.8 3-.3 1 2.8 2.6 1.6-.6 2.9 1.2 2.7-2.2 2 -.3 3-2.9.6-1.6 2.6-2.8-1-2.8 1-1.6-2.6-2.9-.6-.3-3-2.2-2 1.2-2.7-.6-2.9 2.6-1.6 1-2.8 3 .3z", "m8.5 12 2.5 2.5 4.5-5"],
  tag: ["M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8z", "M7.5 7.5h.01"],
  euro: ["M18 7a7 7 0 1 0 0 10", "M4 10h10", "M4 14h9"],
  share: ["M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8", "m16 6-4-4-4 4", "M12 2v13"],
  link: ["M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7", "M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"],
  copy: ["M9 9h11v11H9z", "M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"],
  calendar: ["M3 5h18v16H3z", "M16 3v4", "M8 3v4", "M3 11h18"],
  battery: ["M2 7h16v10H2z", "M22 11v2", "M6 10v4", "M10 10v4"],
  heart: ["M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 21.2l8.8-8.8a5.5 5.5 0 0 0 0-7.8z"],
  upgrade: ["M12 19V5", "m5 12 7-7 7 7"],
  laptop: ["M4 5h16v11H4z", "M2 19h20"],
  desktop: ["M3 4h18v12H3z", "M8 20h8", "M12 16v4"],
  external: ["M15 3h6v6", "M10 14 21 3", "M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"],
  plus: ["M12 5v14", "M5 12h14"],
  key: ["M21 2l-2 2", "M15.5 7.5l3 3L22 7l-3-3", "M11.4 12.6a5.5 5.5 0 1 1-7.8 7.8 5.5 5.5 0 0 1 7.8-7.8z", "m11.4 12.6 4.1-4.1"],
  discord: ["M8 12h.01", "M16 12h.01", "M7.5 7.5c3-1 6-1 9 0", "M7 16.5c3 1 7 1 10 0", "M15.5 17l1 2c2-.6 3.6-1.6 5-3 .4-4.6-.7-8.6-3-12-1.3-.6-2.6-1-4-1.2l-.7 1.5", "M8.5 17l-1 2c-2-.6-3.6-1.6-5-3-.4-4.6.7-8.6 3-12 1.3-.6 2.6-1 4-1.2l.7 1.5"],
};

export function icon(name, cls) {
  const svg = document.createElementNS(SVGNS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  if (cls) svg.setAttribute("class", cls);
  for (const d of ICONS[name] || ICONS.info) {
    const p = document.createElementNS(SVGNS, "path");
    p.setAttribute("d", d);
    svg.append(p);
  }
  return svg;
}

/** Remplace les <span data-icon="..."> statiques du HTML. */
export function hydrateIcons(root = document) {
  for (const el of $$("[data-icon]", root)) {
    if (el.firstChild) continue;
    el.append(icon(el.dataset.icon));
    el.style.display = "inline-flex";
  }
}

// ---------------------------------------------------------------- toast / dialogues
let toastTimer;
export function toast(msg, isError) {
  const t = $("#toast");
  t.textContent = msg;
  t.className = isError ? "err" : "";
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), isError ? 6000 : 3200);
}

/** Boîte de dialogue ; actions : [{label, value, cls}] ; renvoie la valeur choisie. */
export function dialog(title, body, actions = [{ label: "Fermer", value: "ok", cls: "primary" }]) {
  const d = $("#dialog");
  $("#dialog-title").textContent = title;
  $("#dialog-body").replaceChildren(...[body].flat().filter(Boolean));
  $("#dialog-actions").replaceChildren(...actions.map((a) => h("button", { class: "btn " + (a.cls || ""), value: a.value, text: a.label })));
  d.returnValue = "";
  d.showModal();
  return new Promise((resolve) => d.addEventListener("close", () => {
    $("#dialog-body").replaceChildren(); // efface les secrets du DOM
    resolve(d.returnValue);
  }, { once: true }));
}

export async function confirmDialog(title, message, okLabel = "Confirmer", danger = false) {
  const r = await dialog(title, h("p", { class: "muted", text: message }), [
    { label: "Annuler", value: "cancel", cls: "ghost" },
    { label: okLabel, value: "ok", cls: danger ? "danger" : "primary" },
  ]);
  return r === "ok";
}

export function secretBox(value) {
  const btn = h("button", {
    type: "button", class: "btn", text: "Copier",
    on: { click: async (e) => { e.preventDefault(); try { await navigator.clipboard.writeText(value); btn.textContent = "Copié ✓"; } catch { toast("Copie impossible, sélectionne le texte.", true); } } },
  });
  return h("div", { class: "secret-box" }, h("code", { text: value }), btn);
}

export async function busy(button, fn) {
  if (button) button.disabled = true;
  try { return await fn(); }
  catch (e) { toast(errMsg(e), true); }
  finally { if (button) button.disabled = false; }
}

export function errMsg(e) {
  if (!e) return "Erreur inconnue";
  const m = e.message || String(e);
  if (/forbidden|42501|permission/i.test(m)) return "Action non autorisée.";
  return m.length > 220 ? m.slice(0, 220) + "…" : m;
}

// ---------------------------------------------------------------- formats
const nf = (d) => new Intl.NumberFormat("fr-FR", { maximumFractionDigits: d, minimumFractionDigits: 0 });
const NF0 = nf(0), NF1 = nf(1);
export const isNum = (v) => typeof v === "number" && isFinite(v);
export const fmt = (v, d = 0) => (isNum(v) ? (d ? NF1 : NF0).format(v) : "—");
export const pct = (v) => (isNum(v) ? NF0.format(v) + " %" : "—");
export const temp = (v) => (isNum(v) ? NF0.format(v) + " °C" : "—");
export const ms = (v) => (isNum(v) ? NF1.format(v) + " ms" : "—");
export function bytesParts(v, perSec) {
  if (!isNum(v)) return ["—", ""];
  const u = ["o", "Ko", "Mo", "Go", "To"];
  let i = 0;
  while (Math.abs(v) >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return [(i ? NF1 : NF0).format(v), u[i] + (perSec ? "/s" : "")];
}
export function bytes(v, perSec) { const [n, u] = bytesParts(v, perSec); return u ? `${n} ${u}` : n; }
export function bits(bytesPerSec) {
  if (!isNum(bytesPerSec)) return "—";
  const b = bytesPerSec * 8;
  return b >= 1e9 ? NF1.format(b / 1e9) + " Gbit/s" : b >= 1e6 ? NF1.format(b / 1e6) + " Mbit/s" : NF0.format(b / 1e3) + " kbit/s";
}
export function duration(s, short) {
  if (!isNum(s)) return "—";
  const d = Math.floor(s / 86400), hh = Math.floor((s % 86400) / 3600), mm = Math.floor((s % 3600) / 60);
  if (d) return `${d} j ${hh} h`;
  if (hh) return short ? `${hh} h ${String(mm).padStart(2, "0")}` : `${hh} h ${mm} min`;
  return `${mm} min`;
}
export function ago(iso) {
  if (!iso) return "jamais";
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return `il y a ${Math.round(s)} s`;
  if (s < 3600) return `il y a ${Math.round(s / 60)} min`;
  if (s < 86400) return `il y a ${Math.round(s / 3600)} h`;
  if (s < 86400 * 30) return `il y a ${Math.round(s / 86400)} j`;
  return new Date(iso).toLocaleDateString("fr-FR", { dateStyle: "medium" });
}
export const dateTime = (iso) => (iso ? new Date(iso).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" }) : "—");
export const dateOnly = (iso) => (iso ? new Date(iso).toLocaleDateString("fr-FR", { dateStyle: "medium" }) : "—");

// ---------------------------------------------------------------- statuts
export function tempLevel(v, warn = 75, crit = 88) {
  if (!isNum(v)) return null;
  return v >= crit ? ["crit", "Critique"] : v >= warn ? ["warn", "Chaud"] : ["good", "Normal"];
}
export const statusEl = ([cls, label]) => h("span", { class: "status " + cls, text: label });

export function agentStatus(a, offlineAfter) {
  if (a.revoked) return ["off", "Révoqué"];
  if (!a.last_seen) return ["off", "Jamais connecté"];
  const age = (Date.now() - new Date(a.last_seen).getTime()) / 1000;
  if (age > offlineAfter) return ["off", "Hors ligne"];
  if (a.game_name) return ["play", "En jeu"];
  return ["good", "En ligne"];
}

export function cardHead(title, iconName, ...extra) {
  return h("div", { class: "card-head" }, iconName ? h("span", { class: "ico" }, icon(iconName)) : null, h("h2", { text: title }), ...extra);
}

export function tabs(items, active, onChange) {
  const el = h("div", { class: "tabs", attrs: { role: "tablist" } });
  for (const it of items) {
    const b = h("button", { type: "button", class: it.id === active ? "active" : "", attrs: { role: "tab", "aria-selected": String(it.id === active) } },
      it.icon ? icon(it.icon) : null, it.label);
    b.addEventListener("click", () => {
      for (const x of el.children) { x.classList.toggle("active", x === b); x.setAttribute("aria-selected", String(x === b)); }
      onChange(it.id);
    });
    el.append(b);
  }
  return el;
}

export function seg(items, active, onChange) {
  const el = h("div", { class: "seg", attrs: { role: "group" } });
  for (const it of items) {
    const b = h("button", { type: "button", class: it.value === active ? "active" : "", text: it.label });
    b.addEventListener("click", () => { for (const x of el.children) x.classList.toggle("active", x === b); onChange(it.value); });
    el.append(b);
  }
  return el;
}
