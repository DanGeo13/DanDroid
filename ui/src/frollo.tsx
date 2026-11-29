import { useEffect, useRef, useState } from "preact/hooks";
import { api } from "./api.ts";

type Connection = { id: string; email: string | null; problem?: string | null; alias?: string };
type Setup = { accountId: string; mailbox: string; sender: string; enabled: boolean };
type Status = { setup: Setup | null; processed: number; lastCheck: string | null; problem: string | null };
type Summary = { transactions: number; accounts: number; firstDate: string | null; lastDate: string | null; importedAt: string | null; pending: number; excluded: number; unclassifiedTransferCents: number };
const time = (value: string | null) => value ? new Date(value).toLocaleString("en-AU") : "Not yet";
const amount = (cents: number) => new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" }).format(cents / 100);

export function FrolloImport() {
  const [status, setStatus] = useState<Status | null>(null);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [accounts, setAccounts] = useState<Connection[]>([]);
  const [accountId, setAccountId] = useState("");
  const [mailbox, setMailbox] = useState("");
  const [sender, setSender] = useState("no-reply@frollo.com.au");
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const feedback = useRef<HTMLParagraphElement>(null);
  const [notice, setNotice] = useState("");
  async function load(fill = false) {
    const [next, totals, connections] = await Promise.all([
      api<Status>("payday/transactions/email"), api<Summary>("payday/transactions/summary"), api<Connection[]>("payday/transactions/email/connections"),
    ]);
    setStatus(next); setSummary(totals);
    setAccounts(connections);
    if (fill && next.setup) { setAccountId(next.setup.accountId); setMailbox(next.setup.mailbox); setSender(next.setup.sender); setEnabled(next.setup.enabled); }
  }
  useEffect(() => { void load(true).catch(() => setError("Couldn’t load Frollo import settings. Retry below.")); }, []);
  useEffect(() => { if (error || notice) feedback.current?.scrollIntoView({ block: "center", behavior: "smooth" }); }, [error, notice]);
  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true); setError(""); setNotice("");
    try { await action(); }
    catch (e) { setError(e instanceof Error ? e.message : "Couldn’t complete this action. Try again."); }
    finally { setBusy(false); }
  }
  const dirty = !status?.setup || accountId !== status.setup.accountId || mailbox.trim().toLowerCase() !== status.setup.mailbox || sender.trim().toLowerCase() !== status.setup.sender || enabled !== status.setup.enabled;
  return <>
    <section class="section">
      <h2>Frollo transaction imports</h2>
      <p>Import your Frollo CSV exports from Gmail. Existing transactions are updated without being counted twice.</p>
      <p class="help">This checks export emails. It does not open Frollo or request new exports yet.</p>
      {!status && error ? <p role="alert">{error}</p> : null}
      {!status ? <button class="btn secondary" disabled={busy} onClick={() => void run(() => load(true))}>{busy ? "Loading…" : "Retry loading"}</button> : <>
        <dl class="payday-totals">
          <div><dt>Email checks</dt><dd>{status.setup?.enabled ? "On · hourly while DanDroid runs" : "Off"}</dd></div>
          <div><dt>Last check</dt><dd>{time(status.lastCheck)}</dd></div>
          <div><dt>Exports processed</dt><dd>{status.processed}</dd></div>
        </dl>
        {status.problem ? <p role="alert">{status.problem}</p> : null}
        {accounts.length ? <form onSubmit={event => {
          event.preventDefault();
          void run(async () => {
            await api("payday/transactions/email", { method: "PUT", body: { accountId, mailbox: mailbox.trim(), sender: sender.trim(), enabled } });
            await load(true); setNotice("Settings saved. The selected Gmail account was verified.");
          });
        }}>
          <div class="field"><label for="frollo-account">Connected Gmail account</label>
            <select id="frollo-account" required disabled={busy} value={accountId} onChange={e => setAccountId(e.currentTarget.value)}>
              <option value="">Choose a connection</option>
              {accounts.map((c, i) => <option key={c.id} value={c.id}>{c.email || c.alias || `Gmail connection ${i + 1}`}{c.email ? "" : " · address unavailable"}</option>)}
            </select>
          </div>
          {accounts.find(c => c.id === accountId)?.problem ? <p role="alert">{accounts.find(c => c.id === accountId)?.problem}</p> : null}
          <div class="field"><label for="frollo-mailbox">Email address receiving exports</label><input id="frollo-mailbox" type="email" required disabled={busy} value={mailbox} onInput={e => setMailbox(e.currentTarget.value)} /></div>
          <div class="field"><label for="frollo-sender">Frollo export sender</label><input id="frollo-sender" type="email" required disabled={busy} value={sender} onInput={e => setSender(e.currentTarget.value)} /></div>
          <div class="field"><label><input type="checkbox" checked={enabled} disabled={busy} onChange={e => setEnabled(e.currentTarget.checked)} /> Check for export emails hourly</label></div>
          <p class="help">If the address shown in the connection list is different, select the correct account. Saving verifies that the connection belongs to the email address above. No email is sent, deleted or marked read.</p>
          {error || notice ? <p ref={feedback} role={error ? "alert" : "status"} tabIndex={-1}>{error || notice}</p> : null}
          <div class="payday-actions"><button class="btn" disabled={busy || !dirty}>{busy ? "Working…" : "Save settings"}</button>
            <button type="button" class="btn secondary" disabled={busy || dirty || !status.setup?.enabled} onClick={() => void run(async () => {
              try {
                const result = await api<{ imported: number }>("payday/transactions/email/check", { body: {} });
                setNotice(result.imported ? `Imported ${result.imported} export${result.imported === 1 ? "" : "s"}.` : "No new exports were imported.");
              } finally { await load(); }
            })}>Check emails now</button></div>
          {dirty ? <p class="help">Save changes before checking emails.</p> : null}
        </form> : <p>No active Gmail connection. Connect Gmail in Settings → Connected apps, then return here.</p>}
        {status.setup?.enabled ? <button class="btn secondary" disabled={busy} onClick={() => void run(async () => {
          await api("payday/transactions/email", { method: "DELETE" }); await load(true); setNotice("Email checks stopped.");
        })}>Stop email checks</button> : null}
        <button class="btn secondary" disabled={busy} onClick={() => void run(() => load(false))}>Refresh status</button>
      </>}
    </section>
    {summary ? <section class="section">
      <h2>Imported transaction history</h2>
      {summary.transactions ? <dl class="payday-totals">
        <div><dt>Transactions</dt><dd>{summary.transactions.toLocaleString("en-AU")}</dd></div>
        <div><dt>Accounts</dt><dd>{summary.accounts}</dd></div>
        <div><dt>Date range</dt><dd>{summary.firstDate} to {summary.lastDate}</dd></div>
        <div><dt>Last import</dt><dd>{time(summary.importedAt)}</dd></div>
        <div><dt>Pending transactions</dt><dd>{summary.pending}</dd></div>
        <div><dt>Excluded transactions</dt><dd>{summary.excluded}</dd></div>
        <div><dt>Transfers awaiting classification</dt><dd>{amount(summary.unclassifiedTransferCents)}</dd></div>
      </dl> : <p>No transaction exports imported yet.</p>}
      <p class="help">History does not provide live balances or future scheduled payments. Transfer-labelled amounts await classification and are not yet included in spending or savings calculations.</p>
    </section> : null}
  </>;
}
