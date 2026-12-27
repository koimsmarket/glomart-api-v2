'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),crypto=require('node:crypto');
const worker=require('../auto-order-client/pc-runner/manual/cancel-only.cjs');
const {drain}=require('../auto-order/services/cancel_delegation');
module.exports=setup=>test('isolated cancellation: sealed consent, no purchase, offline only, intervention, notification, replay',async t=>{
 const {db,h,b,call}=await setup(t);
 const {privateKey,publicKey}=crypto.generateKeyPairSync('rsa',{modulusLength:3072});
 const key=publicKey.export({type:'spki',format:'der'}).toString('base64');
 const old=process.env.GM_CANCEL_PUBLIC_SPKI;
 t.after(()=>{if(old)process.env.GM_CANCEL_PUBLIC_SPKI=old;else delete process.env.GM_CANCEL_PUBLIC_SPKI;});
 const flag=process.env.GM_CANCEL_PROVIDER_VERIFIED;
 t.after(()=>{if(flag)process.env.GM_CANCEL_PROVIDER_VERIFIED=flag;else delete process.env.GM_CANCEL_PROVIDER_VERIFIED;});
 delete process.env.GM_CANCEL_PROVIDER_VERIFIED;
 process.env.GM_CANCEL_PUBLIC_SPKI=key;
 const seal=require('node:vm').runInNewContext(fs.readFileSync('public/dispatch/delegate.js','utf8')+';sealCancel',{crypto:crypto.webcrypto,btoa,atob,TextEncoder});
 const p=(await call(b,'profiles')).profiles[0],actor={...b,recentLogin:true};
 const status=()=>call(b,'delegateStatus',{profile:p.id});
 const req={profile:p.id,revision:null,oneTouchOff:true,cancelOnly:true,...await seal(key,'AG000002',b.id,p,'test-pw')};
 assert.equal((await status()).key,null);
 await assert.rejects(call(actor,'delegateCancel',req));
 process.env.GM_CANCEL_PROVIDER_VERIFIED='true';
 await assert.rejects(call(h,'delegateCancel',req));
 await assert.rejects(call(b,'delegateCancel',req));
 await assert.rejects(call(actor,'delegateCancel',{...req,oneTouchOff:false}));
 await assert.rejects(call(actor,'delegateCancel',{...req,password:'forbidden'}));
 await call(actor,'delegateCancel',req);
 const grant=await status();
 assert.equal(grant.state,'PENDING');
 assert.ok(!JSON.stringify((await db.query('SELECT envelope FROM gm_cancel_delegation')).rows).includes('test-pw'));
 let noLogout=false,unknown=false,interrupted=false,submitted=0,closed=0,logout=0;
 const driver={createIsolated:async({interrupt})=>({
  authenticate:async(login,pw)=>{assert.equal(pw,'test-pw');return {login,oneTouchOff:true};},
  inspectCancellation:async order=>{if(interrupted)interrupt();return {order,fullOrderCancelable:true};},
  submitCancellation:async order=>{submitted++;if(unknown){interrupt();return new Promise(()=>{});}return {order,accepted:true};},
  logout:async()=>{logout++;if(noLogout)throw Error('no confirmation');},destroy:async()=>{closed++;}
 })};
 const perform=(r,j)=>worker.run(db,privateKey,driver,r,j);
 const rev=grant.revision;
 assert.equal(await perform(rev),'ACTIVE');
 await db.exec(`INSERT INTO gm_order(order_no,payment_status,order_status) VALUES('case','PAID','ORDERED');
 INSERT INTO gm_auto_order(auto_order_no,order_no,ordered_at,member_id,mall_code,received_item_count,process_status,order_status,mall_order_no)
 VALUES('case:CPKR','case',now(),'buyer','CPKR',1,'COMPLETED','ORDERED','123456789');
 INSERT INTO gm_auto_order_work(auto_order_no,work_type,work_status) VALUES('case:CPKR','ORDER','COMPLETED');
 INSERT INTO gm_dispatch_job(work_id,profile_id,order_no,mall,shop,member_id,state,vendor_no,cost)
 SELECT work_id,2,'case','CPKR','AG000002','owner','DONE','123456789',1000 FROM gm_auto_order_work WHERE auto_order_no='case:CPKR';`);
 assert.equal(await perform(rev,1),'DENIED');
 await db.exec("INSERT INTO gm_order_item(order_no,mall_code) VALUES('case','CPKR'); UPDATE gm_order SET seller_status='PREPARING', customer_status='CANCEL_REQUESTED' WHERE order_no='case'; INSERT INTO gm_dispatch_presence SELECT 2,now(),changed_at FROM gm_dispatch_grant WHERE member_id='owner'");
 assert.equal(await perform(rev,1),'DENIED');
 await db.exec('DELETE FROM gm_dispatch_presence');
 interrupted=true;
 assert.equal(await perform(rev,1),'STOPPED');
 assert.equal(submitted,0);assert.equal(closed,2);assert.equal(logout,2);
 assert.equal((await status()).state,'STOPPED');
 assert.equal(await perform(rev,1),'DENIED');
 const recipients=[];
 for(let i=0;i<2;i++)await drain(db,async(id,who)=>recipients.push(who));
 assert.deepEqual(recipients,['owner']);
 await call(b,'delegateRevoke',{profile:p.id,revision:rev});
 await call(actor,'delegateCancel',req);
 const second=(await status()).revision;
 interrupted=false;
 assert.equal(await perform(second),'ACTIVE');
 assert.equal(await perform(second,1),'SUBMITTED');
 assert.equal(await perform(second,1),'DENIED');
 assert.equal(submitted,1);
 await db.exec("UPDATE gm_dispatch_job SET vendor_no='987654321' WHERE id=1; UPDATE gm_auto_order SET mall_order_no='987654321' WHERE order_no='case'");
 assert.equal(await perform(second,1),'DENIED');
 await db.exec('DELETE FROM gm_cancel_attempt');
 unknown=true;
 assert.equal(await perform(second,1),'VERIFY');
 assert.equal((await db.query('SELECT state FROM gm_cancel_attempt')).rows[0].state,'VERIFY');
 assert.equal((await status()).state,'STOPPED');
 assert.equal(await perform(second,1),'DENIED');
 assert.equal(submitted,2);
 noLogout=true;
 await call(b,'delegateRevoke',{profile:p.id,revision:second});
 await call(actor,'delegateCancel',req);
 const third=(await status()).revision;
 assert.equal(await perform(third),'STOPPED');
 assert.equal((await status()).state,'STOPPED');
 assert.equal(logout,closed);
 await db.exec("UPDATE gm_dispatch_profile SET enabled=false WHERE id=2");
 assert.equal((await db.query('SELECT * FROM gm_cancel_delegation')).rows.length,0);
});
