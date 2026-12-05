'use strict';
/* V070 direct translation UPSERT: no queue, no hash, no automatic STATUS changes. */
const {LANGS,norm,origin,resolveOption}=require('./i18n_source_sync');
const TARGETS={PRODUCT:{table:'gm_product_translation',key:'product_id'},OPTION:{table:'gm_option_translation',key:'pi_vi'}};
const reMall=/^[A-Z0-9_]{2,16}$/;
function invalid(code){const e=new Error(code);e.code=code;return e;}
async function save(pool,input){
 if(!pool||typeof pool.connect!=='function')throw invalid('TRANSACTION_POOL_REQUIRED');
 const x=input||{},t=TARGETS[x.type],mall=String(x.mall_code||''),code=String(x.code||'');
 if(!t||!reMall.test(mall)||!code||code.length>255)throw invalid('INVALID_ITEM');
 const requestOriginal=norm(x.source_text);
 if(!requestOriginal)throw invalid('SOURCE_TEXT_REQUIRED');
 if(!Array.isArray(x.translations)||!x.translations.length||x.translations.length>25)throw invalid('INVALID_TRANSLATIONS');
 const delta=Number.isInteger(x.known_mask)&&x.known_mask>=0&&x.known_mask<(1<<LANGS.length);
 const seen=new Set(),entries=[];
 for(const it of x.translations){
  const lang=String(it&&it.lang||'').toLowerCase(),source=String(it&&it.source||'').toUpperCase(),text=norm(it&&it.text);
  if(!LANGS.includes(lang)||seen.has(lang)||!['ON','OFF'].includes(source)||!text||text.length>10000)throw invalid('INVALID_TRANSLATION_ENTRY');
  const engine=it.engine==null?null:String(it.engine).toUpperCase();
  if(engine!==null&&(!['G','A'].includes(engine)||(engine==='G')!==(source==='ON')))throw invalid('INVALID_TRANSLATION_ENTRY');
  seen.add(lang);entries.push({lang,source,text,engine});
 }
 const db=await pool.connect();
 try{
  await db.query('BEGIN');
  await db.query('SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))',[t.table+':'+mall,code]);
  // V014: translation-table UPSERT is independent of the supplier product
  // UPSERT. Do not read gm_product/gm_product_option to compare source names.
  // The supplied source_text is the translation job's original text.
  let actual=code;
  if(x.type==='OPTION'){
   const mapping=await resolveOption(db,mall,code);
   if(!mapping.ok)throw invalid(mapping.reason);
   actual=mapping.pi_vi;
   const sourceRow=await db.query('SELECT option_display_name FROM public.gm_product_option WHERE mall_code=$1 AND pi_ii_vi=$2 LIMIT 1',[mall,code]);
   const displayName=norm(sourceRow.rows[0]&&sourceRow.rows[0].option_display_name);
   if(!/[가-힣ㄱ-ㅎㅏ-ㅣ]/.test(displayName))throw invalid('OPTION_NO_HANGUL');
   if(displayName!==requestOriginal)throw invalid('SOURCE_TEXT_MISMATCH');
  }
  const currentOriginal=requestOriginal,sourceLang=origin(requestOriginal);
  if(!sourceLang||entries.some(e=>e.lang===sourceLang))throw invalid('SOURCE_LANGUAGE_CANNOT_BE_TRANSLATED');
  // Translation service alone initializes translation rows. The first INSERT
  // already contains a genuine translated value: no committed source-only row.
  const first=entries[0];
  const firstMeta=JSON.stringify({[first.lang]:first.source,['__original_'+first.lang]:currentOriginal});
  const inserted=await db.query(`INSERT INTO public.${t.table}
    (mall_code,${t.key},"${sourceLang}","${first.lang}",translation_source,translation_engines,translation_status${delta?',source_lang':''})
    VALUES($1,$2,$3,$4,$5::jsonb,$6::jsonb,'0'${delta?',$7':''})
    ON CONFLICT(mall_code,${t.key}) DO NOTHING
    RETURNING ${t.key}`,[mall,actual,currentOriginal,first.text,firstMeta,first.engine?JSON.stringify({[first.lang]:first.engine}):null].concat(delta?[sourceLang]:[]));
  const newlyCreated=inserted.rows.length===1;
  const existing=await db.query(`SELECT * FROM public.${t.table} WHERE mall_code=$1 AND ${t.key}=$2 FOR UPDATE`,[mall,actual]);
  if(existing.rows.length!==1)throw invalid('TRANSLATION_ROW_NOT_FOUND_AFTER_INSERT');
  const row=existing.rows[0];
  const previousOriginal=norm(row[sourceLang]);
  const sourceChanged=previousOriginal!==currentOriginal;
  if(sourceChanged){
   await db.query(`UPDATE public.${t.table} SET "${sourceLang}"=$3,translation_status='U'${delta?',source_lang=$4':''}
    WHERE mall_code=$1 AND ${t.key}=$2`,[mall,actual,currentOriginal].concat(delta?[sourceLang]:[]));
   row[sourceLang]=currentOriginal;row.translation_status='U';
  }else if(delta&&row.source_lang!==sourceLang){
   await db.query(`UPDATE public.${t.table} SET source_lang=$3 WHERE mall_code=$1 AND ${t.key}=$2`,[mall,actual,sourceLang]);
  }
  const sources=row.translation_source&&typeof row.translation_source==='object'?row.translation_source:{};
  const engines=row.translation_engines&&typeof row.translation_engines==='object'?row.translation_engines:{};
  let changed=newlyCreated?1:0,skipped=0;
  for(const e of entries){
   const prior=String(sources[e.lang]||'').toUpperCase(),before=norm(row[e.lang]);
   // V026: a current-source G is immutable; only explicit G may upgrade A/unknown.
   const tagged=norm(sources['__original_'+e.lang]);
   const current=!!before&&!sourceChanged&&(tagged?tagged===currentOriginal:String(row.translation_status)!=='U');
   if(current&&(engines[e.lang]==='G'||e.engine!=='G')){skipped++;continue;}
   if(current&&before===e.text&&engines[e.lang]===e.engine){skipped++;continue;}
   await db.query(`UPDATE public.${t.table} SET "${e.lang}"=$3,translation_source=jsonb_set(jsonb_set(COALESCE(translation_source,'{}'::jsonb),$4::text[],to_jsonb($5::text),true),$6::text[],to_jsonb($7::text),true),translation_engines=CASE WHEN $8::text IS NULL THEN COALESCE(translation_engines,'{}'::jsonb)-$9::text ELSE jsonb_set(COALESCE(translation_engines,'{}'::jsonb),$4::text[],to_jsonb($8::text),true) END WHERE mall_code=$1 AND ${t.key}=$2`,[mall,actual,e.text,[e.lang],e.source,['__original_'+e.lang],currentOriginal,e.engine,e.lang]);
   row[e.lang]=e.text;sources[e.lang]=e.source;sources['__original_'+e.lang]=currentOriginal;if(e.engine)engines[e.lang]=e.engine;else delete engines[e.lang];changed++;
  }
  // STATUS is intentionally untouched. Y belongs exclusively to a separate
  // verified full-25-language slow completion scan; never to one-language upload.
  const translations={},translation_engines={};
  if(delta)LANGS.forEach((l,i)=>{
   if(l===sourceLang||(!seen.has(l)&&(x.known_mask&(1<<i))))return;
   const value=norm(row[l]),prior=String(sources[l]||'').toUpperCase();
   const tagged=norm(sources['__original_'+l]);
   if(value&&value!==currentOriginal&&(tagged?tagged===currentOriginal:!sourceChanged&&String(row.translation_status)!=='U')){translations[l]=value;translation_engines[l]=engines[l]==='G'||engines[l]==='A'?engines[l]:null;}
  });
  await db.query('COMMIT');
  return {ok:true,type:x.type,code:code,translation_code:actual,changed,skipped,translation_status:row.translation_status,...(delta?{translations,translation_engines}: {})};
 }catch(e){try{await db.query('ROLLBACK');}catch(_){}throw e;}
 finally{db.release();}
}
module.exports={save};
