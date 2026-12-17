'use strict';

const totalRefresh = new WeakMap();
// Independent, server-owned scan. Translation browser sessions are not required.
const workers = new WeakMap();
const WORKER_TAG = '[GM_MISSING_SCAN_WORKER_V004]';
const { norm, origin } = require('./i18n_source_sync');

async function scanPage(pool, jobs, languages, cutoff) {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const lock = await db.query('SELECT pg_try_advisory_xact_lock(153, 1) AS won');
    if (!lock.rows[0].won) {
      await db.query('COMMIT');
      return {done:false,locked:true};
    }
    const states = await db.query('SELECT *, last_created::text AS last_created_text, covered_until::text AS covered_until_text FROM public.gm_builder_missing_scan');
    const job = jobs.find(({source,mall}) => !states.rows.some(row =>
      row.kind === source.type && row.mall_code === mall && row.covered_until_text !== '-infinity' && row.covered_until_text >= cutoff));
    if (!job) {
      await db.query('COMMIT');
      return {done:true,locked:false};
    }
    const {source,mall} = job;
    const product = source.type === 'PRODUCT';
    const identity = product ? 'product_uid' : 'pi_ii_vi';
    const state = states.rows.find(row => row.kind === source.type && row.mall_code === mall);
    const {rows} = await db.query(`
      WITH page AS MATERIALIZED (
        SELECT s.${identity} AS source_id,s.${source.code} AS code,
          ${source.join} AS translation_code,s.${source.text} AS original,
          s.created_at,${product ? 'true' : "coalesce(s.active_yn,'Y')='Y' AND s.vendor_item_id<>''"} AS eligible
        FROM public.${source.table} s
        WHERE s.mall_code=$1 AND (s.created_at,s.${identity})>($2::timestamp,$3::text)
          AND s.created_at<=$4::timestamp
        ORDER BY s.created_at,s.${identity} LIMIT 256
      )
      SELECT p.*,p.created_at::text AS registered_at,to_jsonb(t) AS translations
      FROM page p LEFT JOIN public.${source.translation} t
        ON t.mall_code=$1 AND t.${source.key}=p.translation_code
      ORDER BY p.created_at,p.source_id`,
    [mall,state?.last_created_text ?? '-infinity',state?.last_id ?? '',cutoff]);
    const pending = [];
    for (const row of rows) {
      const original = norm(row.original);
      const sourceLang = origin(original);
      if (!row.eligible || !sourceLang || original.length > 4000 || (!product && sourceLang !== 'ko')) continue;
      const langs = languages.filter(lang => lang !== sourceLang && !norm(row.translations?.[lang]));
      if (langs.length) pending.push({...row, original, langs, translations:undefined});
    }
    if (pending.length) {
      await db.query(`
        WITH inserted AS (
          INSERT INTO public.gm_builder_missing
            (kind,mall_code,source_id,code,translation_code,registered_at,original,langs)
          SELECT $1,$2,p.source_id,p.code,p.translation_code,p.registered_at,p.original,p.langs
          FROM jsonb_to_recordset($3::jsonb) p(source_id text,code text,translation_code text,
            registered_at timestamp,original text,langs text[])
          ON CONFLICT DO NOTHING RETURNING langs
        )
        INSERT INTO public.gm_builder_missing_counts AS c(lang,found,pending)
        SELECT lang,count(*),count(*) FROM inserted CROSS JOIN LATERAL unnest(langs) AS u(lang)
        GROUP BY lang ORDER BY lang
        ON CONFLICT(lang) DO UPDATE SET found=c.found+EXCLUDED.found,pending=c.pending+EXCLUDED.pending`,
      [source.type,mall,JSON.stringify(pending)]);
    }
    const last = rows.at(-1);
    await db.query(`
      INSERT INTO public.gm_builder_missing_scan AS s(kind,mall_code,last_created,last_id,covered_until,scanned)
      VALUES ($1,$2,$3,$4,$5,$6)
      ON CONFLICT(kind,mall_code) DO UPDATE SET last_created=EXCLUDED.last_created,
        last_id=EXCLUDED.last_id,covered_until=EXCLUDED.covered_until,scanned=s.scanned+EXCLUDED.scanned`,
    [source.type,mall,last?.registered_at ?? state?.last_created_text ?? '-infinity',
      last?.source_id ?? state?.last_id ?? '',rows.length<256 ? cutoff : (state?.covered_until_text ?? '-infinity'),rows.length]);
    await db.query('COMMIT');
    return {done:false,locked:false,kind:source.type,mall,scanned:rows.length};
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally {
    db.release();
  }
}

async function nextMissing(pool, jobs, languages, lang, position, cutoff) {
  // The independently maintained scan queue is the only source for PC missing jobs.
  // Do not trigger a source-table scan from the translation request.
  const kinds = jobs.map(job => job.source.type);
  const malls = jobs.map(job => job.mall);
  const query = (cursor) => pool.query(`
    WITH job_order AS (
      SELECT * FROM unnest($5::text[], $6::text[]) WITH ORDINALITY AS j(kind,mall_code,rank)
    ), resume AS (
      SELECT coalesce((SELECT rank FROM job_order WHERE kind=$3 AND mall_code=$4),0) AS rank
    )
    SELECT q.kind AS type,q.mall_code,q.source_id,q.code,q.original AS source_text,
      q.registered_at::text AS registered_at
    FROM public.gm_builder_missing q
    JOIN job_order j USING (kind,mall_code)
    CROSS JOIN resume r
    WHERE q.langs @> ARRAY[$1::text] AND q.registered_at <= $2::timestamp
      AND (j.rank,q.registered_at,q.source_id)>(r.rank,$7::timestamp,$8::text)
    ORDER BY j.rank,q.registered_at,q.source_id LIMIT 100`,
  [lang,cutoff,cursor?.[1]||'',cursor?.[2]||'',kinds,malls,cursor?.[0]||'-infinity',cursor?.[3]||'']);
  let {rows} = await query(position);
  // The saved cursor is only a pagination hint. Items still pending behind it
  // must be retried in the next pass, without a new source-table scan.
  if (!rows.length && position) ({rows} = await query(null));
  if (rows.length) return {rows,done:false};
  // If the scan worker is still catching up, wait for it; never report a false
  // completed translation pass because the queue is momentarily empty.
  const {rows:states} = await pool.query(`
    SELECT j.kind,j.mall_code,s.covered_until::text AS covered_until
    FROM unnest($1::text[],$2::text[]) AS j(kind,mall_code)
    LEFT JOIN public.gm_builder_missing_scan s USING(kind,mall_code)`,[kinds,malls]);
  const scanning=states.some(row=>!row.covered_until || row.covered_until==='-infinity' || row.covered_until<cutoff);
  return {rows:[],done:!scanning};
}

async function refreshTotals(pool, jobs) {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    await db.query("SET LOCAL statement_timeout = '4000ms'");
    const totals = [];
    for (const {source,mall} of jobs) {
      const {rows}=await db.query(
        `SELECT count(*) AS total FROM public.${source.table} WHERE mall_code=$1`,[mall]);
      totals.push({kind:source.type,mall,total:rows[0].total});
    }
    for (const {kind,mall,total} of totals) {
      await db.query(`
        INSERT INTO public.gm_builder_missing_scan AS s(kind,mall_code,total,total_at)
        VALUES ($1,$2,$3,now())
        ON CONFLICT(kind,mall_code) DO UPDATE SET total=EXCLUDED.total,total_at=EXCLUDED.total_at`,
      [kind,mall,total]);
    }
    await db.query('COMMIT');
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally {
    db.release();
  }
}

async function status(pool, jobs) {
  // A missing migration must not take down the entire Builder status endpoint.
  const tables = await pool.query("SELECT to_regclass('public.gm_builder_missing_scan') IS NOT NULL AS scan, to_regclass('public.gm_builder_missing_counts') IS NOT NULL AS counts");
  if (!tables.rows[0].scan || !tables.rows[0].counts) {
    return {scanned: '0', total: null, total_at: null, languages: {},
      unavailable: 'MIGRATION_153_REQUIRED'};
  }
  const {rows} = await pool.query(`
    SELECT (SELECT coalesce(sum(scanned),0) FROM public.gm_builder_missing_scan)::text AS scanned,
      (SELECT CASE WHEN count(total)=4 THEN sum(total)::text END FROM public.gm_builder_missing_scan) AS total,
      (SELECT max(total_at) FROM public.gm_builder_missing_scan) AS total_at,
      (SELECT coalesce(jsonb_object_agg(kind, jsonb_build_object('scanned',scanned,'total',total)),'{}'::jsonb)
        FROM (SELECT kind,sum(scanned) AS scanned,CASE WHEN count(total)=2 THEN sum(total) END AS total
              FROM public.gm_builder_missing_scan GROUP BY kind) k) AS "byType",
      (SELECT coalesce(jsonb_object_agg(lang,jsonb_build_object('found',found,'pending',pending)),'{}')
       FROM public.gm_builder_missing_counts) AS languages`);
  const last = Math.max(totalRefresh.get(pool) ?? 0, new Date(rows[0].total_at ?? 0).getTime());
  if (Date.now()-last >= 300000) {
    totalRefresh.set(pool,Date.now());
    void refreshTotals(pool,jobs).catch(error => {
      console.warn('[GM_BUILDER_SCAN_TOTAL]',error.code||error.name);
    });
  }
  return rows[0];
}


/** Runs until all four source partitions are covered; no dependency on pc-next. */
function startWorker(pool, jobs, languages) {
  if (workers.has(pool)) return;
  const worker = {running:true, timer:null, cutoff:null, errors:0};
  workers.set(pool,worker);
  const schedule = (ms) => {
    if (!worker.running) return;
    worker.timer = setTimeout(tick,ms);
    worker.timer.unref?.();
  };
  async function tick() {
    if (!worker.running) return;
    try {
      const exists = await pool.query("SELECT to_regclass('public.gm_builder_missing_scan') IS NOT NULL AS scan, to_regclass('public.gm_builder_missing') IS NOT NULL AS missing, to_regclass('public.gm_builder_missing_counts') IS NOT NULL AS counts");
      if (!Object.values(exists.rows[0]).every(Boolean)) {
        if (worker.errors++ % 30 === 0) console.warn(WORKER_TAG,'migration 153 not ready');
        schedule(60000);
        return;
      }
      if (!worker.cutoff) worker.cutoff = (await pool.query('SELECT clock_timestamp()::timestamp::text AS cutoff')).rows[0].cutoff;
      const result = await scanPage(pool,jobs,languages,worker.cutoff);
      worker.errors=0;
      if (result.done) {
        console.log(WORKER_TAG,'complete',worker.cutoff);
        // New source rows are covered on the next cycle; never reset cursors.
        worker.cutoff=null;
        schedule(60000);
      } else {
        schedule(result.locked ? 1500 : 50);
      }
    } catch (error) {
      worker.errors++;
      console.warn(WORKER_TAG,'error',error.code||error.name,String(error.message||'').slice(0,180));
      schedule(Math.min(60000,5000*worker.errors));
    }
  }
  schedule(5000);
}


// V019: reconcile the *existing* OPTION queue against the currently live source rows.
// PRODUCT records and existing translations are never changed.
async function reconcileOptions(pool, languages, progress) {
  const client = await pool.connect();
  const stat={examined:0,queued:0,removed:0,pruned:0,mall:null,phase:'checking'};
  const report=()=>{if(progress)progress({...stat});};
  try {
    // Queue rows cannot be safely reconciled if either source or translation
    // relation is absent. Fail before any modification instead of fabricating zeroes.
    const schema=await client.query(`SELECT
      to_regclass('public.gm_product_option')::text AS options,
      to_regclass('public.gm_option_translation')::text AS translations,
      to_regclass('public.gm_builder_missing')::text AS queue,
      to_regclass('public.gm_builder_missing_counts')::text AS counts`);
    const missing=Object.entries(schema.rows[0]).filter(([,v])=>!v).map(([k])=>k);
    if(missing.length)throw Error('OPTION_SCHEMA_MISSING:'+missing.join(','));
    // Hold the same advisory key as the incremental scanner while we reconcile.
    // Prevent it from rewriting a queue snapshot during reconciliation.
    const locked=await client.query('SELECT pg_try_advisory_lock(153,1) AS locked');
    if(!locked.rows[0].locked)throw Error('OPTION_SCAN_BUSY');
    try {
      for(const mall of ['CPKR','ALKR']){
        stat.mall=mall; stat.phase='reconcile';report();
        let after='';
        for(;;){
          // V020: read live OPTION keys first, then fetch translations by indexed key.
          // Avoid cross-scope page alias references responsible for earlier SQL failures.
          const result=await client.query(`
            SELECT s.pi_ii_vi::text AS source_id, s.product_id::text AS code,
                   (s.product_id||'_'||s.vendor_item_id)::text AS translation_code,
                   s.option_display_name::text AS original, s.created_at,
                   coalesce(s.active_yn,'Y')='Y' AND s.vendor_item_id<>'' AS active
            FROM public.gm_product_option s
            WHERE s.mall_code=$1 AND s.pi_ii_vi>$2::text
            ORDER BY s.pi_ii_vi LIMIT 256`,[mall,after]);
          const rows=result.rows;
          const translationKeys=[...new Set(rows.map(r=>r.translation_code))];
          const translations=translationKeys.length ? (await client.query(`
            SELECT * FROM public.gm_option_translation
            WHERE mall_code=$1 AND pi_vi=ANY($2::text[])`,[mall,translationKeys])).rows : [];
          const translatedByKey=new Map(translations.map(t=>[t.pi_vi,t]));
          for(const row of rows)row.translation=translatedByKey.get(row.translation_code)||null;
          if(!rows.length)break;
          stat.examined+=rows.length;
          const upserts=[];const deletes=[];
          for(const r of rows){
            const original=norm(r.original);
            const lang=origin(original);
            if(!r.active || lang!=='ko' || !original || original.length>4000){deletes.push(r.source_id);continue;}
            const stale=norm(r.translation?.ko)!==original || r.translation?.translation_status==='U';
            const pending=languages.filter(l=>l!==lang && (stale || !norm(r.translation?.[l]) ||
              (r.translation?.translation_source?.['__original_'+l] &&
                norm(r.translation.translation_source['__original_'+l])!==original)));
            if(pending.length)upserts.push({source_id:r.source_id,code:r.code,
              translation_code:r.translation_code,original,registered_at:r.created_at,langs:pending});
            else deletes.push(r.source_id);
          }
          await client.query('BEGIN');
          try{
            if(upserts.length){
              const saved=await client.query(`INSERT INTO public.gm_builder_missing AS q
                (kind,mall_code,source_id,code,translation_code,registered_at,original,langs)
                SELECT 'OPTION',$1,p.source_id,p.code,p.translation_code,p.registered_at,p.original,p.langs
                FROM jsonb_to_recordset($2::jsonb) p(source_id text,code text,translation_code text,
                  registered_at timestamp,original text,langs text[])
                ON CONFLICT (kind,mall_code,source_id) DO UPDATE SET
                  code=EXCLUDED.code,translation_code=EXCLUDED.translation_code,
                  registered_at=EXCLUDED.registered_at,original=EXCLUDED.original,langs=EXCLUDED.langs`,
                  [mall,JSON.stringify(upserts)]);
              stat.queued+=saved.rowCount;
            }
            if(deletes.length){
              const removed=await client.query(`DELETE FROM public.gm_builder_missing
                  WHERE kind='OPTION' AND mall_code=$1 AND source_id=ANY($2::text[])`,[mall,deletes]);
              stat.removed+=removed.rowCount;
            }
            await client.query('COMMIT');
          }catch(e){await client.query('ROLLBACK');throw e;}
          after=rows.at(-1).source_id;
          report();
          if(rows.length<256)break;
          await new Promise(resolve=>setImmediate(resolve));
        }
        // Remove queue entries for source rows that were actually deleted.
        stat.phase='remove-deleted';report();
        for(;;){
          const removed=await client.query(`WITH dead AS (
            SELECT q.ctid FROM public.gm_builder_missing q
            WHERE q.kind='OPTION' AND q.mall_code=$1
              AND NOT EXISTS(SELECT 1 FROM public.gm_product_option s
                WHERE s.mall_code=q.mall_code AND s.pi_ii_vi=q.source_id)
            LIMIT 500
          ) DELETE FROM public.gm_builder_missing q
            USING dead WHERE q.ctid=dead.ctid`,[mall]);
          stat.pruned+=removed.rowCount;report();
          if(removed.rowCount<500)break;
          await new Promise(resolve=>setImmediate(resolve));
        }
      }
      // Pending counts are current queue counts, not historical scan totals.
      // Reconcile across PRODUCT+OPTION; leave the lifetime `found` counter untouched.
      stat.phase='counts';report();
      await client.query(`WITH aggregate AS (
         SELECT x.lang,count(*)::bigint AS n FROM public.gm_builder_missing q
         CROSS JOIN LATERAL unnest(q.langs) x(lang) GROUP BY x.lang
       ), current AS (
         SELECT c.lang,coalesce(a.n,0)::bigint AS n
         FROM public.gm_builder_missing_counts c LEFT JOIN aggregate a ON a.lang=c.lang
       ) UPDATE public.gm_builder_missing_counts c
         SET pending=current.n FROM current WHERE c.lang=current.lang`);
      stat.phase='done';report();
    }finally{await client.query('SELECT pg_advisory_unlock(153,1)');}
  }finally{client.release();}
  return stat;
}

module.exports = { nextMissing, status, startWorker, reconcileOptions };
