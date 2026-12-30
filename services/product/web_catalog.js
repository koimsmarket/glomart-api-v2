'use strict';
const {randomUUID,createHash}=require('crypto');
const {rankDetailUrl,isGeneratedSearch}=require('../GM_SEARCH_RANKER');
const {check,one}=require('../business_devices');
const {formQuery}=require('./coupang_keyword');
const HQ='AG000001';
const slotsApi='/api/gpay/operators/catalog-coverage';
let cached,flight;
// Notifications carry no job data. The next claim rechecks the session and jurisdiction.
const listeners=new Map();
const warming=new Map();
function warmSearch(pool,task){
 if(task?.kind!=='search'||pool.waitingCount||warming.size>=8||warming.has(task.id))return;
 const cache=new Map();
 warming.set(task.id,cache);
 setTimeout(()=>{if(warming.get(task.id)===cache)warming.delete(task.id);},45000).unref();
 const lookup=require('../category').findCpSelectedCodeForKeyword(pool,task.keyword);
 cache.set(task.keyword,lookup);
 lookup.catch(()=>cache.delete(task.keyword));
 require('../glomart_code').getContext(pool).catch(()=>{});
}
let revision=0;
function signal(key){
 for(const wake of [...(listeners.get(key)||[])])wake();
}
function listen(key,ms,res){
 return new Promise(resolve=>{
  const bucket=listeners.get(key)||new Set();
  function wake(){
   clearTimeout(timer);res?.off('close',wake);
   bucket.delete(wake);if(!bucket.size)listeners.delete(key);
   resolve();
  }
  const timer=setTimeout(wake,ms);
  listeners.set(key,bucket);bucket.add(wake);res?.once('close',wake);
  if(res?.destroyed)wake();
 });
}
function watch(shop){
 const start=revision;
 return res=>start===revision?listen('shop:'+shop,5000,res):Promise.resolve();
}
async function coverage(){
 if(cached&&cached.until>Date.now())return cached.rows;
 if(!flight)flight=(async()=>{
  const url=new URL(slotsApi,process.env.GPAY_API_BASE_URL||process.env.GPAY_SERVER_URL||'https://port-0-guppy-pay-api-mss6kcqn688f1333.sel3.cloudtype.app');
  check(url.protocol==='https:');
  const res=await fetch(url,{signal:AbortSignal.timeout(4000),redirect:'error'});
  if(!res.ok)throw Error('coverage');
  const {slots}=await res.json();if(!Array.isArray(slots))throw Error('slots');
  cached={rows:slots,until:Date.now()+30000};return slots;
 })().finally(()=>{flight=null;});
 return flight;
}
function eligible(rows,{region='',lang,market='KR',country='KR'}){
 const valid=rows.filter(x=>x.market===market&&x.country===country&&x.languages.some(l=>l.toLowerCase()===lang));
 const shops=valid.filter(x=>!x.region||x.region===region).sort((a,b)=>Number(!!b.region)-Number(!!a.region)).map(s=>s.shop);
 return [...new Set([...shops,HQ])];
}
const keyPattern=/^\d{5,18}_\d{5,18}_\d{5,18}$/;
function safeLink(raw,key){
 try{
  const u=new URL(raw),[p,i,v]=key.split('_');
  if(!isGeneratedSearch(u)&&u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&['www.coupang.com','m.coupang.com'].includes(u.hostname)&&
    ['/vp/products/'+p,'/vm/products/'+p,'/products/'+p].includes(u.pathname.replace(/\/$/,''))&&
    u.searchParams.getAll('itemId').join()===i&&u.searchParams.getAll('vendorItemId').join()===v)return raw;
 }catch{}
 return '';
}
async function detail(pool,b){
 const key=String(b.key||'').replace(/^CPKR_/,'');check(keyPattern.test(key),'상품번호 확인 필요',400);
 const [productId,itemId,vendorItemId]=key.split('_');
 const src=await one(pool,`SELECT p.product_url AS product,o.product_url AS option,c.page_url AS detail, c.updated_at>now()-interval '24 hours' AND jsonb_typeof(c.content_json->'blocks')='array' AND c.content_json->'blocks'->0 IS NOT NULL AS fresh
  FROM gm_product p LEFT JOIN gm_product_option o ON o.mall_code='CPKR' AND o.pi_ii_vi=$2 AND o.product_id=p.product_id
  LEFT JOIN gm_cpkr_detail_content c ON c.product_id=p.product_id
  WHERE p.mall_code='CPKR' AND p.product_id=$1 AND (p.pi_ii_vi=$2 OR o.pi_ii_vi=$2) LIMIT 1`,[productId,key]);
 check(src,'상품 등록 확인 필요',404);
 if(src.fresh&&safeLink(src.detail,key))return {cached:true};
 const option={productId,itemId,vendorItemId};
 const rank=rankDetailUrl({mall:'CPKR',pid:productId,selectedOption:option,detailUrl:src.detail,productUrl:src.product,optionUrl:src.option});
 const url=await require('./coupang_keyword').detailLink(pool,safeLink(rank.url,key));
 check(url,'상품 원본 주소 확인 필요',409);
 return {kind:'detail',key,...option,url};
}
async function request(pool,b){
 if(b.op==='status'){
  check(typeof b.id==='string'&&/^[a-f0-9-]{36}$/.test(b.id),'요청 확인 필요',400);
  const read=()=>one(pool,'SELECT state,result FROM gm_web_catalog WHERE id=$1 AND expires>now()',[b.id]);
  let row=await read();
  if(row?.state==='saving'&&row.result?.starting){
   await listen('first:'+b.id,1500);
   row=await read();
   if(row?.state==='saving'&&row.result?.starting)return {state:'leased'};
  }
  return row||{state:'expired'};
 }
 const rows=await coverage();
 if(b.op==='regions')return {linkPolicy:'search-original-v2',verificationHold:true,regions:rows.filter(r=>r.region).map(({market,country,region,name})=>({market,country,region,name}))};
 check(['search','detail'].includes(b.kind)&&typeof b.lang==='string'&&/^[a-z]{2,3}$/.test(b.lang),'요청 확인 필요',400);
 const region=String(b.region||'').slice(0,96),country=String(b.country||'KR');
 check(/^[A-Z]{2}$/.test(country)&&(!region||rows.some(x=>x.region===region&&x.country===country)),'지역 확인 필요',400);
 const shops=eligible(rows,{region,country,lang:b.lang});
 let task;
 if(b.kind==='search'){
  let keyword=typeof b.keyword==='string'?b.keyword.trim().replace(/\s+/g,' '):'';
  check(keyword&&keyword.length<=90&&!/[<>\x00-\x1f]|https?:\/\//i.test(keyword),'검색어 확인 필요',400);
  keyword=await require('./coupang_keyword').korean(pool,keyword);
  check(keyword,'한국어 검색어 확인 필요',400);
  task={kind:'search',keyword,lang:b.lang,url:'https://www.coupang.com/np/search?'+formQuery({q:keyword,channel:'user'})};
 }else task=await detail(pool,b);
 if(task.cached)return {state:'done',result:{cached:true}};
 const fp=createHash('sha256').update(JSON.stringify([task.kind,task.key||task.keyword.toLowerCase(),shops])).digest('hex');
 const id=randomUUID();
 await pool.query('DELETE FROM gm_web_catalog WHERE expires<=now()');
 check(await one(pool,`SELECT 1 WHERE (SELECT count(*) FROM gm_web_catalog WHERE state='waiting')<200 OR EXISTS(SELECT 1 FROM gm_web_catalog WHERE fingerprint=$1)`,[fp]),'지원 대기 중',429);
 const row=await one(pool,`INSERT INTO gm_web_catalog(id,fingerprint,task,shops)
  VALUES($1,$2,$3,$4) ON CONFLICT(fingerprint) DO UPDATE SET fingerprint=excluded.fingerprint
  RETURNING id,state,result`,[id,fp,task,shops]);
 if(row.state==='waiting'){revision++;for(const shop of shops)signal('shop:'+shop);}
 return row;
}
async function claim(db,shop,device){
 await db.query(`INSERT INTO gm_web_catalog_device(browser_hash,shop) VALUES($1,$2)
  ON CONFLICT(browser_hash) DO UPDATE SET shop=$2,seen=now()`,[device,shop]);
 // Same lease pattern as Dynamic translation, separate capacity for WebView navigation.
 const row=await one(db,`WITH picked AS (
   SELECT j.id FROM gm_web_catalog j WHERE $1=ANY(j.shops) AND j.expires>now()
   AND (j.state='waiting' OR (j.state='leased' AND j.lease_until<now() AND j.attempts<2))
   AND NOT EXISTS(SELECT 1 FROM gm_web_catalog_device d WHERE d.seen>now()-interval '9 seconds'
    AND array_position(j.shops,d.shop)<array_position(j.shops,$1))
   AND (j.shops[1]=$1 OR j.created<now()-interval '3 seconds')
   ORDER BY j.created LIMIT 1 FOR UPDATE OF j SKIP LOCKED)
  UPDATE gm_web_catalog j SET state='leased',result=NULL,worker=$2,shop=$1,ticket=$3,attempts=attempts+1,
   lease_until=now()+interval '56 seconds' FROM picked WHERE j.id=picked.id RETURNING j.id,j.task,j.ticket`,[shop,device,randomUUID()]);
 return {task:row?{...row.task,id:row.id,ticket:row.ticket}:null};
}
function prepare(task,b){
 const detail=task.kind==='detail',out=[],seen=new Set();
 const inputs=detail?[b.item]:Array.isArray(b.items)?b.items.slice(0,100):[];
 for(const x of inputs){
  if(!x||typeof x!=='object'||Array.isArray(x))continue;
  const key=[x.productId||x.product_id,x.itemId||x.item_id,x.vendorItemId||x.vendor_item_id].join('_');
  if(!keyPattern.test(key)||seen.has(key)||(detail&&task.key!==key)||x.status==='STOPPED'||x.sale_status==='inactive')continue;
  const links=detail?[task.url]:[x.url,x.detailHref,x.product_url,x.productUrl,x.pageUrl,x.sourceUrl];
  const candidates=links.filter(Boolean).map(raw=>safeLink(raw,key)).filter(Boolean);
  const url=candidates.find(raw=>{
   const params=new URL(raw).searchParams;
   return ['rank','searchId','searchRank','q','sourceType'].some(k=>params.get(k));
  })||candidates[0];
  if(!url||!(x.title||x.name||x.productName||x.product_name))continue;
  if(detail&&(!Array.isArray(x.detailBlocks)||!x.detailBlocks.length))continue;
  seen.add(key);
  const [productId,itemId,vendorItemId]=key.split('_');
  out.push({...x,source:detail?'connector-detail-coupang':'connector-tab',mall_code:'CPKR',mallCode:'CPKR',
   productId,itemId,vendorItemId,product_id:productId,item_id:itemId,vendor_item_id:vendorItemId,
   pi_ii_vi:key,key,url,product_url:url,detailHref:url,pageUrl:detail?url:task.url,keyword:task.keyword||''});
 }
 return out;
}
async function finish(pool,job,b){
 const {upsertProduct}=require('./upsert');
 const batch=b.error?[]:prepare(job.task,b);
 let saved=0;
 const webCategoryCache=warming.get(job.id)||new Map(),busy=new Set(),pending=[];
 warming.delete(job.id);
 const {lang}=job.task;
 const queued=new Set();
 let timer;
 const tails=[];
 const pipeline=job.task.kind==='search'&&lang&&lang!=='ko'&&batch.length>1;
 const repeated=new Set(),seen=new Set();
 for(const row of batch){
  if(seen.has(row.productId))repeated.add(row.productId);
  seen.add(row.productId);
 }
 const keyOf=x=>x.code+'|'+x.source_text;
 // The request SQL only accepts titles that match the current CPKR source.
 // Start those immediately, while options, prices and new rows are being saved.
 async function enqueue(items){
  if(!items.length)return;
  try{
   const result=await require('./dynamic_translation').request(pool,{lang,reason:'offline',searchId:'gm-server-display',items});
   const codes=new Set((result.accepted||[]).map(r=>String(r.code)));
   // The response identifies codes, not variants. Recheck ambiguous titles after commit.
   const counts=new Map();
   for(const item of items)counts.set(item.code,(counts.get(item.code)||0)+1);
   for(const item of items)if(codes.has(item.code)&&counts.get(item.code)===1)queued.add(keyOf(item));
  }catch(e){console.warn('[catalog] translation deferred',e.code||'failed');}
 }
 async function submit(){
  if(!pending.length)return;
  await enqueue(pending.splice(0).filter(x=>!queued.has(keyOf(x))));
 }
 const translations=[];
 if(job.task.kind==='search'&&lang&&lang!=='ko'&&batch.length){
  const {pickProductName}=require('./shared');
  const titles=batch.map(row=>({type:'PRODUCT',code:String(row.productId),source_text:pickProductName(row)}))
    .filter(x=>x.source_text&&x.source_text.length<=4000&&/[가-힣]/.test(x.source_text));
  translations.push(enqueue(titles));
 }
 function onTitle(row){
  if(!lang||lang==='ko'||!row?.product_id||!/[가-힣]/.test(row.product_name)||row.product_name.length>4000)return;
  const item={type:'PRODUCT',code:String(row.product_id),source_text:row.product_name};
  if(queued.has(keyOf(item)))return;
  pending.push(item);
  // No row-count cutoffs. Bound waiting for a slow collector, not each name.
  if(!timer)timer=setTimeout(()=>{timer=null;translations.push(submit());},1800);
 }
 async function save(lane){
  while(batch.length||tails.length){
   // Temporary database contention must not permanently reduce this search to one lane.
   if(lane>0&&pool.waitingCount){
    await new Promise(resolve=>setTimeout(resolve,100));
    if(pool.waitingCount)continue;
   }
   // Prioritize the product rows needed for the first page. Keep one lane
   // for the full write so initial display does not wait for the last product.
   const at=batch.findIndex(row=>!busy.has(row.productId));
   const tail=tails.length&&(at<0||lane===0)?tails.shift():null;
   if(!tail&&at<0)return;
   const item=tail?tail.item:batch.splice(at,1)[0];
   busy.add(item.productId);
   try{
    const r=tail?await tail.finish():await upsertProduct(pool,item,{
     mall_code:'CPKR',keyword:job.task.keyword||'',webCategoryCache,onCatalogTitle:onTitle,
     deferSearchTail:!!pipeline&&lane>0&&!repeated.has(item.productId)
    });
    if(r.finishSearch){tails.push({item,finish:r.finishSearch});continue;}
    if(r.ok){
     saved++;
     if(saved===1&&job.task.kind==='search'){
      await pool.query("UPDATE gm_web_catalog SET result=NULL WHERE id=$1 AND ticket=$2 AND state='saving'",[job.id,job.ticket]);
      signal('first:'+job.id);
     }
    }
   }
   catch(e){console.warn('[catalog] upsert',e.code||'failed');}
   finally{busy.delete(item.productId);}
  }
 }
 const free=(pool.options?.max??10)-(pool.totalCount||0)+(pool.idleCount||0);
 await Promise.all(Array.from({length:Math.max(1,Math.min(6,free-4,batch.length))},(_,i)=>save(i)));
 clearTimeout(timer);
 await Promise.all([...translations,submit()]);
 const result={saved,error:saved?'':b.error?'SUPPLIER':'NO_VALID_PRODUCT'};
 await pool.query(`UPDATE gm_web_catalog SET state=$3,result=$4,expires=now()+CASE WHEN $3='done' THEN interval '24 hours' ELSE interval '2 minutes' END
   WHERE id=$1 AND ticket=$2 AND state='saving'`,[job.id,job.ticket,saved?'done':'failed',result]);
 return {ok:true,note:saved?saved+'건 저장 완료':'수집 중지 · '+result.error};
}
async function verification(db,shop,device,b){
 check(b.op==='verification'&&[b.ticket,b.id].every(x=>typeof x==='string'&&/^[a-f0-9-]{36}$/.test(x)));
 const job=await one(db,`UPDATE gm_web_catalog SET lease_until=now()+interval '76 seconds',
  expires=GREATEST(expires,now()+interval '100 seconds'), result='{"verification":true}'::jsonb
  WHERE id=$1 AND ticket=$2 AND worker=$3 AND shop=$4 AND state='leased'
  AND lease_until>now() AND expires>now() AND created>now()-interval '13 minutes' RETURNING id`,
  [b.id,b.ticket,device,shop]);
 check(job,'인증 대기 요청 만료',409);
 return {held:true};
}
async function accept(db,shop,device,b){
 check(b.op==='finish'&&[b.ticket,b.id].every(x=>typeof x==='string'&&/^[a-f0-9-]{36}$/.test(x)));
 const job=await one(db,`UPDATE gm_web_catalog SET state='saving',result=CASE WHEN task->>'kind'='search' THEN '{"starting":true}'::jsonb END,expires=now()+interval '3 minutes'
  WHERE id=$1 AND ticket=$2 AND worker=$3 AND shop=$4 AND state='leased' AND lease_until>now()
  RETURNING id,task,ticket`,[b.id,b.ticket,device,shop]);
 check(job,'작업이 만료되었습니다.',409);return job;
}
module.exports={verification,request,eligible,safeLink,prepare,claim,accept,finish,watch,warmSearch};
