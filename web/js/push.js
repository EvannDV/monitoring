/* Appli installable (PWA) + notifications push sur ce téléphone / cet ordinateur. */
import { rpc, CFG } from "./supa.js";

export const isStandalone = () => window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
export const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
export const isMobile = () => isIOS() || /android/i.test(navigator.userAgent);
const pushSupported = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

let registration = null;
let installEvent = null;

export async function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  try { registration = await navigator.serviceWorker.register("sw.js"); } catch { /* navigation privée, etc. */ }
  navigator.serviceWorker.addEventListener("message", (e) => {
    if (e.data?.type === "navigate" && typeof e.data.url === "string" && e.data.url.startsWith("#/")) location.hash = e.data.url;
  });
}

// Android / Chrome : invite d'installation à déclencher depuis un bouton.
window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); installEvent = e; });
export const canPromptInstall = () => !!installEvent;
export async function promptInstall() {
  if (!installEvent) return false;
  installEvent.prompt();
  const { outcome } = await installEvent.userChoice;
  installEvent = null;
  return outcome === "accepted";
}

/** État des notifications sur cet appareil. */
export async function pushState() {
  if (!pushSupported()) return isIOS() && !isStandalone() ? "install-first" : "unsupported";
  if (!CFG.vapidPublicKey) return "not-configured";
  if (Notification.permission === "denied") return "denied";
  const reg = registration || await navigator.serviceWorker.getRegistration();
  const sub = await reg?.pushManager.getSubscription();
  return sub ? "on" : "off";
}

function keyBytes(b64) {
  const s = atob(b64.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((b64.length + 3) % 4));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}

function deviceLabel() {
  const ua = navigator.userAgent;
  const os = isIOS() ? (/ipad/i.test(ua) ? "iPad" : "iPhone") : /android/i.test(ua) ? "Android" : /windows/i.test(ua) ? "PC Windows" : /mac/i.test(ua) ? "Mac" : "Appareil";
  return `${os}${isStandalone() ? " (app)" : ""}`;
}

/** À appeler depuis un clic (obligatoire sur iPhone). */
export async function enablePush(prefs) {
  const perm = await Notification.requestPermission();
  if (perm !== "granted") throw new Error("Notifications refusées : autorise-les dans les réglages du téléphone (Réglages → Notifications → PC Monitor).");
  const reg = registration || await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(CFG.vapidPublicKey) });
  const j = sub.toJSON();
  await rpc("save_push_subscription", { p_endpoint: j.endpoint, p_p256dh: j.keys.p256dh, p_auth: j.keys.auth, p_label: deviceLabel(), p_prefs: prefs });
  return sub;
}

export async function updatePushPrefs(prefs) {
  const reg = registration || await navigator.serviceWorker.getRegistration();
  const sub = await reg?.pushManager.getSubscription();
  if (!sub) return;
  const j = sub.toJSON();
  await rpc("save_push_subscription", { p_endpoint: j.endpoint, p_p256dh: j.keys.p256dh, p_auth: j.keys.auth, p_label: deviceLabel(), p_prefs: prefs });
}

export async function currentEndpoint() {
  const reg = registration || await navigator.serviceWorker?.getRegistration();
  return (await reg?.pushManager.getSubscription())?.endpoint || null;
}

export async function disablePush() {
  const reg = registration || await navigator.serviceWorker.getRegistration();
  const sub = await reg?.pushManager.getSubscription();
  if (!sub) return;
  try { await rpc("delete_push_subscription", { p_endpoint: sub.endpoint }); } finally { await sub.unsubscribe(); }
}
