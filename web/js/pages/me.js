/* Mon profil : identité, confidentialité, mes PC (ajout, token). */
import { h, put, icon, cardHead, busy, toast, dialog, secretBox, confirmDialog, ago } from "../ui.js";
import { sb, q, rpc, state, CFG } from "../supa.js";
import { avatar, STATUS } from "../social.js";
import { notificationsCard, pingSettingsCard } from "./me-notify.js";

const EMOJIS = ["🦊", "🐺", "🐼", "🐸", "🦁", "🐙", "👾", "🤖", "💀", "🔥", "⚡", "🎮", "🍕", "🥷", "🧙", "🐉"];
const COLORS = ["#22d3ee", "#a78bfa", "#f472b6", "#fb923c", "#facc15", "#4ade80", "#60a5fa", "#f87171"];

export async function render(ctx) {
  const p = await q(sb.from("profiles").select("*").eq("id", state.user.id).maybeSingle());
  const machines = await q(sb.from("agents").select("id,name,last_seen,revoked,owner_id").eq("owner_id", state.user.id).order("name"));
  const board = await rpc("social_board");
  const meBoard = board.find((u) => u.me);

  const name = h("input", { value: p.display_name || "", maxLength: 32, placeholder: state.user.email.split("@")[0] });
  const bio = h("input", { value: p.bio || "", maxLength: 140, placeholder: "Main Jett, roi du clutch, toujours à 200 ms de ping…" });
  let color = p.color, emoji = p.avatar || "";
  const preview = h("span");
  const paintPreview = () => preview.replaceChildren(avatar({ name: name.value || state.user.email, color, avatar: emoji }, 72, meBoard?.status));
  name.addEventListener("input", paintPreview);
  const emojiRow = h("div", { class: "row", style: { gap: "6px" } }, [...EMOJIS, ""].map((e) => {
    const b = h("button", { type: "button", class: "btn sm", text: e || "Initiale" });
    b.addEventListener("click", () => { emoji = e; paintPreview(); });
    return b;
  }));
  const colorRow = h("div", { class: "row", style: { gap: "6px" } }, COLORS.map((c) => {
    const b = h("button", { type: "button", class: "btn sm", style: { background: c, width: "34px", height: "34px", padding: 0, borderRadius: "50%" }, attrs: { "aria-label": "Couleur " + c } });
    b.addEventListener("click", () => { color = c; paintPreview(); });
    return b;
  }));
  const tz = h("select", null, ["Europe/Paris", "Europe/Brussels", "Europe/Zurich", "America/Montreal", "Africa/Casablanca", "Indian/Reunion", "America/Martinique", "Pacific/Noumea", "UTC"]
    .map((z) => h("option", { value: z, text: z, selected: p.tz === z })));
  const share = h("input", { type: "checkbox", checked: p.share_library });
  const save = h("button", { type: "button", class: "btn primary" }, icon("check"), "Enregistrer");
  save.addEventListener("click", () => busy(save, async () => {
    await rpc("update_my_profile", { p_display_name: name.value, p_color: color, p_avatar: emoji, p_bio: bio.value, p_tz: tz.value, p_share_library: share.checked });
    toast("Profil mis à jour.");
  }));
  paintPreview();

  const newName = h("input", { placeholder: "ex. PC de la chambre", maxLength: 64 });
  const add = h("button", { type: "button", class: "btn primary" }, icon("cpu"), "Ajouter ce PC");
  add.addEventListener("click", () => busy(add, async () => {
    if (!newName.value.trim()) return toast("Donne un nom à ton PC.", true);
    const r = await rpc("create_my_agent", { p_name: newName.value.trim() });
    await tokenDialog(newName.value.trim(), r.token);
    location.reload();
  }));

  put(ctx.root,
    h("div", { class: "page-head" }, h("div", { class: "titles" }, h("h1", null, "Mon ", h("span", { class: "grad-text", text: "profil" })),
      h("p", { class: "muted", text: "Comment les potes te voient, et tes PC." })), h("a", { class: "btn", href: "#/u/" + state.user.id }, icon("user"), "Voir mon profil public")),
    h("div", { class: "grid g2" },
      h("div", { class: "card stack" }, cardHead("Identité", "user"),
        h("div", { class: "row" }, preview, h("div", { style: { flex: 1 } }, h("label", null, "Pseudo", name))),
        h("label", null, "Bio", bio),
        h("label", null, "Avatar", emojiRow), h("label", null, "Couleur", colorRow),
        h("label", null, "Fuseau horaire (badges Noctambule / Lève-tôt)", tz),
        h("label", { class: "check" }, share, "Partager ma bibliothèque de jeux avec la bande (jeux en commun)"),
        h("div", { class: "row" }, h("span", { class: "spacer" }), save)),
      h("div", { class: "card stack" }, cardHead("Mes PC", "cpu", h("span", { class: "muted small", text: `${machines.length} / 3` })),
        machines.length ? h("div", { class: "stack", style: { gap: "10px" } }, machines.map((m) => {
          const st = meBoard?.machines.find((x) => x.id === m.id)?.status || "offline";
          const rot = h("button", { type: "button", class: "btn sm", text: "Nouveau token" });
          rot.addEventListener("click", () => busy(rot, async () => {
            if (!(await confirmDialog("Nouveau token", "L'ancien cessera immédiatement de fonctionner : il faudra relancer « setup » sur le PC.", "Générer"))) return;
            const r = await rpc("rotate_my_agent_token", { p_agent: m.id });
            await tokenDialog(m.name, r.token);
          }));
          return h("div", { class: "row", style: { justifyContent: "space-between" } },
            h("a", { href: "#/m/" + m.id }, h("strong", { text: m.name })),
            h("span", { class: "row", style: { gap: "8px" } }, h("span", { class: "status " + STATUS[st][0], text: STATUS[st][1] }),
              h("span", { class: "muted small", text: m.last_seen ? ago(m.last_seen) : "jamais connecté" }), rot));
        })) : h("p", { class: "muted", text: "Aucun PC relié pour l'instant." }),
        machines.length < 3 ? h("div", { class: "row", style: { alignItems: "flex-end", marginTop: "8px" } }, h("label", { style: { flex: 1 } }, "Nom du PC", newName), add) : null,
        h("p", { class: "muted small", text: "Tu restes propriétaire de tes PC : toi seul (et l'admin) vois leurs détails (processus, IP, capteurs) et peux les booster ou mettre à jour leurs pilotes. Les potes voient seulement ton statut, ton jeu, tes FPS, tes températures et ta config." }))),
    h("div", { class: "grid g2" }, notificationsCard(), pingSettingsCard()));
}

function tokenDialog(name, token) {
  const cmd = `PcMonitorAgent.exe setup --url ${CFG.supabaseUrl} --key ${CFG.supabaseKey} --token ${token} --allow-remote --allow-drivers`;
  return dialog(`Relier « ${name} »`, [
    h("div", { class: "callout warn" }, icon("shield"), h("span", { text: "Ce token n'est affiché qu'une seule fois. Ne le partage pas." })),
    h("ol", { class: "small", style: { paddingLeft: "18px", margin: 0, display: "grid", gap: "6px" } },
      h("li", { text: "Télécharge PcMonitorAgent.exe (lien donné par l'admin, ou Release GitHub)." }),
      h("li", { text: "Double-clique dessus et colle l'URL, la clé et ce token. Réponds « o » pour autoriser le Boost et les pilotes depuis le site." }),
      h("li", { text: "C'est tout : ton PC apparaît au QG dans la minute." })),
    h("p", { class: "small muted", text: "Token :" }), secretBox(token),
    h("p", { class: "small muted", text: "Ou en ligne de commande (PowerShell administrateur), puis « PcMonitorAgent.exe install » :" }), secretBox(cmd),
  ]);
}
