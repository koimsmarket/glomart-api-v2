 'use strict';
// GM_BUILDER_TRANSLATION_V001: manual one-cell online correction only; no automatic loop.
const express=require('express');
const router=express.Router();
const {dbFrom}=require('./core');
const LANGS=['en','zh','vi','ja','tw','th','uz','ne','km','id','tl','mn','my','kk','si','ru','bn','ur','lo','hi','tr','fa','es','fr'];
const DOMAINS={keyword:{table:'gm_keyword_translate',source:['main_keyword_ko','keyword_ko'],prefix:'keyword_'},category:{table:'gm_category',source:['name_ko'],prefix:'name_'},ui:{table:'gm_ui_dictionary',source:['kr'],prefix:''}};
const s=v=>String(v==null?'':v).trim();
const quote=x=>'"'+x.replace(/"/g,'""')+'"';

async function columns(db,table){const q=await db.query('SELECT column_name FROM information_schema.columns WHERE table_schema=current_schema() AND table_name=$1',[table]);return new Set(q.rows.map(x=>x.column_name));}
async function locate(db,type,limit=30){
 const cfg=DOMAINS[type];if(!cfg)throw Error('INVALID_DOMAIN');
 const cols=await columns(db,cfg.table),src=cfg.source.find(c=>cols.has(c));
 if(!src)throw Error('SOURCE_COLUMN_MISSING '+cfg.table);
 const pairs=LANGS.filter(l=>cols.has(cfg.prefix+l)).map(l=>[l,cfg.prefix+l]);
 if(!pairs.length)throw Error('LANGUAGE_COLUMNS_MISSING '+cfg.table);
 const missing=pairs.map(([l,c])=>`NULLIF(BTRIM(${quote(c)}::text),'') IS NULL`).join(' OR ');
 const select=pairs.map(([l,c])=>`${quote(c)} AS ${quote(l)}`).join(',');
 const r=await db.query(`SELECT ctid::text AS row_token, ${quote(src)} AS source_text, ${select} FROM ${quote(cfg.table)} WHERE NULLIF(BTRIM(${quote(src)}::text),'') IS NOT NULL AND (${missing}) ${type==='ui'&&cols.has('active_yn')?"AND active_yn='Y'":''} LIMIT $1`,[Math.max(1,Math.min(100,limit))]);
 return {rows:r.rows.map(x=>({row_token:x.row_token,source_text:x.source_text,missing:pairs.filter(([l])=>!s(x[l])).map(([l])=>l)})),pairs,src};
}
router.get('/api/gm/builder/translation-backfill/status',async(req,res)=>{
 const db=dbFrom(req),result={};
 for(const type of Object.keys(DOMAINS)){try{const v=await locate(db,type,30);result[type]={ok:true,sample:v.rows,total_sample:v.rows.length,limited:true};}catch(e){result[type]={ok:false,error:String(e.message||e)};}}
 res.json({ok:true,domains:result,rate_limit_until:null});
});
// V005: one missing cell lookup, no translation requests here. Preserves existing DB schema.
router.get('/api/gm/builder/translation-backfill/next',async(req,res)=>{
 const type=s(req.query.domain),lang=s(req.query.lang),cfg=DOMAINS[type];
 if(!cfg||!LANGS.includes(lang))return res.status(400).json({ok:false,error:'INVALID_SELECTION'});
 try{
  const db=dbFrom(req),cols=await columns(db,cfg.table),src=cfg.source.find(c=>cols.has(c)),target=cfg.prefix+lang;
  if(!src||!cols.has(target))return res.status(400).json({ok:false,error:'COLUMN_NOT_PRESENT',domain:type,lang});
  const q=await db.query(`SELECT ctid::text AS row_token, ${quote(src)} AS source_text FROM ${quote(cfg.table)} WHERE NULLIF(BTRIM(${quote(src)}::text),'') IS NOT NULL AND ${quote(src)} ~ '[가-힣]' AND NULLIF(BTRIM(${quote(target)}::text),'') IS NULL ${type==='ui'&&cols.has('active_yn')?"AND active_yn='Y'":''} LIMIT 1`);
  return res.json({ok:true,domain:type,lang,item:q.rows[0]||null});
 }catch(e){return res.status(500).json({ok:false,error:String(e.message||e)});}
});
for(const action of ['one','batch']){
 router.post('/api/gm/builder/translation-backfill/'+action,(_req,res)=>{
  res.status(410).json({ok:false,error:'PC_TRANSLATION_REQUIRED'});
 });
}

module.exports=router;
