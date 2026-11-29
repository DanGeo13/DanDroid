import { createHash } from "node:crypto";
import { argsFor, executeTool, listConnections } from "./composio.ts";
import { collection } from "./store.ts";
import { importFrollo } from "./frollo-import.ts";
import { exportMessageTimestamp } from "./gmail-timestamp.ts";
import { PaydayInputError } from "./payday.ts";

type Setup = { accountId: string; mailbox: string; sender: string; enabled: boolean };
const state = collection<{ setup: Setup | null; processed: string[]; lastCheck: string | null; problem: string | null }>("frollo-email", { setup: null, processed: [], lastCheck: null, problem: null });
const limit = 10 * 1024 * 1024;
class ImportCheckError extends Error {}
// Normalise documented connector envelopes without treating email-body text as JSON.
function gmailResponse(value: any, matches: (value: any) => boolean): any {
  const queue = [{ value, depth: 0 }];
  while (queue.length) {
    const entry = queue.shift()!;
    if (!entry.value || typeof entry.value !== "object" || Array.isArray(entry.value)) continue;
    if (matches(entry.value)) return entry.value;
    if (entry.depth < 4) for (const key of ["response_data", "data", "response", "message"]) {
      const child = entry.value[key];
      if (child && typeof child === "object") queue.push({ value: child, depth: entry.depth + 1 });
    }
  }
  return null;
}
const email = (s: unknown) => typeof s === "string" && /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(s) ? s.toLowerCase() : null;
// Connector responses may wrap the Gmail profile; only recognised profile fields
// count as identity. Missing or conflicting identities must never verify a mailbox.
export function gmailProfileAddress(profile: unknown): string | null {
  const found = new Set<string>();
  function visit(value: any, depth: number) {
    if (!value || typeof value !== "object" || Array.isArray(value) || depth > 4) return;
    for (const key of ["emailAddress", "email_address", "email"]) {
      const address = email(value[key]);
      if (address) found.add(address);
    }
    for (const key of ["data", "profile", "user", "response_data", "response"]) visit(value[key], depth + 1);
  }
  visit(profile, 0);
  return found.size === 1 ? [...found][0] : null;
}
async function gmailIdentity(accountId: string) {
  return gmailProfileAddress(await executeTool("GMAIL_GET_PROFILE", await argsFor("GMAIL_GET_PROFILE", { user: { names: ["user_id", "userId"], value: "me" } }), accountId));
}
export async function exportMailboxes() {
  const accounts = (await listConnections()).filter((a: any) => a.toolkit === "gmail" && a.status === "ACTIVE");
  return Promise.all(accounts.map(async (a: any) => {
    try {
      const address = await gmailIdentity(a.id);
      return { id: a.id, alias: a.alias, email: address, problem: address ? null : "Gmail did not return a recognisable mailbox address." };
    } catch {
      return { id: a.id, alias: a.alias, email: null, problem: "Couldn’t verify this Gmail connection. Try reconnecting it in Connected apps." };
    }
  }));
}
export function emailImportStatus() { return { ...state.get(), processed: state.get().processed.length }; }
export async function configureEmailImport(raw: any) {
  if (running) throw new PaydayInputError("Wait for the current email check to finish.", 409);
  const mailbox = email(raw?.mailbox), sender = email(raw?.sender ?? "no-reply@frollo.com.au");
  if (!mailbox || !sender || typeof raw?.accountId !== "string" || typeof raw?.enabled !== "boolean") throw new PaydayInputError("Choose the connected mailbox, exact export sender and on/off setting.");
  const domain = sender.split("@")[1];
  if (!["frollo.com.au", "frollo.us"].some(d => domain === d || domain.endsWith("." + d))) throw new PaydayInputError("Use the original Frollo export sender, not a forwarded email.");
  const connections = await listConnections();
  if (!connections.some((a: any) => a.id === raw.accountId && a.toolkit === "gmail" && a.status === "ACTIVE")) throw new PaydayInputError("Choose an active Gmail connection.");
  const connectedMailbox = await gmailIdentity(raw.accountId);
  if (!connectedMailbox) throw new PaydayInputError("Gmail did not return a recognisable mailbox address. Refresh connections or reconnect Gmail in Connected apps.");
  if (connectedMailbox !== mailbox) throw new PaydayInputError(`This connection belongs to ${connectedMailbox}, but exports go to ${mailbox}. Select the matching Gmail connection or connect that account in Connected apps.`);
  state.set({ ...state.get(), setup: { accountId: raw.accountId, mailbox, sender, enabled: raw.enabled }, problem: null });
  state.flush();
  return emailImportStatus();
}
export function stopEmailImport() {
  const current = state.get();
  state.set({ ...current, setup: current.setup ? { ...current.setup, enabled: false } : null });
  state.flush();
  return emailImportStatus();
}
function headers(message: any) {
  const list = message.payload?.headers ?? message.headers;
  if (!Array.isArray(list)) throw new ImportCheckError("Gmail did not return full message headers.");
  return list as { name: string; value: string }[];
}
function verifyMessage(message: any, sender: string) {
  const hs = headers(message);
  const from = hs.find(h => h.name.toLowerCase() === "from")?.value ?? "";
  const address = /<([^<>]+)>/.exec(from)?.[1] ?? from.trim();
  if (address.toLowerCase() !== sender) throw new ImportCheckError("Export sender does not match.");
  const domain = sender.split("@")[1];
  // Use the first Gmail authentication result; never accept a later forged pass.
  const auth = hs.find(h => h.name.toLowerCase() === "authentication-results" && /^mx\.google\.com\s*;/i.test(h.value))?.value ?? "";
  const authenticated = /(?:^|;)\s*dmarc=pass\b[^;]*\bheader\.from=([^\s;]+)/i.exec(auth)?.[1]?.toLowerCase();
  if (authenticated !== domain) throw new ImportCheckError("Gmail has not verified the Frollo sender (DMARC).");
}
function attachments(part: any): any[] {
  if (!part || typeof part !== "object") return [];
  return [...(part.filename && /^transactions_\d{8}\.csv$/i.test(part.filename) ? [part] : []), ...(Array.isArray(part.parts) ? part.parts.flatMap(attachments) : [])];
}
async function attachmentText(raw: any) {
  const data = gmailResponse(raw, value => typeof value.data === "string" || typeof value.download_url === "string" || typeof value.s3url === "string" || typeof value.s3_url === "string");
  if (typeof data?.data === "string") {
    if (data.data.length > Math.ceil(limit * 4 / 3) + 8 || !/^[a-zA-Z0-9_+\/-]*={0,2}$/.test(data.data)) throw new ImportCheckError("Invalid or oversized attachment.");
    const bytes = Buffer.from(data.data, "base64url");
    if (bytes.length > limit) throw new ImportCheckError("Export exceeds 10 MB.");
    return bytes.toString("utf8");
  }
  // Only provider-returned file URLs are accepted, never links from message text.
  const link = data?.download_url ?? data?.s3url ?? data?.s3_url;
  if (typeof link !== "string") throw new ImportCheckError("Gmail attachment response is unsupported. Export was not imported.");
  const url = new URL(link);
  if (url.protocol !== "https:" || url.username || url.password || (url.port && url.port !== "443") || !/(?:^|\.)(?:amazonaws\.com|blob\.core\.windows\.net|composio\.dev)$/.test(url.hostname)) throw new ImportCheckError("Untrusted attachment download host.");
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(30_000) });
  if (!response.ok || !response.body) throw new ImportCheckError("Export download failed.");
  const chunks: Uint8Array[] = []; let size = 0;
  for await (const chunk of response.body as any) {
    size += chunk.length;
    if (size > limit) throw new ImportCheckError("Export exceeds 10 MB.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}
let running: Promise<any> | null = null;
export function checkExportEmails() {
  if (running) return running;
  running = check().finally(() => { running = null; });
  return running;
}
async function check() {
  const setup = state.get().setup;
  if (!setup?.enabled) return { imported: 0, disabled: true };
  let imported = 0;
  let stage = "Verify Gmail account";
  try {
    // Reverify account identity every run; aliases are not mailbox identity.
    if (await gmailIdentity(setup.accountId) !== setup.mailbox) throw new ImportCheckError("Export mailbox identity changed. Reconfigure the connection.");
    stage = "Search export emails";
    let page: string | undefined;
    const pages = new Set<string>();
    const candidates: any[] = [];
    for (let count = 0; count < 5; count++) {
      const args = await argsFor("GMAIL_FETCH_EMAILS", {
        user: { names: ["user_id", "userId"], value: "me" },
        query: { names: ["query", "q"], value: `from:${setup.sender} has:attachment filename:csv newer_than:30d -in:spam -in:trash` },
        max: { names: ["max_results", "maxResults"], value: 20 },
        page: { names: ["page_token", "pageToken"], value: page },
      });
      if (!args.query && !args.q) throw new ImportCheckError("Gmail search schema is unsupported.");
      const result = gmailResponse(await executeTool("GMAIL_FETCH_EMAILS", args, setup.accountId), value => Array.isArray(value.messages) || Array.isArray(value.emails));
      const messages = result?.messages ?? result?.emails;
      if (!Array.isArray(messages)) throw new ImportCheckError("Gmail search response is unsupported.");
      candidates.push(...messages);
      page = result.nextPageToken ?? result.next_page_token;
      if (!page || !messages.length) break;
      if (pages.has(page)) throw new ImportCheckError("Gmail returned a repeated page token.");
      pages.add(page);
    }
      for (const candidate of candidates.sort((a, b) => (exportMessageTimestamp(a) ?? 0) - (exportMessageTimestamp(b) ?? 0))) {
        const messageId = candidate.messageId ?? candidate.message_id ?? candidate.id;
        if (typeof messageId !== "string" || !messageId) continue;
        const key = createHash("sha256").update(JSON.stringify([setup.accountId, messageId])).digest("hex");
        if (state.get().processed.includes(key)) continue;
        stage = "Read export email";
        const messageResponse = await executeTool("GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID", await argsFor("GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID", {
          user: { names: ["user_id", "userId"], value: "me" }, id: { names: ["message_id", "messageId"], value: messageId }, format: { names: ["format"], value: "full" },
        }), setup.accountId);
        const message = gmailResponse(messageResponse, value => value.payload || Array.isArray(value.headers));
        if (!message) throw new ImportCheckError("Gmail did not return a full export message. Full message headers and MIME parts are required.");
        stage = "Verify export sender";
        verifyMessage(message, setup.sender);
        stage = "Read export timestamp";
        const sourceAt = exportMessageTimestamp(message, candidate);
        if (sourceAt === null) throw new ImportCheckError("Gmail did not return the export message timestamp.");
        stage = "Find CSV attachment";
        const parts = attachments(message.payload);
        if (parts.length !== 1) throw new ImportCheckError("Expected exactly one Frollo transaction CSV attachment.");
        const part = parts[0];
        if (part.body?.size > limit) throw new ImportCheckError("Export exceeds 10 MB.");
        const attachmentId = part.body?.attachmentId ?? part.body?.attachment_id;
        if (typeof part.body?.data !== "string" && !attachmentId) throw new ImportCheckError("Gmail did not return an attachment identifier.");
        stage = "Read CSV attachment";
        const data = typeof part.body?.data === "string" ? part.body : await executeTool("GMAIL_GET_ATTACHMENT", await argsFor("GMAIL_GET_ATTACHMENT", {
          user: { names: ["user_id", "userId"], value: "me" }, message: { names: ["message_id", "messageId"], value: messageId }, attachment: { names: ["attachment_id", "attachmentId"], value: attachmentId }, filename: { names: ["file_name", "filename"], value: part.filename },
        }), setup.accountId);
        if (typeof part.body?.data !== "string" && !attachmentId) throw new ImportCheckError("Gmail did not return an attachment identifier.");
        stage = "Download CSV attachment";
        const csv = await attachmentText(data);
        if (state.get().setup !== setup || !state.get().setup?.enabled) throw new ImportCheckError("Email settings changed during this check.");
        stage = "Validate and import CSV";
        importFrollo(csv, true, sourceAt);
        stage = "Save import checkpoint";
        state.set({ ...state.get(), processed: [...state.get().processed, key].slice(-10_000) });
        state.flush(); imported++;
      }
    state.set({ ...state.get(), lastCheck: new Date().toISOString(), problem: null });
    state.flush();
    return { imported };
  } catch (error) {
    // Only our own fixed diagnostics may reach the UI. Provider exceptions can
    // contain signed URLs, message bodies or credentials and must stay private.
    const detail = error instanceof ImportCheckError || error instanceof PaydayInputError
      ? error.message
      : "The connector could not complete this step. Refresh the Gmail connection and retry.";
    state.set({ ...state.get(), lastCheck: new Date().toISOString(), problem: `${stage}: ${detail}` });
    state.flush();
    throw new PaydayInputError(state.get().problem!, 409);
  }
}
let timer: NodeJS.Timeout | undefined;
export function startExportEmailChecks() {
  if (timer) return;
  timer = setInterval(() => { void checkExportEmails().catch(() => {}); }, 60 * 60_000);
  timer.unref();
}
