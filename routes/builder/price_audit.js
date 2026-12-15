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
 mall_sale_price::numeric AS raw,normal_price::numeric AS current,updated_at FROM gm_product
 UNION ALL
 SELECT 'option'::text AS kind,(mall_code||'|'||pi_ii_vi)::text AS pk,mall_code,product_id,item_id,vendor_item_id,pi_ii_vi,
 mall_sale_price::numeric AS raw,normal_price::numeric AS current,updated_at FROM gm_product_option
), calc AS (
 SELECT *, CASE WHEN raw>0 THEN floor(raw*(${PRICE_SQL})/10+0.5)*10 ELSE NULL END AS expected,
 CASE WHEN raw>0 THEN (${PRICE_SQL}) ELSE NULL END AS margin_rate FROM src
), flagged AS (
 SELECT *, CASE WHEN raw IS NULL OR raw<=0 THEN 'SOURCE_MISSING'
 WHEN current IS NULL OR current<=0 THEN 'PRICE_MISSING'
 WHEN current<>expected THEN 'MARGIN_MISMATCH' ELSE 'OK' END AS issue
 FROM calc WHERE ($1='ALL' OR mall_code=$1)
) `;
function scope(req){const s=String((req.query.mall||req.body&&req.body.mall)||'ALL').toUpperCase();if(!['ALL','CPKR','ALKR'].includes(s))throw Error('INVALID_MALL');return s;}
function err(res,e){console.error('[GM_PRICE_AUDIT]',String(e&&e.message||e));res.status(500).json({ok:false,error:String(e&&e.message||e)});}
router.get('/api/gm/builder/price-audit/scan',async(req,res)=>{
 try{
  sweep();const mall=scope(req),pool=db(req);if(!pool)throw Error('DB_NOT_READY');
  const result=await pool.query(BASE+`SELECT kind,issue,count(*)::int AS count FROM flagged GROUP BY kind,issue ORDER BY kind,issue`,[mall]);
  const id=crypto.randomBytes(16).toString('hex');sessions.set(id,{mall,at:Date.now()});
  res.set('Cache-Control','no-store');res.json({ok:true,scan_id:id,policy:'GM_MARGIN_POLICY_20260628_COLLECTOR_V1',source:'mall_sale_price (원가 확인 필요)',counts:result.rows});
 }catch(e){err(res,e);}
});
router.get('/api/gm/builder/price-audit/list',async(req,res)=>{
 try{
  sweep();const s=sessions.get(String(req.query.scan_id||''));if(!s) return res.status(409).json({ok:false,error:'SCAN_EXPIRED'});
  const limit=Math.min(200,Math.max(1,Number(req.query.limit)||100)),offset=Math.max(0,Math.min(10000000,Number(req.query.offset)||0));
  const r=await db(req).query(BASE+`SELECT kind,pk,mall_code,product_id,item_id,vendor_item_id,pi_ii_vi,raw,current,expected,margin_rate,issue,updated_at FROM flagged WHERE issue<>'OK' ORDER BY kind,mall_code,pk LIMIT $2 OFFSET $3`,[s.mall,limit,offset]);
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
  const pool=db(req);const client=await pool.connect();const results=[];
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
    if(raw<=0||current===expected){results.push({kind,pk,status:'SKIPPED_OK'});continue;}
    await client.query(`UPDATE ${table} SET normal_price=$2,updated_at=NOW() WHERE ${where}`,[pk,expected]);
    results.push({kind,pk,status:'UPDATED',before:current,after:expected,raw});
   }
   await client.query('COMMIT');
  }catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
  // The scan becomes invalid after correction: user must rescan to verify remaining count.
  sessions.delete(String(req.body.scan_id));
  console.log('[GM_PRICE_AUDIT_REPAIR]',JSON.stringify({total:results.length,updated:results.filter(x=>x.status==='UPDATED').length}));
  res.set('Cache-Control','no-store');res.json({ok:true,results,updated:results.filter(x=>x.status==='UPDATED').length,rescan_required:true});
 }catch(e){err(res,e);}
});
module.exports=router;
