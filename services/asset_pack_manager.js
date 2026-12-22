'use strict';
/* GM_ASSET_PACK_MANAGER_V008_TEMP_STARTUP_REHYDRATE
 * Category client sync contract:
 *   base_started_at : YYYYMMDD_HHMM of current base
 *   last_updated_at : YYYYMMDD_HHMM of latest published cumulative delta
 */
const storage=require('./pack_storage');
const fs=require('fs');
const path=require('path');
const os=require('os');
const {Worker}=require('worker_threads');
const LANGS=['kr','en','vi','zh','ja','tw','th','uz','ne','km','id','tl','mn','my','kk','si','ru','bn','ur','lo','hi','tr','fa','es','fr'];
const COL={kr:'name_ko',en:'name_en',vi:'name_vi',zh:'name_zh',ja:'name_ja',tw:'name_tw',th:'name_th',uz:'name_uz',ne:'name_ne',km:'name_km',id:'name_id',tl:'name_tl',mn:'name_mn',my:'name_my',kk:'name_kk',si:'name_si',ru:'name_ru',bn:'name_bn',ur:'name_ur',lo:'name_lo',hi:'name_hi',tr:'name_tr',fa:'name_fa',es:'name_es',fr:'name_fr'};
// Category packs are runtime-generated assets. Never write them under /app/public.
// Cloudtype deploy image may expose /app as read-only. Keep category packs in one
// dedicated writable folder. GM_CATEGORY_PACK_ROOT can point at a mounted/persistent
// volume; otherwise use the container temp area so generation works immediately.
const CATEGORY_ROOT=path.resolve(process.env.GM_CATEGORY_PACK_ROOT || path.join(os.tmpdir(),'glomart-category-pack'));
const UI_ROOT=path.join(__dirname,'..','public','data','gm-assets','ui');
const PRIVATE_ROOT=path.join(CATEGORY_ROOT,'_state');
const BASE_SNAPSHOT_FILE=path.join(PRIVATE_ROOT,'category_base_snapshot.json');
let poolRef=null,timer=null,pumping=false,rehydrating=false,startupPromise=null;
// GM_CATEGORY_PACK_RETRY_V001: a failed boot restore must not poison later requests.
let retryAfter=0;
let lastState={state:'IDLE',running:false,last_error:'',last_run_at:null,last_result:null,rehydrate_state:'IDLE',rehydrate_at:null,rehydrate_result:null};
function s(v){return String(v==null?'':v).trim();}
function n(v,d=0){const x=Number(v);return Number.isFinite(x)?Math.trunc(x):d;}
function mkdirp(p){fs.mkdirSync(p,{recursive:true});}
function compressed(file){return file===BASE_SNAPSHOT_FILE||['base','delta','_prepared'].includes(path.relative(CATEGORY_ROOT,file).split(path.sep)[0]);}
function writeJson(file,obj){if(compressed(file))return storage.write(file,obj);mkdirp(path.dirname(file));const tmp=file+'.tmp';fs.writeFileSync(tmp,JSON.stringify(obj),'utf8');fs.renameSync(tmp,file);}
function readJson(file,fallback){try{if(compressed(file))return storage.read(file);return JSON.parse(fs.readFileSync(file,'utf8'));}catch(_e){return fallback;}}
function kstParts(){const d=new Date(Date.now()+9*60*60*1000);const yy=String(d.getUTCFullYear()),mo=String(d.getUTCMonth()+1).padStart(2,'0'),da=String(d.getUTCDate()).padStart(2,'0'),hh=String(d.getUTCHours()).padStart(2,'0'),mi=String(d.getUTCMinutes()).padStart(2,'0');return {token:yy+mo+da+'_'+hh+mi,hhmm:hh+':'+mi,iso:new Date().toISOString()};}
function inWindow(now,start,end){if(start===end)return true;if(start<end)return now>=start&&now<end;return now>=start||now<end;}
async function ensureDefaults(db){
  const rows=[
    ['asset_pack_background_mode','AUTO','STRING','ASSET','AUTO','정적 자산팩 자동 생성: OFF/AUTO/ON'],
    ['asset_pack_auto_start','00:00','STRING','ASSET','AUTO','카테고리/UI 사전 자동 생성 시작시간 KST'],
    ['asset_pack_auto_end','08:00','STRING','ASSET','AUTO','카테고리/UI 사전 자동 생성 종료시간 KST'],
    ['category_pack_base_target','1','VERSION','ASSET','FIXED','카테고리 기준본 내부 순번(legacy 호환)'],
    ['category_pack_base_published','0','VERSION','ASSET','FIXED','카테고리 기준본 배포 내부 순번(legacy 호환)'],
    ['category_pack_delta_target','0','VERSION','ASSET','FIXED','카테고리 누적본 내부 순번(legacy 호환)'],
    ['category_pack_delta_published','0','VERSION','ASSET','FIXED','카테고리 누적본 배포 내부 순번(legacy 호환)'],
    ['category_pack_base_started_at','','STRING','ASSET','FIXED','카테고리 기준본 시작시각 YYYYMMDD_HHMM'],
    ['category_pack_last_updated_at','','STRING','ASSET','FIXED','카테고리 최종 업데이트시각 YYYYMMDD_HHMM'],
    ['ui_dictionary_target','1','VERSION','ASSET','FIXED','관리자가 요청한 UI 사전 배포 버전'],
    ['ui_dictionary_published','0','VERSION','ASSET','FIXED','실제 생성 완료된 UI 사전 배포 버전']
  ];
  for(const x of rows){await db.query(`INSERT INTO gm_runtime_config(config_key,config_value,value_type,category,mode,enabled,description,updated_at) VALUES($1,$2,$3,$4,$5,TRUE,$6,now()) ON CONFLICT(config_key) DO NOTHING`,x);}
}
async function versionState(db){const c=await config(db),meta=categoryMeta(),base=s(c.category_pack_base_started_at||meta.base_started_at),updated=s(c.category_pack_last_updated_at||meta.last_updated_at||base);let baseCount=0,lastDeltaCount=0;try{if(base){const bp=readJson(path.join(CATEGORY_ROOT,'base',base,'kr.json'),null);baseCount=n(bp&&bp.count,0);}if(base&&updated&&updated!==(meta.download_base||base)){const dp=readJson(path.join(CATEGORY_ROOT,'delta',updated,'kr.json'),null);lastDeltaCount=n(dp&&dp.count,0);}}catch(_e){}return {base_started_at:base,last_updated_at:updated,base_category_count:baseCount,last_delta_count:lastDeltaCount};}
async function pendingRows(db,limit=200){try{const r=await db.query(`SELECT pending_id,gm_code,change_kind,source_mall,cp_code,parent_gm_code,parent_cp_code,name_ko,depth,status,first_seen_at,last_seen_at,published_at FROM gm_category_pack_pending ORDER BY CASE status WHEN 'PENDING' THEN 0 ELSE 1 END,last_seen_at DESC LIMIT $1`,[Math.max(1,Math.min(1000,n(limit,200)))]);return r.rows||[];}catch(e){if(e&&e.code==='42P01')return [];throw e;}}
async function pendingCount(db){try{const r=await db.query(`SELECT count(*)::int AS c FROM gm_category_pack_pending WHERE status='PENDING'`);return n(r.rows[0]&&r.rows[0].c);}catch(e){if(e&&e.code==='42P01')return 0;throw e;}}
async function config(db){await ensureDefaults(db);const r=await db.query(`SELECT config_key,config_value FROM gm_runtime_config WHERE config_key LIKE 'asset_pack_%' OR config_key LIKE 'category_pack_%' OR config_key LIKE 'ui_dictionary_%'`);const m={};for(const x of r.rows)m[x.config_key]=s(x.config_value);return m;}
async function setConfig(db,key,value){await db.query(`UPDATE gm_runtime_config SET config_value=$2,updated_at=now() WHERE config_key=$1`,[key,String(value)]);}
function parentCode(code,depth){const a=s(code).toUpperCase().split('-');if(depth<=0||!a.length)return '';for(let i=depth;i<a.length;i++)a[i]='0'.repeat(Math.max(1,String(a[i]||'').length));return a.join('-');}
function rowCore(r){const code=s(r.gm_code).toUpperCase(),depth=n(r.depth);return {gm_code:code,parent_code:parentCode(code,depth),depth,leaf_yn:s(r.leaf_yn).toUpperCase()||'N',display_yn:s(r.display_yn).toUpperCase()||'Y',sort_order:n(r.sort_order),keyword:s(r.keyword)||s(r.keyword_seed)||s(r.name_ko),name_ko:s(r.name_ko)};}
function localized(r,lang){const core=rowCore(r),col=COL[lang]||'name_ko';return Object.assign(core,{name:s(r[col])||s(r.name_ko)});}
function signature(r){const o={};for(const k of ['gm_code','depth','leaf_yn','display_yn','sort_order','keyword','keyword_seed','name_ko',...Object.values(COL)])o[k]=r[k]==null?'':r[k];return crypto.createHash("sha256").update(JSON.stringify(o)).digest("hex");}
async function categoryRows(db){const cols=['gm_code','depth','leaf_yn','display_yn','sort_order','keyword','keyword_seed','name_ko',...Array.from(new Set(Object.values(COL)))];const q=await db.query(`SELECT ${cols.join(',')} FROM gm_category WHERE COALESCE(display_yn,'Y')='Y' ORDER BY depth,COALESCE(sort_order,2147483647),category_id`);return q.rows||[];}
function hnswFile(token){return path.join(CATEGORY_ROOT,'hnsw',token,'index.json');}
function buildHnswInWorker(rows,token,legacyV){
  return new Promise((resolve,reject)=>{
    const workerFile=path.join(__dirname,'category_pack_rehydrate_worker.js');
    const worker=new Worker(workerFile,{workerData:{rows,token,legacyV,root:CATEGORY_ROOT}});
    let settled=false;
    worker.once('message',(msg)=>{settled=true;if(msg&&msg.ok)resolve(msg.result||{});else reject(new Error(msg&&msg.error||'CATEGORY_HNSW_WORKER_FAILED'));});
    worker.once('error',(e)=>{if(!settled)reject(e);});
    worker.once('exit',(code)=>{if(!settled&&code!==0)reject(new Error('CATEGORY_HNSW_WORKER_EXIT_'+code));});
  });
}
async function rehydratePublishedPack(db){
  const started=Date.now();
  lastState.rehydrate_state='RUNNING';lastState.rehydrate_at=new Date().toISOString();lastState.rehydrate_result=null;
  await ensureDefaults(db);
  const c=await config(db);
  const base=s(c.category_pack_base_started_at),updated=s(c.category_pack_last_updated_at)||base;
  if(!base){
    const out={state:'WAIT_BUILDER_BASE',reason:'NO_PUBLISHED_VERSION',root:CATEGORY_ROOT};
    lastState.rehydrate_state=out.state;lastState.rehydrate_result=out;
    console.log('[GM_CATEGORY_PACK_REHYDRATE_SKIP]',JSON.stringify(out));
    return out;
  }
  if(!/^\d{8}_\d{4}$/.test(base)||!/^\d{8}_\d{4}$/.test(updated))throw new Error('CATEGORY_PACK_REHYDRATE_INVALID_VERSION');
  try{
    const hit=await storage.restore(db,CATEGORY_ROOT,base,updated,n(c.category_pack_base_published,0),n(c.category_pack_delta_published,0),LANGS);
    if(hit){
      const out={state:'READY',source:'ARCHIVE',count:hit.count,base_started_at:base,last_updated_at:updated,elapsed_ms:Date.now()-started};
      lastState.rehydrate_state='READY';lastState.rehydrate_result=out;
      console.log('[GM_CATEGORY_PACK_ARCHIVE_HIT]',JSON.stringify(out));
      return out;
    }
  }catch(e){console.error('[GM_CATEGORY_PACK_ARCHIVE_READ]',e.message);}
  // First upgrade: the historical base is unavailable. Use the complete current
  // snapshot as the client baseline, preserving the builder's publication keys.
  const rows=await categoryRows(db),legacyV=n(c.category_pack_base_published,0);
  const targetDir=path.join(CATEGORY_ROOT,'base',base);
  for(const lang of LANGS){
    const pack={type:'base',base_started_at:updated,last_updated_at:updated,legacy_version:legacyV,lang,count:rows.length,rehydrated:true,items:rows.map(r=>localized(r,lang))};
    writeJson(path.join(targetDir,lang+'.json'),pack);
  }
  const check=verifyPack('base',base,rows.length);
  if(!check.ok)throw new Error('CATEGORY_REHYDRATE_BASE_VERIFY_FAILED '+JSON.stringify(check));
  const snap={download_base:updated,base_started_at:base,legacy_version:legacyV,rows:{}};
  for(const r of rows)snap.rows[s(r.gm_code).toUpperCase()]={sig:signature(r)};
  const hnsw=await buildHnswInWorker(rows,updated,n(c.category_pack_delta_published,0)||legacyV);
  if(!fs.existsSync(hnswFile(updated)+'.gz'))throw new Error('CATEGORY_REHYDRATE_HNSW_MISSING');
  const deltaCount=0;
  if(updated!==base){
    const deleted=[];
    try{
      const q=await db.query(`SELECT gm_code FROM gm_category_pack_pending WHERE UPPER(change_kind) IN ('DELETE','DELETED','REMOVE','REMOVED') AND status='PUBLISHED'`);
      const live=new Set(rows.map(r=>s(r.gm_code).toUpperCase()));
      for(const x of q.rows||[]){const code=s(x.gm_code).toUpperCase();if(code&&!live.has(code))deleted.push(code);}
    }catch(e){if(!(e&&e.code==='42P01'))throw e;}
    snap.legacy_deleted=deleted;
  }
  writeJson(BASE_SNAPSHOT_FILE,snap);
  const meta={download_base:updated,delta_count:deltaCount,base_started_at:base,last_updated_at:updated,hnsw_version:updated,hnsw_count:n(hnsw.count,0),count:rows.length,base_version:legacyV,delta_versions:updated!==base?[n(c.category_pack_delta_published,0)].filter(x=>x>0):[],updated_at:new Date().toISOString(),languages:LANGS,base_files:check.ready,delta_files:0,rehydrated:true};
  try{await storage.save(db,CATEGORY_ROOT,meta);meta.archived=true;}
  catch(e){console.error('[GM_CATEGORY_PACK_ARCHIVE_WRITE]',e.message);}
  writeJson(path.join(CATEGORY_ROOT,'meta.json'),meta);
  const out={state:'READY',source:meta.archived?'ARCHIVE_SAVED':'TEMP',base_started_at:base,last_updated_at:updated,count:rows.length,delta_count:deltaCount,hnsw_count:n(hnsw.count,0),elapsed_ms:Date.now()-started,db_version_unchanged:true};
  lastState.rehydrate_state='READY';lastState.rehydrate_result=out;
  console.log('[GM_CATEGORY_PACK_REHYDRATE_DONE]',JSON.stringify(out));
  return out;
}
function categoryMeta(){return readJson(path.join(CATEGORY_ROOT,'meta.json'),{base_started_at:'',last_updated_at:'',base_version:0,delta_versions:[],updated_at:null,languages:LANGS});}
function packFiles(kind,token){const root=path.join(CATEGORY_ROOT,kind,token);return LANGS.map(lang=>path.join(root,lang+'.json'));}
function verifyPack(kind,token,expectedCount){const files=packFiles(kind,token),missing=[],bad=[];for(const f of files){if(!fs.existsSync(f+".gz")){missing.push(path.basename(f));continue;}const j=readJson(f,null);if(!j||!Array.isArray(j.items)||n(j.count,-1)!==n(expectedCount,-2))bad.push(path.basename(f));}return {ok:missing.length===0&&bad.length===0,total:LANGS.length,ready:LANGS.length-missing.length-bad.length,missing,bad};}
function categoryFileState(){const meta=categoryMeta(),base=s(meta.base_started_at),updated=s(meta.last_updated_at),baseCheck=base?verifyPack('base',base,n(readJson(path.join(CATEGORY_ROOT,'base',base,'kr.json'),{}).count,0)):{ok:false,total:LANGS.length,ready:0,missing:LANGS.map(x=>x+'.json'),bad:[]};let deltaCheck={ok:true,total:0,ready:0,missing:[],bad:[]};if(base&&updated&&updated!==(meta.download_base||base)){const kr=readJson(path.join(CATEGORY_ROOT,'delta',updated,'kr.json'),{});deltaCheck=verifyPack('delta',updated,n(kr.count,0));}return {base_started_at:base,last_updated_at:updated,base_files:baseCheck,delta_files:deltaCheck};}
// GM_MANUAL_ASSET_VERSION_V001: prepare 25 private JSONs, never touch published metadata.
const crypto=require('crypto');
function draftFile(kind){return path.join(PRIVATE_ROOT,'manual_'+kind+'_draft.json');}
// Reverts and removals of newly added codes must reach clients that skipped releases.
function cumulativeChanges(rows,snap){
  const current=new Map(rows.map(r=>[s(r.gm_code).toUpperCase(),r]));
  const touched=new Set();
  const m=categoryMeta();
  if(m.base_started_at!==snap.base_started_at)throw Error('CATEGORY_BASE_MISMATCH');
  if(m.last_updated_at!==(snap.download_base||snap.base_started_at)){
    const prev=readJson(path.join(CATEGORY_ROOT,'delta',m.last_updated_at,'kr.json'),null);
    if(!prev||prev.count!==prev.items.length)throw Error('CATEGORY_DELTA_CHAIN_MISSING');
    for(const x of prev.items)touched.add(x.op==='delete'?x.gm_code:x.item.gm_code);
  }
  for(const [code,r] of current)if(snap.rows[code]?.sig!==signature(r))touched.add(code);
  for(const code of Object.keys(snap.rows))if(!current.has(code))touched.add(code);
  return Array.from(touched,code=>current.has(code)?{op:'upsert',row:current.get(code)}:{op:'delete',gm_code:code});
}
async function categoryDraft(db,kind){
 const rows=await categoryRows(db);
 const srcHash=crypto.createHash('sha256').update(JSON.stringify(rows)).digest('hex');
 const snap=kind==='delta'?readJson(BASE_SNAPSHOT_FILE,null):null;
 if(kind==='delta'&&(!snap||!snap.rows)){const e=new Error('CATEGORY_BASE_NOT_READY');e.code='BASE_NOT_READY';throw e;}
 const baseToken=kind==='delta'?s(snap.base_started_at):'';
 const changes=kind==='delta'?cumulativeChanges(rows,snap):[];
 const count=kind==='base'?rows.length:changes.length;
 const draftToken='prepared_'+srcHash.slice(0,24);
 const dir=path.join(CATEGORY_ROOT,'_prepared',kind,draftToken);
 for(const lang of LANGS){
   const items=kind==='base'?rows.map(r=>localized(r,lang)):changes.map(x=>x.op==='delete'?{op:'delete',gm_code:x.gm_code}:{op:'upsert',item:localized(x.row,lang)});
   writeJson(path.join(dir,lang+'.json'),{type:kind,prepared:true,lang,count,items,base_started_at:baseToken});
 }
 if(!LANGS.every(lang=>{const p=readJson(path.join(dir,lang+'.json'),null);return p&&p.count===count&&p.items.length===count;})){const e=new Error('CATEGORY_PREPARED_VERIFY_FAILED');e.code='PACK_VERIFY';throw e;}
 const draft={kind,hash:srcHash,base_started_at:baseToken,token:draftToken,count,ready:LANGS.length};
 writeJson(draftFile(kind),draft);
 console.log('[GM_CATEGORY_DRAFT_READY]',JSON.stringify({kind,count,languages:LANGS.length,public_version_unchanged:true}));
 return {kind,state:'PREPARED',count,files_ready:LANGS.length,version_unchanged:true};
}
async function assertCategoryDraft(db,kind){
 const d=readJson(draftFile(kind),null);
 if(!d||d.kind!==kind){const e=new Error('CATEGORY_JSON_PREPARE_REQUIRED');e.code='PREPARE_REQUIRED';throw e;}
 const rows=await categoryRows(db);
 const hash=crypto.createHash('sha256').update(JSON.stringify(rows)).digest('hex');
 if(d.hash!==hash){const e=new Error('CATEGORY_SOURCE_CHANGED_REPREPARE_REQUIRED');e.code='PREPARE_REQUIRED';throw e;}
 if(kind==='delta'){
   const snap=readJson(BASE_SNAPSHOT_FILE,null);
   if(!snap||d.base_started_at!==s(snap.base_started_at)){const e=new Error('CATEGORY_BASE_CHANGED_REPREPARE_REQUIRED');e.code='PREPARE_REQUIRED';throw e;}
 }
 const dir=path.join(CATEGORY_ROOT,'_prepared',kind,d.token);
 if(!LANGS.every(lang=>{const p=readJson(path.join(dir,lang+'.json'),null);return p&&p.lang===lang&&p.count===d.count&&Array.isArray(p.items)&&p.items.length===d.count;})){
   const e=new Error('CATEGORY_PREPARED_FILES_MISSING');e.code='PREPARE_REQUIRED';throw e;
 }
 return d;
}
// Read-only comparison for legacy combined UI finalization. No publication here.
async function publishedCategoryMatches(db){
 const v=await versionState(db),base=v.base_started_at,updated=v.last_updated_at;
 if(!base||!updated)return false;
 const f=categoryFileState();if(!f.base_files.ok||!f.delta_files.ok||f.base_started_at!==base||f.last_updated_at!==updated)return false;
 const rows=await categoryRows(db);
 for(const lang of LANGS){
  const b=readJson(path.join(CATEGORY_ROOT,'base',base,lang+'.json'),null);if(!b||!Array.isArray(b.items))return false;
  const map=new Map(b.items.map(x=>[x.gm_code,x]));
  if(updated!==(categoryMeta().download_base||base)){const d=readJson(path.join(CATEGORY_ROOT,'delta',updated,lang+'.json'),null);if(!d||!Array.isArray(d.items))return false;for(const x of d.items){if(x.op==='delete')map.delete(x.gm_code);else if(x.op==='upsert'&&x.item)map.set(x.item.gm_code,x.item);else return false;}}
  if(map.size!==rows.length||rows.some(r=>{const x=localized(r,lang);return JSON.stringify(map.get(x.gm_code))!==JSON.stringify(x);}))return false;
 }
 return true;
}
async function publishBase(db,version){
  const rows=await categoryRows(db),legacyV=n(version),tm=kstParts(),baseToken=tm.token;
  const targetDir=path.join(CATEGORY_ROOT,'base',baseToken);
  if(fs.existsSync(targetDir)){const e=new Error('CATEGORY_BASE_ALREADY_EXISTS_THIS_MINUTE');e.code='SAME_MINUTE';throw e;}
  for(const lang of LANGS){
    const pack={type:'base',base_started_at:baseToken,last_updated_at:baseToken,legacy_version:legacyV,lang,count:rows.length,items:rows.map(r=>localized(r,lang))};
    writeJson(path.join(targetDir,lang+'.json'),pack);
  }
  const check=verifyPack('base',baseToken,rows.length);
  if(!check.ok){const e=new Error('CATEGORY_BASE_25LANG_VERIFY_FAILED '+JSON.stringify(check));e.code='PACK_VERIFY';throw e;}
  const snap={base_started_at:baseToken,legacy_version:legacyV,rows:{}};
  for(const r of rows)snap.rows[s(r.gm_code).toUpperCase()]={sig:signature(r)};
  const packedSnapshot=require("zlib").gzipSync(JSON.stringify(snap));
  const hnsw=await buildHnswInWorker(rows,baseToken,legacyV);
  const releaseMeta={hnsw_version:baseToken,hnsw_count:hnsw.count,base_started_at:baseToken,last_updated_at:baseToken,base_version:legacyV,delta_versions:[],count:rows.length,updated_at:tm.iso,languages:LANGS,base_files:check.ready};
  await storage.save(db,CATEGORY_ROOT,releaseMeta,async client=>{
    await setConfig(client,'category_pack_base_started_at',baseToken);
    await setConfig(client,'category_pack_last_updated_at',baseToken);
    await setConfig(client,'category_pack_base_published',legacyV);
    const pending=await client.query("SELECT to_regclass('gm_category_pack_pending') AS t");
  if(pending.rows[0]?.t)await client.query("UPDATE gm_category_pack_pending SET status='PUBLISHED',published_at=now(),updated_at=now() WHERE status='PENDING'");
  },packedSnapshot);
  storage.atomic(BASE_SNAPSHOT_FILE+'.gz',packedSnapshot);
  writeJson(path.join(CATEGORY_ROOT,'meta.json'),releaseMeta);
  return {kind:'category_base',base_started_at:baseToken,last_updated_at:baseToken,version:legacyV,count:rows.length,languages:LANGS.length,files_ready:check.ready};
}
async function publishDelta(db,version){
  const current=await categoryRows(db),snap=readJson(BASE_SNAPSHOT_FILE,null),legacyV=n(version),tm=kstParts();
  if(!snap||!snap.rows||!s(snap.base_started_at)){const e=new Error('CATEGORY_BASE_NOT_READY');e.code='BASE_NOT_READY';throw e;}
  const c0=await config(db),vs={base_started_at:s(c0.category_pack_base_started_at),last_updated_at:s(c0.category_pack_last_updated_at)};
  const changes=cumulativeChanges(current,snap);
  const sourceHash=crypto.createHash('sha256').update(JSON.stringify(current)).digest('hex');
  if(categoryMeta().sourceHash===sourceHash)changes.length=0;
  if(!changes.length)return {kind:'category_delta',state:'NO_CHANGES',base_started_at:s(snap.base_started_at),last_updated_at:s(vs.last_updated_at)||s(snap.base_started_at),version:n(c0.category_pack_delta_published,0),count:0,languages:LANGS.length,files_ready:0};
  const baseToken0=s(snap.base_started_at)||s(vs.base_started_at);if(tm.token===baseToken0||tm.token===s(vs.last_updated_at)){const e=new Error('CATEGORY_PACK_SAME_MINUTE_PUBLISH_BLOCKED');e.code='SAME_MINUTE';throw e;}
  const updateToken=tm.token,baseToken=s(snap.base_started_at)||s(vs.base_started_at),targetDir=path.join(CATEGORY_ROOT,'delta',updateToken);
  if(fs.existsSync(targetDir)){const e=new Error('CATEGORY_DELTA_ALREADY_EXISTS_THIS_MINUTE');e.code='SAME_MINUTE';throw e;}
  for(const lang of LANGS){
    const items=changes.map(x=>x.op==='delete'?{op:'delete',gm_code:x.gm_code}:{op:'upsert',item:localized(x.row,lang)});
    const pack={type:'delta',base_started_at:snap.download_base||baseToken,last_updated_at:updateToken,legacy_version:legacyV,lang,count:items.length,items};
    writeJson(path.join(targetDir,lang+'.json'),pack);
  }
  const check=verifyPack('delta',updateToken,changes.length);
  if(!check.ok){const e=new Error('CATEGORY_DELTA_25LANG_VERIFY_FAILED '+JSON.stringify(check));e.code='PACK_VERIFY';throw e;}
  const meta0=categoryMeta(),ds=Array.from(new Set([...(meta0.delta_versions||[]).map(Number),legacyV])).filter(x=>x>0).sort((a,b)=>a-b);
  const hnsw=await buildHnswInWorker(current,updateToken,legacyV);
  const releaseMeta={sourceHash,download_base:snap.download_base||baseToken,delta_count:changes.length,hnsw_version:updateToken,hnsw_count:hnsw.count,base_started_at:baseToken,last_updated_at:updateToken,base_version:n(meta0.base_version||snap.legacy_version),delta_versions:ds,count:current.length,updated_at:tm.iso,languages:LANGS,base_files:LANGS.length,delta_files:check.ready};
  await storage.save(db,CATEGORY_ROOT,releaseMeta,async client=>{
    if(!s(c0.category_pack_base_started_at))await setConfig(client,'category_pack_base_started_at',baseToken);
    await setConfig(client,'category_pack_last_updated_at',updateToken);
    await setConfig(client,'category_pack_delta_published',legacyV);
    const pending=await client.query("SELECT to_regclass('gm_category_pack_pending') AS t");
  if(pending.rows[0]?.t)await client.query("UPDATE gm_category_pack_pending SET status='PUBLISHED',published_at=now(),updated_at=now() WHERE status='PENDING'");
  });
  writeJson(path.join(CATEGORY_ROOT,'meta.json'),releaseMeta);
  return {kind:'category_delta',state:'PUBLISHED',base_started_at:baseToken,last_updated_at:updateToken,version:legacyV,count:changes.length,cumulative_since_base:true,languages:LANGS.length,files_ready:check.ready};
}
async function publishUi(db,version){const q=await db.query(`SELECT gm_code AS dict_key, kr AS source_text, kr AS source_value FROM gm_ui_dictionary ORDER BY gm_code`);const items=(q.rows||[]).map(x=>({dict_key:s(x.dict_key),source_text:s(x.source_text),value:s(x.source_value)})),v=n(version);writeJson(path.join(UI_ROOT,'ko','v'+v+'.json'),{type:'ui_dictionary',lang:'ko',version:v,count:items.length,items});writeJson(path.join(UI_ROOT,'meta.json'),{version:v,updated_at:new Date().toISOString(),lang:'ko',count:items.length});await setConfig(db,'ui_dictionary_published',v);return {kind:'ui_dictionary',version:v,count:items.length};}
async function runPending(db,force=false){
  return {state:'MANUAL_VERSION_ONLY'};
  /* Legacy automatic pipeline disabled. Explicit Builder version approval uses publishBase/publishDelta.
  if(!force)return {state:'WAITING_FOR_ADMIN_RELEASE'};
  const c=await config(db),mode=s(c.asset_pack_background_mode||'AUTO').toUpperCase();if(!force){if(mode==='OFF')return {state:'OFF'};if(mode==='AUTO'&&!inWindow(kstParts().hhmm,c.asset_pack_auto_start||'00:00',c.asset_pack_auto_end||'08:00'))return {state:'AUTO_TIME_WAIT'};}
  const results=[],bt=n(c.category_pack_base_target,1),bp=n(c.category_pack_base_published,0),ut=n(c.ui_dictionary_target,1),up=n(c.ui_dictionary_published,0);let baseMade=false;
  if(bt>bp){results.push(await publishBase(db,bt));baseMade=true;}
  const pc=await pendingCount(db),c2=await config(db),dt=n(c2.category_pack_delta_target,0),dp=n(c2.category_pack_delta_published,0);
  // BASE를 만든 같은 실행에서는 DELTA를 만들지 않는다. BASE 자체가 현재 카테고리 전체를 포함한다.
  if(!baseMade&&(pc>0||dt>dp)){
    let v=dt;if(!(dt>dp)){const r=await db.query(`UPDATE gm_runtime_config SET config_value=(COALESCE(NULLIF(config_value,''),'0')::bigint+1)::text,updated_at=now() WHERE config_key='category_pack_delta_target' RETURNING config_value`);v=n(r.rows[0].config_value);}
    const dr=await publishDelta(db,v);results.push(dr);
    // 수동/자동으로 요청 순번만 올라갔지만 실제 변경이 없으면 시간 버전은 유지하고 내부 요청만 소진한다.
    if(dr&&dr.state==='NO_CHANGES'&&dt>dp)await setConfig(db,'category_pack_delta_published',dt);
  }
  if(ut>up)results.push(await publishUi(db,ut));return {state:results.length?'PUBLISHED':'NO_PENDING',results};
  */
}
async function pump(){if(!poolRef||pumping||rehydrating)return;pumping=true;lastState.running=true;try{const r=await runPending(poolRef,false);lastState.state=r.state;lastState.last_result=r;lastState.last_error='';lastState.last_run_at=new Date().toISOString();}catch(e){lastState.state='ERROR';lastState.last_error=String(e&&e.stack||e);}finally{lastState.running=false;pumping=false;}}
function ensureStarted(pool){
  if(pool)poolRef=pool;
  if(!poolRef)return Promise.resolve({state:'WAIT_DB'});
  if(startupPromise)return startupPromise;
  // Avoid repeated SQL retries while PostgreSQL DNS/network is temporarily down.
  if(Date.now()<retryAfter)return Promise.resolve({state:'RETRY_BACKOFF'});
  rehydrating=true;
  startupPromise=rehydratePublishedPack(poolRef).catch(e=>{
    lastState.rehydrate_state='ERROR';lastState.last_error=String(e&&e.stack||e);
    retryAfter=Date.now()+5000;
    startupPromise=null; // Failure must not permanently block next restore attempt.
    console.error('[GM_CATEGORY_PACK_REHYDRATE_ERROR]',lastState.last_error);throw e;
  }).finally(()=>{rehydrating=false;});
  // Manual category release only: no server-deploy or scheduled publication.
  return startupPromise;
}
function status(){return Object.assign({},lastState);}
module.exports={LANGS,ensureDefaults,versionState,pendingRows,pendingCount,config,status,ensureStarted,rehydratePublishedPack,runPending,categoryDraft,assertCategoryDraft,publishedCategoryMatches,publishBase,publishDelta,publishUi,categoryMeta,categoryFileState,verifyPack,paths:{CATEGORY_ROOT,UI_ROOT}};
