'use strict';
/* V070: Direct translation-table source text sync; no queue or hash columns.
 * No DDL and no translation calls. Preserve original-name comparison and option mapping.
 * V027: existing translation rows are invalidated atomically on source changes.
 */
const LANGS=['ko','en','zh','vi','ja','tw','th','uz','ne','km','id','tl','mn','my','kk','si','ru','bn','ur','lo','hi','tr','fa','es','fr'];
const norm=s=>String(s||'').trim().replace(/\s+/g,' ');
const origin=s=>/[가-힣ㄱ-ㅎㅏ-ㅣ]/.test(s)?'ko':/^[\x20-\x7e]+$/.test(s)?'en':null;
// No fuzzy PID_VID mapping. Verifies exactly one source row for this identifier.
async function resolveOption(pool,mall,pi){
 const r=await pool.query(`SELECT product_id,vendor_item_id,pi_ii_vi
   FROM public.gm_product_option WHERE mall_code=$1 AND pi_ii_vi=$2 LIMIT 2`,[mall,pi]);
 if(r.rows.length!==1)return {ok:false,reason:'SOURCE_NOT_UNIQUE'};
 const row=r.rows[0],pid=norm(row.product_id),vid=norm(row.vendor_item_id);
 if(!pid||!vid||pid.includes('_')||vid.includes('_'))return {ok:false,reason:'PID_VID_NOT_PROVABLE'};
 const dup=await pool.query(`SELECT COUNT(*)::int AS n FROM public.gm_product_option
  WHERE mall_code=$1 AND product_id=$2 AND vendor_item_id=$3`,[mall,pid,vid]);
 if(Number(dup.rows[0]&&dup.rows[0].n)!==1)return {ok:false,reason:'PID_VID_COLLISION'};
 return {ok:true,pi_vi:pid+'_'+vid};
}
// Keep the legacy hook a no-op; V027 explicitly calls resetProductName/resetOptionName
// only inside a source-write transaction, never from an unverified older caller.
async function syncName(){return {skipped:'TRANSLATION_OWNER_ONLY'};}
// V027: source collection and translation upload use the same reset primitive.
// Only an actual original change (or a mismatched legacy source) resets a row.
// U is a state, NOT a repeated reset command. Never create a source-only row.
const TARGETS={PRODUCT:{table:'gm_product_translation',key:'product_id'},OPTION:{table:'gm_option_translation',key:'pi_vi'}};
function sourceChanged(row,original,lang){
 if(!row)return false;
 if(lang)return norm(row[lang])!==original || (!!row.source_lang&&row.source_lang!==lang);
 return LANGS.some(l=>row[l]!=null)||row.source_lang!=null||row.translation_engines!=null||Object.keys(row.translation_source||{}).length>0;
}
async function resetRow(db,type,mall,code,row,original,lang){
 const t=TARGETS[type];if(!t)throw new Error('INVALID_TRANSLATION_TYPE');
 const columns=LANGS.map(l=>'"'+l+'"='+(l===lang?'$4':'NULL')).join(',');
 // translation_source is NOT NULL; its empty object is the cleared state.
 // Live schema exports confirm source_hash/source_lang exist. No new DDL.
 await db.query(`UPDATE public.${t.table} SET ${columns},translation_status='U',translation_source='{}'::jsonb,translation_engines=NULL,source_hash=NULL,source_lang=$3 WHERE mall_code=$1 AND ${t.key}=$2`,[mall,code,lang].concat(lang?[original]:[]));
 for(const l of LANGS)row[l]=l===lang?original:null;
 row.translation_status='U';row.translation_source={};row.translation_engines=null;row.source_hash=null;row.source_lang=lang;
}
async function resetExisting(db,type,mall,code,newName,previousName,hadPrevious){
 const t=TARGETS[type];if(!t)throw new Error('INVALID_TRANSLATION_TYPE');
 const original=norm(newName),lang=origin(original);
 const q=await db.query(`SELECT * FROM public.${t.table} WHERE mall_code=$1 AND ${t.key}=$2 FOR UPDATE`,[mall,code]);
 const row=q.rows[0];if(!row)return {reset:false,reason:'NO_TRANSLATION_ROW'};
 const actualChange=!!hadPrevious&&norm(previousName)!==original;
 if(!actualChange&&!sourceChanged(row,original,lang))return {reset:false,reason:'SAME_SOURCE'};
 await resetRow(db,type,mall,code,row,original,lang);
 return {reset:true};
}
// Caller holds the written source row lock. Keep source write and reset in one
// transaction; the upload path locks source first, then translation row.
async function resetProductName(db,row,previous){
 if(!row||!['CPKR','ALKR'].includes(row.mall_code))return;
 const q=await db.query('SELECT product_name FROM public.gm_product WHERE mall_code=$1 AND product_id=$2 LIMIT 2',[row.mall_code,row.product_id]);
 if(q.rows.length!==1||norm(q.rows[0].product_name)!==norm(row.product_name))return {reset:false,reason:'SOURCE_NOT_UNIQUE'};
 return resetExisting(db,'PRODUCT',row.mall_code,row.product_id,row.product_name,previous&&previous.product_name,!!previous);
}
async function resetOptionName(db,row,previous){
 if(!row||!['CPKR','ALKR'].includes(row.mall_code))return;
 const mapped=await resolveOption(db,row.mall_code,row.pi_ii_vi);
 if(!mapped.ok)return {reset:false,reason:mapped.reason};
 return resetExisting(db,'OPTION',row.mall_code,mapped.pi_vi,row.option_display_name,previous&&previous.option_display_name,!!previous);
}
async function withSourceTransaction(pool,work){
 const db=await pool.connect();
 try{await db.query('BEGIN');const result=await work(db);await db.query('COMMIT');return result;}
 catch(e){try{await db.query('ROLLBACK');}catch(_){}throw e;}
 finally{db.release();}
}
module.exports={LANGS,norm,origin,resolveOption,syncName,sourceChanged,resetRow,resetExisting,resetProductName,resetOptionName,withSourceTransaction};
