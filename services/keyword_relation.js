'use strict';

const LANGS = ['ko','en','zh','vi','ja','tw','th','uz','ne','km','id','tl','mn','my','kk','si','ru','bn','ur','lo','hi','tr','fa','es','fr'];

function cleanText(v){ return String(v == null ? '' : v).replace(/[\u00A0\u200B-\u200D\uFEFF]/g,' ').replace(/\s+/g,' ').trim(); }
function normalizeLang(v){
  let s=cleanText(v).toLowerCase().replace('_','-').split('-')[0];
  if(s==='kr') s='ko'; if(s==='cn') s='zh'; if(s==='jp') s='ja'; if(s==='vn') s='vi';
  return LANGS.includes(s) ? s : 'ko';
}
function norm(v){ return cleanText(v).toLowerCase().replace(/[\s"'“”‘’.,/\\|_\-()\[\]{}]+/g,''); }
function uniq(arr){
  const seen=new Set();
  return (Array.isArray(arr)?arr:(typeof arr==='string'?arr.split(/[|,\n\t]+/g):[])).map(cleanText).filter(Boolean).filter(v=>{const k=norm(v); if(!k||seen.has(k)) return false; seen.add(k); return true;});
}
function pickMeta(payload){
  const p=payload||{}; const m=p.searchKeywordMeta||p.keywordMeta||p.keyword_meta||p.search_keyword_meta||{};
  const gm_lang=normalizeLang(m.gm_lang||m.gmLang||m.lang||p.gm_lang||p.gmLang||p.lang||p.keyword_lang_code||p.keywordLangCode||'ko');
  const keyword_ko=cleanText(m.mainKeywordKo||m.main_keyword_ko||m.mainKeyword||m.normalizedKeyword||p.mainKeywordKo||p.main_keyword_ko||p.keyword_ko||p.keywordKo||p.mainKeyword||p.keyword||p.q||'');
  const related=uniq(m.relatedKeywords||m.related_keywords||p.relatedKeywords||p.related_keywords||p.suggestKeywords||p.suggest_keywords||p.recommendKeywords||p.recommend_keywords||[]);
  return {gm_lang,keyword_ko,related};
}
function normalizeRows(params){
  const p=params||{}; const meta=pickMeta(p); const rows=[]; const seen=new Set();
  const inputRows=Array.isArray(p.rows)?p.rows:(Array.isArray(p.relatedKeywordRows)?p.relatedKeywordRows:[]);
  const defaultCategory=cleanText(p.category_main_keyword_ko||p.categoryMainKeywordKo||p.category_keyword||p.categoryKeyword||'');
  function push(r){
    r=r||{};
    const category_main_keyword_ko=cleanText(r.category_main_keyword_ko||r.categoryMainKeywordKo||r.category_keyword||r.categoryKeyword||defaultCategory);
    const keyword_ko=cleanText(r.keyword_ko||r.keywordKo||r.keyword||r.mainKeyword||meta.keyword_ko);
    const related_keyword_ko=cleanText(r.related_keyword_ko||r.relatedKeywordKo||r.related_keyword||r.relatedKeyword||r.value||r.text||'');
    if(!keyword_ko||!related_keyword_ko) return;
    const sig=norm(keyword_ko)+'|'+norm(related_keyword_ko);
    if(seen.has(sig)) return; seen.add(sig); rows.push({category_main_keyword_ko,keyword_ko,related_keyword_ko});
  }
  inputRows.forEach(push);
  meta.related.forEach(v=>push({keyword_ko:meta.keyword_ko,related_keyword_ko:v}));
  return rows.slice(0,100);
}
// Standalone pair upsert only. A concurrent insert can first hit the legacy
// three-column primary key. Retry that exact conflict once, never counters.
async function writeRelationPairs(pool, sql, values){
  try{return await pool.query(sql,values);}
  catch(e){
    if(e.code!=='23505'||e.constraint!=='gm_keyword_relation_pkey')throw e;
    return pool.query(sql,values);
  }
}
async function saveRelations(pool, params){
  const rows=normalizeRows(params); let saved=0,updated=0;
  if(rows.length){
    const r=await writeRelationPairs(pool,`INSERT INTO gm_keyword_relation (category_main_keyword_ko,keyword_ko,related_keyword_ko)
      SELECT category,kw,word FROM unnest($1::text[],$2::text[],$3::text[]) AS batch(category,kw,word)
      ORDER BY kw,word
      ON CONFLICT (keyword_ko,related_keyword_ko) DO UPDATE SET
        category_main_keyword_ko=CASE
          WHEN EXCLUDED.category_main_keyword_ko='' THEN gm_keyword_relation.category_main_keyword_ko
          ELSE EXCLUDED.category_main_keyword_ko
        END
      RETURNING (xmax = 0) AS inserted`,
      [rows.map(x=>x.category_main_keyword_ko),rows.map(x=>x.keyword_ko),rows.map(x=>x.related_keyword_ko)]);
    saved=r.rows.filter(x=>x.inserted).length;
    updated=r.rows.length-saved;
  }
  return {ok:true,received:rows.length,saved,updated,mode:'three-fields'};
}
async function relationStatus(pool, params){
  const meta=pickMeta(params||{}); const related=meta.related;
  if(!meta.keyword_ko||!related.length) return {ok:true,keyword_ko:meta.keyword_ko,related_count:related.length,pending:[],complete:[],missing:[]};
  const r=await pool.query(`SELECT v.related_keyword_ko,
    CASE WHEN gr.related_keyword_ko IS NULL THEN 'F' ELSE 'T' END AS saved
    FROM unnest($2::text[]) AS v(related_keyword_ko)
    LEFT JOIN gm_keyword_relation gr ON gr.keyword_ko=$1 AND gr.related_keyword_ko=v.related_keyword_ko`,[meta.keyword_ko,related]);
  const pending=[],complete=[],missing=[];
  for(const row of r.rows||[]){ const k=cleanText(row.related_keyword_ko); if(row.saved==='T') complete.push(k); else {pending.push(k);missing.push({related_keyword_ko:k,saved:'F'});} }
  return {ok:true,keyword_ko:meta.keyword_ko,related_count:related.length,pending,complete,pending_count:pending.length,complete_count:complete.length,missing};
}
async function captureProductKeywordMeta(pool, productUid, payload){
  const p=payload||{}; const meta=pickMeta(p);
  if(productUid&&meta.keyword_ko){ try{await pool.query('UPDATE gm_product SET keyword=$1,updated_at=now() WHERE product_uid=$2',[meta.keyword_ko,productUid]);}catch(_e){} }
  if(!meta.keyword_ko||!meta.related.length) return {saved:0,updated:0,received:0};
  return saveRelations(pool,{
    category_main_keyword_ko:cleanText(p.category_main_keyword_ko||p.categoryMainKeywordKo||p.category_keyword||p.categoryKeyword||''),
    keyword_ko:meta.keyword_ko,
    relatedKeywords:meta.related
  });
}

function pickTranslations(p){
  p=p||{};
  // 모바일 payload는 mainKeywordTranslations를 최상위에도 보내고,
  // keywordTranslations.mainKeywordTranslations 안에도 한 번 더 감싸서 보낸다.
  // 기존 코드는 keywordTranslations 객체를 먼저 선택해 실제 언어값을 놓쳤다.
  const roots=[
    p.translations,
    p.mainKeywordTranslations,
    p.main_keyword_translations,
    p.keywordTranslations&&p.keywordTranslations.mainKeywordTranslations,
    p.keywordTranslations&&p.keywordTranslations.main_keyword_translations,
    p.keyword_translations&&p.keyword_translations.mainKeywordTranslations,
    p.keyword_translations&&p.keyword_translations.main_keyword_translations,
    p.keywordTranslations,
    p.keyword_translations
  ].filter(v=>v&&typeof v==='object');
  const out={};
  for(const l of LANGS){
    let value='';
    for(const root of roots){
      value=cleanText(root[l]||root['keyword_'+l]||'');
      if(value) break;
    }
    out[l]=value||cleanText(p['keyword_'+l]||'');
  }
  return out;
}
async function saveKeywordTranslate(pool,payload){

  const p=payload||{}; const meta=pickMeta(p);
  const main=cleanText(p.main_keyword_ko||p.mainKeywordKo||p.keyword_ko||p.keywordKo||meta.keyword_ko||p.keyword||'');
  const input=cleanText(p.input_keyword||p.inputKeyword||p.keyword||main); const lang=normalizeLang(p.gm_lang||p.lang||'ko');
  // device_lang is the Android/browser BCP-47 tag captured at search time.
  // Keep the original tag (vi-VN, zh-TW, en-US, etc.) and never replace an existing value with empty data.
  const deviceLang=cleanText(p.device_lang||p.deviceLang||(p.searchKeywordMeta&&(p.searchKeywordMeta.device_lang||p.searchKeywordMeta.deviceLang))||'');
  if(!main) return {mainKeyword:'',saved:0};
  const tr=pickTranslations(p); tr.ko=tr.ko||main; if(lang!=='ko'&&input) tr[lang]=tr[lang]||input;
  const translatedCount=LANGS.filter(l=>!!tr[l]).length;
  const missingLangs=LANGS.filter(l=>!tr[l]);
  if(missingLangs.length){
    console.warn('[GM_KEYWORD_TRANSLATE_WARN] keyword='+main+' translated='+translatedCount+' missing='+missingLangs.join(','));
  }
  // 횡렬 구조에서는 keyword_ko도 LANGS의 ko 항목에서 한 번만 생성한다.
  // 별도 keyword_ko 선언과 LANGS 반복을 함께 사용하면 INSERT 컬럼이 중복된다.
  const cols=['lang','input_keyword','main_keyword_ko','device_lang','hit_count','updated_at','created_at','translate_complete']
    .concat(LANGS.map(l=>'keyword_'+l));
  const complete=LANGS.every(l=>!!tr[l])?'T':'F';
  const today=new Date().toISOString().slice(0,10);
  const vals=['all',input,main,deviceLang,1,today,today,complete]
    .concat(LANGS.map(l=>tr[l]||''));
  const upd=[
    'main_keyword_ko=EXCLUDED.main_keyword_ko',
    "device_lang=CASE WHEN EXCLUDED.device_lang='' THEN gm_keyword_translate.device_lang ELSE EXCLUDED.device_lang END",
    'hit_count=gm_keyword_translate.hit_count+1',
    'updated_at=CURRENT_DATE',
    "translate_complete=CASE WHEN EXCLUDED.translate_complete='T' THEN 'T' ELSE gm_keyword_translate.translate_complete END"
  ];
  for(const l of LANGS){
    upd.push(`keyword_${l}=CASE WHEN EXCLUDED.keyword_${l}='' THEN gm_keyword_translate.keyword_${l} ELSE EXCLUDED.keyword_${l} END`);
  }
  await pool.query(`INSERT INTO gm_keyword_translate (${cols.join(',')}) VALUES (${vals.map((_,i)=>'$'+(i+1)).join(',')}) ON CONFLICT (lang,input_keyword) DO UPDATE SET ${upd.join(',')}`,vals);
  const relation=await saveRelations(pool,Object.assign({},p,{gm_lang:lang,keyword_ko:main}));
  return {mainKeyword:main,inputKeyword:input,lang,device_lang:deviceLang,alias_saved:1,relation_saved:relation.saved,relation_existing:relation.updated,related_count:relation.received,relation_mode:'three-fields-no-translation'};
}

module.exports={writeRelationPairs,LANGS,normalizeLang,pickMeta,saveRelations,relationStatus,captureProductKeywordMeta,saveKeywordTranslate};
