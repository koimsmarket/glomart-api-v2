'use strict';
const main=require('./main_display');
const {rankDetailUrl}=require('./GM_SEARCH_RANKER');
const schema=`CREATE TABLE IF NOT EXISTS gm_main_display_snapshot (
 shop text NOT NULL, market text NOT NULL, lang text NOT NULL,
 cycle date NOT NULL, built_at timestamptz NOT NULL DEFAULT now(),
 pins jsonb NOT NULL, sections jsonb NOT NULL,
 PRIMARY KEY(shop,market,lang))`;
const cycle=ms=>new Date(ms+6*3600000).toISOString().slice(0,10); // KST minus 03:00
const sections=['recommended','new'];
const args=c=>[c.shop,c.market,c.lang];
async function pins(db,c){
 return (await db.query(`SELECT shop,market,section,product_uid,position,enabled
 FROM gm_main_display WHERE shop IN ('',$1) AND market IN ('',$2)
 AND starts_at<=now() AND (ends_at IS NULL OR ends_at>now())
 ORDER BY shop,market,section,product_uid`,[c.shop,c.market])).rows;
}
async function build(db,c,day){
 const before=await pins(db,c);
 const page=await main.listing(db,{...c,limit:36},true);
 if(!sections.every(k=>page[k]?.length))throw Error('incomplete home');
 if(JSON.stringify(before)!==JSON.stringify(await pins(db,c)))throw Error('shop changed');
 const body=Object.fromEntries(sections.map(k=>[k,page[k]]));
 // Replace both sections together only after a complete successful build.
 await db.query(`INSERT INTO gm_main_display_snapshot(shop,market,lang,cycle,pins,sections)
 VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(shop,market,lang) DO UPDATE
 SET cycle=excluded.cycle,pins=excluded.pins,sections=excluded.sections,built_at=now()
 WHERE gm_main_display_snapshot.cycle<=excluded.cycle`,[...args(c),day,JSON.stringify(before),JSON.stringify(body)]);
}
async function read(db,c,limit){
 const row=(await db.query(`SELECT sections,built_at,pins=$4::jsonb AS valid
 FROM gm_main_display_snapshot WHERE shop=$1 AND market=$2 AND lang=$3`,
 [...args(c),JSON.stringify(await pins(db,c))])).rows[0];
 if(!row?.valid)return null;
 const out={...c,preparedAt:row.built_at};
 // Only the bounded displayed IDs need freshness checks, never rank the catalog here.
 const cards=sections.flatMap(k=>row.sections[k]);
 const live=new Map((await main.productsFor(db,cards.map(x=>x.uid))).map(x=>[x.product_uid,x]));
 for(const section of sections){
  const list=out[section]=[];
  for(const {uid,...card} of row.sections[section]){
   const p=live.get(uid);
   if(!p||p.product_id!==card.product_id||p.item_id!==card.item_id||p.vendor_item_id!==card.vendor_item_id)continue;
   const labels=main.localize(p,c.lang);
   if(!labels)continue;
   const link=rankDetailUrl({mall:'CPKR',pid:p.product_id,selectedOption:p,productUrl:p.product_url});
   list.push({...card,...labels,product_url:link.rank==='PRODUCT'?link.url:'',price:p.price,
    image:p.image,last_seen_at:p.last_seen_at,delivery_type:p.delivery_type,unit:main.comparableUnit(p)});
   if(list.length===limit)break;
  }
  if(list.length<Math.min(9,row.sections[section].length))return null;
 }
 return out;
}
async function listing(db,input){
 const c=main.context(input);
 if(!c)return null;
 let page;
 try{page=await read(db,c,String(input.limit)==='36'?36:9);}
 catch(e){console.warn('[home snapshot read]',e.code||e.name);}
 return page||main.listing(db,input);
}
async function refresh(db,day){
 const shops=(await db.query(`SELECT DISTINCT shop FROM (
 SELECT shop FROM gm_main_display UNION SELECT shop FROM gm_order_shop_attribution WHERE state='assigned'
 UNION SELECT shop FROM gm_product_view_monthly WHERE period_start>=date_trunc('month',current_date)-interval '1 month'
 ) s WHERE shop ~ '^[A-Za-z0-9_-]{1,64}$' ORDER BY shop`)).rows;
 const prepared=new Set((await db.query('SELECT shop,market,lang FROM gm_main_display_snapshot WHERE cycle=$1',[day])).rows.map(r=>JSON.stringify(args(r))));
 let built=0;
 for(const shop of ['',...shops.map(s=>s.shop)]){
  for(const lang of main.languages){
   const c=main.context({shop,lang});
   if(prepared.has(JSON.stringify(args(c))))continue;
   if(cycle(Date.now())!==day)return;
   try{await build(db,c,day);built++;}
   catch(e){console.warn('[home snapshot build]',lang,e.code||e.message);}
   await new Promise(done=>setTimeout(done,80));
  }
 }
 if(built)console.info('[home snapshot]',day,built);
}
function start(pool){
 let ready=false;
 async function tick(){
  let client,locked=false;
  try{
   client=await pool.connect();
   locked=(await client.query('SELECT pg_try_advisory_lock(26010325) AS held')).rows[0].held;
   if(!locked)return;
   if(!ready){await client.query(schema);ready=true;}
   await refresh(pool,cycle(Date.now()));
  }catch(e){console.warn('[home snapshot worker]',e.code||e.name);}
  finally{
   if(client){
    try{if(locked)await client.query('SELECT pg_advisory_unlock(26010325)');client.release();}
    catch(_){client.release(true);}
   }
   const now=Date.now(),next=Date.parse(cycle(now)+'T18:00:00Z');
   setTimeout(tick,Math.max(1000,Math.min(300000,next-now+100))).unref();
  }
 }
 setTimeout(tick,1500).unref();
}
module.exports={start,listing,context:main.context,schema,read,build,cycle};
