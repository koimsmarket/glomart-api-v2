'use strict';
// GM_UI_DICTIONARY_AUTO_V002: runtime-discovered UI phrases only.
// Publication uses a DB-stored content fingerprint; no version churn on repeated visits.
const crypto=require('crypto');
const fs=require('fs');
const path=require('path');
const storage=require('../../pack_storage');
const os=require('os');
const zlib=require('zlib');
// Same writable-temp policy as category packs; never write into /app/public.
const ROOT=path.resolve(process.env.GM_UI_AUTO_PACK_ROOT || path.join(os.tmpdir(),'glomart-ui-dictionary-auto'));
function atomicJSON(file,data){fs.mkdirSync(path.dirname(file),{recursive:true});const tmp=file+'.'+process.pid+'.tmp';fs.writeFileSync(tmp,JSON.stringify(data),'utf8');fs.renameSync(tmp,file);}
function diskPack(lang,version){const file=path.join(ROOT,version,lang+'.json');try{const o=storage.read(file);return o&&o.version===version&&o.lang===lang?o:null;}catch(_){return null;}}
function materialize(version,hash,packs){for(const lang of LANGS)storage.write(path.join(ROOT,version,lang+'.json'),packs[lang]);atomicJSON(path.join(ROOT,'meta.json'),{ok:true,version,hash,languages:LANGS,count:packs.kr.count});}
// GM_UI_PREPARE_V006: build current DB JSON into private temp workspace only.
// This is NOT a public release; neither public version nor content hash is written.
async function prepareDraft(db){
 const rows=await snapshot(db),hash=fingerprint(rows),token='prepared_'+hash.slice(0,24);
 const packs=packSet(rows,token);
 if(!validPackSet(packs,token))throw Error('UI_PREPARE_25_LANGUAGE_VERIFY_FAILED');
 const dir=path.join(ROOT,'_prepared',token);
 for(const lang of LANGS)atomicJSON(path.join(dir,lang+'.json'),packs[lang]);
 const check={};
 if(!LANGS.every(lang=>{try{check[lang]=JSON.parse(fs.readFileSync(path.join(dir,lang+'.json'),'utf8'));return !!check[lang];}catch(_){return false;}})||!validPackSet(check,token))
  throw Error('UI_PREPARE_FILES_NOT_VERIFIED');
 atomicJSON(path.join(ROOT,'_prepared','meta.json'),{ready:true,hash,token,count:rows.length,languages:LANGS.length});
 console.log('[GM_UI_PREPARED_V006]',JSON.stringify({count:rows.length,languages:LANGS.length,public_version_unchanged:true}));
 return {ready:true,count:rows.length};
}


const ui=require('./ui_dictionary_v2');
const {LANGS}=ui;
const KEY='gm_ui_dictionary_auto_version';
const HASH='gm_ui_dictionary_auto_hash';
// Durable last-known-good pack: survives ephemeral disk loss and new DB captures.
const SNAPSHOT='gm_ui_dictionary_auto_published_snapshot_v1';
let timer=null, running=false, pendingDb=null;
function versionNow(){
 const d=new Date(Date.now()+9*3600000), p=n=>String(n).padStart(2,'0');
 return 'gm_v2_'+p(d.getUTCFullYear()%100)+p(d.getUTCMonth()+1)+p(d.getUTCDate())+'_'+p(d.getUTCHours())+p(d.getUTCMinutes());
}
async function read(db,key){const r=await db.query('SELECT config_value FROM gm_runtime_config WHERE config_key=$1',[key]);return r.rows.length?String(r.rows[0].config_value||''):'';}
async function set(db,key,value){await db.query(`INSERT INTO gm_runtime_config(config_key,config_value,value_type,category,mode,enabled,description,updated_at)
 VALUES($1,$2,'STRING','ASSET','AUTO',TRUE,'UI auto dictionary generated version',now())
 ON CONFLICT(config_key) DO UPDATE SET config_value=EXCLUDED.config_value,updated_at=now()`,[key,value]);}
async function snapshot(db){
 const r=await db.query(`SELECT gm_code,kr,${LANGS.filter(x=>x!=='kr').join(',')} FROM gm_ui_dictionary WHERE active_yn='Y' ORDER BY gm_code`);
 return r.rows||[];
}
// Include the JSON contract in the fingerprint: V017's filtered packs require one new release.
// Subsequent deployments reuse the same hash/version unless dictionary content changes.
function fingerprint(rows){return crypto.createHash('sha256').update('aligned_kr_fallback_v1|').update(JSON.stringify(rows.map(x=>LANGS.map(l=>l==='kr'?[x.gm_code,x.kr]:x[l])))).digest('hex');}
let published=null;
function packSet(rows,version){
 const packs={};for(const lang of LANGS)packs[lang]={type:'ui_dictionary',lang,version,count:rows.length,items:rows.map(x=>({dict_key:x.gm_code,source_text:x.kr,value:lang==='kr'?x.kr:(x[lang]||x.kr)}))};
 return packs;
}

async function savedPackSet(db,version,hash){
 try{
  const raw=await read(db,SNAPSHOT);if(!raw)return null;
  const obj=JSON.parse(zlib.gunzipSync(Buffer.from(raw,'base64')).toString('utf8'));
  if(!obj||obj.version!==version||obj.hash!==hash||!Array.isArray(obj.rows))return null;
  if(fingerprint(obj.rows)!==hash)return null;
  return packSet(obj.rows,version);
 }catch(e){console.warn('[GM_UI_PACK_SNAPSHOT_READ_ERROR]',String(e.message||e));return null;}
}
function validPackSet(packs,version){
 if(!packs||!LANGS.every(l=>packs[l]&&packs[l].version===version&&packs[l].lang===l&&Array.isArray(packs[l].items)))return false;
 const ko=packs.kr.items;
 const keys=ko.map(x=>String(x.dict_key||''));
 if(new Set(keys).size!==keys.length)return false;
 return LANGS.every(l=>packs[l].count===ko.length&&packs[l].items.length===ko.length&&packs[l].items.every((x,i)=>String(x.dict_key||'')===keys[i]&&String(x.source_text||'')===String(ko[i].source_text||'')));
}

function rowsFromPacks(packs){
 const ko=packs.kr.items;
 return ko.map((item,i)=>{
  const row={gm_code:item.dict_key,kr:item.source_text};
  for(const lang of LANGS){if(lang!=='kr')row[lang]=packs[lang].items[i].value;}
  return row;
 });
}
async function persistLegacySnapshot(db,version,hash,packs){
 // Upgrade an existing on-disk legacy release without rewriting its published version.
 // Only byte-identical source data (as proven by the historical fingerprint) qualifies.
 if(!validPackSet(packs,version)||!LANGS.every(l=>packs[l].items.length===packs.kr.items.length))return false;
 const rows=rowsFromPacks(packs);
 if(fingerprint(rows)!==hash)return false;
 const compressed=zlib.gzipSync(Buffer.from(JSON.stringify({version,hash,rows}),'utf8')).toString('base64');
 await set(db,SNAPSHOT,compressed);
 console.log('[GM_UI_PACK_LEGACY_SNAPSHOT_SAVED]',JSON.stringify({version,count:rows.length}));
 return true;
}
async function restorePublished(db,version,hash){
 if(!version||!hash)return null;
 if(published&&published.version===version&&published.hash===hash&&validPackSet(published.packs,version))return published.packs;
 const saved=await savedPackSet(db,version,hash);
 if(saved&&validPackSet(saved,version)){
  materialize(version,hash,saved);published={version,hash,packs:saved};return saved;
 }
 // Before V009, files were the only backup. Promote only a complete, verified
 // on-disk release to a durable snapshot. Never rebuild an old version from
 // today's changed dictionary.
 const disk={};
 if(LANGS.every(l=>{disk[l]=diskPack(l,version);return !!disk[l];})&&validPackSet(disk,version)){
  if(!(await persistLegacySnapshot(db,version,hash,disk))){
   console.warn('[GM_UI_PACK_LEGACY_UNVERIFIED]',version);
   return null;
  }
  published={version,hash,packs:disk};return disk;
 }
 return null;
}

async function publish(db,rows){
 if(running)return {ok:false,error:"ALREADY_PUBLISHING"};running=true;
 try{
   const missing=rows.reduce((n,r)=>n+LANGS.filter(l=>!String(r[l]||'').trim()).length,0);
   const hash=fingerprint(rows),prevHash=await read(db,HASH),prev=await read(db,KEY);
  if(prevHash===hash && prev){
   const existing=await rehydrate(db);
   if(!existing.ready)throw Error('EXISTING_UI_PACK_NOT_RECOVERABLE');
   console.log('[GM_UI_PACK_UNCHANGED]',prev);return {ok:true,ready:true,version:prev,unchanged:true};
  }
  const v=versionNow();
  if(prev===v){ // Preserve yyMMdd_HHmm uniqueness: publish once the minute rolls over.
   return {ok:false,error:'VERSION_MINUTE_COLLISION'};
  }
  const packs=packSet(rows,v);
  // Publish all files first, then DB metadata. Rebuilds never change version.
  materialize(v,hash,packs);
  // V035: Validate all 25 disk packs BEFORE switching the public DB version.
  const verified={};
  if(!LANGS.every(l=>{verified[l]=diskPack(l,v);return !!verified[l];}) || !validPackSet(verified,v))
   throw Error('UI_PACK_25_LANGUAGE_VERIFY_FAILED');
  // Persist validated content before switching the public version.
  const compressed=zlib.gzipSync(Buffer.from(JSON.stringify({version:v,hash,rows}),'utf8')).toString('base64');
  await set(db,SNAPSHOT,compressed);
  await set(db,HASH,hash);await set(db,KEY,v);
  published={version:v,hash,packs};
  console.log('[GM_UI_PACK_PUBLISHED]',JSON.stringify({version:v,count:rows.length,languages:LANGS.length,missing,partial:missing>0}));return {ok:true,ready:true,version:v};
 }catch(e){console.error('[GM_UI_PACK_PUBLISH_ERROR]',String(e&&e.message||e));return {ok:false,error:String(e&&e.message||e)};}
 finally{running=false;}
}
function queue(db){ /* GM_UI_AUTO_V002: retain changed DB, publish only after admin finalize. */ pendingDb=db; }
async function current(db){
 const v=await read(db,KEY),hash=await read(db,HASH);
 if(!v||!hash)return {version:v,ready:false};
 if(published?.version===v&&published.hash===hash&&LANGS.every(l=>fs.existsSync(path.join(ROOT,v,l+'.json.gz'))))return {version:v,ready:true};
 let packs=await restorePublished(db,v,hash);
 if(!packs){
  // Pre-V009 published versions can be rebuilt ONLY when the live source is
  // identical to the version hash. Otherwise retain safe Cafe24 fallback.
  const rows=await snapshot(db);
  const liveHash=fingerprint(rows);
  if(liveHash!==hash){
   // A deployment erases temp/. Rebuild a new release from completed DB
   // cells without changing the historical version's contents. Missing cells
   // are simply absent from their language pack, not a global publish blocker.
   const missing=rows.reduce((n,r)=>n+LANGS.filter(l=>!String(r[l]||'').trim()).length,0);
   console.warn('[GM_UI_PACK_RECOVER_NEW_VERSION]',JSON.stringify({previous:v,missing,reason:'SNAPSHOT_MISSING_SOURCE_CHANGED'}));
   // GM_UI_ADMIN_RELEASE_V005: preserve the last published token; never
   // generate a new release during deploy-time recovery or a normal GET.
   // A missing historical snapshot is an error, not authorization to publish.
   return {version:v,ready:false,error:'APPROVED_UI_PACK_SNAPSHOT_NOT_RECOVERABLE'};
  }
  packs=packSet(rows,v);materialize(v,hash,packs);published={version:v,hash,packs};
  // Upgrade pre-snapshot releases to durable DB storage so the next deploy can
  // regenerate all language files without relying on temp/.
  await persistLegacySnapshot(db,v,hash,packs);
  console.log('[GM_UI_PACK_REBUILT_FROM_DB]',JSON.stringify({version:v,count:rows.length,languages:LANGS.length}));
 }
 if(!LANGS.every(l=>fs.existsSync(path.join(ROOT,v,l+'.json.gz')))){materialize(v,hash,packs);console.log('[GM_UI_PACK_FILES_RESTORED]',v);}
 return {version:v,ready:true};
}
async function rehydrate(db){
 const m=await current(db);
 if(m.ready)console.log('[GM_UI_PACK_REHYDRATE_DONE]',JSON.stringify({version:m.version,files:LANGS.length,root:ROOT}));
 else console.warn('[GM_UI_PACK_REHYDRATE_DEFER]',JSON.stringify(m));
 return m;
}

async function getPack(db,lang,version){const m=await current(db);if(!m.ready||m.version!==version||!LANGS.includes(lang))return null;return published.packs[lang]||diskPack(lang,version)||null;}
// GM_UI_AUTO_V036: the server NEVER contacts Google for translation.
// On deploy / incoming verified client translations, validate DB and publish JSON.
let autoTimer=null, autoRunning=false, autoAgain=false, autoDb=null;
const autoState={state:'IDLE',reason:'',started_at:null,finished_at:null,remaining:null,
 remaining_cells:null,version:null,error:null,events:0,verified_languages:null,mode:'CLIENT_TRANSLATION'};
function autoStatus(){return {...autoState,running:autoRunning,scheduled:!!autoTimer,upstream:{provider:'CLIENT_ONLY',rate_limited:false}};}
async function dbCompletion(db){
 const missing=ui.FOREIGN.map(l=>`NULLIF(BTRIM(${l}::text),'') IS NULL`);
 const r=await db.query(`SELECT COUNT(*) FILTER(WHERE ${missing.join(' OR ')})::int AS phrases,
 COALESCE(SUM(${missing.map(e=>`CASE WHEN ${e} THEN 1 ELSE 0 END`).join('+')}),0)::bigint AS cells
 FROM gm_ui_dictionary WHERE active_yn='Y' AND NULLIF(BTRIM(kr::text),'') IS NOT NULL`);
 return {phrases:Number(r.rows[0]?.phrases||0),cells:Number(r.rows[0]?.cells||0)};
}
function scheduleAutomation(db,reason){
 if(!db)return;
 autoDb=db;autoState.reason=String(reason||'EVENT');autoState.events++;
 if(autoRunning){autoAgain=true;return;}
 if(autoTimer)return;
 autoState.state='SCHEDULED';
 autoTimer=setTimeout(()=>{autoTimer=null;void runAutomation();},reason==='SERVER_DEPLOY'?180000:1200);
 if(autoTimer.unref)autoTimer.unref();
}
// GM_UI_AUTO_V041: translation cells are committed independently by the existing API.
// Automatic JSON publication is allowed ONLY after the DB confirms zero missing cells.
// Manual publish endpoint, translation engine, and write/upload routes remain untouched.
function gmV041PublishRetry(db,reason,delay){
 if(!db||autoTimer)return;
 autoDb=db;
 autoState.reason=reason;
 autoState.state='PUBLISH_RETRY_SCHEDULED';
 autoTimer=setTimeout(()=>{autoTimer=null;void runAutomation();},delay);
 if(autoTimer.unref)autoTimer.unref();
}
async function runAutomation(){
 if(autoRunning){autoAgain=true;return;}
 autoRunning=true;const db=autoDb,reason=autoState.reason;
 autoState.state='VERIFYING';autoState.started_at=new Date().toISOString();autoState.error=null;
 let shouldRetryPublish=false,retryDelay=60000;
 try{
  // Only prepare a draft automatically after client translations finish.
  const remaining=await dbCompletion(db);
  autoState.remaining=remaining.phrases;autoState.remaining_cells=remaining.cells;
  if(remaining.cells>0){
   // Continue receiving client uploads. Do not fingerprint, build, or publish
   // 25 JSON packs on each 10-cell batch, and do not change the public version.
   autoState.state='WAITING_FOR_CLIENT';
   console.log('[GM_UI_CLIENT_WAIT_V041]',JSON.stringify({reason,remaining:remaining.phrases,missing_cells:remaining.cells,version:autoState.version}));
   return;
  }
  // Recheck the exact snapshot used to generate the pack before publication.
  const rows=await snapshot(db);
  const stillMissing=rows.reduce((n,r)=>n+ui.FOREIGN.filter(l=>!String(r[l]||'').trim()).length,0);
  if(stillMissing>0){
   autoState.remaining_cells=stillMissing;
   autoState.remaining=rows.filter(r=>ui.FOREIGN.some(l=>!String(r[l]||'').trim())).length;
   autoState.state='WAITING_FOR_CLIENT';
   console.log('[GM_UI_CLIENT_WAIT_V041]',JSON.stringify({reason,remaining:autoState.remaining,missing_cells:stillMissing,version:autoState.version}));
   return;
  }
  const hash=fingerprint(rows),previous=await read(db,HASH);
  if(hash!==previous){
   // GM_UI_ADMIN_RELEASE_V005: V041 continues accepting client translations
   // and verifying missing cells. Only a reauthenticated Builder operation
   // may call publishCompleted() and change the public dictionary version.
   await prepareDraft(db);
   autoState.state='WAITING_FOR_ADMIN_RELEASE';
   autoState.version=await read(db,KEY);
   console.log('[GM_UI_RELEASE_PENDING_ADMIN_V005]',JSON.stringify({reason,version:autoState.version,remaining:remaining.phrases,missing_cells:remaining.cells}));
   return;
  }
  // Also verify an unchanged already published result; never create a new version.
  const meta=await current(db);
  if(!meta.ready||await read(db,HASH)!==hash||!meta.version){shouldRetryPublish=true;throw Error('UI_PUBLISH_METADATA_VERIFY_FAILED');}
  const packs={};
  if(!LANGS.every(l=>{packs[l]=diskPack(l,meta.version);return !!packs[l];})||!validPackSet(packs,meta.version)){
   shouldRetryPublish=true;throw Error('UI_PUBLISH_25_LANGUAGE_VERIFY_FAILED');
  }
  autoState.version=meta.version;autoState.verified_languages=LANGS.length;
  autoState.state='COMPLETED_VERIFIED';
  console.log('[GM_UI_CLIENT_PUBLISH_V041]',JSON.stringify({reason,state:autoState.state,version:meta.version,remaining:0,missing_cells:0,verified_languages:LANGS.length}));
 }catch(e){
  autoState.state='ERROR';autoState.error=String(e&&e.message||e);
  console.error('[GM_UI_CLIENT_PUBLISH_V041_ERROR]',autoState.error);
  // If DB inspection itself fails, repeat only the verification, not translation.
  shouldRetryPublish=true;
 }finally{
  autoState.finished_at=new Date().toISOString();autoRunning=false;
  if(autoAgain){autoAgain=false;scheduleAutomation(autoDb,'CLIENT_DATA_CHANGED');}
  else if(shouldRetryPublish)gmV041PublishRetry(autoDb,'PUBLISH_RETRY',retryDelay);
 }
}
function startManualTranslation(){return false;}
function endManualTranslation(){}
async function publishPreparedByAdmin(db){
 const meta=(()=>{try{return JSON.parse(fs.readFileSync(path.join(ROOT,'_prepared','meta.json'),'utf8'));}catch(_){return null;}})();
 if(!meta||!meta.ready)return {ok:false,error:'UI_JSON_PREPARE_REQUIRED'};
 const rows=await snapshot(db);
 if(fingerprint(rows)!==meta.hash)return {ok:false,error:'UI_JSON_SOURCE_CHANGED_REPREPARE_REQUIRED'};
 return publish(db,rows);
}
module.exports={queue,current,getPack,rehydrate,prepareDraft,publishPreparedByAdmin,LANGS,ROOT,scheduleAutomation,autoStatus,startManualTranslation,endManualTranslation};
