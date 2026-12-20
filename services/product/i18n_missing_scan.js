'use strict';
const optionTextSql=require('./i18n_option_text');

const {LANGS,norm,origin}=require('./i18n_source_sync');
const workers=new WeakMap();
const control='public.gm_scan_control';

function classify(row,original,lang){
  if(!norm(row?.[lang]))return 'missing';
  const sourceLang=origin(original);
  const meta=row.translation_source||{};
  const stamp=norm(meta['__original_'+lang]);
  if(norm(row[sourceLang])!==original||(row.source_lang&&row.source_lang!==sourceLang)||
      (stamp?stamp!==original:row.translation_status==='U'))return 'refresh';
  const provenance=norm(meta[lang]).toUpperCase();
  if(provenance==='OFF'||(!provenance&&row.translation_engines?.[lang]==='A'))return 'offline';
  return 'current';
}

function evaluate(kind,row,languages){
  const original=norm(row.original), product=kind==='PRODUCT';
  const lang=origin(original);
  const usable=Number(row.copies)===1 && original.length<=4000 && row.code && row.code.length<=255 &&
    (product || (row.active && lang==='ko' && norm(row.pid) && norm(row.vid) &&
      !row.pid.includes('_') && !row.vid.includes('_') && row.key===norm(row.pid)+'_'+norm(row.vid)));
  const item={...row,original,origin:usable?lang:null,missing:[],refresh:[]};
  delete item.translation;
  if(item.origin)for(const l of languages){
    if(l===lang)continue;
    const state=classify(row.translation,original,l);
    if(state==='missing'||state==='refresh')item[state].push(l);
  }
  return item;
}

function adjust(counters,kind,item,sign){
  const prefix=kind==='PRODUCT'?'product_':'option_';
  if(!item.origin)return;
  const missing=new Set(item.missing), refresh=new Set(item.refresh);
  for(const row of counters){
    if(row.lang===item.origin)continue;
    const state=missing.has(row.lang)?'missing':refresh.has(row.lang)?'refresh':'translated';
    row[prefix+state]+=sign;
  }
}

// Each translation key can have several ambiguous source records. Count them in
// inventory, but don't enqueue records the upload validator would reject.
async function partition(db,job,keys,languages,counters,progress){
  const {source,mall}=job, kind=source.type, product=kind==='PRODUCT';
  const key=product?'s.product_id':"s.product_id||'_'||coalesce(s.vendor_item_id,'')";
  const id=product?'s.product_uid':'s.pi_ii_vi';
  let total=0;
  if(keys){
    const prior=await db.query(`SELECT total FROM public.gm_builder_missing_scan
        WHERE kind=$1 AND mall_code=$2`,[kind,mall]);
    if(prior.rows[0]?.total==null)throw Error('FULL_SCAN_REQUIRED');
    total=Number(prior.rows[0].total);
    // A single source_id may change its translation key across batch boundaries.
    // Remove its old contribution even if the old-key event is in a later batch.
    const previous=await db.query(`DELETE FROM public.gm_scan_inventory
      WHERE kind=$1 AND mall=$2 AND key=ANY($3::text[]) RETURNING *`,[kind,mall,keys]);
    // Use the source index separately for rows that changed their translation key.
    const moved=await db.query(`DELETE FROM public.gm_scan_inventory i
      USING public.${source.table} s
      WHERE i.kind=$1 AND i.mall=$2 AND s.mall_code=$2 AND (${key})=ANY($3::text[])
        AND i.source_id=${id} RETURNING i.*`,[kind,mall,keys]);
    previous.rows.push(...moved.rows);
    for(const item of previous.rows)adjust(counters,kind,item,-1);
    total-=previous.rows.length;
    await db.query(`DELETE FROM public.gm_builder_missing WHERE kind=$1 AND mall_code=$2
        AND source_id=ANY($3::text[])`,[kind,mall,previous.rows.map(r=>r.source_id)]);
  }
  // Only touch translations for the changed keys. On an incremental cursor
  // a hash join can read the entire (wide, toasted) translation relation.
  const translationJoin=keys?`LEFT JOIN LATERAL (
      SELECT row_to_json(t) AS translation FROM public.${source.translation} t
      WHERE t.mall_code=$1 AND t.${source.key}=src.key LIMIT 1
    ) live ON true`:`LEFT JOIN public.${source.translation} t
      ON t.mall_code=$1 AND t.${source.key}=src.key`;
  await db.query(`DECLARE gm_source NO SCROLL CURSOR FOR
    WITH src AS (
      SELECT ${id} AS source_id,s.${source.code} AS code,${key} AS key,
        ${source.type==='OPTION'?optionTextSql('s'):'s.'+source.text} AS original,s.created_at::text AS registered_at,
        ${product?'true AS active':"s.product_id AS pid,s.vendor_item_id AS vid,coalesce(s.active_yn,'Y')='Y' AS active"},
        count(*) OVER(PARTITION BY ${key}) AS copies
      FROM public.${source.table} s WHERE s.mall_code=$1
        ${keys?'AND ('+key+')=ANY($2::text[])':''}
    )
    SELECT src.*,${keys?'live.translation':'to_jsonb(t) AS translation'}
    FROM src ${translationJoin}`,keys?[mall,keys]:[mall]);
  for(;;){
    const {rows}=await db.query('FETCH FORWARD 512 FROM gm_source');
    if(!rows.length)break;
    const items=rows.map(r=>evaluate(kind,r,languages));
    for(const item of items)adjust(counters,kind,item,1);
    await db.query(`WITH page AS MATERIALIZED (
        SELECT * FROM jsonb_to_recordset($3::jsonb) AS r(source_id text,code text,key text,
          registered_at timestamp,original text,origin text,missing text[],refresh text[])
      ), recorded AS (
        INSERT INTO public.gm_scan_inventory(kind,mall,key,source_id,origin,missing,refresh)
        SELECT $1,$2,key,source_id,origin,missing,refresh FROM page
      )
      INSERT INTO public.gm_builder_missing(kind,mall_code,source_id,code,translation_code,registered_at,original,langs)
      SELECT $1,$2,source_id,code,key,registered_at,original,missing FROM page WHERE cardinality(missing)>0`,
    [kind,mall,JSON.stringify(items)]);
    total+=items.length;
    await progress(kind,mall,items.length);
  }
  await db.query('CLOSE gm_source');
  await db.query(`INSERT INTO public.gm_builder_missing_scan(kind,mall_code,total,scanned,total_at,covered_until)
    VALUES($1,$2,$3,$3,now(),now()) ON CONFLICT(kind,mall_code) DO UPDATE
    SET total=$3,scanned=$3,total_at=now(),covered_until=now()`,[kind,mall,total]);
}

const fields=['product_translated','product_missing','product_refresh','option_translated','option_missing','option_refresh'];
async function reconcile(db,jobs,languages,full,includeSources,progress,limit){
  // Reserve part of each pass for recent saves, but always drain oldest
  // events. UNION avoids consuming the same event twice near the tail.
  const dirty=full?[]:(await db.query(`WITH work AS MATERIALIZED (
      (SELECT id FROM public.gm_scan_changes WHERE ($1 OR saved) ORDER BY id LIMIT $2)
      UNION
      (SELECT id FROM public.gm_scan_changes WHERE saved ORDER BY id DESC LIMIT $3)
    ) DELETE FROM public.gm_scan_changes AS changes USING work
    WHERE changes.id=work.id RETURNING changes.kind,changes.mall,changes.key`,
    [includeSources,limit-Math.floor(limit/4),Math.floor(limit/4)])).rows;
  if(full){
    // REPEATABLE READ deletes only events in this snapshot. Later commits survive.
    await db.query('DELETE FROM public.gm_scan_changes');
    await db.query('DELETE FROM public.gm_builder_missing');
    await db.query('DELETE FROM public.gm_scan_inventory');
  }
  const prior=new Map((await db.query('SELECT * FROM public.gm_builder_missing_counts')).rows.map(r=>[r.lang,r]));
  const counters=languages.map(lang=>{
    const c={lang};
    for(const f of fields){
      if(!full && prior.get(lang)?.[f]==null)throw Error('FULL_SCAN_REQUIRED');
      c[f]=full?0:Number(prior.get(lang)[f]);
    }
    return c;
  });
  for(const job of jobs){
    const keys=full?null:[...new Set(dirty.filter(d=>d.kind===job.source.type&&d.mall===job.mall).map(d=>d.key))];
    if(!full&&!keys.length)continue;
    await partition(db,job,keys,languages,counters,progress);
  }
  if(full){
    const actual=await db.query(`SELECT kind,l,count(*) AS n FROM public.gm_builder_missing
      CROSS JOIN LATERAL unnest(langs) AS langs(l) GROUP BY kind,l`);
    const byKey=new Map(actual.rows.map(r=>[r.kind+':'+r.l,Number(r.n)]));
    for(const c of counters){
      if((byKey.get('PRODUCT:'+c.lang)||0)!==c.product_missing ||
         (byKey.get('OPTION:'+c.lang)||0)!==c.option_missing)throw Error('QUEUE_COUNT_MISMATCH');
    }
  }
  for(const c of counters){
    if(fields.some(f=>!Number.isSafeInteger(c[f])||c[f]<0))throw Error('INVALID_SCAN_COUNTS');
    const pending=c.product_missing+c.option_missing;
    await db.query(`INSERT INTO public.gm_builder_missing_counts AS c(lang,found,pending,${fields.join(',')})
      VALUES($1,$2,$2,$3,$4,$5,$6,$7,$8)
      ON CONFLICT(lang) DO UPDATE SET pending=excluded.pending,
      found=c.found+greatest(0,excluded.pending-c.pending),
      ${fields.map(f=>f+'=excluded.'+f).join(',')}`,[c.lang,pending,...fields.map(f=>c[f])]);
  }
  return dirty.length;
}

// One session lock across replicas, including the period before the snapshot.
// A manual request made during an incremental batch stays queued in PostgreSQL.
async function run(pool,jobs,languages){
  const db=await pool.connect();
  let locked=false, mode, destroy=false;
  try{
    locked=(await db.query('SELECT pg_try_advisory_lock(153,1) AS won')).rows[0].won;
    if(!locked)return;
    const state=(await db.query(`SELECT *,last_auto IS NULL OR
      last_auto+seconds*interval '1 second'<=now() AS due FROM ${control}`)).rows[0];
    const full=state.requested;
    if(!full && !state.last_full)return;
    const includeSources=full || (state.enabled && state.due);
    if(!includeSources && !(await db.query('SELECT 1 FROM public.gm_scan_changes WHERE saved LIMIT 1')).rows.length){
      if(state.running)await db.query(`UPDATE ${control} SET running=NULL,error='INTERRUPTED'`);
      return;
    }
    if(!full && includeSources && !(await db.query('SELECT 1 FROM public.gm_scan_changes LIMIT 1')).rows.length){
      await db.query(`UPDATE ${control} SET last_auto=now(),running=NULL,
        error=CASE WHEN error LIKE 'auto:%' THEN NULL ELSE error END`);
      return;
    }
    mode=full?'full':includeSources?'auto':'save';
    await db.query(`UPDATE ${control} SET running=$1,started=now(),progress=NULL,
      error=CASE WHEN $1='full' THEN NULL ELSE error END`,[mode]);
    const stats={PRODUCT:0,OPTION:0};
    let last=0;
    const progress=async(kind,mall,n)=>{
      stats[kind]+=n;
      // Progress reporting must not queue behind a saturated pool while holding the scan lock.
      if(!full||Date.now()-last<1500||pool.options?.max===1||pool.waitingCount||
        pool.__gmSearchPriorityActive||(!pool.idleCount&&pool.totalCount>=pool.options?.max-1))return;
      last=Date.now();
      await pool.query(`UPDATE ${control} SET progress=$1`,[JSON.stringify({...stats,kind,mall})]);
    };
    await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
    await db.query("SET LOCAL statement_timeout='90s'");
    const limit=state.error?.endsWith(': 57014')&&!full?200:1000;
    const changed=await reconcile(db,jobs,languages,full,includeSources,progress,limit);
    await db.query('COMMIT');
    await db.query(`UPDATE ${control} SET running=NULL,finished=now(),progress=$1,
      requested=CASE WHEN $2 THEN false ELSE requested END,
      last_full=CASE WHEN $2 THEN now() ELSE last_full END,
      last_auto=CASE WHEN $2 OR $3 THEN NULL WHEN $4 THEN now() ELSE last_auto END,
      error=CASE WHEN error LIKE ($5::text||':%') THEN NULL ELSE error END`,
    [JSON.stringify(stats),full,changed===limit,includeSources,mode]);
    return !full&&changed===limit;
  }catch(e){
    if(mode){
      try{
        await db.query('ROLLBACK');
        await db.query(`UPDATE ${control} SET running=NULL,requested=CASE WHEN $1 THEN false ELSE requested END,
          error=$2,finished=now()`,[mode==='full',mode+': '+(e.code||e.message)]);
      }catch(_){destroy=true;}
    }
    throw e;
  }finally{
    if(locked&&!destroy){
      try{await db.query('SELECT pg_advisory_unlock(153,1)');}catch(_){destroy=true;}
    }
    db.release(destroy);
  }
}

function startWorker(pool,jobs,languages){
  if(workers.has(pool))return;
  let timer,busy=false,again=false;
  function schedule(delay){
    clearTimeout(timer);
    timer=setTimeout(tick,delay);
    timer.unref?.();
  }
  async function tick(){
    if(busy){again=true;return;}
    // Leave room for customer reads. A manual request remains persisted in gm_scan_control.
    if(pool.waitingCount||(!pool.idleCount&&pool.totalCount>=pool.options?.max)){
      schedule(2000);return;
    }
    busy=true;
    let delay=5000;
    try{if(await run(pool,jobs,languages))delay=250;}
    catch(e){console.warn('[GM_SCAN_V085]',e.code||'',e.message);delay=30000;}
    finally{busy=false;schedule(again?100:delay);again=false;}
  }
  workers.set(pool,()=>{if(busy)again=true;else schedule(0);});
  schedule(1000);
}

async function request(pool,settings){
  if(settings){
    const {enabled,seconds}=settings;
    if(typeof enabled!=='boolean'||![30,60,300,600].includes(seconds))return {invalid:true};
    await pool.query(`UPDATE ${control} SET enabled=$1,seconds=$2,last_auto=NULL`,[enabled,seconds]);
  }else{
    await pool.query(`UPDATE ${control} SET requested=true WHERE NOT requested`);
  }
  workers.get(pool)?.();
  return {accepted:true};
}

async function status(pool){
  const {rows}=await pool.query(`SELECT c.*,
    EXISTS(SELECT 1 FROM public.gm_scan_changes WHERE saved) AS saved_pending,
    (SELECT jsonb_object_agg(kind,jsonb_build_object('total',n,'scanned',n))
     FROM (SELECT kind,sum(total) n FROM public.gm_builder_missing_scan GROUP BY kind) totals) AS totals,
    (SELECT jsonb_agg(m ORDER BY lang) FROM public.gm_builder_missing_counts m) AS counts
    FROM ${control} c`);
  const s=rows[0];
  return {...s,byType:s.last_full?s.totals:{},counts:s.last_full?s.counts:[],total_at:s.finished};
}

// Keep the client's reserved translation markers out of the phrase budget.
// These rows still reach the client so they are counted as unconfirmed.
const reservedTag=/[\[［【]\s*(?:GM\s*)?[0-9０-９०-९٠-٩۰-۹০-৯๐-๙០-៩၀-၉໐-໙෦-෯᠐-᠙႐-႙]{4}\s*[\]］】]/i;
async function nextMissing(pool,lang,position,cutoff,source=null,carry=null,packChars=false,gmTags=false){
  if(!LANGS.includes(lang)||lang==='ko')throw Error('INVALID_LANGUAGE');
  // Only advance past consumed rows. The scan snapshot can lag committed translations.
  const rows=carry?[...carry]:[], unique=new Set();
  const marker=n=>gmTags?'GM'+n+': ':'['+n+'] ';
  const reserved=gmTags?/GM[ \t]*[0-9０-９०-९٠-٩۰-۹০-৯๐-๙០-៩၀-၉໐-໙෦-෯᠐-᠙႐-႙]{4}(?:[ \t]*[:：៖-]|[ \t]+)/i:reservedTag;
  const overhead=('https://translate.googleapis.com/translate_a/single?client=gtx&sl='+(gmTags?source:'auto')+'&tl='+
    ({zh:'zh-CN',tw:'zh-TW'}[lang]||lang)+'&dt=t&q=').length;
  let chars=0,bytes=overhead;
  const usable=text=>!reserved.test(text)&&text.length+marker(1001).length<=4000&&
    overhead+encodeURIComponent(marker(1001)+text).length<=12000;
  function add(text){
    if(unique.has(text)||!usable(text))return true;
    const part=(unique.size?'\n':'')+marker(1001+unique.size)+text;
    const encoded=encodeURIComponent(part).length;
    if(chars+part.length>4000||bytes+encoded>12000)return false;
    chars+=part.length;bytes+=encoded;unique.add(text);
    return true;
  }
  for(const row of rows){
    if(packChars){
      if(!add(row.source_text))throw Error('INVALID_CARRY');
    }else if(usable(row.source_text))unique.add(row.source_text);
  }
  // Bound the ordered window BEFORE reading translation tables. A stale
  // queue must never turn a single request into a full translation scan.
  for(let window=0;window<3;window++){
    const windowSize=carry&&window===0?100:400;
    const page=await pool.query(`
      WITH candidates AS MATERIALIZED (
        SELECT kind,mall_code,source_id,code,original,registered_at,translation_code,langs
        FROM public.gm_builder_missing
        WHERE registered_at <= $2::timestamp AND langs @> ARRAY[$1::text]
          AND (registered_at,kind,mall_code,source_id)>($3::timestamp,$4::text,$5::text,$6::text)
        ORDER BY registered_at,kind,mall_code,source_id LIMIT $7
      )
      SELECT q.kind AS type,q.mall_code,q.source_id,q.code,q.original AS source_text,q.registered_at::text AS registered_at,
        CASE WHEN $8::text='ko' AND q.original COLLATE "C" !~ '[가-힣ㄱ-ㅎㅏ-ㅣ]' THEN false
        WHEN $8::text='en' AND q.original COLLATE "C" !~ '^[ -~]+$' THEN false
        WHEN q.kind='PRODUCT' THEN COALESCE((
          SELECT t."${lang}" !~ '[^[:space:]]' FROM public.gm_product_translation t
            WHERE t.mall_code=q.mall_code AND t.product_id=q.translation_code LIMIT 1),true)
        WHEN q.kind='OPTION' THEN COALESCE((
          SELECT t."${lang}" !~ '[^[:space:]]' FROM public.gm_option_translation t
            WHERE t.mall_code=q.mall_code AND t.pi_vi=q.translation_code LIMIT 1),true)
        ELSE false END
        AS needed FROM candidates q ORDER BY q.registered_at,q.kind,q.mall_code,q.source_id`,
      [lang,cutoff,...(position||['-infinity','','','']),windowSize,source]);
    for(const row of page.rows){
      if(!row.needed){
        position=[row.registered_at,row.type,row.mall_code,row.source_id];
        continue;
      }
      delete row.needed;
      if(carry&&!packChars){
        if(usable(row.source_text))unique.add(row.source_text);
      }else if(source&&!add(row.source_text)){
        return {rows,done:false,reason:'length'};
      }
      rows.push(row);
      if((!packChars&&unique.size===100)||(!source&&rows.length===100))return {rows,done:false};
      if(rows.length===(carry?2000:400))return {rows,done:false,reason:'rows'};
      position=[row.registered_at,row.type,row.mall_code,row.source_id];
    }
    if(page.rows.length<windowSize)return {rows,done:!rows.length,position,reason:source?'end':undefined};
  }
  return {rows,done:false,position,reason:'window',phraseCount:unique.size};
}

module.exports={classify,evaluate,nextMissing,request,status,startWorker,run,
  notify:pool=>workers.get(pool)?.()};
