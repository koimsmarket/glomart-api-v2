'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {verification,eligible,request,accept,claim,prepare,safeLink}=require('../services/product/web_catalog');
const slots=['seoul','busan',''].map((region,i)=>({country:'KR',market:'KR',shop:'AG00000'+(i+2),languages:['ko'],region}));
const key='12345678_98765432_123456789',url='https://www.coupang.com/vp/products/12345678?itemId=98765432&vendorItemId=123456789&rank=33';
test('keep the exact supplier search link across upload and detail selection',()=>{
 const {rankDetailUrl}=require('../services/GM_SEARCH_RANKER');
 const selectedOption={productId:'6659187104',itemId:'15281505275',vendorItemId:'82501996415'};
 const bare='https://www.coupang.com/vp/products/6659187104?itemId=15281505275&vendorItemId=82501996415';
 const original=bare+'&q=%ED%98%84%EB%AF%B8%20%EC%8C%80%EA%B5%AD%EC%88%98%20500g&searchId=6d5c75c11124833&sourceType=search&rank=11&itemsCount=60&searchRank=11';
 const rank=(productUrl,optionUrl)=>rankDetailUrl({mall:'CPKR',pid:selectedOption.productId,selectedOption,productUrl,optionUrl}).url;
 for(const link of [original,original.split('&rank=')[0]]){
   const [item]=prepare({kind:'search',keyword:'현미 쌀국수 500g'},{items:[{...selectedOption,title:'현미국수',url:bare,detailHref:link}]});
   a.equal(item.product_url,link);
   a.equal(rank(item.product_url,''),link);
   a.equal(rank(bare,link),link);
   a.equal(rank(link+'&itemId=999999',link),link);
   a.equal(rank(bare,link.replace('82501996415','82501996416')),bare);
 }
});
test('local language precedes national, no referral routing',()=>{
 a.deepEqual(eligible(slots,{region:'busan',lang:'ko',referrer_agent_id:2}),['AG000003','AG000004','AG000001']);
 a.deepEqual(eligible(slots,{region:'seoul',lang:'vi'}),['AG000001']);
 a.equal(safeLink(url,key),url);a.equal(safeLink(url.replace('www.coupang.com','example.org'),key),'');
 const item={productId:'12345678',itemId:'98765432',vendorItemId:'123456789',url,title:'상품'};
 a.equal(prepare({kind:'search',keyword:'테스트'}, {items:[item,item]}).length,1);
 a.equal(prepare({kind:'detail',key,url},{item:{...item,itemId:'55555',detailBlocks:[1]}}).length,0);
});
test('request dedup, jurisdiction, lease ownership, retry and status',async t=>{
 const pg=new(require('@electric-sql/pglite').PGlite)();
 const f=global.fetch;global.fetch=async()=>({ok:true,json:async()=>({slots})});t.after(()=>{global.fetch=f;return pg.close()});
 await pg.exec(require('fs').readFileSync(require.resolve('../migrations/221_web_catalog.sql'),'utf8'));
 const b={kind:'search',keyword:'감자',region:'busan',lang:'ko'};
 const wake=require('../services/product/web_catalog').watch('AG000003')();
 const first=await request(pg,b);
 await wake;
 a.equal((await request(pg,b)).id,first.id);
 a.equal((await claim(pg,'AG000002','wrong')).task,null);
 const {task}=await claim(pg,'AG000003','right');
 a.equal(task.id,first.id);
 a.equal((await claim(pg,'AG000003','next')).task,null);
 await a.rejects(accept(pg,'AG000003','next',{...task,op:'finish'}));
 const hold={op:'verification',id:task.id,ticket:task.ticket};
 await a.rejects(verification(pg,'AG000003','next',hold));
 await a.rejects(verification(pg,'AG000002','right',hold));
 await pg.exec("UPDATE gm_web_catalog SET lease_until=now()+interval '2 seconds',expires=now()+interval '3 seconds'");
 a.equal((await verification(pg,'AG000003','right',hold)).held,true);
 a.equal((await request(pg,{op:'status',id:task.id})).result.verification,true);
 a.equal((await pg.query("SELECT lease_until>now()+interval '65 seconds' AND expires>lease_until AS held FROM gm_web_catalog")).rows[0].held,true);
 a.equal((await claim(pg,'AG000003','next')).task,null);
 await pg.exec("UPDATE gm_web_catalog SET lease_until=now()-interval '1 minute'");
 await a.rejects(verification(pg,'AG000003','right',hold));
 const second=(await claim(pg,'AG000003','next')).task;
 await a.rejects(accept(pg,'AG000003','right',{...task,op:'finish'}));
 await accept(pg,'AG000003','next',{...second,op:'finish'});
 a.equal((await request(pg,{op:'status',id:first.id})).state,'leased');
 await pg.exec("UPDATE gm_web_catalog SET result=NULL WHERE state='saving'");
 a.equal((await request(pg,{op:'status',id:first.id})).state,'saving');
 await pg.exec("CREATE TABLE gm_product(product_id text,product_url text,pi_ii_vi text,mall_code text);CREATE TABLE gm_product_option(LIKE gm_product);CREATE TABLE gm_cpkr_detail_content(product_id text,page_url text,updated_at timestamptz,content_json jsonb)");
 await pg.query("INSERT INTO gm_product VALUES ('12345678',$1,$2,'CPKR')",[url,key]);
 await request(pg,{...b,kind:'detail',key});
 a.equal((await claim(pg,'AG000003','right')).task.url,url);
});
test('known catalog titles start together and new titles wait for commit',async t=>{
 const path=require.resolve('../services/product/upsert'),previous=require.cache[path];
 const dynamic=require('../services/product/dynamic_translation'),prior=dynamic.request;
 t.after(()=>{dynamic.request=prior;if(previous)require.cache[path]=previous;else delete require.cache[path];});
 const items=Array.from({length:60},(_,i)=>({productId:String(12345678+i),itemId:'98765432',vendorItemId:'123456789',url:url.replace('12345678',String(12345678+i)),title:'신규 시험 상품 '+i}));
 const batches=[],finished=[];let deferred=0;
 dynamic.request=async(_,b)=>{batches.push(b.items);return {accepted:b.items.slice(0,40)};};
 require.cache[path]={exports:{upsertProduct:async(_,x,p)=>{p.onCatalogTitle({product_id:x.productId,product_name:x.title});
  const finishSearch=async()=>{finished.push(x.productId);return {ok:true};};
  if(p.deferSearchTail){deferred++;return {finishSearch};}
  return finishSearch();}}};
 const result=await require('../services/product/web_catalog').finish({query:async()=>({})},{task:{kind:'search',lang:'en'}},{items});
 a.equal(result.ok,true);a.ok(deferred>0);a.equal(finished.length,60);a.equal(new Set(finished).size,60);a.deepEqual(batches.map(b=>b.length),[60,20]);
});
