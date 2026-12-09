'use strict';

const { LANGS, norm, origin } = require('./i18n_source_sync');
const { save } = require('./i18n_upload');
const display = require('./i18n_search_display');

const KEY = 'product_translation_fill';
const MODES = ['AUTO', 'REALTIME', 'NIGHT', 'OFF'];
const TARGETS = ['uz', 'ne', 'km', 'mn', 'my', 'kk', 'si', 'lo'];
const PRIMARY_TARGETS = ['en', ...TARGETS];
const SECONDARY_TARGETS = LANGS.filter(lang => lang !== 'ko' && !PRIMARY_TARGETS.includes(lang));
const ESTIMATE_TARGETS = [...PRIMARY_TARGETS, ...SECONDARY_TARGETS];
const COOLDOWN = KEY + '_cooldown';
const PROGRESS = KEY + '_progress';
const MANUAL = KEY + '_manual';
const countCache = new WeakMap();
const SOURCES = [
  { type: 'PRODUCT', table: 'gm_product', code: 'product_id', text: 'product_name', translation: 'gm_product_translation', key: 'product_id', join: 's.product_id', active: '' },
  { type: 'OPTION', table: 'gm_product_option', code: 'pi_ii_vi', text: 'option_display_name', translation: 'gm_option_translation', key: 'pi_vi', join: "s.product_id||'_'||s.vendor_item_id", active: "AND COALESCE(s.active_yn,'Y')='Y' AND s.vendor_item_id <> ''" }
];

function validMode(mode) {
  return MODES.includes(mode);
}

const skipCodes = new Set([
  'SOURCE_NOT_FOUND_OR_AMBIGUOUS', 'SOURCE_TEXT_MISMATCH', 'SOURCE_NOT_UNIQUE',
  'PID_VID_NOT_PROVABLE', 'PID_VID_COLLISION', 'OPTION_NO_HANGUL'
]);

async function recordProgress(db, activity, saved, byType = { PRODUCT: 0, OPTION: 0 }) {
  const productKey = activity.lang + ':PRODUCT';
  const optionKey = activity.lang + ':OPTION';
  try {
    await db.query(`INSERT INTO gm_runtime_config AS c
      (config_key,config_value,value_type,category,mode,enabled,description,updated_at)
      VALUES ($1,($2::jsonb || jsonb_build_object('completed',$3::bigint,'savedByTarget',
        jsonb_build_object($4::text,$5::bigint,$6::text,$7::bigint)))::text,
        'JSON','TRANSLATION','FIXED',FALSE,'Product translation fill progress',clock_timestamp())
      ON CONFLICT(config_key) DO UPDATE SET config_value=(
        $2::jsonb || jsonb_build_object('completed',
          COALESCE((c.config_value::jsonb->>'completed')::bigint,0)+$3::bigint,
          'savedByTarget',COALESCE(c.config_value::jsonb->'savedByTarget','{}'::jsonb) ||
            jsonb_build_object(
              $4::text,COALESCE((c.config_value::jsonb->'savedByTarget'->>$4::text)::bigint,0)+$5::bigint,
              $6::text,COALESCE((c.config_value::jsonb->'savedByTarget'->>$6::text)::bigint,0)+$7::bigint))
      )::text, updated_at=clock_timestamp()`,
    [PROGRESS, JSON.stringify(activity), saved, productKey, byType.PRODUCT, optionKey, byType.OPTION]);
  } catch (error) {
    console.warn('[GM_PRODUCT_TRANSLATION_PROGRESS]', error.code || error.name);
  }
}

function normalizedName(source) {
  return `btrim(regexp_replace(s.${source.text}, '[[:space:]]+', ' ', 'g'))`;
}

function missingName(source, lang) {
  const original = 'p.original';
  const originSql = source.type === 'OPTION'
    ? `CASE WHEN ${original} ~ '[가-힣ㄱ-ㅎㅏ-ㅣ]' THEN 'ko' END`
    : `CASE WHEN ${original} ~ '[가-힣ㄱ-ㅎㅏ-ㅣ]' THEN 'ko' WHEN ${original} ~ '^[ -~]+$' THEN 'en' END`;
  return `char_length(${original}) BETWEEN 1 AND 4000 AND (${originSql}) <> ${lang.value}
    AND (NULLIF(btrim(t."${lang.column}"),'') IS NULL
      OR CASE (${originSql}) WHEN 'ko' THEN t.ko ELSE t.en END IS DISTINCT FROM ${original}
      OR (t.translation_status='U' AND t.translation_source->>('__original_'||${lang.value}) IS DISTINCT FROM ${original}))`;
}

async function scan(db, source, cursor, languages) {
  const product = source.type === 'PRODUCT';
  const tie = product ? 's.product_uid' : 's.' + source.code;
  const cursorFilter = product
    ? `(s.${source.code}, ${tie}) > ($2, $3)`
    : `s.${source.code}>$2 AND $3::text=''`;
  const flags = languages.map((lang, i) => `(${missingName(source,
    { column: lang, value: '$' + (i + 4) })}) AS "${lang}"`);
  const order = product ? 'code, tie' : 'code';
  const result = await db.query(`WITH page AS MATERIALIZED (
    SELECT s.mall_code, s.${source.code} AS code, s.product_id, ${tie} AS tie, ${normalizedName(source)} AS original,
      ${source.join} AS translation_code
    FROM public.${source.table} s
    WHERE s.mall_code=$1 AND ${cursorFilter} ${source.active}
    ORDER BY ${order} LIMIT 100
  )
  SELECT p.mall_code,p.code,p.product_id,p.tie,p.original AS source_text,${flags.join(', ')}
  FROM page p LEFT JOIN public.${source.translation} t ON t.mall_code=p.mall_code AND t.${source.key}=p.translation_code
  ORDER BY ${order}`, [cursor.mall, cursor.code, product ? cursor.tie : '', ...languages]);
  return result.rows;
}

async function countPage(pool, source, mall, after, size) {
  const db = await pool.connect();
  try {
    await db.query('BEGIN READ ONLY');
    await db.query("SET LOCAL statement_timeout = '750ms'");
    const product = source.type === 'PRODUCT';
    const columns = ESTIMATE_TARGETS.map((lang, i) => `COUNT(*) FILTER (WHERE
      ${missingName(source, { column: lang, value: '$' + (i + 5) })}) AS "${lang}"`);
    const tie = product ? 's.product_uid' : 's.' + source.code;
    const cursorFilter = product
      ? `(s.${source.code}, ${tie}) > ($2, $4)`
      : `s.${source.code}>$2 AND $4::text=''`;
    const result = await db.query(`WITH page AS MATERIALIZED (
      SELECT s.mall_code, s.${source.code} AS code, ${tie} AS tie, ${normalizedName(source)} AS original,
        ${source.join} AS translation_code
      FROM public.${source.table} s
      WHERE s.mall_code=$1 AND ${cursorFilter} ${source.active}
      ORDER BY code${product ? ', tie' : ''} LIMIT $3
    )
    SELECT COUNT(*) AS scanned,
      (SELECT code FROM page ORDER BY code DESC,tie DESC LIMIT 1) AS last_code,
      (SELECT tie FROM page ORDER BY code DESC,tie DESC LIMIT 1) AS last_tie,
      ${columns.join(', ')}
    FROM page p LEFT JOIN public.${source.translation} t
      ON t.mall_code=p.mall_code AND t.${source.key}=p.translation_code`,
    [mall, after.code, size, product ? after.tie : '', ...ESTIMATE_TARGETS]);
    await db.query('COMMIT');
    return result.rows[0];
  } catch (error) {
    try { await db.query('ROLLBACK'); } catch (_) {}
    throw error;
  } finally {
    db.release();
  }
}

function coarseCount(value) {
  const unit = value >= 100000 ? 100000 : value >= 10000 ? 10000 : value >= 1000 ? 1000 : 1;
  return Math.floor(value / unit) * unit;
}

function remainingEstimate(value, saved, baseline) {
  const reduction = Math.floor(Math.max(0, (saved || 0) - (baseline || 0)) / 1000) * 1000;
  return Math.max(0, value - reduction);
}

async function estimateMissing(pool, cache, savedByTarget) {
  const counts = new Map(ESTIMATE_TARGETS.map(lang => [lang, { lang, products: 0, options: 0 }]));
  const deadline = Date.now() + 5000;
  const coverage = { products: 0, options: 0 };
  try {
    for (const source of SOURCES) {
      const field = source.type === 'PRODUCT' ? 'products' : 'options';
      for (const mall of ['CPKR', 'ALKR']) {
        if (Date.now() >= deadline) break;
        try {
          const page = await countPage(pool, source, mall, { code: '', tie: '' }, 2048);
          const scanned = Number(page.scanned);
          let scale = 1;
          if (scanned === 2048 && Date.now() < deadline) {
            // Planner statistics provide catalog size estimates without scanning the table.
            const plan = await pool.query(`EXPLAIN (FORMAT JSON) SELECT 1 FROM public.${source.table} s
              WHERE s.mall_code=$1 ${source.active}`, [mall]);
            const total = Number(plan.rows[0]?.['QUERY PLAN']?.[0]?.Plan?.['Plan Rows']);
            if (Number.isFinite(total)) scale = Math.max(1, total / scanned);
          }
          coverage[field]++;
          for (const lang of ESTIMATE_TARGETS) counts.get(lang)[field] += Number(page[lang]) * scale;
        } catch (error) {
          console.warn('[GM_PRODUCT_TRANSLATION_ESTIMATE]', mall, source.type, error.code || error.name);
        }
      }
    }
    if (coverage.products || coverage.options) {
      cache.rows = [...counts.values()].map(row => ({
        lang: row.lang, priority: PRIMARY_TARGETS.includes(row.lang) ? 1 : 2,
        products: coverage.products ? coarseCount(row.products) : null,
        options: coverage.options ? coarseCount(row.options) : null
      }));
      cache.coverage = coverage;
      cache.baseline = savedByTarget;
      cache.countedAt = new Date().toISOString();
    }
    cache.failed = !coverage.products && !coverage.options;
  } finally {
    cache.pending = false;
  }
}

async function status(pool) {
  const result = await pool.query(
    'SELECT config_key,config_value,updated_at,enabled FROM gm_runtime_config WHERE config_key=ANY($1::text[])',
    [[PROGRESS]]
  );
  const rows = new Map(result.rows.map(row => [row.config_key, row]));
  const activity = rows.get(PROGRESS);
  const progress = activity ? JSON.parse(activity.config_value) : {};
  const now = Date.now();
  let cache = countCache.get(pool);
  if (!cache) {
    cache = { attempted: 0, pending: false, failed: false, rows: null };
    countCache.set(pool, cache);
  }
  const saved = progress.savedByTarget || {};
  if (!cache.rows && !cache.pending && now - cache.attempted >= 300000) {
    cache.attempted = now;
    cache.pending = true;
    void estimateMissing(pool, cache, saved).catch(error => {
      cache.failed = true;
      console.warn('[GM_PRODUCT_TRANSLATION_ESTIMATE]', error.code || error.name);
    });
  }
  const counts = cache.rows?.map(row => {
    const productKey = row.lang + ':PRODUCT';
    const optionKey = row.lang + ':OPTION';
    return {
      lang: row.lang, priority: row.priority,
      products: row.products === null ? null : remainingEstimate(row.products, saved[productKey], cache.baseline[productKey]),
      options: row.options === null ? null : remainingEstimate(row.options, saved[optionKey], cache.baseline[optionKey])
    };
  });
  return {
    mode: 'PC', progress, activityAt: activity?.updated_at || null,
    counts: counts || null, countedAt: cache.countedAt || null,
    counting: cache.pending, countFailed: cache.failed, countCoverage: cache.coverage || null
  };
}

async function firstKoreanProduct(db, job, rows) {
  if (job.source.type === 'PRODUCT') {
    return rows.find(row => origin(row.source_text || '') === 'ko')?.source_text || null;
  }
  const ids = [...new Set(rows.map(row => row.product_id).filter(Boolean))];
  if (!ids.length) return null;
  const result = await db.query(`SELECT p.product_name
    FROM unnest($2::text[]) WITH ORDINALITY AS ids(product_id,position)
    JOIN public.gm_product p ON p.mall_code=$1 AND p.product_id=ids.product_id
    WHERE p.product_name ~ '[가-힣ㄱ-ㅎㅏ-ㅣ]'
    ORDER BY ids.position,p.product_uid LIMIT 1`, [job.mall, ids]);
  return norm(result.rows[0]?.product_name) || null;
}

const jobs = SOURCES.flatMap(source => ['CPKR','ALKR'].map(mall => ({ source, mall })));

async function nextPc(pool, input) {
  const priority = input?.priority ?? 1;
  const slot = input?.slot ?? 0;
  const code = input?.code ?? '';
  const tie = input?.tie ?? '';
  if (![1,2].includes(priority) || !Number.isInteger(slot) || slot < 0 || slot >= jobs.length ||
      typeof code !== 'string' || code.length > 255 || typeof tie !== 'string' || tie.length > 255) {
    return { invalid: true };
  }
  const targets = priority === 1 ? PRIMARY_TARGETS : SECONDARY_TARGETS;
  const lang = input?.lang;
  if (lang !== undefined && !targets.includes(lang)) return { invalid: true };
  const languages = lang === undefined ? targets : [lang];
  let cursor = lang === undefined ? { priority, slot, code, tie } : { priority, lang, slot, code, tie };
  for (let page = 0; page < 8 && cursor; page++) {
    const current = cursor;
    const job = jobs[current.slot];
    const rows = await scan(pool, job.source, { ...current, mall: job.mall }, languages);
    const last = rows[rows.length - 1];
    if (last) {
      cursor = { ...current, code: last.code, tie: last.tie };
    } else if (current.slot + 1 < jobs.length) {
      cursor = { ...current, slot: current.slot + 1, code: '', tie: '' };
    } else {
      cursor = null;
    }
    const items = rows.filter(row => row.source_text && languages.some(lang => row[lang])).map(row => ({
      type: job.source.type, mall_code: row.mall_code, code: row.code, source_text: row.source_text,
      missing: languages.filter(lang => row[lang])
    }));
    if (items.length) {
      return { done: false, priority: current.priority, items, languages, cursor,
        firstProduct: await firstKoreanProduct(pool, job, rows) };
    }
  }
  return { done: cursor === null, items: [], cursor };
}

async function savePc(pool, input) {
  const { lang, items, firstProduct } = input || {};
  if (!LANGS.includes(lang) || lang === 'ko' || !Array.isArray(items) || !items.length || items.length > 100 ||
      items.some(item => !item || !['PRODUCT','OPTION'].includes(item.type) ||
        !['CPKR','ALKR'].includes(item.mall_code) || typeof item.code !== 'string' ||
        typeof item.source_text !== 'string' || item.source_text.length > 4000 ||
        typeof item.text !== 'string' || !norm(item.text) || item.text.length > 10000)) {
    return { invalid: true };
  }
  const byType = { PRODUCT: 0, OPTION: 0 };
  let saved = 0, skipped = 0;
  try {
    for (const item of items) {
      try {
        const result = await save(pool, {
          ...item, known_mask: 0, translations: [{ lang, text: item.text, source: 'ON', engine: 'G' }]
        }, { onlyMissing: true });
        saved += result.changed;
        byType[item.type] += result.changed;
        if (!result.changed) skipped++;
      } catch (error) {
        if (!skipCodes.has(error.code)) throw error;
        skipped++;
      }
    }
  } finally {
    if (saved) await recordProgress(pool, {
      lang, trigger: 'PC', state: 'WAITING', saved, firstProduct: norm(firstProduct).slice(0, 4000)
    }, saved, byType);
  }
  return { saved, skipped };
}

module.exports = {
  KEY, COOLDOWN, PROGRESS, MANUAL, status, nextPc, savePc,
  attachSearch: display.attach,
  start() {}
};
