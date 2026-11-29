import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {startEngine} from './_engine.mjs';
import {fakeComposio} from './_composio.mjs';
const columns='transaction_id,description,amount,currency,transaction_date,posted_date,account_number,account_name,credit_debit,transaction_type,provider_name,merchant_name,category_name,included';
const csv=columns+'\nfictional-1,Sample,10,AUD,2026-11-29,2026-11-29,sample,Sample,debit,payment,Sample bank,Sample shop,Groceries,true\n';
test('Frollo email checks pin the mailbox, verify original sender, import once and retry failed messages',async t=>{
 const sender='no-reply@frollo.com.au';
 let profileMode="wrapped";
 let timestampMode="iso";
 let valid=true, body=csv, messageId="msg1", timestamp=1795910400000;
 const c=await fakeComposio({accounts:[{id:'wrong',toolkit:'gmail'},{id:'right',toolkit:'gmail'}],tools:{GMAIL_GET_PROFILE:['user_id'],GMAIL_FETCH_EMAILS:['query','max_results','page_token'],GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID:['message_id','format'],GMAIL_GET_ATTACHMENT:['message_id','attachment_id','file_name']},handlers:{
 GMAIL_GET_PROFILE:(_,account)=>account==='wrong'?{emailAddress:'other@example.com'}:profileMode==='wrapped'?{response_data:{profile:{email:'sample@example.com'}}}:profileMode==='missing'?{messagesTotal:10}:{emailAddress:'sample@example.com',data:{email:'different@example.com'}},
 GMAIL_FETCH_EMAILS:(a,account)=>{assert.equal(account,'right');assert.match(a.query,/from:no-reply@frollo.com.au/);return {messages:[{id:messageId,internalDate:String(timestamp)}]};},
 GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID:()=>({...(timestampMode==="iso"?{messageTimestamp:new Date(timestamp).toISOString()}:{}),payload:{headers:[{name:'From',value:sender},{name:'Authentication-Results',value:'mx.google.com; dmarc='+ (valid?'pass':'fail')+' header.from=frollo.com.au'}],parts:[{filename:'transactions_20261129.csv',body:{attachmentId:'att1'}}]}}),
 GMAIL_GET_ATTACHMENT:(a)=>{assert.equal(a.message_id,messageId);assert.equal(a.attachment_id,'att1');return {data:Buffer.from(body).toString('base64url')};}
 }});
 for (const slug of ['GMAIL_FETCH_EMAILS','GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID','GMAIL_GET_ATTACHMENT']) {
   const handler=c.state.handlers[slug];
   c.state.handlers[slug]=(...args)=>({response_data:{data:handler(...args)}});
 }
 const e=await startEngine({env:{MAUSDROID_COMPOSIO_API:c.url}});
 t.after(async()=>{await e.stop();fs.rmSync(e.dir,{recursive:true,force:true});c.close();});
 assert.equal((await e.call('/api/composio/key','POST',{key:'ak_test'})).status,200);
 const path='/api/payday/transactions/email';
 const setup={accountId:'wrong',mailbox:'sample@example.com',sender,enabled:true};
 const mismatch=await e.call(path,'PUT',setup);
 assert.equal(mismatch.status,400);
 assert.match(mismatch.data.error,/belongs to other@example.com/);
 const choices=(await e.call(path+'/connections')).data;
 assert.equal(choices.find(c=>c.id==='right').email,'sample@example.com');
 for(const mode of ['missing','ambiguous']){
   profileMode=mode;
   const invalid=await e.call(path,'PUT',{...setup,accountId:'right'});
   assert.equal(invalid.status,400);
   assert.match(invalid.data.error,/recognisable mailbox address/);
 }
 profileMode='wrapped';
 assert.equal((await e.call(path,'PUT',{...setup,accountId:'right',sender:undefined})).status,200);
 valid=false;
 const rejected=await e.call(path+'/check','POST',{});
 assert.equal(rejected.status,409);
 assert.match(rejected.data.error,/Verify export sender:.*DMARC/);
 assert.equal(c.calls.filter(x=>x.path.endsWith('/GMAIL_GET_ATTACHMENT')).length,0);
 assert.equal((await e.call(path)).data.processed,0);
 valid=true;
 const search=c.state.handlers.GMAIL_FETCH_EMAILS;
 c.state.handlers.GMAIL_FETCH_EMAILS=()=>{throw new Error('SECRET signed URL and private message content');};
 const failure=await e.call(path+'/check','POST',{});
 assert.equal(failure.status,409);
 assert.match(failure.data.error,/Search export emails:/);
 assert.doesNotMatch(failure.data.error,/SECRET|signed URL|private message content/);
 assert.doesNotMatch(JSON.stringify((await e.call(path)).data),/SECRET/);
 c.state.handlers.GMAIL_FETCH_EMAILS=search;
 body='bad csv';
 const badCsv=await e.call(path+'/check','POST',{});
 assert.equal(badCsv.status,409);
 assert.match(badCsv.data.error,/Validate and import CSV:/);
 assert.equal((await e.call(path)).data.processed,0);
 body=csv;
 assert.equal((await e.call(path+'/check','POST',{})).data.imported,1);
 assert.equal((await e.call('/api/payday/transactions/summary')).data.transactions,1);
 assert.equal((await e.call(path+'/check','POST',{})).data.imported,0);
 timestampMode='search-only'; // Full message lacks time; use matching search metadata.
 messageId='older';timestamp-=1000;body=csv.replace(',10,AUD',',99,AUD');
 assert.equal((await e.call(path+'/check','POST',{})).data.imported,1);
 assert.equal((await e.call('/api/payday/transactions/summary')).data.confirmedSpendingCents,1000);
 messageId='newer';timestamp+=2000;
 assert.equal((await e.call(path+'/check','POST',{})).data.imported,1);
 assert.equal((await e.call('/api/payday/transactions/summary')).data.confirmedSpendingCents,9900);
 c.state.accounts=[]; // Stopping must work even after Gmail disconnects.
 assert.equal((await e.call(path,'DELETE')).status,200);
 assert.equal((await e.call(path+'/check','POST',{})).data.disabled,true);
 assert.ok(!c.calls.some(x=>/SEND_EMAIL|MODIFY|TRASH/.test(x.path)));
});
