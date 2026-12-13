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

module.exports = { nextMissing, status, startWorker };
