'use strict';
// GM_UI_DICTIONARY_AUTO_V009_RUNTIME_500_FIX
const express=require('express');
const crypto=require('crypto');
const fs=require('fs');
const path=require('path');
const router=express.Router();
const {dbFrom}=require('./core');
const uiV2=require('../../services/multilingual/ui/ui_dictionary_v2');

function s(v){return String(v==null?'':v).replace(/\s+/g,' ').trim();}
function hasKo(v){return /[가-힣]/.test(String(v||''));}
// UI dictionary runtime capture is only enabled for derzon; no DB access for others.
function captureAllowed(req){return s((req.body||{}).member_id||'')==='derzon';}
function pageNameFromFile(f){return String(f||'').replace(/\\/g,'/').replace(/^.*?public\//,'').replace(/\.[^.]+$/,'').slice(0,240);}
function cleanUiText(v){let x=s(v).replace(/<[^>]+>/g,' ').replace(/\{\$[^}]+\}/g,' ').replace(/\{[^}]{0,120}\}/g,' ').replace(/\s+/g,' ').trim();return x.length>2000?'':x;}
function hasVariable(text){return /%[dsm]/.test(String(text||''))?'Y':'N';}

// GM_UI_PENDING_MATCH_V004: mirror the verified GM_MATCH_ENGINE comparison-key
// rules in the server-side candidate observer. The browser engine remains unchanged.
// Normalize only the candidate KEY; do not mutate the user's rendered DOM text.
// GM_UI_EDGE_DUP_V008: match GM_MATCH_ENGINE stripEdgeSymbolsLoop's edge symbol set.
// Only trim decoration at the edges; keep punctuation inside real copy intact.
function gmPendingStripEdgeSymbols(raw){
  let x=s(raw);
  // GM_UI_EDGE_V009: a default-tree glyph is visual decoration, not the UI string.
  // Keep semantic suffixes (e.g. 2인+) intact even though generic edge stripping removes '+'.
  const countPlus=/\d+\s*인\+$/.test(x);
  if(countPlus)x=x.slice(0,-1)+'GMPLUSSAFE';
  // Keep the match-key and stored canonical source in one identical edge-cleaner.
  // Re-run symbol trimming: decoration may alternate (e.g. "› 🔍 + 제목").
  // This is deliberately NOT a DOM mutation or a change to GM_MATCH_ENGINE.
  for(let n=0;n<12;n++){
    const before=x;
    const leadSlot=(x.match(/^(?:%[sdm])+/)||[''])[0];
    const tailSlot=(x.match(/(?:%[sdm])+$/)||[''])[0];
    // Placeholders are semantic boundaries, not decoration; keep their adjacent text intact.
    if(leadSlot||tailSlot)break;
    let core=x.slice(leadSlot.length,x.length-tailSlot.length);
    core=core.replace(/^[\s\-–—~!@#$%^&*_+=＋|\/:;,.?·•※◀▶■□◆◇○●△▽▼▲↑↓✎<>《》〈〉「」『』【】\[\]\(\)\{\}›‹→←]+/u,'')
      .replace(/[\s\-–—~!@#$%^&*_+=＋|\/:;,.?·•※◀▶■□◆◇○●△▽▼▲↑↓✎<>《》〈〉「」『』【】\[\]\(\)\{\}›‹→←]+$/u,'')
      .replace(/^(?:[\p{Extended_Pictographic}\uFE0E\uFE0F\u200D\u20E3]\s*)+/u,'')
      .replace(/(?:\s*[\p{Extended_Pictographic}\uFE0E\uFE0F\u200D\u20E3])+$/u,'').trim();
    x=leadSlot+core+tailSlot;
    if(x===before)break;
  }
  return countPlus?x.replace(/GMPLUSSAFE$/,'+'):x;
}

function gmPendingMatchKey(raw){
  let x=cleanUiText(raw).replace(/\u00a0/g,' ');
  if(!x)return '';
  // GM_MATCH_ENGINE: stripOuterWrap (whole-string wrappers, nested up to 8).
  for(let n=0;n<8;n++){
    const old=x;
    x=x.replace(/^\s*[([<{（【「『〈《〔［｛｟｢]\s*([\s\S]*?)\s*[)\]}>）】」』〉》〕］｝｠｣]\s*$/u,'$1').trim();
    // GM_MATCH_ENGINE: remove leading bullets / line numbering and edge symbols.
    x=x.replace(/^(?:\s*(?:[-\u2022\u00B7\u203B※•·▪▫▶»*]+|\(?\d+\)?[.)]|[①-⑳])\s*)+/u,'').trim();
    x=x.replace(/^[\s★☆●○◆◇▶▷▸•·※▪▫»«'"“”‘’()[\]{}<>〈〉《》【】「」『』:：;；,.。．!?！？…—–-]+/u,'');
    x=x.replace(/[\s★☆●○◆◇▶▷▸•·※▪▫»«'"“”‘’()[\]{}<>〈〉《》【】「」『』:：;；,.。．!?！？…—–-]+$/u,'').trim();
    if(x===old)break;
  }
  // GM_MATCH_ENGINE removeAllQuotesForMatch: comparison only; never alter inner quotes in the original text.
  // Compare decorative status marks and spacing without changing the stored label.
  x=x.replace(/^✓\s*/u,'').replace(/^(상품|전체)\s+(검색|게시판)$/u,'$1$2')
     .replace(/\s+\(선택\)?$/u,'(선택');
  return gmPendingStripEdgeSymbols(x).replace(/['"\u2018\u2019\u201C\u201D]/g,'').replace(/\s+/g,' ').trim();
}
function gmPendingCanonicalText(raw){
  // Edge-symbol-free dictionary input, while preserving inner quotes and placeholders.
  let text=cleanUiText(raw);
  if(!text)return '';
  const key=gmPendingMatchKey(text);
  if(!key)return '';
  // Keep a correctly quoted interior phrase; only remove decorative edge affixes.
  for(let n=0;n<8;n++){
    const before=text;
    text=text.replace(/^\s*[([<{（【「『〈《〔［｛｟｢]\s*([\s\S]*?)\s*[)\]}>）】」』〉》〕］｝｠｣]\s*$/u,'$1').trim();
    text=text.replace(/^(?:\s*(?:[-\u2022\u00B7\u203B※•·▪▫▶»*]+|\(?\d+\)?[.)]|[①-⑳])\s*)+/u,'').trim();
    text=text.replace(/^[\s★☆●○◆◇▶▷▸•·※▪▫»«'"“”‘’()[\]{}<>〈〉《》【】「」『』:：;；,.。．!?！？…—–-]+/u,'');
    text=text.replace(/[\s★☆●○◆◇▶▷▸•·※▪▫»«'"“”‘’()[\]{}<>〈〉《》【】「」『』:：;；,.。．!?！？…—–-]+$/u,'').trim();
    if(text===before)break;
  }
  return gmPendingStripEdgeSymbols(text);
}
// Only these standalone labels are counters. Never generalize an option name or SKU.
function gmOptionCounter(text){
  return text.replace(/^(?:\d+|%d)\s*개\s*(품절|묶음배송)$/u,'%d개 $1');
}
function gmRuntimeOption(row){
  if(!row || row.change_type!=='NEW'||row.source_type!=='RUNTIME'||row.source_file==='CSV_UI_PENDING_IMPORT')return row;
  const text=gmOptionCounter(cleanUiText(row.source_text_ko));
  return /^%d개 (품절|묶음배송)$/u.test(text)?{...row,source_text_ko:text}:row;
}
function gmPendingV2Input(item){
  const raw=cleanUiText(item.source_text_ko||item.text||item.kr||item.value||'');
  // V2 keeps its own dynamic-data guard. Only unify key normalization.
  const cleaned=gmPendingCanonicalText(raw);
  return cleaned&&cleaned!==raw?{...item,source_text_ko:cleaned}:item;
}
function gmPendingDynamicReason(row,raw){
  // Reuse the already deployed V2 dynamic-data filter (no second heuristic engine).
  // In particular positional product links, search values, seller/option values,
  // Smartfit data and Guppy conversation content must never enter pending.
  return uiV2.dynamicNonUiReason(row,{raw})||'';
}


async function ensure(db){await db.query(`SELECT 1 FROM gm_ui_dictionary_pending LIMIT 1`);}

// V009: runtime-capture requires the four canonical runtime metadata columns.
// Keep the current UI dictionary structure; only repair a DB that missed migration 133.
let runtimeSchemaReady=false;
let runtimeSchemaPromise=null;
async function ensureRuntimeSchema(db){
  if(runtimeSchemaReady)return;
  if(runtimeSchemaPromise)return runtimeSchemaPromise;
  runtimeSchemaPromise=(async()=>{
    await db.query(`ALTER TABLE gm_ui_dictionary ADD COLUMN IF NOT EXISTS source_map JSONB NOT NULL DEFAULT '{}'::jsonb`);
    await db.query(`ALTER TABLE gm_ui_dictionary ADD COLUMN IF NOT EXISTS use_count BIGINT NOT NULL DEFAULT 0`);
    await db.query(`ALTER TABLE gm_ui_dictionary ADD COLUMN IF NOT EXISTS last_used_at TIMESTAMPTZ`);
    await db.query(`ALTER TABLE gm_ui_dictionary ADD COLUMN IF NOT EXISTS has_variable CHAR(1) NOT NULL DEFAULT 'N'`);
    runtimeSchemaReady=true;
  })();
  try{
    await runtimeSchemaPromise;
  }finally{
    runtimeSchemaPromise=null;
  }
}

function runtimeCaptureError(tag,e){
  try{
    console.error('[GM_UI_DICTIONARY_RUNTIME_V009]',tag,{
      message:String(e&&e.message||e),
      code:e&&e.code||'',
      detail:e&&e.detail||'',
      hint:e&&e.hint||'',
      table:e&&e.table||'',
      column:e&&e.column||'',
      constraint:e&&e.constraint||''
    });
  }catch(_e){}
}

async function pendingUpsert(db,row){
  const q=await db.query(
    `SELECT pending_id FROM gm_ui_dictionary_pending
     WHERE status='PENDING' AND change_type=$1
       AND COALESCE(gm_code,'')=COALESCE($2,'')
       AND source_text_ko=$3
     ORDER BY pending_id ASC LIMIT 1`,
    [row.change_type,row.gm_code||null,row.source_text_ko]
  );
  if(q.rowCount){
    await db.query(
      `UPDATE gm_ui_dictionary_pending
       SET seen_count=seen_count+1,last_seen_at=now(),source_file=$2,page_name=$3,previous_text_ko=$4
       WHERE pending_id=$1`,
      [q.rows[0].pending_id,row.source_file||'',row.page_name||'',row.previous_text_ko||'']
    );
    return q.rows[0].pending_id;
  }
  const r=await db.query(
    `INSERT INTO gm_ui_dictionary_pending(
       gm_code,source_text_ko,previous_text_ko,page_name,source_file,source_locator,source_type,change_type
     ) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING pending_id`,
    [row.gm_code||null,row.source_text_ko,row.previous_text_ko||'',row.page_name||'',row.source_file||'',row.source_locator||'',row.source_type,row.change_type]
  );
  return r.rows[0].pending_id;
}

// Legacy/fallback observer: source metadata stays in pending/history only.
// Canonical gm_ui_dictionary no longer owns source_file/source_locator/source_type timestamps.
async function observe(db,row){
  const code=s(row.gm_code).toUpperCase();
  const raw=cleanUiText(row.source_text_ko);
  if(!raw||!hasKo(raw))return {skip:true};
  if(gmPendingDynamicReason(row,raw))return {skip:true,dynamic:true};
  const text=gmPendingCanonicalText(raw);
  const normalized=gmPendingMatchKey(raw);
  if(!text||!normalized||!hasKo(text))return {skip:true};

  let cur=null;
  if(row._knownCodes)cur=row._knownCodes.get(code);
  else if(/^GM_\d{4,}$/.test(code)){
    const r=await db.query(`SELECT gm_code,kr FROM gm_ui_dictionary WHERE gm_code=$1`,[code]);
    cur=r.rows[0]||null;
  }
  if(cur){
    if(gmPendingMatchKey(cur.kr)!==normalized){
      await pendingUpsert(db,{...row,gm_code:code,source_text_ko:text,previous_text_ko:s(cur.kr),change_type:'CHANGED'});
      return {changed:true};
    }
    return {same:true};
  }
  // A new/unknown GM_CODE is not evidence of a new phrase: compare against all
  // existing Korean originals by GM_MATCH_ENGINE key. Existing known codes were
  // handled above so legitimate CHANGED proposals still work.
  const rows=row._gmKnownDictionary||[];
  if(row._knownKeys?row._knownKeys.has(normalized):rows.some(x=>gmPendingMatchKey(x.kr)===normalized))return {sameText:true};
  await pendingUpsert(db,{...row,gm_code:code||null,source_text_ko:text,change_type:'NEW'});
  return {new:true};
}

// GM_BUILDER_STATIC_CAPTURE_PAUSE_V003: Builder and auto-order UI capture paused.
// Keep normal display/translation/API behavior unchanged.
function gmUiStaticCapturePausedPath(rel){
  const p=String(rel||'').replace(/\\/g,'/').replace(/^\/+/, '').toLowerCase();
  return p.startsWith('public/builder/') || p.startsWith('builder/') ||
    p.startsWith('auto-order/') || p.startsWith('public/auto-order/');
}
function walk(dir,out,root){
  if(!fs.existsSync(dir))return;
  for(const ent of fs.readdirSync(dir,{withFileTypes:true})){
    if(ent.name==='node_modules'||ent.name.startsWith('.'))continue;
    const p=path.join(dir,ent.name);
    if(gmUiStaticCapturePausedPath(path.relative(root,p)))continue; // No STATIC capture here.
    if(ent.isDirectory())walk(p,out,root);
    else if(/\.(html?|js)$/i.test(ent.name)){
      try{const st=fs.statSync(p);if(st.size<=2*1024*1024)out.push({abs:p,rel:path.relative(root,p).replace(/\\/g,'/')});}catch(_){ }
    }
  }
}

function extractFile(file){
  if(gmUiStaticCapturePausedPath(file.rel))return [];
  const src=fs.readFileSync(file.abs,'utf8');
  const rows=[];
  const lines=src.split(/\r?\n/);
  function add(gm,text,line,kind){
    text=cleanUiText(text);if(!text||!hasKo(text))return;
    rows.push({gm_code:gm||'',source_text_ko:text,page_name:pageNameFromFile(file.rel),source_file:file.rel,source_locator:file.rel+':'+line+':'+kind,source_type:'STATIC'});
  }
  let m;
  const keyed=/<[^>]*data-gm-ui-key=["'](GM_\d{4,})["'][^>]*>([^<]{1,500})</ig;
  while((m=keyed.exec(src)))add(m[1],m[2],src.slice(0,m.index).split(/\r?\n/).length,'key-text');
  if(/\.html?$/i.test(file.rel)){
    lines.forEach((ln,i)=>{
      let a;
      const ar=/(placeholder|title|aria-label|value)=["']([^"']*[가-힣][^"']*)["']/ig;
      while((a=ar.exec(ln)))add('',a[2],i+1,'attr-'+a[1]);
      const tr=/>\s*([^<>{}]*[가-힣][^<>{}]*)\s*</g;
      while((a=tr.exec(ln)))add('',a[1],i+1,'text');
    });
  }
  return rows;
}

router.get('/api/gm/builder/ui-dictionary-auto/status',async(req,res)=>{
  const db=dbFrom(req);
  try{
    await ensure(db);
    const a=(await db.query(`SELECT change_type,status,COUNT(*)::int n FROM gm_ui_dictionary_pending GROUP BY change_type,status ORDER BY status,change_type`)).rows;
    const d=(await db.query(`SELECT COUNT(*)::int total,COUNT(*) FILTER(WHERE active_yn='Y')::int active,COUNT(*) FILTER(WHERE translation_status<>'READY')::int recheck FROM gm_ui_dictionary`)).rows[0];
    res.json({ok:true,dictionary:d,pending:a});
  }catch(e){res.status(500).json({ok:false,error:String(e&&e.message||e)});}
});

// GM_UI_PENDING_CLEAN_V001: export/replace ONLY PENDING rows, never the canonical dictionary.
// Both endpoints require the existing Builder server-side derzon password verification.
const PENDING_COLUMNS='pending_id,gm_code,source_text_ko,previous_text_ko,page_name,source_file,source_locator,source_type,change_type,status,seen_count,first_seen_at,last_seen_at,reviewed_at,review_note';
async function pendingSnapshot(db){
 const q=await db.query(`SELECT ${PENDING_COLUMNS} FROM gm_ui_dictionary_pending WHERE status='PENDING' ORDER BY pending_id`);
 const items=q.rows;
 const sha256=crypto.createHash('sha256').update(JSON.stringify(items)).digest('hex');
 return {items,count:items.length,sha256};
}
router.get('/api/gm/builder/ui-dictionary-auto/pending-clean/export',async(req,res)=>{
 try{
  const snap=await pendingSnapshot(dbFrom(req));
  res.set('Cache-Control','no-store');res.json({ok:true,format:'GM_UI_PENDING_CLEAN_V001',exported_at:new Date().toISOString(),snapshot:{count:snap.count,sha256:snap.sha256},keep_ids:snap.items.map(x=>Number(x.pending_id)),items:snap.items});
 }catch(e){res.status(500).json({ok:false,error:'PENDING_EXPORT_FAILED',detail:String(e&&e.message||e)});}
});
// GM_UI_PENDING_CLEAN_V003: download remains read-only; delete is a separate explicit action.
// The legacy file-upload replacement route is intentionally disabled.
router.post('/api/gm/builder/ui-dictionary-auto/pending-clean/replace',(_req,res)=>res.status(410).json({ok:false,error:'REPLACE_DISABLED_USE_SELECTION_DELETE'}));
router.post('/api/gm/builder/ui-dictionary-auto/pending-clean/delete-selected',express.json({limit:'64kb'}),async(req,res)=>{
 const ids=req.body&&req.body.pending_ids;
 if(!Array.isArray(ids)||!ids.length||ids.length>1000||!ids.every(x=>Number.isSafeInteger(x)&&x>0)||new Set(ids).size!==ids.length)
  return res.status(400).json({ok:false,error:'INVALID_PENDING_IDS'});
 const db=dbFrom(req);
 try{
  const r=await db.query(`DELETE FROM gm_ui_dictionary_pending WHERE status='PENDING' AND pending_id=ANY($1::bigint[]) RETURNING pending_id`,[ids]);
  res.set('Cache-Control','no-store').json({ok:true,deleted:r.rowCount,requested:ids.length});
 }catch(e){res.status(500).json({ok:false,error:'PENDING_SELECTED_DELETE_FAILED',detail:String(e&&e.message||e)});}
});
router.post('/api/gm/builder/ui-dictionary-auto/pending-clean/delete-all',express.json({limit:'4kb'}),async(req,res)=>{
 const expected=req.body&&req.body.snapshot;
 if(!expected||!Number.isInteger(expected.count)||!/^[a-f0-9]{64}$/.test(String(expected.sha256||'')))
  return res.status(400).json({ok:false,error:'BACKUP_SNAPSHOT_REQUIRED'});
 const db=dbFrom(req),client=await db.connect();
 try{
  await client.query('BEGIN');
  await client.query('LOCK TABLE gm_ui_dictionary_pending IN SHARE ROW EXCLUSIVE MODE');
  const snap=await pendingSnapshot(client);
  if(snap.count!==expected.count||snap.sha256!==expected.sha256){
   await client.query('ROLLBACK');return res.status(409).json({ok:false,error:'PENDING_CHANGED_EXPORT_AGAIN',current_count:snap.count});
  }
  const r=await client.query(`DELETE FROM gm_ui_dictionary_pending WHERE status='PENDING'`);
  if(r.rowCount!==snap.count)throw Error('DELETE_COUNT_MISMATCH');
  await client.query('COMMIT');
  res.set('Cache-Control','no-store').json({ok:true,deleted:r.rowCount});
 }catch(e){await client.query('ROLLBACK').catch(()=>{});res.status(500).json({ok:false,error:'PENDING_DELETE_ALL_FAILED',detail:String(e&&e.message||e)});}
 finally{client.release();}
});

// Same review decision for the list, selected approval and bulk promotion.
function gmReviewHold(row,known){
  const raw=row.source_text_ko;
  const unsafe=gmPendingDynamicReason(row,raw)||
    (row.source_type==='RUNTIME'||/^RUNTIME:/.test(row.source_file||'') ? gmPendingSensitiveReason(row,raw) : '');
  if(unsafe)return unsafe;
  if(row.change_type==='NEW'&&known.has(gmPendingMatchKey(raw)))return 'ALREADY_IN_DICTIONARY';
  return '';
}
router.get('/api/gm/builder/ui-dictionary-auto/pending',async(req,res)=>{
  const db=dbFrom(req);
  try{
    const r=await db.query(`SELECT * FROM gm_ui_dictionary_pending WHERE status='PENDING' ORDER BY CASE change_type WHEN 'CHANGED' THEN 1 WHEN 'NEW' THEN 2 ELSE 3 END,last_seen_at DESC LIMIT 1000`);
    const known=new Set((await db.query("SELECT kr FROM gm_ui_dictionary WHERE active_yn='Y'")).rows.map(x=>gmPendingMatchKey(x.kr)));
    const items=r.rows.map(gmRuntimeOption).map(row=>{
      const review_hold=gmReviewHold(row,known);
      if(review_hold==='AUTHORED_CONVERSATION')return {...row,review_hold,source_text_ko:'',previous_text_ko:'',review_note:null};
      return {...row,review_hold};
    });
    res.json({ok:true,items});
  }catch(e){res.status(500).json({ok:false,error:String(e&&e.message||e)});}
});

router.post('/api/gm/builder/ui-dictionary-auto/scan-static',(_req,res)=>res.status(410).json({ok:false,error:'STATIC_SOURCE_SCAN_REMOVED'}));

// Compatibility endpoint: use the same V2 canonical path instead of writing dropped source columns.
// GM_UI_CAPTURE_PENDING_ONLY_V001: runtime capture MUST NOT mutate gm_ui_dictionary.
// Both compatibility and V2 routes use the existing reviewable pending table.
// V006: reject user content before PENDING SQL; UI fixed labels are not user records.
async function verifyGuppyCapture(req,items){
  const guppy=String(req.body.source_app||req.body.sourceApp||'').trim().toUpperCase()==='GUPPY'||
    items.some(x=>s(x.source_app).toUpperCase()==='GUPPY'||/^\/(guppy|translation|call|face|group)(\/|$)/i.test(s(x.page||x.page_name)))||
    req.get('origin')==='https://port-0-glomart-life-api-mss6kcqn688f1333.sel3.cloudtype.app';
  if(!guppy)return true;
  if(!items.every(x=>s(x.source_app).toUpperCase()==='GUPPY'))return false;
  const token=req.get('X-GM-Life-Token');
  if(!token||token.length>512)return false;
  const response=await fetch('https://port-0-glomart-life-api-mss6kcqn688f1333.sel3.cloudtype.app/api/life/ui-capture/session',{
    headers:{'X-GM-Life-Token':token},redirect:'error',cache:'no-store',signal:AbortSignal.timeout(5000)
  });
  return response.ok&&(await response.json()).ok===true;
}
function gmPendingSensitiveReason(row,raw){
  const t=s(raw),loc=s(row.source_locator).toLowerCase(),page=s(row.page_name).toLowerCase();
  if(/(?:gmtalkrow|gmfriendrow|gmcontactrow|gmdirectrow|conversation-message|chat-bubble|message-item|\broom\.gmtalk)/i.test(loc))return 'PERSONAL_RECORD_LOCATOR';
  // GM_UI_V012: defend PENDING from authored Guppy lists and user file/call data.
  // Default bundled Guppy labels remain eligible; other values in those classes fail closed.
  if(s(row.source_file).toUpperCase()==='RUNTIME:GUPPY'){
    if(/(?:gmdictitem|gmdictmain|gmarchiveitem|gmarchivetext|gmgptitle|data-v-project-row|data-gm-translation-result|data-gm-stt-result|data-gm-tts-text|data-gpay-user-data|gmfemain|gmtmopen|gmfriendinfo|roomtext|gmrecordtreeroom|gpwthistory|gpwhitem|data-gm-dynamic|data-gm-user-data|gm-file-row|gm-file-item|data-gm-file-item|data-gm-user-category|data-gm-authored-label)/i.test(loc))return 'GUPPY_AUTHORED_ENTRY';
    if(loc.startsWith('gpay-ledger:')){
      const fixed=(loc==='gpay-ledger:balance'&&['잔액','잔액 확인 필요'].includes(t))||
        (loc==='gpay-ledger:peer'&&['받는 사람','보낸 사람'].includes(t))||
        (loc==='gpay-ledger:title'&&['선물','선물 받음','양수','양도','발행','수령','발행/수령','사용','환불','구입 신청','G-PAY 공급','고객 공급','G-PAY 수령','추가 충전','입금','신청','보유 G-PAY','거래'].includes(t));
      if(!fixed)return 'GUPPY_LEDGER_DATA';
    }else if(/gmledgerrow|gmledgermeta/.test(loc))return 'GUPPY_LEDGER_DATA';
    const defaults={
      gpwtopen:['포털','즐겨찾기','동영상','뉴스','방송','교육','스포츠','일반 웹','KBS 뉴스','MBC 뉴스','SBS 뉴스'],
      gmrecordtreetitle:["생활 지원", "일상생활", "일상대화", "가족·친구", "쇼핑·주문", "업무·학습"]
    };
    const record={daily:'일상생활','daily-talk':'일상대화',family:'가족·친구',shopping:'쇼핑·주문',
      work:'업무·학습',job:'직장·업무',school:'학교·수업',meeting:'회의·강연',support:'생활 지원',
      immigration:'출입국·비자',labor:'고용·노동',hospital:'병원·건강',emergency:'긴급·필수 연락처',
      bank:'은행·금융',housing:'주거·부동산',transport:'교통·여행',misc:'기타',unsorted:'미분류 기록'};
    if(loc.startsWith('guppy-record-default:')&&record[loc.slice('guppy-record-default:'.length)]!==t)return 'GUPPY_NONDEFAULT_RECORD_CATEGORY';
    if(/gpwtopen|guppy-web-default/i.test(loc)&&!defaults.gpwtopen.includes(t))return 'GUPPY_NONDEFAULT_CHANNEL';
    if(/gmrecorddefaultcategory/i.test(loc)&&!Object.values(record).includes(t))return 'GUPPY_NONDEFAULT_RECORD_CATEGORY';
    if(/gmrecordtreetitle/i.test(loc)&&!defaults.gmrecordtreetitle.includes(t))return 'GUPPY_NONDEFAULT_RECORD_CATEGORY';
  }
  if(/(?:^|\s)[12]\d{3}[.\/-]\d{1,2}[.\/-]\d{1,2}\s+\d{1,2}:\d{2}/.test(t))return 'CALL_OR_HISTORY_TIMESTAMP';
  if(/\.(?:mp4|mov|mkv|avi|webm|mp3|wav|m4a|pdf|jpe?g|png|gif|heic)(?:\s|$)/i.test(t))return 'USER_FILE_NAME';
  if(/^\d+\s*(?:건|명|회|개)$/.test(t))return 'LIVE_COUNTER';
  if(/(?:gmguppydevlogbtn|gmguppybannerslot)/i.test(loc))return 'CATEGORY_DEV_AD';
  if(/(?:\b01[016789][\s.-]?[0-9＊*xX•·]{3,4}[\s.-]?[0-9＊*xX•·]{3,4}\b|[가-힣][＊*][가-힣]|[\w.+-]+@[\w.-]+\.[A-Za-z]{2,})/.test(t))return 'PERSONAL_IDENTIFIER';
  if(/(?:Android\s*\d+|[a-z][a-z0-9_-]*\.[a-z0-9_.-]*(?:apk|speech)|googletts\.|\b(?!wi-fi\b)[a-z]{2,3}\s*[↔<>\-]\s*[a-z]{2,3}\b)/i.test(t))return 'DEVICE_OR_LANGUAGE_STATE';
  if(/(?:파일\s*보안등급\s*\d+|보안등급\s*\d+|^대화\s*설정\s*[·:])/i.test(t))return 'VARIABLE_UI_VALUE';
  if(/(?:gmguppydevlogbtn|gmguppybannerslot)/i.test(loc))return 'DEV_OR_AD';
  // Do not assume a button is fixed UI: contact names and conversations often live in buttons.
  if(/(?:\d{2,}\s*만\s*원|신청\s*\d+\s*만)/.test(t))return 'TRANSACTION_CONTENT';
  return '';
}

async function captureRuntimeToPending(db,items){
  await ensure(db);
  // Serialize only short runtime intake batches. No network I/O within the transaction.
  const client=await db.connect();
  try{
    await client.query('BEGIN');
    await client.query("SET LOCAL lock_timeout='2s'");
    await client.query("SELECT pg_advisory_xact_lock(hashtext('gm_ui_dictionary_pending'),1)");
    const stats=await captureBatch(client,items);
    await client.query('COMMIT');
    return stats;
  }catch(error){
    await client.query('ROLLBACK').catch(()=>{});
    throw error;
  }finally{client.release();}
}
async function captureBatch(db,items){
  const existing=(await db.query('SELECT gm_code,kr FROM gm_ui_dictionary')).rows;
  const known=new Set(existing.map(x=>gmPendingMatchKey(x.kr)));
  const byCode=new Map(existing.map(x=>[x.gm_code,x]));
  const seen=new Set();
  // An older PENDING row may still contain symbols that the current canonical
  // text strips. Reuse its comparison key instead of inserting another row.
  const pendingRows=(await db.query("SELECT gm_code,source_text_ko,change_type,source_type,source_file FROM gm_ui_dictionary_pending WHERE status='PENDING' AND change_type IN ('NEW','CHANGED')")).rows.map(gmRuntimeOption);
  const pendingKnown=new Set(pendingRows.map(x=>[x.change_type==='CHANGED'?s(x.gm_code).toUpperCase():'',gmPendingMatchKey(x.source_text_ko)].join('|')));
  const stats={received:items.length,created:0,changed:0,reused:0,skipped:0,ambiguous_number:0,translation_queued:0,skipped_reasons:{}};
  // Aggregate diagnostics only: never write captured text or member identifiers to logs.
  function skip(reason){stats.skipped++;reason=String(reason||'UNKNOWN').slice(0,60);stats.skipped_reasons[reason]=(stats.skipped_reasons[reason]||0)+1;}
  for(const item of items){
    const x=item||{};
    const app=s(x.source_app||x.sourceApp||'').toUpperCase();
    const page=s(x.page||x.page_name||'');
    const surface=s(x.source_surface||x.sourceSurface||page);
    if(/(?:^|\/)(?:builder|admin|administer|manage)(?:\/|$)|ui_dictionary_auto|ui_dictionary_admin/i.test(page+' '+surface)){
      skip('FORBIDDEN_ADMIN_PAGE');continue;
    }
    const raw=gmOptionCounter(cleanUiText(x.source_text_ko||x.text||x.kr||x.value||''));
    const requestedCode=s(x.gm_code||x.gmCode).toUpperCase();
    const code=byCode.has(requestedCode)?requestedCode:'';
    const locator=s(x.locator||x.source_locator||'').slice(0,500);
    // V005: the existing pending DB accepts RUNTIME, not SMARTFIT_FIXED_UI.
    // Preserve the incoming page/locator for the strict SmartFit dynamic UI filter.
    const row={gm_code:code,source_text_ko:raw,page_name:page,source_file:'RUNTIME:'+app,
      source_locator:locator,source_type:'RUNTIME',source_app:app,source_surface:surface,_gmKnownDictionary:existing,_knownCodes:byCode,_knownKeys:known};
    const clean=gmPendingCanonicalText(raw),key=gmPendingMatchKey(raw);
    const sensitive=gmPendingSensitiveReason(row,raw);
    const dynamic=!sensitive?gmPendingDynamicReason(row,raw):'';
    if(!clean||!hasKo(clean)||!key||sensitive||dynamic){
      skip(sensitive||dynamic||'INVALID_OR_NON_KOREAN');continue;
    }
    const uniq=[app,code,key].join('|');
    if(seen.has(uniq)){skip('DUPLICATE_IN_BATCH');continue;}
    seen.add(uniq);
    if(!code&&known.has(key)){stats.reused++;continue;}
    // Existing unapproved candidate with the same GM_MATCH_ENGINE key is not new.
    if(pendingKnown.has([code,key].join('|'))){stats.reused++;continue;}
    const result=await observe(db,row);
    if(result.new||result.changed)pendingKnown.add([code,key].join('|'));
    if(result.new)stats.created++;
    else if(result.changed)stats.changed++;
    else if(result.same||result.sameText)stats.reused++;
    else skip(result.dynamic?'DYNAMIC_OBSERVER': 'OBSERVER_SKIPPED');
  }
  return stats;
}

router.post('/api/gm/ui-dictionary/runtime-capture',express.json({limit:'256kb'}),async(req,res)=>{
  if(!captureAllowed(req))return res.json({ok:true,skipped:'NOT_DERZON'});
  try{
    const body=req.body||{},baseApp=s(body.source_app||body.sourceApp||'').toUpperCase();
    const items=(Array.isArray(body.items)?body.items:[]).slice(0,200).map(x=>({...x,
      source_app:(x&&x.source_app)||(x&&x.sourceApp)||baseApp||'GLOMART',
      source_surface:(x&&x.source_surface)||(x&&x.sourceSurface)||(x&&x.page)||'RUNTIME'
    }));
    if(!await verifyGuppyCapture(req,items))return res.status(403).json({ok:false,error:'GUPPY_SESSION_REQUIRED'});
    const stats=await captureRuntimeToPending(dbFrom(req),items);
    console.info('[GM_UI_CAPTURE_V004]',JSON.stringify({route:'compat',...stats}));
    res.json({ok:true,stats});
  }catch(e){runtimeCaptureError('compat-pending',e);res.status(500).json({ok:false,error:String(e&&e.message||e)});}
});

async function nextCode(db){
  const r=await db.query(`SELECT COALESCE(MAX(NULLIF(regexp_replace(gm_code,'\\D','','g'),'')::bigint),0)+1 AS n FROM gm_ui_dictionary WHERE gm_code ~ '^GM_[0-9]+$'`);
  return 'GM_'+String(r.rows[0].n).padStart(4,'0');
}

// GM_UI_PENDING_CSV_V003: CSV -> existing gm_ui_dictionary_pending; no new tables or approval buttons.
const GM_CSV_LANGS=['en','zh','vi','ja','tw','th','uz','ne','km','id','tl','mn','my','kk','si','ru','bn','ur','lo','hi','tr','fa','es','fr'];
function gmCsvNote(row){return JSON.stringify({type:'GM_UI_CSV_162_V003',translations:Object.fromEntries(GM_CSV_LANGS.map(l=>[l,row[l]]))});}
router.post('/api/gm/builder/ui-dictionary-auto/pending-csv/upload',require('../admin_session_gate').middleware,express.json({limit:'5mb'}),async(req,res)=>{
 res.set('Cache-Control','no-store');
 const rows=req.body&&req.body.rows;
 if(!Array.isArray(rows)||rows.length!==162)return res.status(400).json({ok:false,error:'CSV_ROWS_MUST_BE_162'});
 const clean=[],seen=new Set();
 for(let i=0;i<rows.length;i++){
  const raw=rows[i];if(!raw||typeof raw!=='object'||Array.isArray(raw))return res.status(400).json({ok:false,error:'INVALID_CSV_ROW',row:i+1});
  const code=String(raw.gm_code||'').trim().toUpperCase(),kr=String(raw.kr||'').trim();
  if(!/^GM_\d{4,}$/.test(code)||!kr||kr.length>10000||seen.has(code))return res.status(400).json({ok:false,error:'INVALID_OR_DUPLICATE_CODE',row:i+1,code});
  seen.add(code);
  const reason=gmPendingSensitiveReason(raw,kr)||gmPendingDynamicReason(raw,kr);
  if(reason)return res.status(400).json({ok:false,error:reason,row:i+1});
  const row={gm_code:code,kr,page_name:String(raw.page_name||'').slice(0,240)};
  for(const lang of GM_CSV_LANGS){const value=raw[lang];if(typeof value!=='string'||!value.trim()||value.length>15000)return res.status(400).json({ok:false,error:'CSV_MISSING_TRANSLATION',row:i+1,lang});row[lang]=value;}
  clean.push(row);
 }
 const db=dbFrom(req),client=await db.connect();
 try{
  await client.query('BEGIN');
  // Lock the established Pending table to prevent concurrent duplicate imports.
  await client.query('LOCK TABLE gm_ui_dictionary_pending IN SHARE ROW EXCLUSIVE MODE');
  const count=(await client.query(`SELECT count(*)::int c FROM gm_ui_dictionary_pending WHERE status='PENDING'`)).rows[0].c;
  if(count>0){await client.query('ROLLBACK');return res.status(409).json({ok:false,error:'PENDING_NOT_EMPTY_REVIEW_FIRST',pending_count:count});}
  const codes=clean.map(r=>r.gm_code);
  const knownRows=(await client.query(`SELECT gm_code,kr FROM gm_ui_dictionary WHERE gm_code=ANY($1::text[])`,[codes])).rows;
  const known=new Map(knownRows.map(r=>[r.gm_code,r.kr]));
  let newCount=0,changedCount=0;
  for(const row of clean){
   const kind=known.has(row.gm_code)?'CHANGED':'NEW';if(kind==='NEW')newCount++;else changedCount++;
   await client.query(`INSERT INTO gm_ui_dictionary_pending
     (gm_code,source_text_ko,previous_text_ko,page_name,source_file,source_locator,source_type,change_type,review_note)
     VALUES ($1,$2,$3,$4,'CSV_UI_PENDING_IMPORT',$5,'RUNTIME',$6,$7)`,
     [row.gm_code,row.kr,known.get(row.gm_code)||'',row.page_name,'csv-ui-162:'+row.gm_code,kind,gmCsvNote(row)]);
  }
  const after=(await client.query(`SELECT count(*)::int c FROM gm_ui_dictionary_pending WHERE status='PENDING'`)).rows[0].c;
  if(after!==clean.length)throw Error('CSV_PENDING_COUNT_MISMATCH');
  await client.query('COMMIT');
  res.json({ok:true,received:clean.length,inserted:clean.length,pending_count:after,new_rows:newCount,changed_rows:changedCount,translation_languages:GM_CSV_LANGS.length,canonical_dictionary_unchanged:true});
 }catch(e){await client.query('ROLLBACK').catch(()=>{});res.status(500).json({ok:false,error:'CSV_PENDING_UPLOAD_FAILED',detail:String(e.message||e)});}
 finally{client.release();}
});

// GM_UI_PENDING_FULL_V011: reconcile the ENTIRE exported pending table (including approved history).
// APPROVED is verified against the actual DB; never manufacture an approval or touch the canonical dictionary.
router.post('/api/gm/builder/ui-dictionary-auto/pending-csv/reconcile',
 require('../admin_session_gate').middleware,express.json({limit:'12mb'}),async(req,res)=>{
  const items=req.body&&req.body.rows;
  const apply=req.body&&req.body.apply===true;
  if(!Array.isArray(items)||!items.length||items.length>10000)
   return res.status(400).json({ok:false,error:'INVALID_PENDING_CSV_ROWS'});
  if(items.some(r=>!r||typeof r!=='object'||Array.isArray(r)||
    !['pending_id','source_text_ko','change_type','status'].every(c=>Object.prototype.hasOwnProperty.call(r,c))))
   return res.status(400).json({ok:false,error:'PENDING_CSV_COLUMNS_REQUIRED'});
  const db=dbFrom(req);let client=null,transaction=false;
  try{
   client=await db.connect();await client.query('BEGIN');transaction=true;
   if(apply)await client.query('LOCK TABLE gm_ui_dictionary_pending IN SHARE ROW EXCLUSIVE MODE');
   const existing=(await client.query('SELECT pending_id,gm_code,source_text_ko,change_type,status FROM gm_ui_dictionary_pending')).rows;
   const byId=new Map(existing.map(r=>[String(r.pending_id),r]));
   const byKey=new Map();
   function rowKey(r){return [s(r.gm_code).toUpperCase(),s(r.change_type).toUpperCase(),gmPendingMatchKey(r.source_text_ko)].join('|');}
   for(const r of existing){const key=rowKey(r);if(!byKey.has(key))byKey.set(key,r);}
   const dictionary=(await client.query('SELECT gm_code,kr FROM gm_ui_dictionary')).rows;
   const dictKeys=new Set(dictionary.map(r=>gmPendingMatchKey(r.kr)).filter(Boolean));
   const report=[],csvIds=new Set(),csvKeys=new Set();
   const totals={received:items.length,verified_approved:0,verified_pending:0,matched_existing:0,inserted:0,would_insert:0,dictionary_reused:0,invalid:0,held:0};
   for(let i=0;i<items.length;i++){
    const item=items[i],id=s(item.pending_id),status=s(item.status).toUpperCase(),kind=s(item.change_type).toUpperCase();
    // Historical approved text may contain literal '< >' as password symbols;
    // cleanUiText treats that pair as an HTML tag, so never apply it to history.
    const raw=status==='APPROVED'?s(item.source_text_ko):cleanUiText(item.source_text_ko);
    const canonical=status==='APPROVED'?raw:gmPendingCanonicalText(raw),key=gmPendingMatchKey(raw);
    const code=s(item.gm_code).toUpperCase();
    const reportRow={row:i+2,pending_id:id,source_text_ko:raw,canonical,result:'',reason:''};
    const fail=reason=>{reportRow.result='HELD';reportRow.reason=reason;totals.held++;};
    if(!['PENDING','APPROVED'].includes(status))fail('UNSUPPORTED_STATUS');
    else if(!['NEW','CHANGED','REMOVED'].includes(kind))fail('INVALID_CHANGE_TYPE');
    // Approved rows are historical records, not new Korean UI candidates.
    // Q&A, tip and symbol-only password guidance must be checked by ID/status
    // before the Korean-only rule is applied to truly new PENDING rows.
    else if(status==='PENDING'&&!key)fail('EMPTY_MATCH_KEY');
    else if(code&&!/^GM_\d{4,}$/.test(code))fail('INVALID_GM_CODE');
    else if(id&&!/^\d+$/.test(id))fail('INVALID_PENDING_ID');
    else if(id&&csvIds.has(id))fail('DUPLICATED_CSV_PENDING_ID');
    else {
     if(id)csvIds.add(id);
     const composite=[code,kind,key].join('|');
     const matchById=id?byId.get(id):null;
     // The source pending_id is the authoritative history identity.
     if(matchById){
      if(s(matchById.status).toUpperCase()!==status)fail('EXISTING_STATUS_CONFLICT');
      else if(s(matchById.gm_code).toUpperCase()!==code || s(matchById.change_type).toUpperCase()!==kind || (status==='APPROVED'?s(matchById.source_text_ko)!==raw:(key?gmPendingMatchKey(matchById.source_text_ko)!==key:s(matchById.source_text_ko)!==raw)))
       fail('EXISTING_ID_CONTENT_CONFLICT');
      else {reportRow.result='VERIFIED_'+status;totals[status==='APPROVED'?'verified_approved':'verified_pending']++;}
     } else if(status==='PENDING'&&!hasKo(raw))fail('INVALID_KOREAN_TEXT');
     else if(status==='APPROVED'){
      // An imported CSV is not authority to create an approved historical record.
      fail('APPROVED_HISTORY_MISSING_IN_DB');
     } else if(!['NEW','CHANGED'].includes(kind))fail('UNSUPPORTED_PENDING_CHANGE');
     else if(csvKeys.has(composite))fail('DUPLICATE_CSV_CANDIDATE');
     else {
      csvKeys.add(composite);
      const same=byKey.get(composite);
      if(same&&s(same.status).toUpperCase()==='PENDING'){
       reportRow.result='EXISTING_PENDING';totals.matched_existing++;
      }else if(kind==='NEW'&&dictKeys.has(key)){
       reportRow.result='EXISTING_DICTIONARY';totals.dictionary_reused++;
      }else{
       const row={gm_code:code,source_text_ko:raw,page_name:s(item.page_name),source_file:s(item.source_file)||'CSV_PENDING_RECONCILE',source_locator:s(item.source_locator).slice(0,500),source_type:s(item.source_type)||'RUNTIME'};
       // A fixed UI label with an attached variable is still a reviewable UI candidate.
       const fixedWithValue=/^(?:대화\s*설정\s*[·:]\s*[A-Za-z]{2,3}\s*↔\s*[A-Za-z]{2,3}|파일\s*보안등급\s*\d+)$/i.test(raw);
       const rejection=gmUiStaticCapturePausedPath(row.source_file)||(!fixedWithValue&&gmPendingSensitiveReason(row,raw))||
         (fixedWithValue?'':gmPendingDynamicReason(row,raw));
       if(rejection)fail(rejection);
       else if(kind==='CHANGED'&&!code)fail('CHANGED_REQUIRES_GM_CODE');
       else{
        reportRow.result=apply?'INSERTED':'WOULD_INSERT';
        if(apply){
         const result=await client.query(`INSERT INTO gm_ui_dictionary_pending
           (gm_code,source_text_ko,previous_text_ko,page_name,source_file,source_locator,source_type,change_type)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING pending_id`,
           [code||null,canonical,s(item.previous_text_ko).slice(0,2000),row.page_name,row.source_file,row.source_locator,row.source_type,kind]);
         reportRow.new_pending_id=String(result.rows[0].pending_id);
         totals.inserted++;
        }else totals.would_insert++;
       }
      }
     }
    }
    report.push(reportRow);
   }
   if(apply){await client.query('COMMIT');transaction=false;}
   else{await client.query('ROLLBACK');transaction=false;}
   console.info('[GM_UI_PENDING_RECONCILE_V013]',JSON.stringify({received:items.length,applied:apply,inserted:totals.inserted,held:totals.held}));
   const accounted=totals.verified_approved+totals.verified_pending+totals.matched_existing+
       totals.dictionary_reused+totals.held+(apply?totals.inserted:totals.would_insert);
   return res.set('Cache-Control','no-store').json({ok:true,mode:apply?'APPLY':'DRY_RUN',
     ...totals,accounted,all_rows_accounted:accounted===items.length,held_count:totals.held,report,
     canonical_dictionary_unchanged:true});
  }catch(e){if(client&&transaction)await client.query('ROLLBACK').catch(()=>{});
   return res.status(500).json({ok:false,error:'PENDING_CSV_RECONCILE_FAILED',detail:String(e.message||e)});
  }finally{if(client)client.release();}
 });

router.post('/api/gm/builder/ui-dictionary-auto/approve',express.json({limit:'1mb'}),async(req,res)=>{
  const db=dbFrom(req);
  const autoOnly=req.body&&req.body.auto_only===true;
  const ids=(Array.isArray(req.body&&req.body.pending_ids)?req.body.pending_ids:[]).map(Number).filter(Number.isSafeInteger);
  if(!autoOnly&&!ids.length)return res.status(400).json({ok:false,error:'pending_ids required'});
  const client=await db.connect();
  try{
    await client.query('BEGIN');
    // Bulk action reads the entire PENDING table, not the page's LIMIT 1000 list.
    const out=[],skipped=[];
    const pendingIds=autoOnly?(await client.query(`SELECT pending_id FROM gm_ui_dictionary_pending WHERE status='PENDING' ORDER BY pending_id FOR UPDATE`)).rows.map(x=>Number(x.pending_id)):ids;
    const known=(await client.query(`SELECT gm_code,kr FROM gm_ui_dictionary WHERE active_yn='Y'`)).rows;
    const knownKeys=new Set(known.map(x=>gmPendingMatchKey(x.kr)).filter(Boolean));
    for(const id of pendingIds){
      const pr=gmRuntimeOption((await client.query(`SELECT * FROM gm_ui_dictionary_pending WHERE pending_id=$1 AND status='PENDING' FOR UPDATE`,[id])).rows[0]);
      if(!pr)continue;
      const hold=gmReviewHold(pr,knownKeys);
      if(hold){skipped.push({pending_id:id,reason:hold});continue;}
      if(autoOnly){
        const text=gmPendingCanonicalText(pr.source_text_ko);
        const key=gmPendingMatchKey(text);
        const reason=(pr.change_type!=='NEW'&&pr.change_type!=='CHANGED')?'NOT_NEW_OR_CHANGED':
          !text||(pr.source_file!=='CSV_UI_PENDING_IMPORT'&&!hasKo(text))?'NOT_KOREAN_UI':
          gmUiStaticCapturePausedPath(pr.source_file||pr.page_name||'')?'BUILDER_OR_AUTO_ORDER_SOURCE':
          (pr.source_file!=='CSV_UI_PENDING_IMPORT'&&gmPendingDynamicReason(pr,pr.source_text_ko))?'DYNAMIC_DATA':
          pr.change_type==='NEW'&&pr.source_file!=='CSV_UI_PENDING_IMPORT'&&knownKeys.has(key)?'ALREADY_IN_DICTIONARY':'';
        if(reason){skipped.push({pending_id:id,reason});continue;}
        if(pr.change_type==='NEW')knownKeys.add(key);
      }
      // Existing 'Pending 정상 후보 → UI 사전 일괄 반영' button also handles CSV imports.
      let csvTranslations=null;
      if(pr.source_file==='CSV_UI_PENDING_IMPORT'){
        let payload;try{payload=JSON.parse(pr.review_note||'');}catch(_){throw Error('CSV_PENDING_TRANSLATIONS_INVALID_'+id);}
        if(!payload||payload.type!=='GM_UI_CSV_162_V003'||!payload.translations||
           !GM_CSV_LANGS.every(l=>typeof payload.translations[l]==='string'&&payload.translations[l].trim()))
           throw Error('CSV_PENDING_TRANSLATIONS_MISSING_'+id);
        csvTranslations=payload.translations;
      }
      let code=s(pr.gm_code).toUpperCase();
      if(pr.change_type==='NEW'){
        if(!/^GM_\d{4,}$/.test(code)||(await client.query(`SELECT 1 FROM gm_ui_dictionary WHERE gm_code=$1`,[code])).rowCount)code=await nextCode(client);
        await client.query(
          `INSERT INTO gm_ui_dictionary(gm_code,page_name,kr,active_yn,translation_status,has_variable)
           VALUES($1,$2,$3,'Y','NEW',$4)`,
          [code,pr.page_name||'',pr.source_text_ko,hasVariable(pr.source_text_ko)]
        );
        knownKeys.add(gmPendingMatchKey(pr.source_text_ko));
      }else if(pr.change_type==='CHANGED'){
        code=code||s((await client.query(`SELECT gm_code FROM gm_ui_dictionary WHERE kr=$1 ORDER BY gm_code LIMIT 1`,[pr.previous_text_ko||''])).rows[0]?.gm_code);
        if(!code)throw new Error('CHANGED gm_code missing pending_id='+id);
        const old=(await client.query(`SELECT kr FROM gm_ui_dictionary WHERE gm_code=$1 FOR UPDATE`,[code])).rows[0];
        if(!old)throw new Error('dictionary row missing '+code);
        if(pr.source_type==='RUNTIME'&&
           (gmPendingMatchKey(old.kr)===gmPendingMatchKey(pr.source_text_ko)||
            gmPendingMatchKey(old.kr)!==gmPendingMatchKey(pr.previous_text_ko))){
          skipped.push({pending_id:id,reason:'SOURCE_CHANGED_REVIEW_REQUIRED'});continue;
        }
        await client.query(
          `INSERT INTO gm_ui_dictionary_history(gm_code,old_kr,new_kr,change_type,source_file,source_locator,source_type)
           VALUES($1,$2,$3,'CHANGED',$4,$5,$6)`,
          [code,old.kr||'',pr.source_text_ko,pr.source_file||'',pr.source_locator||'',pr.source_type]
        );
        await client.query(
          `UPDATE gm_ui_dictionary
           SET kr=$2,${uiV2.FOREIGN.map(lang=>lang+"=''").join(',')},page_name=COALESCE(NULLIF($3,''),page_name),active_yn='Y',translation_status='RECHECK',has_variable=$4,updated_at=now()
           WHERE gm_code=$1`,
          [code,pr.source_text_ko,pr.page_name||'',hasVariable(pr.source_text_ko)]
        );
      }else if(pr.change_type==='REMOVED'){
        if(!code)throw new Error('REMOVED gm_code missing pending_id='+id);
        const old=(await client.query(`SELECT kr FROM gm_ui_dictionary WHERE gm_code=$1 FOR UPDATE`,[code])).rows[0];
        if(old){
          await client.query(
            `INSERT INTO gm_ui_dictionary_history(gm_code,old_kr,new_kr,change_type,source_file,source_locator,source_type)
             VALUES($1,$2,'','REMOVED',$3,$4,$5)`,
            [code,old.kr||'',pr.source_file||'',pr.source_locator||'',pr.source_type]
          );
          await client.query(`UPDATE gm_ui_dictionary SET active_yn='N',updated_at=now() WHERE gm_code=$1`,[code]);
        }
      }
      if(csvTranslations){
        // Preserve all 24 supplied translations; do NOT trigger redundant Google translations.
        // This is in the same DB transaction as the established Pending approval.
        const assignments=GM_CSV_LANGS.map((lang,i)=>lang+'=$'+(i+2)).join(',');
        await client.query(`UPDATE gm_ui_dictionary SET ${assignments},translation_status='READY',updated_at=now() WHERE gm_code=$1`,
          [code,...GM_CSV_LANGS.map(lang=>csvTranslations[lang])]);
      }
      await client.query(`UPDATE gm_ui_dictionary_pending SET status='APPROVED',reviewed_at=now(),gm_code=$2 WHERE pending_id=$1`,[id,code||null]);
      out.push({pending_id:id,gm_code:code,change_type:pr.change_type});
    }
    await client.query('COMMIT');
    if(out.some(x=>x.change_type==='NEW'||x.change_type==='CHANGED')){
      require('../../services/multilingual/ui/ui_dictionary_auto_publish').scheduleAutomation(db,'BUILDER_APPROVAL');
    }
    res.json({ok:true,mode:autoOnly?'AUTO_VERIFIED':'SELECTED',applied:out.length,skipped_count:skipped.length,skipped:skipped.slice(0,200),items:out});
  }catch(e){
    await client.query('ROLLBACK').catch(()=>{});
    res.status(500).json({ok:false,error:String(e&&e.message||e)});
  }finally{client.release();}
});

router.post('/api/gm/builder/ui-dictionary-auto/ignore',express.json({limit:'256kb'}),async(req,res)=>{
  const db=dbFrom(req),ids=(Array.isArray(req.body&&req.body.pending_ids)?req.body.pending_ids:[]).map(Number).filter(Number.isFinite);
  try{
    const r=await db.query(`UPDATE gm_ui_dictionary_pending SET status='IGNORED',reviewed_at=now() WHERE pending_id=ANY($1::bigint[]) AND status='PENDING' RETURNING pending_id`,[ids]);
    res.json({ok:true,ignored:r.rowCount});
  }catch(e){res.status(500).json({ok:false,error:String(e&&e.message||e)});}
});

// V2 automatic UI dictionary. Canonical runtime metadata is intentionally limited to:
// source_map / use_count / last_used_at / has_variable.
router.get('/api/gm/builder/ui-dictionary-auto/v2/status',async(req,res)=>{
  const db=dbFrom(req);
  try{
    const miss=uiV2.FOREIGN.map(l=>`COALESCE(${l},'')=''`).join(' OR ');
    const d=(await db.query(
      `SELECT COUNT(*)::int total,
              COUNT(*) FILTER(WHERE active_yn='Y')::int active,
              COUNT(*) FILTER(WHERE has_variable='Y')::int variable,
              COALESCE(SUM(use_count),0)::bigint use_count,
              COUNT(*) FILTER(WHERE translation_status<>'READY' OR ${miss})::int translation_pending
       FROM gm_ui_dictionary`
    )).rows[0];
    const recent=(await db.query(
      `SELECT gm_code,kr,translation_status,has_variable,use_count,last_used_at,updated_at,source_map
       FROM gm_ui_dictionary
       WHERE use_count>0 OR has_variable='Y'
       ORDER BY COALESCE(last_used_at,updated_at) DESC
       LIMIT 80`
    )).rows;
    res.json({ok:true,dictionary:d,recent});
  }catch(e){res.status(500).json({ok:false,error:String(e&&e.message||e)});}
});

router.post('/api/gm/builder/ui-dictionary-auto/v2/scan-static',(_req,res)=>res.status(410).json({ok:false,error:'STATIC_SOURCE_SCAN_REMOVED'}));

// Generated, versioned, per-language UI JSON. No dictionary scan triggered by ordinary users.
router.get('/api/gm/ui-dictionary/v2/auto/meta',async(req,res)=>{
 try{const m=await require('../../services/multilingual/ui/ui_dictionary_auto_publish').current(dbFrom(req));res.set('Cache-Control','no-store');res.json({ok:true,...m});}
 catch(e){res.status(500).json({ok:false,error:String(e&&e.message||e)});}
});
router.get('/api/gm/ui-dictionary/v2/auto/:lang/:version.json',async(req,res)=>{
 try{const svc=require('../../services/multilingual/ui/ui_dictionary_auto_publish');const lang=String(req.params.lang||'').toLowerCase();
 if(!svc.LANGS.includes(lang))return res.status(404).json({ok:false,error:'INVALID_LANG'});
 const pack=await svc.getPack(dbFrom(req),lang,String(req.params.version||''));
 if(!pack)return res.status(404).json({ok:false,error:'PACK_NOT_READY_OR_VERSION_MISMATCH'});
 res.set('Cache-Control','public,max-age=31536000,immutable');
 return require('../../services/pack_storage').send(res,require('path').join(svc.ROOT,pack.version,lang+'.json'));
 }catch(e){res.status(500).json({ok:false,error:String(e&&e.message||e)});}
});

router.post('/api/gm/ui-dictionary/v2/runtime-capture',express.json({limit:'256kb'}),async(req,res)=>{
  if(!captureAllowed(req))return res.json({ok:true,skipped:'NOT_DERZON'});
  try{
    const body=req.body||{},baseApp=s(body.source_app||body.sourceApp||'').toUpperCase();
    const items=(Array.isArray(body.items)?body.items:[]).slice(0,160).map(x=>({...x,
      source_app:(x&&x.source_app)||(x&&x.sourceApp)||baseApp||'GLOMART',
      source_surface:(x&&x.source_surface)||(x&&x.sourceSurface)||(x&&x.page)||'RUNTIME'
    }));
    if(!await verifyGuppyCapture(req,items))return res.status(403).json({ok:false,error:'GUPPY_SESSION_REQUIRED'});
    const stats=await captureRuntimeToPending(dbFrom(req),items);
    console.info('[GM_UI_CAPTURE_V004]',JSON.stringify({route:'v2',...stats}));
    res.json({ok:true,stats});
  }catch(e){runtimeCaptureError('v2-pending',e);res.status(500).json({ok:false,error:String(e&&e.message||e)});}
});

router.get('/api/gm/builder/ui-dictionary-auto/v2/automation-status',(req,res)=>{
 try{res.set('Cache-Control','no-store').json({ok:true,automation:require('../../services/multilingual/ui/ui_dictionary_auto_publish').autoStatus()});}
 catch(e){res.status(500).json({ok:false,error:String(e&&e.message||e)});}
});

let uiManualTranslationRunning=false;
// GM_UI_MANUAL_VERSION_V001: JSON button prepares privately; only admin version approval publishes.
// Existing server-level builder admin gate protects this POST route.
router.post('/api/gm/builder/ui-dictionary-auto/v2/publish-json',express.json({limit:'16kb'}),async(req,res)=>{
  const db=dbFrom(req);
  try{
    const svc=require('../../services/multilingual/ui/ui_dictionary_auto_publish');
    const state=svc.autoStatus();
    if(state.running||state.scheduled)return res.status(409).json({ok:false,error:'AUTO_TRANSLATION_RUNNING'});
    if(!uiV2.isIdle()||uiManualTranslationRunning)return res.status(409).json({ok:false,error:'TRANSLATION_RUNNING'});
    const result=await svc.prepareDraft(db);
    if(!result.ready)return res.status(409).json({ok:false,error:'UI_JSON_PREPARE_FAILED'});
    res.set('Cache-Control','no-store').json({ok:true,...result,public_version_unchanged:true});
  }catch(e){res.status(500).json({ok:false,error:String(e&&e.message||e)});}
});

router.post('/api/gm/builder/ui-dictionary-auto/v2/version-next',express.json({limit:'16kb'}),async(req,res)=>{
  const db=dbFrom(req);
  try{
    const svc=require('../../services/multilingual/ui/ui_dictionary_auto_publish');
    const state=svc.autoStatus();
    if(state.running||state.scheduled||!uiV2.isIdle()||uiManualTranslationRunning)
      return res.status(409).json({ok:false,error:'TRANSLATION_RUNNING'});
    const result=await svc.publishPreparedByAdmin(db);
    if(!result.ok)return res.status(409).json(result);
    res.set('Cache-Control','no-store').json(result);
  }catch(e){res.status(500).json({ok:false,error:String(e&&e.message||e)});}
});

router.post('/api/gm/builder/ui-dictionary-auto/v2/retry-translations' ,express.json({limit:'64kb'}),async(req,res)=>{
  // V036: legacy server-side GTX translation is deliberately disabled.
  return res.status(409).json({ok:false,error:'CLIENT_TRANSLATION_REQUIRED'});
  const db=dbFrom(req);
  try{
    const limit=Math.max(1,Math.min(50,Number(req.body&&req.body.limit||10)));
    const publisher=require('../../services/multilingual/ui/ui_dictionary_auto_publish');
    const state=publisher.autoStatus();
    // Scheduled automatic work yields to explicit manual work (V034 existing API).
    if(state.running||!uiV2.isIdle()||uiManualTranslationRunning)return res.status(409).json({ok:false,error:'TRANSLATION_RUNNING'});
    if(uiV2.upstreamRateLimited())return res.status(429).json({ok:false,error:'TRANSLATION_PROVIDER_RATE_LIMITED',upstream:uiV2.upstreamStatus()});
    if(!publisher.startManualTranslation())return res.status(409).json({ok:false,error:'TRANSLATION_RUNNING'});
    uiManualTranslationRunning=true;
    try{
      const items=await uiV2.retryPending(db,limit);
      const translated=items.reduce((n,x)=>n+Number(x.result&&x.result.translated||0),0);
      res.json({ok:true,count:items.length,translated,rate_limited:uiV2.upstreamRateLimited(),upstream:uiV2.upstreamStatus(),items});
    }finally{uiManualTranslationRunning=false;publisher.endManualTranslation();}
  }catch(e){res.status(500).json({ok:false,error:String(e&&e.message||e)});}
});

// V036: server supplies ONLY missing cells; Google requests originate from client device.
router.get('/api/gm/builder/ui-dictionary-auto/v2/client-missing', router.runMissing=async(req,res)=>{
 const db=dbFrom(req);
 try{
  const limit=Math.max(1,Math.min(100,Number(req.query.limit)||20));
  const cols=uiV2.FOREIGN;
  const where=cols.map(l=>`NULLIF(BTRIM(${l}::text),'') IS NULL`).join(' OR ');
  const result=await db.query(`SELECT gm_code,kr,${cols.join(',')} FROM gm_ui_dictionary
    WHERE active_yn='Y' AND NULLIF(BTRIM(kr::text),'') IS NOT NULL AND (${where})
    ORDER BY gm_code LIMIT $1`,[limit]);
  const items=result.rows.map(row=>({gm_code:row.gm_code,kr:row.kr,
     missing:cols.filter(l=>!String(row[l]||'').trim())}));
  res.set('Cache-Control','no-store').json({ok:true,items,count:items.length});
 }catch(e){res.status(500).json({ok:false,error:'CLIENT_MISSING_FAILED',detail:String(e.message||e)});}
});

// Each upload requires the EXISTING Builder per-operation derzon password hash check.
// Never trust an arbitrary GM_CODE/language or overwrite a translated cell.
// V038: repeat the existing mandatory admin session gate for this exact endpoint.
// It independently verifies derzon's HttpOnly session cookie and same-origin POST.
// No generic Builder write/delete permission is changed.
router.post('/api/gm/builder/ui-dictionary-auto/v2/client-upload',require('../admin_session_gate').middleware,express.json({limit:'128kb'}),router.runUpload=async(req,res)=>{
 const db=dbFrom(req),entries=req.body&&req.body.items;
 if(!Array.isArray(entries)||!entries.length||entries.length>100)return res.status(400).json({ok:false,error:'INVALID_BATCH_SIZE'});
 const seen=new Set(),validated=[];
 for(const x of entries){
  const code=String(x&&x.gm_code||'');const kr=String(x&&x.kr||'');
  const lang=String(x&&x.lang||'');const value=String(x&&x.value||'').trim();
  if(!/^GM_\d{4,}$/.test(code)||!uiV2.FOREIGN.includes(lang)||!kr.trim()||kr.length>500||!value||value.length>3000)
   return res.status(400).json({ok:false,error:'INVALID_CELL'});
  const srcSlots=(kr.match(/%[dsm]/g)||[]).join('|'),dstSlots=(value.match(/%[dsm]/g)||[]).join('|');
  if(srcSlots!==dstSlots)return res.status(400).json({ok:false,error:'PLACEHOLDER_MISMATCH',gm_code:code,lang});
  if(value===kr && !/^[\d\s%.,:()/-]+$/.test(kr))return res.status(400).json({ok:false,error:'UNTRANSLATED_VALUE',gm_code:code,lang});
  const sig=code+':'+lang;if(seen.has(sig))return res.status(400).json({ok:false,error:'DUPLICATE_CELL'});
  seen.add(sig);validated.push({code,kr,lang,value});
 }
 const handle=await db.connect();let inTx=false;
 try{
  await handle.query('BEGIN');inTx=true;
  // Lock all affected rows in deterministic order to avoid concurrent conflicts.
  const codes=[...new Set(validated.map(x=>x.code))].sort();const rows=new Map();
  for(const code of codes){
   const r=await handle.query(`SELECT gm_code,kr,${uiV2.FOREIGN.join(',')} FROM gm_ui_dictionary WHERE gm_code=$1 AND active_yn='Y' FOR UPDATE`,[code]);
   if(r.rows.length===1)rows.set(code,r.rows[0]);
  }
  let saved=0,already=0,stale=0;
  const touched=new Set();
  for(const x of validated){
   const row=rows.get(x.code);
   // Old queued translations cannot block current cells or overwrite a new source.
   if(!row||row.kr!==x.kr){stale++;continue;}
   touched.add(x.code);
   if(String(row[x.lang]||'').trim()){already++;continue;}
   await handle.query(`UPDATE gm_ui_dictionary SET ${x.lang}=$2,updated_at=now() WHERE gm_code=$1`,[x.code,x.value]);
   row[x.lang]=x.value;saved++;
  }
  for(const code of touched){
   const row=rows.get(code),missing=uiV2.FOREIGN.filter(l=>!String(row[l]||'').trim());
   await handle.query('UPDATE gm_ui_dictionary SET translation_status=$2 WHERE gm_code=$1',[code,missing.length?'PARTIAL':'READY']);
  }
  await handle.query('COMMIT');inTx=false;
  if(saved)require('../../services/multilingual/ui/ui_dictionary_auto_publish').scheduleAutomation(db,'CLIENT_TRANSLATION_SAVED');
  console.log('[GM_UI_CLIENT_DB_SAVED_V038]',JSON.stringify({cells:saved,already,rows:codes.length,auth:'DERZON_ADMIN_SESSION',source:'BUILDER_CLIENT'}));
  res.set('Cache-Control','no-store').json({ok:true,saved,already,stale,rows:touched.size});
 }catch(e){if(inTx)await handle.query('ROLLBACK').catch(()=>{});res.status(e.http||500).json({ok:false,error:'CLIENT_UPLOAD_FAILED',detail:String(e.message||e)});}
 finally{handle.release();}
});

// V039: separate, life-session-verified derzon client worker; existing translation routes preserved.
router.use(require('./ui_dictionary_derzon_worker'));
module.exports=router;
