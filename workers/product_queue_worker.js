'use strict';
// GM_PRODUCT_QUEUE_WORKER_V020_SEARCH_PRIORITY_TEST

const productService = require('../services/product/upsert');
const searchCategory = require('../services/product/search_category');
const searchController = require('../services/search_controller');
const i18nUpload = require('../services/product/i18n_upload');
const dynamicTranslation=require('../services/product/dynamic_translation');
const {norm:translationNorm} = require('../services/product/i18n_source_sync');

let started = false;
let scheduling = false;
let active = 0;
let timer = null;


// GM_SEARCH_PRIORITY_TEST_V001
// Do not start/continue new queue DB work while customer search is active.
// Active SQL is never cancelled. Workers yield between products and before
// queue status writes, so existing work drains naturally and search gets DB first.
let priorityPausedLog = false;
function sleep(ms){ return new Promise(resolve=>setTimeout(resolve,ms)); }
function priorityBlocked(pool){
  return !!pool && (Number(pool.__gmSearchPriorityActive||0)>0 || Date.now()<Number(pool.__gmSearchPriorityQuietUntil||0));
}
async function waitForSearchPriority(pool, stage){
  if(!priorityBlocked(pool)){
    if(priorityPausedLog){
      priorityPausedLog=false;
      console.log('[GM_QUEUE_PRIORITY] state=RESUME stage='+stage+' pool_idle='+Number(pool.idleCount||0)+' pool_waiting='+Number(pool.waitingCount||0));
    }
    return 0;
  }
  const started=Date.now();
  if(!priorityPausedLog){
    priorityPausedLog=true;
    console.log('[GM_QUEUE_PRIORITY] state=PAUSE stage='+stage+' search_active='+Number(pool.__gmSearchPriorityActive||0)+' pool_idle='+Number(pool.idleCount||0)+' pool_waiting='+Number(pool.waitingCount||0));
  }
  while(priorityBlocked(pool)) await sleep(25);
  const waited=Date.now()-started;
  if(priorityPausedLog){
    priorityPausedLog=false;
    console.log('[GM_QUEUE_PRIORITY] state=RESUME stage='+stage+' waited_ms='+waited+' pool_idle='+Number(pool.idleCount||0)+' pool_waiting='+Number(pool.waitingCount||0));
  }
  return waited;
}

// GM_PRODUCT_LOG_SUMMARY_V009
// Aggregate per search request + mall so normal operation emits one save summary, not one line per chunk.
const gmSearchSaveSummary = new Map();
function gmSaveSummaryKey(row){
  const rid=String(row&&row.request_id||'').trim().replace(/_C\d+$/i,'');
  return rid+'|'+String(row&&row.mall_code||'').trim()+'|'+String(row&&row.keyword||'').trim();
}
function queueSearchSaveSummary(row, received, inserted, updated, skipped){
  const key=gmSaveSummaryKey(row);
  let e=gmSearchSaveSummary.get(key);
  if(!e){ e={keyword:String(row.keyword||'').trim(),mall:String(row.mall_code||'').trim(),received:0,inserted:0,updated:0,skipped:0,timer:null}; gmSearchSaveSummary.set(key,e); }
  e.received+=Number(received||0); e.inserted+=Number(inserted||0); e.updated+=Number(updated||0); e.skipped+=Number(skipped||0);
  if(e.timer) clearTimeout(e.timer);
  e.timer=setTimeout(()=>{
    const cur=gmSearchSaveSummary.get(key);
    if(!cur) return;
    gmSearchSaveSummary.delete(key);
    console.log('[GM_SEARCH_SAVE] keyword='+cur.keyword+' mall='+cur.mall+' received='+cur.received+' new='+cur.inserted+' updated='+cur.updated+' skipped='+cur.skipped);
  },1200);
  if(e.timer && typeof e.timer.unref==='function') e.timer.unref();
}

function toInt(v, def){
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(1, Math.round(n)) : def;
}

async function fetchQueueRows(pool, limit){
  const client = await pool.connect();
  try{
    await client.query('BEGIN');
    const r = await client.query(`
      SELECT queue_id, request_id, mall_code, keyword, items_json, retry_count, status, result_json
      FROM gm_product_upsert_queue
      WHERE status IN ('pending','translation_pending')
      ORDER BY created_at ASC
      LIMIT $1
      FOR UPDATE SKIP LOCKED
    `, [limit]);
    const ids = r.rows.map(x => x.queue_id);
    if(ids.length){
      await client.query(`
        UPDATE gm_product_upsert_queue
        SET status='processing', locked_at=now()
        WHERE queue_id = ANY($1::bigint[])
      `, [ids]);
    }
    await client.query('COMMIT');
    return r.rows;
  }catch(e){
    try{ await client.query('ROLLBACK'); }catch(_){}
    throw e;
  }finally{
    client.release();
  }
}

function removeCompletedQueueRow(pool, row){
  return pool.query(
    "DELETE FROM gm_product_upsert_queue WHERE queue_id=$1 AND status='processing'",
    [row.queue_id]
  );
}

function canRemoveCompletedQueueRow(result){
  return result.saved > 0 && !result.errors?.length &&
    result.audit?.option_balance_ok !== false && !result.translation_failed;
}

async function markDone(pool, row, result){
  if(canRemoveCompletedQueueRow(result)){
    await removeCompletedQueueRow(pool, row);
    return;
  }
  await pool.query(`
    UPDATE gm_product_upsert_queue
    SET status=CASE WHEN COALESCE(($2::jsonb->>'translation_failed')::int,0)>0
        THEN 'translation_pending' ELSE 'done' END,
        processed_at=CASE WHEN COALESCE(($2::jsonb->>'translation_failed')::int,0)>0
          THEN NULL ELSE now() END,
        locked_at=NULL,error_message=NULL, result_json=$2::jsonb
    WHERE queue_id=$1
  `, [row.queue_id, JSON.stringify(result || {})]);
}

async function markFailed(pool, row, err, maxRetry){
  const nextRetry = Number(row.retry_count || 0) + 1;
  const nextStatus = nextRetry >= maxRetry ? 'failed' : 'pending';
  await pool.query(`
    UPDATE gm_product_upsert_queue
    SET status=$2, retry_count=$3, error_message=$4, locked_at=NULL,
        processed_at=CASE WHEN $2='failed' THEN now() ELSE processed_at END
    WHERE queue_id=$1
  `, [row.queue_id, nextStatus, nextRetry, String(err && err.message || err).slice(0, 2000)]);
}


async function applyUnclassifiedCategoryKeywordBatch(pool, productUids, incomingKeyword){
  const uids = Array.from(new Set((productUids || []).map(v => String(v || '').trim()).filter(Boolean)));
  const newKeyword = String(incomingKeyword || '').trim();
  if(!uids.length || !newKeyword) return { applied:false, reason:'empty_uid_or_keyword', updated:0 };

  const r = await pool.query(`
    WITH target AS (
      SELECT p.product_uid, p.category_keyword, $2::text AS new_keyword
      FROM gm_product p
      WHERE p.product_uid = ANY($1::text[])
        AND COALESCE(BTRIM(p.glomart_code),'') = ''
        AND EXISTS (
          SELECT 1
          FROM gm_keyword_translate kt
          WHERE BTRIM(COALESCE(kt.main_keyword_ko,'')) = BTRIM($2::text)
        )
    ), merged AS (
      SELECT t.product_uid,
             (
               SELECT string_agg(v.keyword, '|' ORDER BY v.keyword)
               FROM (
                 SELECT DISTINCT BTRIM(t.new_keyword) AS keyword
                 UNION
                 SELECT DISTINCT BTRIM(x) AS keyword
                 FROM unnest(string_to_array(COALESCE(t.category_keyword,''), '|')) AS x
                 WHERE BTRIM(x) <> ''
                   AND EXISTS (
                     SELECT 1
                     FROM gm_keyword_translate kt2
                     WHERE BTRIM(COALESCE(kt2.main_keyword_ko,'')) = BTRIM(x)
                   )
               ) v
               WHERE v.keyword <> ''
             ) AS category_keyword
      FROM target t
    )
    UPDATE gm_product p
       SET category_keyword = m.category_keyword,
           updated_at = now()
      FROM merged m
     WHERE p.product_uid = m.product_uid
       AND COALESCE(m.category_keyword,'') <> ''
       AND COALESCE(p.category_keyword,'') IS DISTINCT FROM COALESCE(m.category_keyword,'')
    RETURNING p.product_uid, p.category_keyword
  `, [uids, newKeyword]);

  return { applied:true, checked:uids.length, updated:r.rowCount || 0, keyword:newKeyword };
}

// GM_PRODUCT_QUEUE_BUNDLE_V002: validate and persist translations transported in
// the SAME items_json job as the original product. Product/option tables always
// win source-identity checks; no guessed PID/VID or stale translation may land.
function collectBundleTranslations(sourceItems){
  const jobs=[]; const seen=new Set();
  (Array.isArray(sourceItems)?sourceItems:[]).forEach(item=>{
    const rows=Array.isArray(item&&item.__gm_queue_translations)?item.__gm_queue_translations:[];
    rows.forEach(x=>{
      if(!x||!['PRODUCT','OPTION'].includes(x.type)||!['CPKR','ALKR'].includes(x.mall_code)||
         typeof x.code!=='string'||!translationNorm(x.source_text)||!Array.isArray(x.translations))return;
      const sig=[x.type,x.mall_code,x.code,translationNorm(x.source_text)].join('\u0000');
      if(seen.has(sig))return;seen.add(sig);jobs.push(x);
    });
  });
  return jobs;
}
async function saveBundleTranslation(pool,x){
  if(x.type==='PRODUCT'){
    const result=await pool.query(`SELECT product_name FROM public.gm_product
      WHERE mall_code=$1 AND product_id=$2 LIMIT 2`,[x.mall_code,x.code]);
    if(result.rows.length!==1||translationNorm(result.rows[0].product_name)!==translationNorm(x.source_text))
      throw new Error('QUEUE_PRODUCT_SOURCE_MISMATCH');
  }
  // OPTION is checked against the exact saved option_display_name and pi_vi
  // identity by the unchanged authoritative i18n_upload.save implementation.
  return i18nUpload.save(pool,x);
}
async function processBundleTranslations(pool,jobs){
  const failures=[];let saved=0;
  for(const x of jobs){
    await waitForSearchPriority(pool,'queue-translation');
    try{await saveBundleTranslation(pool,x);saved++;}
    catch(e){failures.push(Object.assign({},x,{__last_error:String(e&&e.code||e&&e.message||e).slice(0,200)}));}
  }
  return {received:jobs.length,saved,failed:failures.length,pending:failures};
}
async function retryBundleTranslations(pool,row,maxRetry){
  const result=row.result_json&&typeof row.result_json==='object'?row.result_json:{};
  const pending=Array.isArray(result.translation_pending)?result.translation_pending:[];
  const retried=await processBundleTranslations(pool,pending);
  result.translation_saved=Number(result.translation_saved||0)+retried.saved;
  result.translation_failed=retried.failed;
  result.translation_pending=retried.pending;
  const retryCount=Number(row.retry_count||0)+1;
  const status=retried.failed===0?'done':retryCount>=maxRetry?'failed':'translation_pending';
  if(status==='done' && canRemoveCompletedQueueRow(result)){
    await removeCompletedQueueRow(pool, row);
    console.log('[GM_QUEUE_TRANSLATION_RETRY]',{queue_id:row.queue_id,status,received:retried.received,saved:retried.saved,pending:retried.failed});
    return;
  }
  await pool.query(`UPDATE gm_product_upsert_queue
    SET status=$2,retry_count=$3,result_json=$4::jsonb,
        error_message=CASE WHEN $2='failed' THEN $5 ELSE NULL END,
        locked_at=NULL,processed_at=CASE WHEN $2 IN ('done','failed') THEN now() ELSE NULL END
    WHERE queue_id=$1`,[row.queue_id,status,retryCount,JSON.stringify(result),
     'translation_upsert_incomplete: '+retried.failed]);
  console.log('[GM_QUEUE_TRANSLATION_RETRY]',{queue_id:row.queue_id,status,received:retried.received,saved:retried.saved,pending:retried.failed});
}

async function processRow(pool, row){
  const raw = row.items_json;
  const sourceItems = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.items) ? raw.items : []);
  let queueCpSelectedCode='';
  const categoryT0=Date.now();
  try{
    const categoryOnce=await searchCategory.resolveQueueSearchCategory(pool,row.keyword,row.request_id);
    queueCpSelectedCode=String(categoryOnce.value||row.keyword||'').trim();
    // V008: normal category resolution is intentionally silent; failures remain logged.
  }catch(e){queueCpSelectedCode=String(row.keyword||'').trim();console.warn('[GM_PRODUCT_QUEUE_WORKER_CATEGORY_ONCE_WARN]',{queue_id:row.queue_id,request_id:row.request_id,keyword:row.keyword,ms:Date.now()-categoryT0,error:String(e&&e.message||e)});}
  const items=sourceItems.map(item=>Object.assign({},item||{},{cp_selected_code:queueCpSelectedCode,cpSelectedCode:queueCpSelectedCode}));
  const parent={mall_code:row.mall_code,keyword:row.keyword,requestId:row.request_id,cp_selected_code:queueCpSelectedCode};
  if(row.mall_code==='CPKR' && !String(row.request_id).startsWith('gm-requeue-missing:')){
    parent.recordDynamicSource=async(db,item)=>{
      try{await dynamicTranslation.noteInserted(db,row.request_id,[item]);}
      catch(cause){
        const error=new Error('Dynamic search source write failed',{cause});
        error.code='GM_DYNAMIC_SOURCE_WRITE';
        throw error;
      }
    };
  }
  let saved = 0;
  let inserted = 0;
  let updated = 0;
  let skipped = 0;
  let option_received = 0;
  let option_inserted = 0;
  let option_updated = 0;
  let option_skipped = 0;
  let option_nonactive = 0;
  let option_balance_ok = true;
  const skip_reason_count = {};
  const samples = [];
  const errors = [];
  const savedProductUids = [];
  for(const item of items){
    await waitForSearchPriority(pool,'product-item');
    try{
      const r = await productService.upsertProduct(pool, item, parent);
      if(r && r.ok){
        saved += 1;
        if(r.item && r.item.product_uid) savedProductUids.push(r.item.product_uid);
        if(r.action === 'inserted') inserted += 1;
        else updated += 1;
        const opt = r.item && r.item.option_result || {};
        option_received += Number(opt.received || 0);
        option_inserted += Number(opt.inserted || 0);
        option_updated += Number(opt.updated || 0);
        option_skipped += Number(opt.skipped || 0);
        option_nonactive += Number(opt.nonactive || 0);
        if(opt.balance_ok === false) option_balance_ok = false;
        if(samples.length < 5){
          samples.push({ action:r.action || 'saved', uid:r.item && r.item.product_uid, hit_count:r.item && r.item.hit_count, option_result:opt });
        }
      }else{
        skipped += 1;
        const reason = (r && r.reason) || 'unknown_skip';
        skip_reason_count[reason] = (skip_reason_count[reason] || 0) + 1;
        if(samples.length < 8){
          samples.push({ action:'skip', reason, missing:r && r.missing, uid:r && r.uid, pi_ii_vi:r && r.pi_ii_vi, product_id:r && r.product_id, url:r && r.source_url, title:r && r.title_sample });
        }
      }
    }catch(e){
      if(e.code==='GM_DYNAMIC_SOURCE_WRITE')throw e;
      skipped += 1;
      const reason = String(e && e.message || e);
      errors.push(reason);
      skip_reason_count[reason] = (skip_reason_count[reason] || 0) + 1;
      if(samples.length < 8) samples.push({ action:'error', reason });
    }
  }
  const bundleJobs=collectBundleTranslations(sourceItems);
  const bundle=await processBundleTranslations(pool,bundleJobs);
  if(bundleJobs.length)console.log('[GM_QUEUE_TRANSLATION_SAVE]',{
    queue_id:row.queue_id,requested:bundle.received,saved:bundle.saved,failed:bundle.failed
  });
  option_balance_ok = option_balance_ok && option_received === (option_inserted + option_updated + option_skipped);
  let category_keyword_batch = { applied:false, reason:'not_run', updated:0 };
  try{
    await waitForSearchPriority(pool,'category-keyword-batch');
    category_keyword_batch = await applyUnclassifiedCategoryKeywordBatch(pool, savedProductUids, row.keyword);
  }catch(e){
    category_keyword_batch = { applied:false, reason:'error', updated:0, error:String(e && e.message || e) };
    console.warn('[GM_PRODUCT_QUEUE_CATEGORY_KEYWORD_BATCH_WARN]', { queue_id:row.queue_id, request_id:row.request_id, keyword:row.keyword, error:category_keyword_batch.error });
  }
  const audit = {
    search_result_count:items.length,
    product_inserted:inserted,
    product_updated:updated,
    product_skipped:skipped,
    product_balance_ok:items.length === (inserted + updated + skipped),
    option_received,
    option_inserted,
    option_updated,
    option_skipped,
    option_nonactive,
    option_balance_ok
  };
  audit.translation_received=bundle.received;
  audit.translation_saved=bundle.saved;
  audit.translation_failed=bundle.failed;
  const result = { received: items.length, saved, inserted, updated, skipped, audit, category_keyword_batch,
    translation_received:bundle.received,translation_saved:bundle.saved,translation_failed:bundle.failed,
    translation_pending:bundle.pending,skip_reason_count, samples, errors: errors.slice(0, 5) };
  queueSearchSaveSummary(row, items.length, inserted, updated, skipped);
  if(errors.length){ console.warn('[GM_SEARCH_SAVE_ERROR] keyword='+String(row.keyword||'').trim()+' errors='+errors.length+' first='+String(errors[0]||'')); }
  if(items.length && saved === 0){
    // V017: worker가 0건 저장일 때 route/DB 상태 확인을 위해 failed 재시도 루프만 만들지 않고
    // done_with_zero로 남긴다. 실제 원인은 result_json.skip_reason_count / samples에서 확인한다.
    result.zero_saved = true;
    result.warning = 'queue processed but no gm_product rows saved: ' + (Object.keys(skip_reason_count).join(' | ') || 'unknown mapping error');
  }
  return result;
}

async function runClaimed(pool, row, opts){
  active += 1;
  try{
    if(row.status==='translation_pending'){
      await retryBundleTranslations(pool,row,opts.maxRetry);
      return;
    }
    const result = await processRow(pool, row);
    await waitForSearchPriority(pool,'mark-done');
    await markDone(pool, row, result);
  }catch(e){
    await waitForSearchPriority(pool,'mark-failed');
    await markFailed(pool, row, e, opts.maxRetry);
  }finally{
    active = Math.max(0, active - 1);
    setImmediate(function(){ tick(pool, opts); });
  }
}

async function tick(pool, opts){
  if(scheduling) return;
  scheduling = true;
  try{
    if(priorityBlocked(pool)){
      if(!priorityPausedLog){
        priorityPausedLog=true;
        console.log('[GM_QUEUE_PRIORITY] state=PAUSE stage=tick search_active='+Number(pool.__gmSearchPriorityActive||0)+' pool_idle='+Number(pool.idleCount||0)+' pool_waiting='+Number(pool.waitingCount||0));
      }
      return;
    }
    if(priorityPausedLog){
      priorityPausedLog=false;
      console.log('[GM_QUEUE_PRIORITY] state=RESUME stage=tick pool_idle='+Number(pool.idleCount||0)+' pool_waiting='+Number(pool.waitingCount||0));
    }
    const allowedConcurrency = await searchController.allowedConcurrency(pool, active);
    // Reserve DB capacity for customer search even while queue is allowed to run.
    // Default 3 prevents the queue worker from occupying the old 6~8 slots seen in logs.
    const priorityMaxActive = toInt(process.env.GM_PRODUCT_QUEUE_PRIORITY_MAX_ACTIVE, 3);
    const effectiveConcurrency = Math.min(allowedConcurrency, priorityMaxActive);
    const available = Math.max(0, effectiveConcurrency - active);
    if(available <= 0) return;
    const rows = await fetchQueueRows(pool, Math.min(opts.batchRows, available));
    for(const row of rows){
      // Claim is already committed as status=processing. Each claimed queue_id gets one runner.
      void runClaimed(pool, row, opts);
    }
  }catch(e){
    console.error('[GM_PRODUCT_QUEUE_WORKER] tick failed:', String(e && e.message || e));
  }finally{
    scheduling = false;
  }
}

function startProductQueueWorker(pool, options){
  if(started) return { started:false, reason:'already_started' };
  if(!pool || typeof pool.query !== 'function') return { started:false, reason:'invalid_pool' };
  const opts = Object.assign({
    intervalMs: toInt(process.env.GM_PRODUCT_QUEUE_INTERVAL_MS, 5000),
    batchRows: toInt(process.env.GM_PRODUCT_QUEUE_BATCH_ROWS, 10),
    maxRetry: toInt(process.env.GM_PRODUCT_QUEUE_MAX_RETRY, 3)
  }, options || {});
  started = true;
  timer = setInterval(function(){ tick(pool, opts); }, opts.intervalMs);
  if(timer && timer.unref) timer.unref();
  setTimeout(function(){ tick(pool, opts); }, 1000);
  console.log('[GM_PRODUCT_QUEUE_WORKER] started', opts);
  return { started:true, opts };
}

module.exports = { startProductQueueWorker };
