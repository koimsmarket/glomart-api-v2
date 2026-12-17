 'use strict';
// GM_COLLECTOR_PRICE_V004 - price audit; read-only scan then explicit selected repair.
const express=require('express');
const router=express.Router();
const crypto=require('crypto');
const db=req=>req.app.locals.db||req.app.locals.pool;
const sessions=new Map();
const TTL=30*60*1000;
function sweep(){for(const [id,s] of sessions)if(Date.now()-s.at>TTL)sessions.delete(id);}
const PRICE_SQL=`CASE WHEN raw < 2000 THEN 1.35 WHEN raw < 5000 THEN 1.30 WHEN raw < 10000 THEN 1.25 ELSE 1.20 END`;
// The source DB schema does not guarantee raw_price or sell_price columns.
// Only stored mall_sale_price is an available source candidate, NOT proof of actual mall price.
const BASE=`WITH src AS (
 SELECT 'product'::text AS kind, product_uid::text AS pk, mall_code,product_id,item_id,vendor_item_id,pi_ii_vi,
 mall_sale_price::numeric AS raw,normal_price::numeric AS current,(to_jsonb(gm_product)->>'sell_price')::numeric AS sell_current,updated_at FROM gm_product
 UNION ALL
 SELECT 'option'::text AS kind,(mall_code||'|'||pi_ii_vi)::text AS pk,mall_code,product_id,item_id,vendor_item_id,pi_ii_vi,
 mall_sale_price::numeric AS raw,normal_price::numeric AS current,(to_jsonb(gm_product_option)->>'sell_price')::numeric AS sell_current,updated_at FROM gm_product_option
), calc AS (
 SELECT *, CASE WHEN raw>0 THEN floor(raw*(${PRICE_SQL})/10+0.5)*10 ELSE NULL END AS expected,
 CASE WHEN raw>0 THEN (${PRICE_SQL}) ELSE NULL END AS margin_rate FROM src
), flagged AS (
 SELECT *,
 CASE WHEN raw IS NULL OR raw<=0 THEN 'SOURCE_MISSING'
      WHEN current IS NULL OR current<=0 THEN 'PRICE_MISSING'
      WHEN current<>expected THEN 'MARGIN_MISMATCH' ELSE 'OK' END AS normal_issue,
 CASE WHEN raw IS NULL OR raw<=0 THEN 'SOURCE_MISSING'
      WHEN sell_current IS NULL THEN 'SELL_PRICE_MISSING'
      WHEN sell_current<=0 THEN 'SELL_PRICE_MISSING'
      WHEN sell_current<>expected THEN 'SELL_PRICE_MISMATCH' ELSE 'OK' END AS sell_issue,
 CASE WHEN raw IS NULL OR raw<=0 THEN 'SOURCE_MISSING'
      WHEN current IS NULL OR current<=0 THEN 'PRICE_MISSING'
      WHEN current<>expected THEN 'MARGIN_MISMATCH'
      WHEN sell_current IS DISTINCT FROM expected THEN 'SELL_PRICE_MISMATCH' ELSE 'OK' END AS issue
 FROM calc WHERE ($1='ALL' OR mall_code=$1)
) `;
// V014: normal_price is the sales price used for the correction; sell_price is not required.
async function priceColumns(pool){
 const r=await pool.query(`SELECT table_name,column_name FROM information_schema.columns WHERE table_schema='public' AND table_name IN ('gm_product','gm_product_option') AND column_name IN ('normal_price','sell_price','mall_sale_price')`);
 const m={gm_product:new Set(),gm_product_option:new Set()};
 for(const x of r.rows)if(m[x.table_name])m[x.table_name].add(x.column_name);
 return {product:[...m.gm_product],option:[...m.gm_product_option],ready:Object.values(m).every(s=>['normal_price','mall_sale_price'].every(c=>s.has(c)))};
}
async function requireDualPrice(pool){const cols=await priceColumns(pool);if(!cols.ready){const e=Error('PRICE_SCHEMA_MISSING: normal_price/mall_sale_price must exist in BOTH tables; no writes performed');e.status=409;throw e;}return cols;}
function margin(raw){return Math.floor(raw*(raw<2000?1.35:raw<5000?1.30:raw<10000?1.25:1.20)/10+0.5)*10;}
function scope(req){const s=String((req.query.mall||req.body&&req.body.mall)||'ALL').toUpperCase();if(!['ALL','CPKR','ALKR'].includes(s))throw Error('INVALID_MALL');return s;}
function err(res,e){console.error('[GM_PRICE_AUDIT]',String(e&&e.message||e));res.status(500).json({ok:false,error:String(e&&e.message||e)});}
router.get('/api/gm/builder/price-audit/scan',async(req,res)=>{
 try{
  sweep();const mall=scope(req),pool=db(req);if(!pool)throw Error('DB_NOT_READY');
  const result=await pool.query(BASE+`SELECT kind,issue,count(*)::int AS count FROM flagged GROUP BY kind,issue ORDER BY kind,issue`,[mall]);
  // V009: independent per-column counts. A row may be OK for normal_price but missing for sell_price.
  const separate=await pool.query(BASE+`SELECT kind, price_column, column_issue AS issue, count(*)::int AS count
    FROM flagged CROSS JOIN LATERAL (VALUES ('normal_price',normal_issue),('sell_price',sell_issue)) AS v(price_column,column_issue)
    GROUP BY kind,price_column,column_issue ORDER BY price_column,kind,column_issue`,[mall]);
  const cols=await priceColumns(pool);
  let dualCounts=null;
  if(cols.product.includes('sell_price') && cols.option.includes('sell_price')){
   const r=await pool.query(`SELECT kind, count(*) FILTER (WHERE sell_price IS DISTINCT FROM normal_price)::int AS divergent FROM (SELECT 'product' AS kind,normal_price,sell_price,mall_code FROM gm_product UNION ALL SELECT 'option' AS kind,normal_price,sell_price,mall_code FROM gm_product_option) s WHERE ($1='ALL' OR mall_code=$1) GROUP BY kind`,[mall]);dualCounts=r.rows;
  }
  const id=crypto.randomBytes(16).toString('hex');sessions.set(id,{mall,at:Date.now()});
  res.set('Cache-Control','no-store');res.json({ok:true,columns:cols,dual_counts:dualCounts,scan_id:id,policy:'GM_MARGIN_POLICY_20260628_COLLECTOR_V1',source:'mall_sale_price (원가 확인 필요)',counts:result.rows,counts_by_column:separate.rows});
 }catch(e){err(res,e);}
});
router.get('/api/gm/builder/price-audit/list',async(req,res)=>{
 try{
  sweep();const s=sessions.get(String(req.query.scan_id||''));if(!s) return res.status(409).json({ok:false,error:'SCAN_EXPIRED'});
  const limit=Math.min(200,Math.max(1,Number(req.query.limit)||100)),offset=Math.max(0,Math.min(10000000,Number(req.query.offset)||0));
  const r=await db(req).query(BASE+`SELECT kind,pk,mall_code,product_id,item_id,vendor_item_id,pi_ii_vi,raw,current,sell_current,expected,margin_rate,normal_issue,sell_issue,issue,updated_at FROM flagged WHERE normal_issue<>'OK' ORDER BY kind,mall_code,pk LIMIT $2 OFFSET $3`,[s.mall,limit,offset]);
  res.set('Cache-Control','no-store');res.json({ok:true,rows:r.rows,offset,limit});
 }catch(e){err(res,e);}
});
// Repair only explicit rows, with source/current/updated_at optimistic guards.
// An uncertain source is never silently repaired.
router.post('/api/gm/builder/price-audit/repair',express.json({limit:'96kb'}),async(req,res)=>{
 try{
  sweep();const s=sessions.get(String(req.body&&req.body.scan_id||''));if(!s)return res.status(409).json({ok:false,error:'SCAN_EXPIRED'});
  const rows=req.body&&req.body.rows;
  if(!Array.isArray(rows)||!rows.length||rows.length>100)return res.status(400).json({ok:false,error:'SELECT_1_TO_100_ROWS'});
  if(req.body.confirm!=='REPAIR_SELECTED')return res.status(400).json({ok:false,error:'CONFIRM_REQUIRED'});
  const pool=db(req);await requireDualPrice(pool);const client=await pool.connect();const results=[];
  try{
   await client.query('BEGIN');
   for(const r of rows){
    const kind=String(r.kind||''),pk=String(r.pk||'');
    if(!['product','option'].includes(kind)||!pk||!Number.isFinite(Number(r.raw))||Number(r.raw)<=0||!Number.isFinite(Number(r.expected))||Number(r.expected)<=0){results.push({kind,pk,status:'SKIPPED_INVALID'});continue;}
    const table=kind==='product'?'gm_product':'gm_product_option';
    const where=kind==='product'?'product_uid=$1':'(mall_code||\'|\'||pi_ii_vi)=$1';
    // Lock row and re-evaluate source, expected, old price; never trust browser's proposed new price.
    const q=await client.query(`SELECT mall_code,mall_sale_price,normal_price,updated_at FROM ${table} WHERE ${where} FOR UPDATE`,[pk]);
    if(q.rows.length!==1){results.push({kind,pk,status:'SKIPPED_NOT_FOUND'});continue;}
    const v=q.rows[0],raw=Number(v.mall_sale_price),current=v.normal_price==null?null:Number(v.normal_price);
    const rate=raw<2000?1.35:raw<5000?1.30:raw<10000?1.25:1.20;
    const expected=Math.round(raw*rate/10)*10;
    if((s.mall!=='ALL'&&v.mall_code!==s.mall)||raw!==Number(r.raw)||current!==(r.current==null?null:Number(r.current))||expected!==Number(r.expected)||(v.updated_at?new Date(v.updated_at).toISOString():'')!==(r.updated_at?new Date(r.updated_at).toISOString():'')){
     results.push({kind,pk,status:'SKIPPED_CHANGED'});continue;
    }
    if(raw<=0||(current===expected)){results.push({kind,pk,status:'SKIPPED_OK'});continue;}
    await client.query(`UPDATE ${table} SET normal_price=$2,updated_at=NOW() WHERE ${where}`,[pk,expected]);
    results.push({kind,pk,status:'UPDATED',before:current,after:expected,raw,mall_code:v.mall_code});
   }
   await client.query('COMMIT');
  }catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
  // The scan becomes invalid after correction: user must rescan to verify remaining count.
  sessions.delete(String(req.body.scan_id));
   let unit_ok=0,unit_failed=0;
   for(const r of results.filter(x=>x.status==='UPDATED')){
    try{const uid=r.kind==='product'?r.pk:(await pool.query('SELECT product_uid FROM gm_product WHERE mall_code=$1 AND product_id=$2 LIMIT 1',[r.mall_code,rows.find(x=>x.pk===r.pk)?.product_id])).rows[0]?.product_uid;
      if(!uid){unit_failed++;continue;}const u=await recalcProductUnitByUid(pool,uid);if(u.ok)unit_ok++;else unit_failed++;
    }catch(e){unit_failed++;console.error('[GM_PRICE_AUDIT_UNIT]',e.message);}
   }
  console.log('[GM_PRICE_AUDIT_REPAIR]',JSON.stringify({total:results.length,updated:results.filter(x=>x.status==='UPDATED').length}));
  res.set('Cache-Control','no-store');res.json({ok:true,unit_ok,unit_failed,results,updated:results.filter(x=>x.status==='UPDATED').length,rescan_required:true});
 }catch(e){err(res,e);}
});

// V006: bounded background jobs; no 100-row browser selection requirement.
// Jobs are process-local; a restart stops them. Progress is not a durable queue.
const {recalcCategory,recalcProductUnitByUid}=require('../../services/unit_price');
let activeJob=null;
const recentJobs=new Map();
function jobSnapshot(j){return {id:j.id,type:j.type,mall:j.mall,total:j.total||0,percent:j.total?Math.min(100,Math.round(j.processed/j.total*10000)/100):null,state:j.state,started_at:j.started_at,updated_at:j.updated_at,processed:j.processed,updated:j.updated,skipped:j.skipped,unit_ok:j.unit_ok,unit_failed:j.unit_failed,cursor:j.cursor,error:j.error||null,notes:j.notes||null};}
function startJob(type,req){
 if(activeJob&&activeJob.state==='running')throw Error('JOB_ALREADY_RUNNING');
 const j={id:crypto.randomBytes(12).toString('hex'),type,state:'running',started_at:new Date().toISOString(),updated_at:new Date().toISOString(),processed:0,updated:0,skipped:0,unit_ok:0,unit_failed:0,total:0,cursor:'',error:null,stop:false,mall:scope(req)};
 activeJob=j;recentJobs.set(j.id,j);if(recentJobs.size>8)recentJobs.delete(recentJobs.keys().next().value);
 return j;
}
async function runUnitJob(j,pool){
 // Reuse the existing category/unit calculation, in bounded pages.
 // No unit-rule or pricing algorithm is changed here.
 let cursor='';
 while(!j.stop){
  const out=await recalcCategory(pool,{all:true,apply:true,afterUid:cursor,maxProducts:100,mallCode:j.mall});
  j.processed+=Number(out.processed_products||0);j.updated+=Number(out.product_ok||0);j.unit_ok+=Number(out.option_ok||0);
  j.unit_failed+=Math.max(0,Number(out.options||0)-Number(out.option_ok||0));j.skipped+=Math.max(0,Number(out.processed_products||0)-Number(out.product_ok||0));
  j.cursor=String(out.next_cursor||'');j.updated_at=new Date().toISOString();
  if(out.done||!out.processed_products)break;
  if(cursor===j.cursor)throw Error('UNIT_CURSOR_STALLED');
  cursor=j.cursor;
  await new Promise(resolve=>setImmediate(resolve));
 }
}
// V015: sequential table keysets; no repeated full flagged CTE per 100 rows.
// Scans every candidate row once, changes normal_price only if it differs.
async function runPriceJob(j,pool){
 await requireDualPrice(pool);
 const BATCH=500;
 const targets=[
  {kind:'product',table:'gm_product',key:'product_uid::text',where:'product_uid::text=$1'},
  {kind:'option',table:'gm_product_option',key:'pi_ii_vi',where:'pi_ii_vi=$1 AND mall_code=$2'}
 ];
 const client=await pool.connect();
 try{
  for(const target of targets){
   for(const mall of (target.kind==='option'?(j.mall==='ALL'?['CPKR','ALKR']:[j.mall]):[j.mall])){
   let cursor='';
   while(!j.stop){
    const key=target.key,table=target.table;
    const batch=await client.query(target.kind==='option'
      ? `SELECT pi_ii_vi AS pk FROM gm_product_option WHERE mall_code=$1 AND pi_ii_vi>$2 ORDER BY pi_ii_vi LIMIT $3`
      : `SELECT ${key} AS pk FROM ${table} WHERE ($1='ALL' OR mall_code=$1) AND ${key}>$2 ORDER BY ${key} LIMIT $3`,[mall,cursor,BATCH]);
    if(!batch.rows.length)break;
    const affected=new Set();
    await client.query('BEGIN');
    try{
     for(const r of batch.rows){
      if(j.stop)break;
      const pk=String(r.pk);
      const q=await client.query(`SELECT mall_code,product_id,mall_sale_price,normal_price FROM ${table} WHERE ${target.where} FOR UPDATE`,target.kind==='option'?[pk,mall]:[pk]);
      if(q.rows.length!==1){j.skipped++;j.processed++;continue;}
      const v=q.rows[0],raw=v.mall_sale_price==null?NaN:Number(v.mall_sale_price);
      const current=v.normal_price==null?null:Number(v.normal_price);
      if(!Number.isFinite(raw)||raw<=0||(j.mall!=='ALL'&&v.mall_code!==j.mall)) {j.skipped++;j.processed++;continue;}
      const expected=margin(raw);
      if(!Number.isSafeInteger(expected)||expected<0)throw Error('INVALID_CALCULATED_PRICE');
      if(current===expected){j.skipped++;j.processed++;continue;}
      await client.query(target.kind==='option'
       ? `UPDATE ${table} SET normal_price=$2,updated_at=NOW() WHERE pi_ii_vi=$1 AND mall_code=$3`
       : `UPDATE ${table} SET normal_price=$2,updated_at=NOW() WHERE ${target.where}`,target.kind==='option'?[pk,expected,mall]:[pk,expected]);
      j.updated++;j.processed++;
      if(target.kind==='product')affected.add(pk);
      else { const uid=await client.query('SELECT product_uid FROM gm_product WHERE mall_code=$1 AND product_id=$2 LIMIT 1',[v.mall_code,v.product_id]);
       if(uid.rows[0]?.product_uid)affected.add(String(uid.rows[0].product_uid));else j.unit_failed++;
      }
     }
     await client.query('COMMIT');
    }catch(e){await client.query('ROLLBACK');throw e;}
    // Unit updates occur after the pricing transaction, once per unique product in this batch.
    for(const uid of affected){
     try{const u=await recalcProductUnitByUid(pool,uid);if(u.ok)j.unit_ok++;else j.unit_failed++;}
     catch(e){j.unit_failed++;j.notes='단위가격 일부 실패: '+String(e.message||e);}
    }
    const next=String(batch.rows[batch.rows.length-1].pk);
    if(next<=cursor)throw Error('PRICE_CURSOR_STALLED');
    cursor=next;j.cursor=target.kind+'|'+mall+'|'+cursor;j.updated_at=new Date().toISOString();
    await new Promise(resolve=>setImmediate(resolve));
   }
   if(j.stop)break;
   } // per-mall indexed option scan
  }
 }finally{client.release();}
}
router.post('/api/gm/builder/price-audit/job/start',express.json({limit:'16kb'}),async(req,res)=>{
 try{
  const type=String(req.body?.type||'');if(!['unit','price'].includes(type))return res.status(400).json({ok:false,error:'INVALID_JOB_TYPE'});
  if(req.body?.confirm!==(type==='unit'?'RECALCULATE_ALL_UNITS':'REPAIR_ALL_PRICES'))return res.status(400).json({ok:false,error:'CONFIRM_REQUIRED'});
  // V014: no user acknowledgement checkbox; administrator authentication stays enforced by existing builder.
  const pool=db(req);if(!pool)throw Error('DB_NOT_READY');
  if(type==='price')await requireDualPrice(pool);
  const j=startJob(type,req);
  try {
   const count=await pool.query(type==='price' ? `SELECT (SELECT count(*) FROM gm_product WHERE ($1='ALL' OR mall_code=$1))+(SELECT count(*) FROM gm_product_option WHERE ($1='ALL' OR mall_code=$1)) AS n` : `SELECT count(*) AS n FROM gm_product WHERE ($1='ALL' OR mall_code=$1)`,[j.mall]);
   j.total=Number(count.rows[0]?.n||0);
  } catch(e) { j.state='failed';j.error='대상 집계 실패: '+String(e.message||e);activeJob=null;throw e; }res.status(202).json({ok:true,job:jobSnapshot(j)});
  (async()=>{try{if(type==='unit')await runUnitJob(j,pool);else await runPriceJob(j,pool);j.state=j.stop?'stopped':'done';}catch(e){j.state='failed';j.error=String(e.message||e);console.error('[GM_PRICE_AUDIT_JOB]',j.error);}finally{j.updated_at=new Date().toISOString();}})();
 }catch(e){res.status(e.status|| (e.message==='JOB_ALREADY_RUNNING'?409:500)).json({ok:false,error:String(e.message||e)});}
});
router.get('/api/gm/builder/price-audit/job/status',(req,res)=>{const j=recentJobs.get(String(req.query.id||''))||activeJob;res.set('Cache-Control','no-store');res.json({ok:true,job:j?jobSnapshot(j):null});});
router.post('/api/gm/builder/price-audit/job/stop',express.json({limit:'4kb'}),(req,res)=>{const j=activeJob;if(!j||j.state!=='running')return res.status(409).json({ok:false,error:'NO_RUNNING_JOB'});j.stop=true;res.json({ok:true,job:jobSnapshot(j)});});

module.exports=router;
