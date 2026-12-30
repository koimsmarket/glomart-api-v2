'use strict';
const optionTextSql=require('./i18n_option_text');


const { randomUUID } = require('node:crypto');
const { LANGS, norm, origin, sourceChanged, resolveOption } = require('./i18n_source_sync');
const { save } = require('./i18n_upload');

const primary = new Set(['en','uz','ne','km','mn','my','kk','si','lo']);
const fixedPivot = new Set(['uz','ne','mn','my']);
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
let cleanupAfter=0;
const waiters=new Set();

let workRevision=0;
function wakeWorkers(){
  workRevision++;
  for(const wake of waiters)wake();
}

function waitForWork(ms,signal,since=workRevision){
  if(since!==workRevision)return Promise.resolve();
  if(signal?.aborted)return Promise.resolve();
  return new Promise(resolve=>{
    const timer=setTimeout(wake,ms);
    function wake(){
      clearTimeout(timer);
      waiters.delete(wake);
      signal?.removeEventListener('abort',wake);
      resolve();
    }
    waiters.add(wake);
    signal?.addEventListener('abort',wake,{once:true});
  });
}

async function maintainWorker(pool,body,release=false){
  const {workerId}=body||{};
  if(!uuid.test(workerId))return {invalid:true};
  if(release)for(const job of keywords.values()){
    if(job.workerId===workerId){job.workerId=null;job.token=null;wakeWorkers();}
  }
  const sql=release
    ?`UPDATE gm_dynamic_translation_job SET state='waiting',available_at=now(),
       worker_id=NULL,lease_token=NULL,lease_until=NULL,updated_at=now()
       WHERE worker_id=$1 AND state='leased'`
    :`UPDATE gm_dynamic_translation_job SET lease_until=now()+interval '8 seconds'
       WHERE worker_id=$1 AND state='leased' AND lease_until>now()`;
  const result=await pool.query(sql,[workerId]);
  if(release&&result.rowCount)wakeWorkers();
  return {count:result.rowCount};
}
const maxActive = Math.max(1, Math.min(100, Number.parseInt(process.env.GM_DYNAMIC_MAX_ACTIVE, 10) || 10));

function searchId(value) {
  const id = String(value || '').trim().replace(/_C\d{1,4}$/i, '').replace(/_CPKR$/i, '');
  return /^[a-z0-9_.:-]{1,160}$/i.test(id) ? id : '';
}

function usesPivot(lang, policy) {
  return fixedPivot.has(lang) || (['hi','ur'].includes(lang) &&
    (policy.indic_languages?.[lang] || policy.language_engines?.[lang]) === 'indictrans2');
}

async function noteInserted(pool, requestId, items) {
  const id=searchId(requestId);
  if (!id || !items.length) return;
  await pool.query(`INSERT INTO gm_dynamic_search_source(search_id,type,mall_code,code,source_text,parent_code)
    SELECT $1,type,'CPKR',code,source_text,parent_code
    FROM jsonb_to_recordset($2::jsonb) AS x(type text,code text,source_text text,parent_code text)
    WHERE length(source_text) BETWEEN 1 AND 4000
    ON CONFLICT DO NOTHING`, [id, JSON.stringify(items)]);
}

async function getPolicy(pool) {
  const {rows}=await pool.query("SELECT config_value FROM gm_runtime_config WHERE config_key='translation_engine_policy'");
  return JSON.parse(rows[0]?.config_value || '{}');
}

async function request(pool, body) {
  const {lang, reason, items}=body || {};
  const id=searchId(body?.searchId);
  if (!id || !LANGS.includes(lang) || lang==='ko' || !['429','offline'].includes(reason) ||
      !Array.isArray(items) || !items.length || items.length>100 ||
      items.some(x=>!x||!['PRODUCT','OPTION'].includes(x.type)||typeof x.code!=='string'||x.code.length>160||
        typeof x.source_text!=='string'||!x.source_text||x.source_text.length>4000)) return {invalid:true};
  const policy=await getPolicy(pool);
  if (reason==='offline' && !(policy.google===false && (policy.android||policy.model&&policy.model!=='off'))) return {invalid:true};
  const pivot=usesPivot(lang,policy);
  // For a cached results page, accept only an exact current CPKR catalog match.
  const fromCatalog=id==='gm-server-display';
  const sources=fromCatalog?`
    SELECT 'PRODUCT'::text AS type,'CPKR'::text AS mall_code,x.code,x.source_text
      FROM jsonb_to_recordset($2::jsonb) AS x(type text,code text,source_text text)
      JOIN public.gm_product p ON p.mall_code='CPKR' AND p.product_id=x.code
      WHERE x.type='PRODUCT' AND x.code ~ '^[0-9]+$'
        AND regexp_replace(btrim(p.product_name),'[[:space:]]+',' ','g')=x.source_text
    UNION
    SELECT 'OPTION'::text,'CPKR'::text,x.code,x.source_text
      FROM jsonb_to_recordset($2::jsonb) AS x(type text,code text,source_text text)
      JOIN public.gm_product_option o ON o.mall_code='CPKR' AND o.pi_ii_vi=x.code
      WHERE x.type='OPTION' AND regexp_replace(btrim(${optionTextSql('o')}),'[[:space:]]+',' ','g')=x.source_text
  `:`
    SELECT DISTINCT s.type,s.mall_code,s.code,s.source_text
    FROM gm_dynamic_search_source s
    JOIN jsonb_to_recordset($2::jsonb) AS x(type text,code text,source_text text)
      ON x.type=s.type AND x.code=s.code AND x.source_text=s.source_text
    WHERE s.search_id=$1 AND s.created_at>now()-interval '15 minutes'
  `;
  const {rows}=await pool.query(`WITH requested AS (
    ${sources}
  ), related AS (
    SELECT * FROM requested
    UNION
    SELECT s.type,s.mall_code,s.code,s.source_text FROM gm_dynamic_search_source s
    JOIN jsonb_to_recordset($2::jsonb) AS x(type text,code text,source_text text)
      ON x.type='PRODUCT' AND x.code=s.parent_code
    WHERE $1<>'gm-server-display' AND s.search_id=$1 AND s.type='OPTION' AND s.created_at>now()-interval '15 minutes'
  ), candidates AS (
    SELECT *, $3::text lang, $4::smallint priority, $5::boolean AND source_text ~ '[가-힣ㄱ-ㅎㅏ-ㅣ]' pivot
    FROM related
    UNION ALL
    SELECT *, 'en', 0, false FROM related
    WHERE $5 AND source_text ~ '[가-힣ㄱ-ㅎㅏ-ㅣ]'
  ), queued AS (
    INSERT INTO gm_dynamic_translation_job(type,mall_code,code,source_text,lang,priority,pivot)
    SELECT type,mall_code,code,source_text,lang,priority,pivot FROM candidates
    ON CONFLICT (type,mall_code,code,(md5(source_text)),lang) DO NOTHING
  )
  SELECT r.type,r.code,j.state,j.result
  FROM requested r LEFT JOIN gm_dynamic_translation_job j ON j.type=r.type AND j.mall_code=r.mall_code
    AND j.code=r.code AND j.source_text=r.source_text AND j.lang=$3`, [id,JSON.stringify(items.map(x=>({...x,source_text:norm(x.source_text)}))),lang,primary.has(lang)?1:2,pivot]);
  if(rows.some(row=>row.state==null))wakeWorkers();
  return {accepted:rows};
}

// Check the current source and its translation before spending a PC request.
async function enqueueDetail(pool,mall,pid,lang,reason){
 const policy=await getPolicy(pool);
 if(reason==='offline'&&!(policy.google===false&&(policy.android||policy.model&&policy.model!=='off')))return;
 const result=await pool.query(`WITH candidates AS (
   SELECT code,source_text FROM gm_detail_block_translation WHERE mall_code=$1 AND product_id=$2
   AND NOT(translations ? $3::text)
 )
 INSERT INTO gm_dynamic_translation_job(type,mall_code,code,source_text,lang,priority,pivot)
 SELECT 'DETAIL',$1,code,source_text,$3::text,$4::smallint,$5::boolean FROM candidates
 UNION ALL SELECT 'DETAIL',$1,code,source_text,'en',0,false FROM candidates WHERE $5::boolean
 ON CONFLICT (type,mall_code,code,md5(source_text),lang) DO UPDATE
 SET state='waiting',error_count=0,last_error=NULL,available_at=now(),updated_at=now()
 WHERE gm_dynamic_translation_job.state IN ('failed','waiting')
 AND gm_dynamic_translation_job.last_error='DYNAMIC_REQUEST_TOO_LONG_OR_UNSUPPORTED'`,[mall,pid,lang,primary.has(lang)?1:2,usesPivot(lang,policy)]);
 if(result.rowCount)wakeWorkers();
}
async function stored(pool, job) {
  if(job.type==='DETAIL')return require('./detail_i18n').stored(pool,job);
  const option=job.type==='OPTION';
  const mapping=option?await resolveOption(pool,job.mall_code,job.code):null;
  if(option&&!mapping.ok)return {obsolete:true};
  const translationCode=option?mapping.pi_vi:job.code;
  const sourceTable=option?'gm_product_option':'gm_product';
  const sourceKey=option?'pi_ii_vi':'product_id';
  const sourceField=option?optionTextSql('s'):'s.product_name';
  const translationTable=option?'gm_option_translation':'gm_product_translation';
  const translationKey=option?'pi_vi':'product_id';
  const {rows}=await pool.query(`SELECT ${sourceField} AS original, to_jsonb(t) AS translated
    FROM public.${sourceTable} s LEFT JOIN public.${translationTable} t
       ON t.mall_code=s.mall_code AND t.${translationKey}=$3
    WHERE s.mall_code=$1 AND s.${sourceKey}=$2 LIMIT 2`,[job.mall_code,job.code,translationCode]);
  return storedValue(job,rows);
}
function storedValue(job,rows){
  const source=origin(job.source_text);
  if(rows.length!==1 || !source || source===job.lang || norm(rows[0].original)!==job.source_text)return {obsolete:true};
  const row=rows[0].translated;
  const text=norm(row?.[job.lang]);
  const stamp=row?.translation_source?.['__original_'+job.lang];
  return {source,text:text && text!==job.source_text && norm(row?.[source])===job.source_text &&
    (stamp?norm(stamp)===job.source_text:row?.translation_status!=='U') &&
    (job.lang==='en'||row?.translation_source?.[job.lang]!=='OFF')?text:''};
}


// GM_SEARCH_V002. Short-lived search terms use the existing Dynamic PC worker.
// No product rows, durable logs or dictionary entries are created for these requests.
const keywords=new Map(), keywordIds=new Map(), keywordRates=new Map();

function finishKeyword(job,ko){
  clearTimeout(job.timer);
  keywords.delete(job.key);keywordIds.delete(job.id);
  job.resolve(ko);
}
function keywordRequest(lang,src,client){
  const now=Date.now();
  // Keep bounded jobs alive across PC reconnects, even before its first claim.
  for(const [ip,r] of keywordRates)if(r.until<=now)keywordRates.delete(ip);
  if(keywordRates.size>=1024&&!keywordRates.has(client))return Promise.resolve('');
  const rate=keywordRates.get(client)||{count:0,until:now+60000};
  keywordRates.set(client,rate);
  if(++rate.count>30)return Promise.resolve('');
  const key=JSON.stringify([lang,src]);
  const old=keywords.get(key);
  if(old)return old.promise;
  if(keywords.size>=32)return Promise.resolve('');
  const job={key,id:'kw-'+randomUUID(),text:src,sourceLang:({tw:'zh-TW',zh:'zh-CN',ko:'auto'})[lang]||lang};
  job.promise=new Promise(resolve=>{job.resolve=resolve;});
  job.timer=setTimeout(()=>finishKeyword(job,''),8000);
  keywords.set(key,job);keywordIds.set(job.id,job);wakeWorkers();
  return job.promise;
}
function claimKeywords(workerId,count,total=0){
  const active=[...keywords.values()].filter(j=>j.workerId);
  const free=Math.min(4,count-active.filter(j=>j.workerId===workerId).length,maxActive-total-active.length);
  const tasks=[];
  for(const job of keywords.values()){
    if(tasks.length>=free)break;
    if(job.workerId)continue;
    job.workerId=workerId;job.token=randomUUID();
    tasks.push({id:job.id,token:job.token,lang:'ko',sourceLang:job.sourceLang,text:job.text});
  }
  return tasks;
}
function settleKeyword(body){
  const job=keywordIds.get(body.id);
  if(!job||!job.workerId||job.workerId!==body.workerId||job.token!==body.token)return {expired:true};
  const ko=typeof body.text==='string'?body.text.trim():'';
  const valid=ko.length<=120&&/[가-힣]/.test(ko)&&!/[<>\x00-\x1f]/.test(ko)&&ko!==job.text;
  finishKeyword(job,valid?ko:'');
  return {completed:valid};
}
// Each nonempty mobile line needs "[1001] " plus a newline between rows.
const catalogBudget=4000, catalogCapacity=Math.floor((catalogBudget+1)/9);
async function claimOnce(pool, body, catalogOnly=false) {
  const {workerId, count}=body || {};
  if(!uuid.test(workerId)||!Number.isInteger(count)||count<1||count>(catalogOnly?catalogCapacity:30))return {invalid:true};
  // Defer new bulk work under pressure; do not delay heartbeat, settle or release.
  const free=(pool.options?.max??10)-(pool.totalCount||0)+(pool.idleCount||0);
  if(pool.waitingCount||free<=0)return {tasks:[]};
  const searchBusy=pool.__gmSearchPriorityActive>0||pool.__gmSearchPriorityQuietUntil>Date.now();
  if(searchBusy&&free<=2&&!keywords.size)return {tasks:[]};
  if(!searchBusy&&free>=2&&Date.now()>=cleanupAfter){
    cleanupAfter=Date.now()+60000;
    void pool.query(`WITH expired AS (
      SELECT ctid FROM gm_dynamic_search_source WHERE created_at<now()-interval '1 hour' LIMIT 5000
    ), old_jobs AS (
      SELECT id FROM gm_dynamic_translation_job WHERE state IN ('done','failed') AND updated_at<now()-interval '1 day' LIMIT 5000
    ), removed AS (
      DELETE FROM gm_dynamic_search_source WHERE ctid IN(SELECT ctid FROM expired)
    )
    DELETE FROM gm_dynamic_translation_job WHERE id IN(SELECT id FROM old_jobs)
      AND state IN ('done','failed') AND updated_at<now()-interval '1 day'`).catch(error=>console.warn('[GM_DYNAMIC_CLEANUP]',error.code||error.name));
  }
  const client=await pool.connect();
  let jobs;
  const token=randomUUID();
  const batch=catalogOnly&&count>1;
  try{
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtext('gm_dynamic_translation_claim'))");
    if(!catalogOnly&&keywords.size){
      const leases=await client.query("SELECT count(*)::int AS total,count(*) FILTER (WHERE worker_id=$1)::int AS mine FROM gm_dynamic_translation_job WHERE state='leased' AND lease_until>now()",[workerId]);
      const {mine,total}=leases.rows[0];
      const urgent=claimKeywords(workerId,count-mine,total);
      if(urgent.length){await client.query('COMMIT');return {tasks:urgent};}
    }
    const inFlight=[...keywords.values()].filter(j=>j.workerId);
    const remaining=count-inFlight.filter(j=>j.workerId===workerId).length;
    const {rows}=await client.query(`WITH capacity AS (
      SELECT LEAST($2, $3-count(*)::int, $2-(count(*) FILTER(WHERE worker_id=$1))::int) AS capacity
      FROM gm_dynamic_translation_job WHERE state='leased' AND lease_until>now()
    ), candidates AS (
      SELECT j.id,p.result AS pivot_text,p.state AS pivot_state,j.priority,j.available_at,
       length(CASE WHEN j.pivot THEN coalesce(p.result,j.source_text) ELSE j.source_text END)+8 AS cost
      FROM gm_dynamic_translation_job j
      LEFT JOIN gm_dynamic_translation_job p ON j.pivot AND p.lang='en' AND p.type=j.type
        AND p.mall_code=j.mall_code AND p.code=j.code AND p.source_text=j.source_text
      WHERE ((j.state='waiting' AND (j.available_at<=now() OR j.worker_id IS DISTINCT FROM $1::uuid))
          OR (j.state='leased' AND j.lease_until<=now()))
        AND (NOT j.pivot OR p.state IN ('done','failed'))
      ORDER BY j.priority,j.available_at,j.id
      LIMIT (SELECT GREATEST(capacity,0) FROM capacity) FOR UPDATE OF j SKIP LOCKED
    ), picked AS (
      ${batch?`SELECT * FROM (
        SELECT *,sum(cost) OVER w AS used,row_number() OVER w AS pos FROM candidates
        WINDOW w AS (ORDER BY priority,available_at,id)
      ) sized WHERE pos=1 OR used-1<=${catalogBudget}`:'SELECT * FROM candidates'}
    )
    UPDATE gm_dynamic_translation_job j SET state='leased', worker_id=$1, lease_token=$4,
      lease_until=now()+interval '${batch?45:8} seconds',updated_at=now()
    FROM picked WHERE j.id=picked.id RETURNING j.*,picked.pivot_text,picked.pivot_state`,[workerId,remaining,(batch&&!process.env.GM_DYNAMIC_MAX_ACTIVE?catalogCapacity:maxActive)-inFlight.length,token]);
    jobs=rows;
    await client.query('COMMIT');
  }catch(error){await client.query('ROLLBACK');throw error;}
  finally{client.release();}
  const tasks=[];
  // One snapshot for title lookups only. Settle still checks each live source under its lease.
  const products=batch?jobs.filter(j=>j.type==='PRODUCT'&&j.mall_code==='CPKR'):[];
  const byId=new Map();
  if(products.length>1){
    const {rows}=await pool.query(`SELECT s.product_id,s.product_name AS original,to_jsonb(t) AS translated
      FROM public.gm_product s LEFT JOIN public.gm_product_translation t
       ON t.mall_code=s.mall_code AND t.product_id=s.product_id
      WHERE s.mall_code='CPKR' AND s.product_id=ANY($1::text[])`,[products.map(j=>j.code)]);
    for(const row of rows){
      const key=String(row.product_id);
      if(!byId.has(key))byId.set(key,[]);
      byId.get(key).push(row);
    }
  }
  const cached=[];
  for (const job of jobs) {
    const known=products.length>1&&job.type==='PRODUCT'&&job.mall_code==='CPKR'
      ?storedValue(job,byId.get(job.code)||[]):await stored(pool,job);
    if(batch&&known.text&&known.text.length<=10000&&job.type==='PRODUCT'){
      cached.push({id:job.id,result:known.text});
    }else if(known.text||known.obsolete||job.pivot_state==='failed'){
      await settle(pool,{workerId,token,id:job.id,internal:true,
        text:known.text,error:known.text?'':known.obsolete?'SOURCE_CHANGED':'PIVOT_FAILED'});
    }else{
      tasks.push({id:job.id,token,lang:job.lang,sourceLang:job.pivot?'en':known.source,text:job.pivot?job.pivot_text:job.source_text});
    }
  }
  if(cached.length)await pool.query(`UPDATE gm_dynamic_translation_job j SET state='done',result=x.result,updated_at=now()
    FROM jsonb_to_recordset($1::jsonb) x(id bigint,result text)
    WHERE j.id=x.id AND j.worker_id=$2 AND j.lease_token=$3 AND j.state='leased' AND j.lease_until>now()`,
    [JSON.stringify(cached),workerId,token]);
  return {tasks};
}

async function claim(pool,body,signal){
  const deadline=Date.now()+12000;
  while(!signal?.aborted){
    const result=await claimOnce(pool,body);
    if(signal?.aborted){
      if(result.tasks?.length)await maintainWorker(pool,body,true);
      break;
    }
    if(result.invalid||result.tasks.length||Date.now()>=deadline)return result;
    await waitForWork(1000,signal);
  }
  return {tasks:[]};
}

/* Mobile title batches use one transaction. Other types and exceptional
 * original-language changes retain the individual settlement path. */
async function settleCatalog(pool,workerId,rows){
  const token=rows[0].token, pending=new Map(rows.map(r=>[String(r.id),r]));
  let completed=0;
  if(rows.length>1){
    const db=await pool.connect();
    try{
      await db.query('BEGIN');
      const {rows:jobs}=await db.query(`SELECT id,code,lang,source_text FROM gm_dynamic_translation_job
        WHERE worker_id=$1 AND lease_token=$2 AND id=ANY($3::bigint[])
          AND state='leased' AND lease_until>now() AND type='PRODUCT' AND mall_code='CPKR'
        ORDER BY id FOR UPDATE`,[workerId,token,[...pending.keys()]]);
      const lang=jobs[0]?.lang;
      const unique=new Set();
      const candidates=jobs.filter(j=>{
        const text=norm(pending.get(String(j.id)).text);
        if(j.lang!==lang||!LANGS.includes(lang)||lang==='ko'||origin(j.source_text)!=='ko'||
           !text||text.length>10000||text===j.source_text||unique.has(j.code))return false;
        unique.add(j.code);return true;
      });
      if(candidates.length){
        const {rows:products}=await db.query(`SELECT product_id,product_name FROM public.gm_product
          WHERE mall_code='CPKR' AND product_id=ANY($1::text[]) ORDER BY product_id FOR SHARE`,[[...unique]]);
        const originals=new Map();
        for(const p of products){
          const code=String(p.product_id);
          originals.set(code,originals.has(code)?null:norm(p.product_name));
        }
        const valid=candidates.filter(j=>originals.get(j.code)===j.source_text);
        if(valid.length){
          const keys=valid.map(j=>j.code);
          await db.query(`SELECT pg_advisory_xact_lock(hashtext('gm_product_translation:CPKR'),hashtext(code))
            FROM (SELECT unnest($1::text[]) code ORDER BY code) ordered`,[keys]);
          const {rows:existing}=await db.query(`SELECT * FROM public.gm_product_translation
            WHERE mall_code='CPKR' AND product_id=ANY($1::text[]) ORDER BY product_id FOR UPDATE`,[keys]);
          const prior=new Map(existing.map(t=>[String(t.product_id),t]));
          const updates=[],done=[];
          for(const j of valid){
            const row=prior.get(j.code);
            if(row&&sourceChanged(row,j.source_text,'ko'))continue;
            const known=storedValue(j,[{original:j.source_text,translated:row}]);
            if(known.text&&row.translation_engines?.[lang]==='G'){
              done.push({id:j.id,result:known.text});continue;
            }
            if(row?.translation_engines?.[lang]==='G'&&norm(row[lang]))continue;
            updates.push({code:j.code,original:j.source_text,value:norm(pending.get(String(j.id)).text)});
          }
          if(updates.length){
            // lang is allowlisted above. Never change the completion flag or other languages.
            const written=await db.query(`INSERT INTO public.gm_product_translation AS t
              (mall_code,product_id,ko,"${lang}",translation_source,translation_engines)
              SELECT 'CPKR',code,original,value,jsonb_build_object('${lang}','ON','__original_${lang}',original),
                jsonb_build_object('${lang}','G')
              FROM jsonb_to_recordset($1::jsonb) x(code text,original text,value text)
              ON CONFLICT(mall_code,product_id) DO UPDATE SET "${lang}"=excluded."${lang}",
                translation_source=coalesce(t.translation_source,'{}'::jsonb)||excluded.translation_source,
                translation_engines=coalesce(t.translation_engines,'{}'::jsonb)||excluded.translation_engines
              RETURNING *`,[JSON.stringify(updates)]);
            const byCode=new Map(valid.map(j=>[j.code,j]));
            for(const row of written.rows){
              const j=byCode.get(String(row.product_id));
              const result=storedValue(j,[{original:j.source_text,translated:row}]).text;
              if(!result)throw Error('TRANSLATION_NOT_STORED');
              done.push({id:j.id,result});
            }
          }
          if(done.length){
            const settled=await db.query(`UPDATE gm_dynamic_translation_job j SET state='done',result=x.result,updated_at=now()
              FROM jsonb_to_recordset($1::jsonb) x(id bigint,result text)
              WHERE j.id=x.id AND j.worker_id=$2 AND j.lease_token=$3 AND j.state='leased' AND j.lease_until>now()
              RETURNING j.id`,[JSON.stringify(done),workerId,token]);
            if(settled.rows.length!==done.length)throw Error('LEASE_CHANGED');
            completed=done.length;
            for(const j of done)pending.delete(String(j.id));
          }
        }
      }
      await db.query('COMMIT');
    }catch(err){
      await db.query('ROLLBACK');
      console.warn('[dynamic] title batch fallback',err.code||'validation');
      completed=0;
      for(const r of rows)pending.set(String(r.id),r);
    }finally{db.release();}
  }
  for(const {id,token,text} of pending.values()){
    if((await settle(pool,{workerId,id,token,text})).completed)completed++;
  }
  return completed;
}

async function settle(pool, body) {
  const {workerId,token,id,internal}=body;
  if(typeof id==='string'&&id.startsWith('kw-'))return settleKeyword(body);
  if(!uuid.test(workerId)||!uuid.test(token)||!/^\d{1,18}$/.test(String(id)))return {invalid:true};
  const text=norm(body.text);
  if(text.length>require('./detail_i18n').maxTranslation||(!text&&!body.error))return {invalid:true};
  const client=await pool.connect();
  try{
    await client.query('BEGIN');
    const lock=await client.query(`SELECT * FROM gm_dynamic_translation_job WHERE id=$1 AND worker_id=$2
      AND lease_token=$3 AND state='leased' AND lease_until>now() FOR UPDATE`,[id,workerId,token]);
    const job=lock.rows[0];
    if(!job){await client.query('COMMIT');return {expired:true};}
    if(job.type!=='DETAIL'&&text.length>10000){await client.query('ROLLBACK');return {invalid:true};}
    if(text){
      // Translation and job completion commit together on the lease's connection.
      if(!internal){
        const known=await stored(client,job);
        if(known.obsolete){
          await client.query("UPDATE gm_dynamic_translation_job SET state='failed',last_error='SOURCE_CHANGED',updated_at=now() WHERE id=$1",[id]);
          await client.query('COMMIT');
          return {obsolete:true};
        }
        if(job.type==='DETAIL'){
          if(text===job.source_text){
            await client.query("UPDATE gm_dynamic_translation_job SET state='failed',last_error='UNCHANGED',updated_at=now() WHERE id=$1",[id]);
            await client.query('COMMIT');return {obsolete:true};
          }
          await require('./detail_i18n').save(client,job,job.lang,text);
        }else await save(pool,{type:job.type,mall_code:job.mall_code,code:job.code,source_text:job.source_text,
          translations:[{lang:job.lang,text,source:'ON',engine:'G'}]},{client});
      }
      const result=internal?text:(await stored(client,job)).text;
      if(!result)throw Error('TRANSLATION_NOT_STORED');
      await client.query("UPDATE gm_dynamic_translation_job SET state='done', result=$2,updated_at=now() WHERE id=$1",[id,result]);
    }else{
      const error=String(body.error).slice(0,200);
      await client.query(`UPDATE gm_dynamic_translation_job SET
        state=CASE WHEN $3 OR (last_error=$2 AND error_count>=2) THEN 'failed' ELSE 'waiting' END,
        error_count=CASE WHEN last_error=$2 THEN error_count+1 ELSE 1 END,last_error=$2,
        available_at=now()+interval '60 seconds',updated_at=now()
        WHERE id=$1`,[id,error,!!internal]);
    }
    await client.query('COMMIT');
    wakeWorkers();
    return {completed:true};
  }catch(error){await client.query('ROLLBACK');throw error;}
  finally{client.release();}
}

module.exports={revision:()=>workRevision,enqueueDetail,waitForWork,keywordRequest,noteInserted,request,claim,settle,usesPivot,searchId,
  catalogCapacity,settleCatalog,
  claimCatalog:(pool,workerId,batch=false)=>claimOnce(pool,{workerId,count:batch?catalogCapacity:1},true),
  heartbeat:(pool,body)=>maintainWorker(pool,body),
  release:(pool,body)=>maintainWorker(pool,body,true)};
