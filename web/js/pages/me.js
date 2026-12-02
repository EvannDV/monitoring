/* Profil : identité, mes PC (ajout, nouveau code), sécurité. */
import { h, put, icon, busy, toast, dialog, secretBox, confirmDialog, ago, dateOnly } from "../ui.js";
import { sb, q, rpc, state, CFG, rememberedUntil, setRemember } from "../supa.js";
import { status } from "../pc.js";

export async function render(ctx) {
  const p = await q(sb.from("profiles").select("*").eq("id", state.user.id).maybeSingle());
  const machines = await q(sb.from("agents").select("id,name,last_seen,revoked,owner_id,last_data->agent_version").eq("owner_id", state.user.id).order("name"));

  // ---------------------------------------------------------------- identité
  const name = h("input", { value: p.display_name || "", maxLength: 32, placeholder: state.user.email.split("@")[0] });
  const save = h("button", { type: "button", class: "btn primary" }, icon("check"), "Enregistrer");
  save.addEventListener("click", () => busy(save, async () => {
    await rpc("update_my_profile", { p_display_name: name.value, p_color: p.color, p_avatar: p.avatar, p_bio: p.bio, p_tz: p.tz, p_share_library: p.share_library });
    toast("Profil mis à jour.");
  }));

  // ---------------------------------------------------------------- mes PC
  const newName = h("input", { placeholder: "ex. PC du salon", maxLength: 64 });
  const add = h("button", { type: "button", class: "btn primary" }, icon("plus"), "Ajouter");
  add.addEventListener("click", () => busy(add, async () => {
    if (!newName.value.trim()) return toast("Donne un nom à ton PC.", true);
    const r = await rpc("create_my_agent", { p_name: newName.value.trim() });
    await tokenDialog(newName.value.trim(), r.token);
    location.reload();
  }));

  // ---------------------------------------------------------------- sécurité
  const pw = h("input", { type: "password", autocomplete: "new-password", placeholder: "Nouveau mot de passe" });
  const pw2 = h("input", { type: "password", autocomplete: "new-password", placeholder: "Confirmation" });
  const pwBtn = h("button", { type: "button", class: "btn" }, icon("key"), "Changer le mot de passe");
  pwBtn.addEventListener("click", () => busy(pwBtn, async () => {
    const v = pw.value;
    if (v !== pw2.value) return toast("Les deux mots de passe ne correspondent pas.", true);
    if (v.length < 12 || !/[a-z]/.test(v) || !/[A-Z]/.test(v) || !/\d/.test(v) || !/[^A-Za-z0-9]/.test(v))
      return toast("12 caractères minimum, avec majuscule, minuscule, chiffre et symbole.", true);
    const { error } = await sb.auth.updateUser({ password: v });
    if (error) throw error;
    pw.value = pw2.value = "";
    toast("Mot de passe changé.");
  }));
  const remembered = rememberedUntil();
  const forget = h("button", { type: "button", class: "btn sm" }, "Ne plus rester connecté ici");
  forget.addEventListener("click", async () => {
    if (!(await confirmDialog("Oublier cet appareil ?", "Tu seras déconnecté à la fermeture de l'onglet ou après 15 minutes d'inactivité.", "Oublier"))) return;
    setRemember(false);
    toast("Appareil oublié : reconnecte-toi la prochaine fois.");
    location.reload();
  });

  put(ctx.root,
    h("div", { class: "page-head" }, h("div", { class: "titles" },
      h("span", { class: "upper", text: "Profil" }),
      h("h1", null, "Ton ", h("span", { class: "iris-text", text: "compte" })),
      h("p", { class: "muted", text: state.user.email }))),
    h("div", { class: "grid g2" },
      h("div", { class: "card stack" },
        h("div", { class: "card-head" }, h("span", { class: "ico" }, icon("desktop")), h("h2", { text: "Mes PC" }), h("span", { class: "muted small", text: `${machines.length} / 3` })),
        machines.length ? h("div", { class: "cert-list" }, machines.map((m) => {
          const rot = h("button", { type: "button", class: "btn sm ghost", text: "Nouveau code" });
          rot.addEventListener("click", () => busy(rot, async () => {
            if (!(await confirmDialog("Générer un nouveau code ?", "L'ancien cessera immédiatement de fonctionner : il faudra relancer l'installation sur le PC avec le nouveau.", "Générer"))) return;
            const r = await rpc("rotate_my_agent_token", { p_agent: m.id });
            await tokenDialog(m.name, r.token);
          }));
          return h("div", { class: "cert-row" },
            h("a", { href: "#/m/" + m.id, style: { flex: 1, minWidth: "120px" } }, h("strong", { text: m.name })),
            status(m), h("span", { class: "small muted", text: m.last_seen ? ago(m.last_seen) : "jamais connecté" }), rot);
        })) : h("p", { class: "muted", text: "Aucun PC relié pour l'instant." }),
        machines.length < 3 ? h("div", { class: "row", style: { alignItems: "flex-end" } }, h("label", { style: { flex: 1 } }, "Ajouter un PC", newName), add) : null),
      h("div", { class: "stack" },
        h("div", { class: "card stack" },
          h("div", { class: "card-head" }, h("span", { class: "ico" }, icon("user")), h("h2", { text: "Identité" })),
          h("label", null, "Ton prénom ou pseudo", name),
          h("div", { class: "row" }, h("span", { class: "spacer" }), save)),
        h("div", { class: "card stack" },
          h("div", { class: "card-head" }, h("span", { class: "ico" }, icon("shield")), h("h2", { text: "Sécurité" }), h("span", { class: "badge good" }, icon("check"), "A2F active")),
          h("div", { class: "grid g2", style: { gap: "10px" } }, pw, pw2),
          h("div", { class: "row" }, pwBtn),
          remembered ? h("div", { class: "row small muted" }, `Connexion gardée sur cet appareil jusqu'au ${dateOnly(new Date(remembered).toISOString())}.`, forget) : null))));
}

function tokenDialog(name, token) {
  const cmd = `PcMonitorAgent.exe setup --url ${CFG.supabaseUrl} --key ${CFG.supabaseKey} --token ${token} --allow-remote`;
  return dialog(`Relier « ${name} »`, [
    h("div", { class: "callout warn" }, icon("shield"), h("span", { text: "Ce code n'est affiché qu'une seule fois. Ne le partage pas." })),
    h("ol", { class: "steps" },
      h("li", null, h("span", { text: "Télécharge PcMonitorAgent.exe (lien donné par l'admin, ou la dernière Release GitHub)." })),
      h("li", null, h("span", { text: "Double-clique dessus et colle l'URL, la clé et ce code. Réponds « o » pour autoriser le Boost." })),
      h("li", null, h("span", { text: "C'est tout : ton PC apparaît dans « Mes PC » dans la minute." }))),
    h("p", { class: "small muted", text: "Code :" }), secretBox(token),
    h("p", { class: "small muted", text: "Ou en ligne de commande (PowerShell administrateur), puis « PcMonitorAgent.exe install » :" }), secretBox(cmd),
  ]);
}
