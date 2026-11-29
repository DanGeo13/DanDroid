import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { startEngine } from './_engine.mjs';
const headers = 'transaction_id,description,amount,currency,transaction_date,posted_date,account_number,account_name,credit_debit,transaction_type,provider_name,merchant_name,category_name,included';
const row = (id, amount = '12.34', type = 'payment', posted = '2026-11-29') => `${id},"Shop, with ""quotes""",${amount},AUD,2026-11-29,${posted},fictional-account,Sample account,debit,${type},Sample bank,Sample shop,Groceries,true`;
const csv = (...rows) => '\uFEFF' + headers + '\r\n' + rows.join('\r\n') + '\r\n';
test('Frollo preview, repeat imports, corrections, pending settlement, atomic validation and restart', async t => {
  let e = await startEngine();
  const dir = e.dir;
  t.after(async () => { await e.stop(); fs.rmSync(dir, { recursive:true, force:true }); });
  const send = (data, commit = false) => e.call('/api/payday/transactions/import','POST',{csv:data,commit});
  const summary = async () => (await e.call('/api/payday/transactions/summary')).data;
  const initial = csv(row('one'), row('two','50','transfer_outgoing'),row('pending','4','payment',''));
  assert.equal((await send(initial)).data.added,3);
  assert.equal((await summary()).transactions,0);
  assert.equal((await send(initial,true)).data.added,3);
  assert.equal((await send(initial,true)).data.unchanged,3);
  let s = await summary();
  assert.equal(s.confirmedSpendingCents,1234);
  assert.equal(s.unclassifiedTransferCents,5000);
  assert.equal(s.pending,1);
  assert.equal((await send(csv(row('one','15'),row('pending','4')),true)).data.updated,2);
  s = await summary();
  assert.equal(s.transactions,3);
  assert.equal(s.confirmedSpendingCents,1900);
  for (const bad of [csv(row('new'),row('broken','oops')),csv(row('one'),row('one','99')),initial.replace('AUD','USD'),initial.replace('2026-11-29','2026-02-30'),headers+'\n"unterminated']) {
    assert.equal((await send(bad,true)).status,400);
    assert.equal((await summary()).transactions,3);
  }
  assert.equal((await e.call('/api/payday/transactions/import','POST',{csv:initial,commit:'false'})).status,400);
  await e.stop();
  e = await startEngine({dir});
  assert.equal((await summary()).transactions,3);
  assert.equal((await send(csv(row('one','15')),true)).data.unchanged,1);
});
