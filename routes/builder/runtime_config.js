'use strict';
// GM_RUNTIME_CONFIG_V007_SEARCH_CONTROL
const express=require('express');
const router=express.Router();
require('./dispatch_modes')(router);
require('./shop_profile')(router);
const {dbFrom,ok,fail}=require('./core');
const productFill=require('../../services/product/i18n_fill');
const optionDictionary=require('../../services/product/option_dictionary');
const manageMain=require('../../services/main_admin');
// admin_session_gate checks the derzon session and same origin before this route.
// Never pass a client-supplied mutation to the session-only endpoint.
router.post('/api/gm/builder/main-display/query',async(req,res)=>{
  res.set('Cache-Control','no-store');
  if(!req.is('application/json'))return fail(res,400,'JSON_REQUIRED');
  const b=req.body||{};
  if(!['list','search'].includes(b.action))return fail(res,400,'READ_ONLY');
  try{
    const rows=await manageMain(dbFrom(req),{...b,paged:true});
    if(!rows)return fail(res,400,'INVALID_QUERY');
    const search=b.action==='search';
    ok(res,{rows:search?rows.slice(0,50):rows,more:search&&rows.length>50});
  }catch(e){
    console.error('[GM_MAIN_QUERY]',e.code||'ERROR');
    fail(res,503,'MAIN_UNAVAILABLE');
  }
});
router.post('/api/gm/builder/main-display',async(req,res)=>{
  res.set('Cache-Control','no-store');
  if(res.get('X-GM-Builder-Reauth')!=='verified')return fail(res,403,'BUILDER_REAUTH_REQUIRED');
  if(!req.is('application/json'))return fail(res,400,'JSON_REQUIRED');
  try{
    const rows=await manageMain(dbFrom(req),req.body||{});
    if(!rows)return fail(res,400,'INVALID_MAIN_SETTING');
    ok(res,{rows});
  }catch(e){
    if(e.code==='GM_POSITION_TAKEN')return fail(res,409,'GM_POSITION_TAKEN');
    fail(res,503,e.code==='42P01'?'MIGRATION_158_REQUIRED':'MAIN_UNAVAILABLE');
  }
});
// Same admin session and JSON-only POST policy as the inventory scan.
for(const action of ['status','start','stop']){
  router[action==='status'?'get':'post']('/api/gm/builder/config/option-dictionary/'+action,async(req,res)=>{
    res.set('Cache-Control','no-store');
    if(action!=='status'&&!req.is('application/json'))return fail(res,400,'JSON_REQUIRED');
    try{ok(res,{state:await optionDictionary.control(dbFrom(req),action)});}
    catch(e){fail(res,503,e.code==='42P01'?'MIGRATION_157_REQUIRED':'OPTION_COLLECTION_UNAVAILABLE');}
  });
}

const KEY_RE=/^[a-zA-Z0-9_.-]{1,120}$/;
const MODE_RE=/^[A-Z0-9_.-]{1,20}$/;
const TYPES=new Set(['STRING','NUMBER','BOOLEAN','VERSION','JSON']);
// These keys participate in representative-map locking / atomic publish invariants.
// They may be read through the generic config UI, but writes must go through the
// dedicated image-vector Builder endpoints (or internal services for LIVE/build state).

const SPECIAL_DEFAULT_APPLY_YM='2026-08';
const SPECIAL_DEFAULT_ORDER=[
  {no:1,prefix:'FD',name:'식품'},
  {no:2,prefix:'HS',name:'생활용품'},
  {no:3,prefix:'KW',name:'주방용품'},
  {no:4,prefix:'BP',name:'뷰티'},
  {no:5,prefix:'FA',name:'패션의류/잡화'}
];
let specialCategoryDefaultsEnsured=false;
function cleanSpecialOrder(v){
  let a=v;
  if(typeof a==='string'){try{a=JSON.parse(a);}catch(_e){a=[];}}
  if(!Array.isArray(a))a=[];
  const seenPrefix=new Set(),seenNo=new Set(),out=[];
  for(const x of a){
    const prefix=String(x&&x.prefix||x&&x.code||'').trim().toUpperCase().replace(/[^A-Z0-9]/g,'');
    const no=Number(x&&x.no!=null?x.no:x&&x.order);
    const name=String(x&&x.name||'').trim();
    if(!prefix||!Number.isInteger(no)||no<1||seenPrefix.has(prefix)||seenNo.has(no))continue;
    seenPrefix.add(prefix);seenNo.add(no);out.push({no,prefix,name});
  }
  return out.sort((a,b)=>a.no-b.no||a.prefix.localeCompare(b.prefix));
}
async function ensureSpecialCategoryDefaults(db){
  if(specialCategoryDefaultsEnsured)return;
  const rows=[
    ['translation_engine_policy',JSON.stringify({google:true,android:true,model:'off'}),'JSON','TRANSLATION','FIXED','Glomart/Guppy 번역 엔진 통합 설정'],
    ['special_category_apply_ym',SPECIAL_DEFAULT_APPLY_YM,'STRING','SPECIAL','AUTO','SPECIAL 카테고리 대상 기준 연월(UTC, YYYY-MM)'],
    ['special_category_order',JSON.stringify(SPECIAL_DEFAULT_ORDER),'JSON','SPECIAL','AUTO','SPECIAL 대분류 처리 번호순'],
    ['gplayer_features','{"recording":false,"translation":true,"editing":true,"playback":true}','JSON','SYSTEM','FIXED','구피 영상 기능'],
    ['dispatch_execution_mode','foreground','STRING','SYSTEM','FIXED','사업자 앱 발주 실행 방식'],
    ['dispatch_return_seconds','60','NUMBER','SYSTEM','FIXED','사업자 앱 홈 대기 시간(초)'],
    ['web_android_download','apk','STRING','SYSTEM','FIXED','웹 앱 다운로드 방식'],
    ['storefront_timers','{"detail":true,"search":true}','JSON','SYSTEM','FIXED','상품 상세 및 검색 결과 타이머 표시'],
    ['translation_badge_show','true','BOOLEAN','SYSTEM','FIXED','번역 배지 표시 여부 (Glomart/Guppy 공통)'],
    ['external_search_interval_hours','24','NUMBER','SEARCH','AUTO','동일 정규화 검색어 외부검색 재실행 간격(시간, CPKR/ALKR 공통)'],
    ['product_queue_concurrency_min','2','NUMBER','SEARCH','AUTO','상품 업서트 큐 최소 동시 처리수'],
    ['product_queue_concurrency_max','0','NUMBER','SEARCH','AUTO','상품 업서트 큐 최대 동시 처리수(0=CPU/DB pool 기준 자동)']
  ];
  for(const x of rows){
    await db.query(`INSERT INTO gm_runtime_config(config_key,config_value,value_type,category,mode,enabled,description,updated_at)
      VALUES($1,$2,$3,$4,$5,TRUE,$6,now()) ON CONFLICT(config_key) DO NOTHING`,x);
  }
  specialCategoryDefaultsEnsured=true;
}
const IMAGE_VECTOR_PROTECTED_KEYS=new Set([
  'image_vector_representative_run',
  'image_vector_representative_similarity',
  'image_vector_representative_live_run',
  'image_vector_representative_live_similarity',
  'image_vector_representative_live_epoch',
  'image_vector_representative_run0_epoch',
  'image_vector_representative_building'
]);
function typedValue(row){
  const raw=String(row.config_value==null?'':row.config_value);
  switch(String(row.value_type||'').toUpperCase()){
    case 'NUMBER':{const n=Number(raw);return Number.isFinite(n)?n:raw;}
    case 'BOOLEAN':return /^(1|true|yes|on)$/i.test(raw);
    case 'JSON':try{return JSON.parse(raw);}catch(_e){return raw;}
    default:return raw;
  }
}
// The native player only needs these flags, never the full runtime configuration.
router.get('/api/gm/gplayer/features',async(req,res)=>{
  res.set('Cache-Control','no-store');
  try{
    const db=dbFrom(req);
    await ensureSpecialCategoryDefaults(db);
    const result=await db.query("SELECT config_value FROM gm_runtime_config WHERE config_key='gplayer_features' AND enabled=TRUE");
    if(!result.rows.length)return fail(res,503,'features unavailable');
    res.json(JSON.parse(result.rows[0].config_value));
  }catch(_){return fail(res,503,'features unavailable');}
});
function webDownloadPolicy(value){
  const parts=String(value).split('|');
  const [setting,url]=parts;
  if(parts.length===1&&setting==='off')return {mode:'off',promo:false};
  if(!/^(apk|play|internal)(_quiet)?$/.test(setting)||parts.length>2)return null;
  const mode=setting.split('_')[0],promo=!setting.endsWith('_quiet');
  if(parts.length===1)return mode==='internal'?null:{mode,promo};
  if(mode==='play'||!/^https:\/\/play\.google\.com\/apps\/(testing\/com\.glomart\.app|internaltest\/[0-9]{1,32})\/?$/.test(url))return null;
  return {mode,promo,internalUrl:url};
}
router.get('/api/gm/web-android-download',async(req,res)=>{
  res.set('Cache-Control','no-store');
  try{
    const {rows}=await dbFrom(req).query("SELECT config_value,enabled FROM gm_runtime_config WHERE config_key='web_android_download'");
    const value=rows.length?(rows[0].enabled?rows[0].config_value:'off'):'apk';
    res.json(webDownloadPolicy(value)||{mode:'off',promo:false});
  }catch(_){res.status(503).json({mode:'off',promo:false});}
});
router.get('/api/gm/config',async(req,res)=>{
  const db=dbFrom(req);
  try{
    await ensureSpecialCategoryDefaults(db);
    const r=await db.query(`SELECT config_key,config_value,value_type,category,mode,enabled,description,updated_at FROM gm_runtime_config WHERE enabled=TRUE AND config_key !~ '^(dispatch_mode_|shop_profile_)' AND config_key NOT IN ('shop_commission_draft','shop_monthly_policy') ORDER BY category,config_key`);
    const config={};for(const row of r.rows)config[row.config_key]=typedValue(row);
    res.set('Cache-Control','no-store, no-cache, must-revalidate');
    res.json({ok:true,config,items:r.rows});
  }catch(e){fail(res,500,'runtime config read failed',{detail:String(e&&e.message||e)});}
});
router.get('/api/gm/builder/config',async(req,res)=>{
  const db=dbFrom(req);
  try{await ensureSpecialCategoryDefaults(db);const r=await db.query(`SELECT config_key,config_value,value_type,category,mode,enabled,description,updated_at FROM gm_runtime_config WHERE config_key !~ '^(dispatch_mode_|shop_profile_)' AND NOT (config_key=ANY($1::text[])) ORDER BY category,config_key`,[[productFill.COOLDOWN,productFill.PROGRESS,productFill.MANUAL]]);ok(res,{items:r.rows});}
  catch(e){fail(res,500,'builder config read failed',{detail:String(e&&e.message||e)});}
});
// Keep the old URL as an alias for clients with a cached builder page.
for(const action of ['options-rescan','rescan','scan-settings']){
  router.post('/api/gm/builder/config/product-translation-fill/'+action,async(req,res)=>{
    res.set('Cache-Control','no-store');
    if(!req.is('application/json') && action!=='options-rescan')return fail(res,400,'JSON_REQUIRED');
    try{
      const result=await productFill.requestScan(dbFrom(req),action==='scan-settings'?(req.body||{}):null);
      if(result.invalid)return fail(res,400,'INVALID_SCAN_SETTINGS');
      res.status(202).json({ok:true,...result});
    }catch(error){fail(res,500,error.code==='42P01'?'MIGRATION_154_REQUIRED':'SCAN_REQUEST_FAILED');}
  });
}
router.get('/api/gm/builder/config/product-translation-fill/status',async(req,res)=>{
  res.set('Cache-Control','no-store');
  try{
    ok(res,await productFill.status(dbFrom(req)));
  }catch(error){
    console.warn('[GM_PRODUCT_TRANSLATION_STATUS]',error.code||error.name);
    fail(res,500,error.code==='42P01'?'MIGRATION_154_REQUIRED':'STATUS_UNAVAILABLE',{detail:error.code||error.name||'UNKNOWN'});
  }
});
for(const action of ['start','stop']){
  router.post('/api/gm/builder/config/product-translation-fill/'+action,(_req,res)=>{
    fail(res,410,'PC_TRANSLATION_REQUIRED');
  });
}
router.post('/api/gm/builder/config/product-translation-fill/pc-next',async(req,res)=>{
  try{
    const result=await productFill.nextPc(dbFrom(req),req.body?.cursor);
    if(result.invalid)return fail(res,400,'INVALID_PC_CURSOR');
    ok(res,result);
  }catch(error){
    console.warn('[GM_PRODUCT_TRANSLATION_PC_NEXT]',error.code||error.name);
    if(error.message==='FULL_SCAN_REQUIRED')return fail(res,409,'상품·옵션 전체 재카운트를 먼저 완료하세요.');
    fail(res,500,'PC 번역 대상 조회 실패');
  }
});
router.post('/api/gm/builder/config/product-translation-fill/pc-save',async(req,res)=>{
  const started=Date.now();
  const trace=require('node:crypto').randomBytes(5).toString('hex');
  const lang=typeof req.body?.lang==='string'?req.body.lang:'?';
  const count=Array.isArray(req.body?.items)?req.body.items.length:0;
  console.info('[GM_PC_SAVE_BEGIN]',JSON.stringify({trace,lang,count}));
  res.once('finish',()=>console.info('[GM_PC_SAVE_HTTP_FINISH]',JSON.stringify({trace,status:res.statusCode,ms:Date.now()-started})));
  res.once('close',()=>{if(!res.writableFinished)console.warn('[GM_PC_SAVE_HTTP_CLOSED]',JSON.stringify({trace,ms:Date.now()-started}));});
  try{
    const result=await productFill.savePc(dbFrom(req),req.body);
    console.info('[GM_PC_SAVE_DB_RESULT]',JSON.stringify({trace,lang,count,saved:result.saved||0,skipped:result.skipped||0,rejected:result.rejected||0,rejectReasons:result.rejectReasons||{},invalid:!!result.invalid,ms:Date.now()-started}));
    if(result.invalid)return fail(res,400,'INVALID_PC_TRANSLATION');
    ok(res,result);
  }catch(error){
    console.error('[GM_PC_SAVE_DB_ERROR]',JSON.stringify({trace,lang,count,code:error.code||null,name:error.name||null,ms:Date.now()-started}));
    fail(res,500,'PC 번역 저장 실패');
  }
});
for(const [action,method] of [['next','nextPc'],['save','savePc']]){
  router.post('/api/gm/builder/config/smartfit-translation/pc-'+action,async(req,res)=>{
    try{
      const result=await require('../../services/smartfit/pc_translation')[method](dbFrom(req),req.body);
      if(result.invalid)return fail(res,400,'INVALID_SMARTFIT_TRANSLATION');
      ok(res,result);
    }catch(error){
      console.warn('[GM_SMARTFIT_PC_TRANSLATION]',action,error.code||error.name);
      fail(res,500,error.code==='42P01'||error.code==='42703'
        ?'SmartFit 151 번역 테이블 적용 상태를 확인하세요.'
        :'SmartFit 번역 '+(action==='next'?'조회':'저장')+' 실패');
    }
  });
}
router.post('/api/gm/builder/config',async(req,res)=>{
  const db=dbFrom(req),b=req.body||{};
  const key=String(b.config_key||'').trim();
  const value=String(b.config_value==null?'':b.config_value).trim();
  const type=String(b.value_type||'STRING').trim().toUpperCase();
  const category=String(b.category||'SYSTEM').trim().toUpperCase().slice(0,40)||'SYSTEM';
  const mode=String(b.mode||'FIXED').trim().toUpperCase();
  const enabled=b.enabled!==false && String(b.enabled).toLowerCase()!=='false' && String(b.enabled)!=='0';
  const description=String(b.description||'').trim();
  if(!KEY_RE.test(key))return fail(res,400,'invalid config_key');
  if(!TYPES.has(type))return fail(res,400,'invalid value_type');
  if(!MODE_RE.test(mode))return fail(res,400,'invalid mode');
  if([productFill.COOLDOWN,productFill.PROGRESS,productFill.MANUAL].includes(key))return fail(res,400,'internal translation status');
  if(key===productFill.KEY)return fail(res,410,'PC_TRANSLATION_REQUIRED');
  if(key==='translation_engine_policy'){
    let p;try{p=JSON.parse(value);}catch(_e){return fail(res,400,'invalid translation engine policy JSON');}
    if(type!=='JSON'||category!=='TRANSLATION'||mode!=='FIXED'||!enabled||!p||typeof p.google!=='boolean'||typeof p.android!=='boolean'||!['off','m2m100','small100'].includes(p.model))return fail(res,400,'invalid translation engine policy');
    if(p.indic_languages!==undefined&&(!p.indic_languages||typeof p.indic_languages!=='object'||Array.isArray(p.indic_languages)||Object.keys(p.indic_languages).some(k=>!['hi','ur','ne'].includes(k)||!(k==='ne'?['m2m100','small100','indictrans2']:['apack','indictrans2']).includes(p.indic_languages[k]))))return fail(res,400,'invalid IndicTrans2 language policy');
  }
  if(key==='gplayer_features'){
    let flags;
    try{flags=JSON.parse(value);}catch(_){}
    if(type!=='JSON'||category!=='SYSTEM'||mode!=='FIXED'||!enabled||
       !flags||Object.keys(flags).length!==4||
       !['recording','translation','editing','playback'].every(k=>typeof flags[k]==='boolean'))
      return fail(res,400,'invalid G-PLAYER features');
  }
  if(key==='dispatch_execution_mode'||key.startsWith('dispatch_mode_')||key.startsWith('shop_profile_'))return fail(res,403,'USE_DISPATCH_MODES_TAB');
  if(key==='dispatch_return_seconds' && (!enabled || type!=='NUMBER' || category!=='SYSTEM' || mode!=='FIXED' ||
     !/^(0|[1-9]\d{0,3})$/.test(value) || Number(value)>3600))
    return fail(res,400,'자동 복귀 시간은 0~3600초 사이의 정수로 입력하세요.');
  if(key==='web_android_download' && (!enabled || type!=='STRING' || mode!=='FIXED' || !webDownloadPolicy(value)))
    return fail(res,400,'invalid Android download mode');
  if(key==='storefront_timers'){
    let timers;
    try{timers=JSON.parse(value);}catch(_){}
    if(!enabled||type!=='JSON'||category!=='SYSTEM'||mode!=='FIXED'||!timers||
       typeof timers.detail!=='boolean'||typeof timers.search!=='boolean'||Object.keys(timers).length!==2)
      return fail(res,400,'Invalid storefront timer settings');
  }
  if(key==='translation_badge_show'){
    if(type!=='BOOLEAN'||category!=='SYSTEM'||mode!=='FIXED'||!enabled||! /^(true|false)$/.test(value))return fail(res,400,'translation_badge_show requires true/false, BOOLEAN, SYSTEM, FIXED, enabled');
  }
  if(key==='purchase_schedule'){
    if(type!=='JSON'||category!=='GPAY'||mode!=='FIXED'||!enabled)return fail(res,400,'invalid schedule metadata');
    try{require('../../services/purchase_schedule').validate(JSON.parse(value));}catch(_){return fail(res,400,'invalid schedule');}
  }
  if(key==='shop_monthly_policy'){
    if(type!=='JSON'||category!=='GPAY'||mode!=='FIXED'||!enabled)return fail(res,400,'invalid monthly metadata');
    try{require('../../public/builder/GM_MONTHLY_POLICY').validate(JSON.parse(value));}
    catch(_){return fail(res,400,'invalid monthly policy');}
  }
  if(key==='shop_commission_draft'){
    if(type!=='JSON'||category!=='GPAY'||mode!=='FIXED'||!enabled)return fail(res,400,'invalid commission metadata');
    try{require('../../public/builder/GM_COMMISSION_DRAFT').validate(JSON.parse(value));}
    catch(_){return fail(res,400,'invalid commission rates');}
  }
  if(key==='gpay_reward_rate_pct'){
    if(type!=='NUMBER'||category!=='GPAY'||mode!=='FIXED'||!enabled)return fail(res,400,'G-PAY reward policy metadata invalid');
    try{require('../../services/gpay_reward_policy').validate(value);}catch(_e){return fail(res,400,'G-PAY reward rate must be 0~100%, at most 2 decimals');}
  }
  if(key==='gm_v1')return fail(res,400,'gm_v1 is protected: AUTO_1MIN');
  if(key==='gm_v2'||key==='gm_v3'||key==='gm_v1_builder_pending'||key.startsWith('gm_builder_manual_')||['gm_ui_dictionary_auto_version','category_pack_base_started_at','category_pack_last_updated_at'].includes(key))return fail(res,400,'version is protected: use dedicated publisher or version-control');
  if(IMAGE_VECTOR_PROTECTED_KEYS.has(key))return fail(res,409,'IMAGE_VECTOR_CONFIG_PROTECTED',{detail:'Use the dedicated image-vector representative settings/build flow. LIVE/build/epoch keys are internal state.'});
  try{
    const r=await db.query(`INSERT INTO gm_runtime_config(config_key,config_value,value_type,category,mode,enabled,description,updated_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,now()) ON CONFLICT(config_key) DO UPDATE SET
      config_value=EXCLUDED.config_value,value_type=EXCLUDED.value_type,category=EXCLUDED.category,
      mode=EXCLUDED.mode,enabled=EXCLUDED.enabled,description=EXCLUDED.description,updated_at=now() RETURNING *`,
      [key,value,type,category,mode,enabled,description]);
    ok(res,{item:r.rows[0]});
  }catch(e){fail(res,500,'builder config save failed',{detail:String(e&&e.message||e)});}
});
router.get('/api/gm/builder/config/special-category-plan',async(req,res)=>{
  const db=dbFrom(req);
  try{
    await ensureSpecialCategoryDefaults(db);
    const c=await db.query(`SELECT config_key,config_value FROM gm_runtime_config WHERE config_key IN ('special_category_apply_ym','special_category_order')`);
    const map={};for(const x of c.rows)map[x.config_key]=x.config_value;
    const applyYm=/^\d{4}-\d{2}$/.test(String(map.special_category_apply_ym||''))?String(map.special_category_apply_ym):SPECIAL_DEFAULT_APPLY_YM;
    const order=cleanSpecialOrder(map.special_category_order);const finalOrder=order.length?order:SPECIAL_DEFAULT_ORDER.slice();
    const byPrefix=new Map(finalOrder.map(x=>[x.prefix,x]));
    const roots=await db.query(`SELECT split_part(gm_code,'-',1) prefix,name_ko,sort_order,category_id FROM gm_category WHERE COALESCE(depth,0)=0 AND COALESCE(gm_code,'')<>'' ORDER BY sort_order ASC,category_id ASC`);
    ok(res,{apply_ym:applyYm,categories:roots.rows.map(x=>{const prefix=String(x.prefix||'').toUpperCase();const o=byPrefix.get(prefix);return {prefix,name_ko:x.name_ko||'',sort_order:x.sort_order,category_id:x.category_id,no:o?o.no:null};})});
  }catch(e){fail(res,500,'special category plan read failed',{detail:String(e&&e.message||e)});}
});
router.post('/api/gm/builder/config/special-category-plan',async(req,res)=>{
  const db=dbFrom(req),b=req.body||{};
  const applyYm=String(b.apply_ym||'').trim();const order=cleanSpecialOrder(b.categories||b.order||[]);
  if(!/^\d{4}-\d{2}$/.test(applyYm))return fail(res,400,'invalid apply_ym');
  if(!order.length)return fail(res,400,'at least one numbered category is required');
  try{
    await ensureSpecialCategoryDefaults(db);
    const nameMap=new Map();
    const roots=await db.query(`SELECT split_part(gm_code,'-',1) prefix,name_ko FROM gm_category WHERE COALESCE(depth,0)=0 AND COALESCE(gm_code,'')<>''`);
    for(const x of roots.rows)nameMap.set(String(x.prefix||'').toUpperCase(),String(x.name_ko||''));
    const finalOrder=order.map(x=>({no:x.no,prefix:x.prefix,name:nameMap.get(x.prefix)||x.name||''}));
    const client=await db.connect();
    try{
      await client.query('BEGIN');
      await client.query(`UPDATE gm_runtime_config SET config_value=$1,value_type='STRING',category='SPECIAL',mode='AUTO',enabled=TRUE,description='SPECIAL 카테고리 대상 기준 연월(UTC, YYYY-MM)',updated_at=now() WHERE config_key='special_category_apply_ym'`,[applyYm]);
      await client.query(`UPDATE gm_runtime_config SET config_value=$1,value_type='JSON',category='SPECIAL',mode='AUTO',enabled=TRUE,description='SPECIAL 대분류 처리 번호순',updated_at=now() WHERE config_key='special_category_order'`,[JSON.stringify(finalOrder)]);
      await client.query('COMMIT');
    }catch(e){await client.query('ROLLBACK').catch(()=>{});throw e;}finally{client.release();}
    ok(res,{apply_ym:applyYm,order:finalOrder});
  }catch(e){fail(res,500,'special category plan save failed',{detail:String(e&&e.message||e)});}
});

// GM_CATEGORY_BATCH_BUILDER_V002: independent explicit leaf whitelist. Never infer ALL from empty.
const SPECIAL_LEAF_KEY='special_category_leaf_ids';
function parseSpecialLeafIds(value){
  let arr=value;
  if(typeof arr==='string'){try{arr=JSON.parse(arr);}catch(_e){arr=[];}}
  return Array.isArray(arr)?[...new Set(arr.map(Number).filter(x=>Number.isSafeInteger(x)&&x>0))]:[];
}
router.get('/api/gm/builder/config/special-category-leaves',async(req,res)=>{
  const db=dbFrom(req);
  try{
    const q=await db.query(`SELECT category_id,gm_code,gm_parent_code,depth,leaf_yn,name_ko,sort_order FROM gm_category WHERE COALESCE(gm_code,'')<>'' ORDER BY depth,sort_order,category_id`);
    const v=await db.query('SELECT config_value FROM gm_runtime_config WHERE config_key=$1',[SPECIAL_LEAF_KEY]);
    const saved=parseSpecialLeafIds(v.rows[0]&&v.rows[0].config_value);
    const leaves=new Set(q.rows.filter(x=>String(x.leaf_yn||'').toUpperCase()==='Y').map(x=>Number(x.category_id)));
    ok(res,{categories:q.rows,selected_ids:saved.filter(id=>leaves.has(id)),configured:v.rowCount>0});
  }catch(e){fail(res,500,'special leaf scope read failed',{detail:String(e&&e.message||e)});}
});
router.post('/api/gm/builder/config/special-category-leaves',async(req,res)=>{
  const db=dbFrom(req),ids=req.body&&req.body.category_ids;
  if(!Array.isArray(ids)||ids.length>100000)return fail(res,400,'category_ids array required');
  if(ids.some(x=>!Number.isSafeInteger(x)||x<=0))return fail(res,400,'invalid category_id');
  const selected=[...new Set(ids)];
  try{
    const valid=await db.query(`SELECT category_id FROM gm_category WHERE UPPER(COALESCE(leaf_yn,''))='Y' AND category_id=ANY($1::bigint[])`,[selected]);
    if(valid.rowCount!==selected.length)return fail(res,400,'unknown or non-leaf category_id');
    await db.query(`INSERT INTO gm_runtime_config(config_key,config_value,value_type,category,mode,enabled,description,updated_at)
      VALUES($1,$2,'JSON','SPECIAL','AUTO',TRUE,'SPECIAL 명시적 최말단 카테고리 허용목록 (빈 목록=중지)',now())
      ON CONFLICT(config_key) DO UPDATE SET config_value=EXCLUDED.config_value,value_type=EXCLUDED.value_type,
        category=EXCLUDED.category,mode=EXCLUDED.mode,enabled=TRUE,description=EXCLUDED.description,updated_at=now()`,
      [SPECIAL_LEAF_KEY,JSON.stringify(selected)]);
    ok(res,{selected_count:selected.length});
  }catch(e){fail(res,500,'special leaf scope save failed',{detail:String(e&&e.message||e)});}
});

// Manual version stamps are independent from UI dictionary/category pack publishers.
// gm_v1 is deliberately a shadow value: do not modify the live gm_v1 config.
const MANUAL_VERSION_KEYS=Object.freeze({gm_v1:'gm_v1_builder_pending',gm_v2:'gm_v2',gm_v3:'gm_v3',ui_dictionary:'gm_builder_manual_ui_dictionary',category_base:'gm_builder_manual_category_base',category_delta:'gm_builder_manual_category_delta'});
const LIVE_VERSION_KEYS=Object.freeze({gm_v1:'gm_v1',gm_v2:'gm_v2',gm_v3:'gm_v3',ui_dictionary:'gm_ui_dictionary_auto_version',category_base:'category_pack_base_started_at',category_delta:'category_pack_last_updated_at'});
function versionStampKst(){
  const p=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Seoul',year:'2-digit',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date());
  const get=k=>(p.find(x=>x.type===k)||{}).value||'';
  return get('year')+get('month')+get('day')+'_'+get('hour')+get('minute');
}
router.get('/api/gm/builder/config/version-control',async(req,res)=>{
  const db=dbFrom(req);
  try{
    const q=await db.query(`SELECT config_key,config_value,updated_at FROM gm_runtime_config WHERE config_key=ANY($1::text[])`,[[...new Set([...Object.values(MANUAL_VERSION_KEYS),...Object.values(LIVE_VERSION_KEYS)])]]);
    const byKey=new Map(q.rows.map(x=>[x.config_key,x]));const versions={};
    for(const [name,key] of Object.entries(MANUAL_VERSION_KEYS)){
      const x=byKey.get(key);versions[name]={value:x?x.config_value:null,live_value:(byKey.get(LIVE_VERSION_KEYS[name])||{}).config_value||null,updated_at:x?x.updated_at:null,connected:name==='gm_v2'||name==='gm_v3'};
    }
    res.set('Cache-Control','no-store');ok(res,{versions});
  }catch(e){fail(res,500,'version control read failed',{detail:String(e&&e.message||e)});}
});
router.post('/api/gm/builder/config/version-control/:name',async(req,res)=>{
  const name=String(req.params.name||'');const key=MANUAL_VERSION_KEYS[name];
  if(!key)return fail(res,400,'invalid version name');
  const db=dbFrom(req),stamp=versionStampKst();
  try{
    const q=await db.query(`INSERT INTO gm_runtime_config(config_key,config_value,value_type,category,mode,enabled,description,updated_at)
      VALUES($1,$2,'VERSION','SYSTEM','MANUAL',TRUE,$3,now())
      ON CONFLICT(config_key) DO UPDATE SET config_value=EXCLUDED.config_value,value_type='VERSION',mode='MANUAL',updated_at=now()
      WHERE gm_runtime_config.config_value IS DISTINCT FROM EXCLUDED.config_value
      RETURNING config_value,updated_at`,[key,stamp,name==='gm_v1'?'Builder manual reserve only; NOT connected to running gm_v1':(name==='gm_v2'||name==='gm_v3')?'Builder administrator manual version':'Builder release approval stamp only; never overwrites published JSON token']);
    if(!q.rows.length)return fail(res,409,'VERSION_ALREADY_CURRENT_MINUTE');
    res.set('Cache-Control','no-store');ok(res,{name,value:stamp,connected:name==='gm_v2'||name==='gm_v3'});
  }catch(e){fail(res,500,'version control update failed',{detail:String(e&&e.message||e)});}
});
router.post('/api/gm/builder/config/gm-v2/next',(_req,res)=>fail(res,410,'Use version-control/gm_v2 with administrator reauthentication'));
// Builder requests are authenticated by the existing admin session middleware.
for(const action of ['claim','settle','heartbeat','release']){
  router.post('/api/gm/builder/config/product-translation-dynamic/'+action,async(req,res)=>{
    try{
      const pool=dbFrom(req);
      const controller=new AbortController();
      if(action==='claim')res.once('close',()=>controller.abort());
      const result=await require('../../services/product/dynamic_translation')[action](pool,
        {...req.body,internal:false},controller.signal);
      if(controller.signal.aborted)return;
      if(result.invalid)return fail(res,400,'INVALID_DYNAMIC_WORK');
      return ok(res,result);
    }catch(error){
      console.warn('[GM_DYNAMIC_BUILDER]',error.code||error.name);
      return fail(res,503,'DYNAMIC_UNAVAILABLE');
    }
  });
}
module.exports=router;
