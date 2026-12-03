import { bridge, bridgeAvailable } from "../bridge.ts";
import { clip } from "../util.ts";

/**
 * openLoggedInSite: sign in to a site with the logins the person saved in Google Password Manager
 * (the same saved logins Chrome uses), without DanDroid ever seeing them.
 *
 * How:
 *  1. The guard has already asked the person in DanDroid (Approval Queue) before this runs.
 *  2. The site opens in DanDroid's VISIBLE sign-in screen (a real page on screen, never a hidden browser).
 *     Android's own autofill service (Google Password Manager) offers the saved login there; the person
 *     taps it and confirms with fingerprint / screen lock. DanDroid doesn't fill, read or store anything.
 *  3. The person taps Done. The sign-in screen's cookies are shared with DanDroid's background browser
 *     inside the phone, so the workflow continues on the now-signed-in site.
 *
 * Never: read a password / OTP / passkey / cookie / session token, log one, store one, or send one to an AI.
 * Page text is read with the page's visible text only (form field values are never read), and anything
 * that looks like a code is masked before it's returned.
 *
 * Why not a Chrome tab: a Chrome tab's login stays inside Chrome, so DanDroid couldn't continue the
 * workflow on the signed-in page. Passkeys inside the sign-in screen need an app update (not yet released).
 */

export interface LoginStart {
  site: string;
  url: string;
}

/** Only https pages on a real domain. Returns the cleaned URL and its site name. */
export function checkLoginUrl(raw: string): LoginStart {
  let u: URL;
  try {
    u = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    throw new Error("That isn't a web address.");
  }
  if (u.protocol !== "https:") throw new Error("Only secure (https) sites can be signed in to.");
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(u.hostname) || /^(localhost|127\.|10\.|192\.168\.)/.test(u.hostname)) throw new Error("Only public websites can be signed in to.");
  if (u.username || u.password) throw new Error("A web address can't carry a login.");
  return { site: u.hostname.replace(/^www\./, ""), url: u.toString() };
}

/** Step 2: show the visible sign-in screen. */
export async function showSignIn(start: LoginStart, purpose: string) {
  if (!bridgeAvailable()) throw new Error("Signing in needs the DanDroid phone app.");
  await bridge("/login/show", { url: start.url, reason: clip(purpose, 80), bot: "DanDroid" });
}

const LOGIN_URL = /(log-?in|sign-?in|signon|auth|account\/login|identity)/i;
const LOGIN_TEXT = /\b(sign in|log in|forgot (your )?password|enter (your )?password)\b/i;

const ACCOUNT_TEXT = /\b(sign out|log ?out|my account|my orders)\b/i;
const looksSignedIn = (url: string, text: string) => {
  const top = text.slice(0, 1500);
  let path = "";
  try {
    path = new URL(url).pathname;
  } catch {
    /* treat as not a sign-in page */
  }
  return ACCOUNT_TEXT.test(top) || (!LOGIN_URL.test(path) && !LOGIN_TEXT.test(top));
};

/** Step 3: after the person tapped Done, check (in the background browser) that the site now shows them signed in. */
export async function checkSignedIn(start: LoginStart): Promise<boolean> {
  if (!bridgeAvailable()) return false;
  let tab = "";
  try {
    // Look at the site's front page (not the sign-in page itself): signed in = account cues, or no sign-in prompt.
    const home = new URL(start.url).origin + "/";
    const page = await bridge<{ url?: string; text?: string; tab?: string }>("/browser/open", { url: home }, 45_000);
    tab = page.tab ?? "";
    return looksSignedIn(String(page.url ?? home), String(page.text ?? ""));
  } catch {
    return false;
  } finally {
    if (tab) await bridge("/browser/close", { tab }).catch(() => {});
  }
}

/** Mask anything that looks like a code or token in page text (defence in depth: field values aren't read anyway). */
export function maskCodes(text: string): string {
  return text
    .replace(/\b\d{6,8}\b(?=[^\n]{0,40}\b(code|otp|verification|passcode)\b)/gi, "••••••")
    .replace(/\b(code|otp|passcode|password)\s*[:=]\s*\S+/gi, "$1: ••••••")
    .replace(/\b[A-Za-z0-9_-]{32,}\b/g, "••••••");
}

/** Read a signed-in page's visible text through the background browser (shares the sign-in screen's login). */
export async function readSignedInPage(rawUrl: string): Promise<{ signedIn: boolean; title: string; text: string }> {
  const { url } = checkLoginUrl(rawUrl);
  if (!bridgeAvailable()) throw new Error("Reading a signed-in page needs the DanDroid phone app.");
  let tab = "";
  try {
    const page = await bridge<{ url?: string; title?: string; text?: string; tab?: string }>("/browser/open", { url }, 45_000);
    tab = page.tab ?? "";
    const text = String(page.text ?? "");
    const signedIn = looksSignedIn(String(page.url ?? url), text);
    return { signedIn, title: clip(String(page.title ?? ""), 120), text: maskCodes(clip(text, 6000)) };
  } finally {
    if (tab) await bridge("/browser/close", { tab }).catch(() => {});
  }
}
