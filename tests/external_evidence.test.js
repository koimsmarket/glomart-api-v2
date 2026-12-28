'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {PGlite}=require(process.env.SHOP_TEST_PGLITE||'@electric-sql/pglite');
const {JSDOM}=require('jsdom');
const evidence=require('../services/external_evidence');
process.env.GM_AUTO_ORDER_CREDENTIAL_KEY=require('crypto').randomUUID();
const income={kind:'income',number:'010-1111-2222'};
const invoice={kind:'invoice',number:'1234567890',company:'sample',ceo:'test',email:'x@example.com'};
test('only supported buyer IDs, single type, no unrelated input',()=>{
  assert.deepEqual(evidence.normalize({...income,secret:'unused'}),{kind:'income',number:'01011112222'});
  for(const v of [null,{}, {...income,number:'0100001234'}, {...income,number:'1234567890123'}, {...invoice,email:'x'}, {...invoice,company:''}])
    assert.throws(()=>evidence.normalize(v));
  assert.deepEqual(evidence.normalize({...invoice,kind:'none'}),{kind:'none'});
});
test('external order form, buyer not receiver, validation and switching',()=>{
  const dir=process.env.GM_MOBILE_ROOT;
  const html=fs.readFileSync(dir+'/mobile/order/gm_orderform.html','utf8');
  const dom=new JSDOM(html.match(/<section [^>]*id="gmExternalEvidence"[\s\S]*?<\/section>/)[0]+'<input id="rphone2" value="01022223333"><button id="btn_payment">Pay</button>',{url:'https://example.org',runScripts:'outside-only'});
  const w=dom.window,d=w.document;
  w.gm_lang='en';w.GM_MEMBER={getProfile:()=>({mobile:income.number})};
  w.eval(fs.readFileSync(dir+'/module/server/GM_EXTERNAL_EVIDENCE.js','utf8'));
  const select=d.querySelector('select');
  function change(v){select.value=v;select.dispatchEvent(new w.Event('change'));}
  assert.equal(w.gmReadEvidence().kind,'none');change('income');
  assert.equal(w.gmReadEvidence().number,'01011112222');
  change('invoice');
  assert.equal(d.querySelector('#gmEvidence_phone').value,'');
  assert.equal(d.querySelector('button').dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true})),false);
  for(const k of ['business','company','ceo','email'])d.getElementById('gmEvidence_'+k).value=invoice[k==='business'?'number':k];
  assert.deepEqual(evidence.normalize(w.gmReadEvidence()),invoice);
  change('expense');assert.deepEqual(evidence.normalize(w.gmReadEvidence()),{kind:'expense',number:invoice.number});
  dom.window.close();
});
test('Popbill SDK serialization with transport disabled',()=>{
  const pb=require('popbill');
  const {issue,revoke}=require('../services/evidence_cashbill');
  pb.config({IsTest:true,LinkID:'mock',SecretKey:'mock'});
  const api=pb.CashbillService(),corp='1234567890';
  assert.equal(api.ServiceID,'POPBILL_TEST');
  const calls=[];
  api._executeAction=opts=>calls.push({method:opts.Method,...JSON.parse(opts.Data)});
  const split={total:11000,type:'TAXABLE',supply:10000,tax:1000};
  const original={confirmNum:'123456789',tradeDate:'20261228',remaining:11000,total:11000};
  for(const [i,r] of [income,{kind:'expense',number:corp}].entries()){
    const doc=issue('GM'+i,corp,r,split);
    api.registIssue(corp,doc,'','','',()=>{},assert.fail);
  }
  assert.deepEqual(calls.map(c=>c.tradeUsage),['소득공제용','지출증빙용']);
  assert.throws(()=>issue('GM',corp,invoice,split));
  assert.throws(()=>issue('GM',corp,income,{...split,type:'EXEMPT'}));
  assert.equal(issue('GM',corp,income,{...split,type:'EXEMPT',supply:11000,tax:0}).taxationType,'비과세');
  for(const [amount,remaining,action] of [[11000,11000,'FULL'],[4400,11000,'PARTIAL'],[6600,6600,'FULL']]){
    const args=revoke('R'+amount,{...original,remaining},{amount,action},{supply:amount*10/11,tax:amount/11});
    api.revokeRegistIssue(corp,...args,()=>{},assert.fail);
    const doc=calls.at(-1);
    assert.equal(doc.method,'REVOKEISSUE');
    assert.equal(doc.isPartCancel,amount!==11000);
    assert.equal(doc.orgConfirmNum,original.confirmNum);
    assert.equal(doc.orgTradeDate,original.tradeDate);
    assert.equal(Number(doc.totalAmount),amount);
    assert.equal(Number(doc.tax),amount/11);
    assert.equal(doc.smssendYN,false);
  }
  assert.throws(()=>revoke('R',original,{action:'VOID',amount:0},split));
  assert.throws(()=>revoke('R',original,{action:'FULL',amount:22000},split));
});
test('PostgreSQL evidence lifecycle',async t=>{
  const db=new PGlite();
  t.after(()=>db.close());
  const client={query:async(...args)=>{const r=await db.query(...args);return {...r,rowCount:r.affectedRows};}};
  await db.exec(`CREATE TABLE gm_order(order_no text primary key,payment_method text default 'GPAY',
    payment_status text default 'paid',actual_payment_amount integer default 11000,
    supply_amount integer default 10000,vat_amount integer default 1000,
    customer_status text,refund_amount integer,refund_status text,refund_completed_at timestamptz,
    purchase_confirmed_yn text);`);
  const migration=fs.readFileSync('migrations/208_external_evidence.sql','utf8');
  await db.exec(migration);await db.exec(migration);
  const row=async n=>(await db.query('SELECT stage,remaining::int FROM gm_external_evidence_queue WHERE order_no=$1',[n])).rows[0];
  const update=(n,sql)=>db.query('UPDATE gm_order SET '+sql+' WHERE order_no=$1',[n]);
  const init=async(n,r=income,final=true)=>{
    await db.query('INSERT INTO gm_order(order_no) VALUES($1)',[n]);
    await evidence.save(client,n,'external_only',r,final);
  };
  await t.test('HQ combines different shops, ignores client issuer, no duplicated or exposed buyer records',async()=>{
    const {list}=require('../routes/builder/external_evidence');
    await db.exec('CREATE TABLE gm_order_shop_attribution(order_no text primary key,shop text,state text)');
    await init('HQ1',{...income,issuer:'SHOP1'});await init('HQ2',invoice);await init('HQ3');
    await db.exec("INSERT INTO gm_order_shop_attribution VALUES ('HQ1','AG000001','assigned'),('HQ2','AG000002','assigned')");
    const all=await list(db,{});
    assert.equal(all.total,3);assert.equal(all.cash,2);
    assert.ok(all.items.every(x=>x.issuer==='GLOMART'&&!('sealed' in x)));
    assert.equal((await list(db,{shop:'ag000002'})).items[0].order_no,'HQ2');
    await db.exec("INSERT INTO gm_order_shop_attribution VALUES ('HQ3','AG000002','assigned')");
    assert.equal((await list(db,{})).total,3);
    assert.equal((await list(db,{shop:'AG000002'})).total,2);
    await update('HQ3',"customer_status='CANCEL_COMPLETED',refund_status='COMPLETED',refund_amount=11000,refund_completed_at=now()");
    const filtered=await list(db,{order:'HQ3'});
    assert.equal(filtered.cancelled,1);assert.equal(filtered.items[0].reversed,11000);
    await assert.rejects(db.exec("UPDATE gm_external_evidence SET issuer='SHOP1' WHERE order_no='HQ1'"));
    const dom=new JSDOM(fs.readFileSync('public/builder/external_evidence.html','utf8'),{runScripts:'outside-only'});
    dom.window.fetch=async()=>({ok:true,json:async()=>filtered});
    dom.window.eval(dom.window.document.querySelector('script').textContent);
    await new Promise(resolve=>setImmediate(resolve));
    assert.match(dom.window.document.querySelector('tbody').textContent,/HQ3.*AG000002.*취소 완료/);
    dom.window.close();
  });
  await t.test('G-PAY prepare, retry, finalize, encrypted storage, Cafe24 excluded',async()=>{
    await init('a',income,false);
    assert.equal(await row('a'),undefined);
    await evidence.save(client,'a','external',income,false);
    const sealed=(await db.query('SELECT sealed FROM gm_external_evidence WHERE order_no=\'a\'')).rows[0].sealed;
    assert.ok(!sealed.includes('01011112222'));
    await evidence.finalize(client,'a');await evidence.finalize(client,'a');
    assert.equal((await row('a')).stage,'CASH_REQUEST');
    await assert.rejects(evidence.save(client,'a','external',invoice,false));
    await assert.rejects(evidence.save(client,'a','internal',invoice,true));
  });
  await t.test('request, rejection, final cancellation, deferred G-PAY refund and replay',async()=>{
    await update('a',"customer_status='CANCEL_REQUESTED'");
    assert.equal((await row('a')).stage,'ON_HOLD');
    await update('a',"customer_status='CANCEL_REJECTED'");
    assert.equal((await row('a')).stage,'CASH_REQUEST');
    await update('a',"customer_status='CANCEL_COMPLETED',refund_status='PENDING',refund_amount=11000");
    assert.deepEqual(await row('a'),{remaining:11000,stage:'WAIT_REFUND'});
    for(let i=0;i<2;i++)await update('a',"refund_status='COMPLETED',refund_completed_at=now()");
    assert.deepEqual(await row('a'),{remaining:0,stage:'CANCELLED'});
  });
  await t.test('partial requests never reverse; cumulative refund twice and remaining full',async()=>{
    await init('b');
    const cashbill=require('../services/evidence_cashbill');
    const doc=cashbill.issue('TESTB','1234567890',await evidence.readRequest(client,'b'),
      {total:(await row('b')).remaining,type:'TAXABLE',supply:10000,tax:1000});
    assert.equal(doc.identityNum,'01011112222');
    await update('b',"customer_status='CANCEL_PARTIAL_REQUESTED',refund_amount=4400");
    assert.deepEqual(await row('b'),{remaining:11000,stage:'ON_HOLD'});
    for(const amount of [4400,4400,6600]){
      await update('b',"customer_status='CANCEL_PARTIAL_COMPLETED',refund_status='COMPLETED',refund_completed_at=now(),refund_amount="+amount);
      assert.equal((await row('b')).remaining,11000-amount);
    }
    await update('b',"customer_status='CANCEL_COMPLETED',refund_amount=11000");
    assert.deepEqual(await row('b'),{remaining:0,stage:'CANCELLED'});
    const events=(await db.query("SELECT action,amount::int FROM gm_external_evidence_adjustment WHERE order_no='b' ORDER BY created_at,event_id")).rows;
    let remaining=Number(doc.totalAmount);
    for(const event of events){
      const args=cashbill.revoke('B'+remaining,{confirmNum:'123456789',tradeDate:'20261228',total:11000,remaining},
        event,{supply:event.amount*10/11,tax:event.amount/11});
      assert.equal(args[6],true); // even the last refund is a partial of the original
      remaining-=Number(args[11]);
    }
    assert.equal(remaining,0);
    assert.deepEqual((await db.query("SELECT amount::int FROM gm_external_evidence_adjustment WHERE order_no='b' ORDER BY amount")).rows.map(r=>r.amount),[2200,4400,4400]);
  });
  await t.test('invoice waits for confirmation; unpaid void and excessive refund review',async()=>{
    await init('c',invoice);
    assert.equal((await row('c')).stage,'WAIT_CONFIRM');
    await update('c',"purchase_confirmed_yn='Y'");
    assert.equal((await row('c')).stage,'INVOICE_BATCH');
    await update('c',"customer_status='CANCEL_COMPLETED',refund_amount=12000,refund_status='COMPLETED',refund_completed_at=now()");
    assert.equal((await row('c')).stage,'REVIEW');
    await init('d');await update('d',"payment_status='pending',actual_payment_amount=0,customer_status='CANCEL_COMPLETED'");
    assert.deepEqual(await row('d'),{remaining:0,stage:'CANCELLED'});
  });
});
