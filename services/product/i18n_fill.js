'use strict';

const { randomUUID } = require('node:crypto');
const { norm, origin } = require('./i18n_source_sync');
const { save } = require('./i18n_upload');
const display = require('./i18n_search_display');

const KEY = 'product_translation_fill';
const MODES = ['AUTO', 'REALTIME', 'NIGHT', 'OFF'];
const TARGETS = ['uz', 'ne', 'km', 'mn', 'my', 'kk', 'si', 'lo'];
const LIMIT = 4000;
const URL_LIMIT = 12000;
const SEARCH_BUDGET_MS = 2500;
const LOCK = [190873625, 8147];
const COOLDOWN = KEY + '_cooldown';
const PROGRESS = KEY + '_progress';
const MANUAL = KEY + '_manual';
const manualCursors = new WeakMap();
const countCache = new WeakMap();
const SOURCES = [
  { type: 'PRODUCT', table: 'gm_product', code: 'product_id', text: 'product_name', translation: 'gm_product_translation', key: 'product_id', join: 's.product_id', active: '' },
  { type: 'OPTION', table: 'gm_product_option', code: 'pi_ii_vi', text: 'option_display_name', translation: 'gm_option_translation', key: 'pi_vi', join: "s.product_id||'_'||s.vendor_item_id", active: "AND COALESCE(s.active_yn,'Y')='Y' AND s.vendor_item_id <> ''" }
];

function validMode(mode) {
  return MODES.includes(mode);
}

async function englishNeeded(db) {
  const result = await db.query(
    'SELECT config_value FROM gm_runtime_config WHERE config_key=$1 AND enabled=TRUE',
    ['translation_engine_policy']
  );
  try {
    const policy = JSON.parse(result.rows[0]?.config_value || '{}');
    return ['hi', 'ur', 'ne'].some(lang => policy.indic_languages?.[lang] === 'indictrans2');
  } catch (_) {
    return false;
  }
}

async function read(db) {
  const result = await db.query(
    'SELECT config_value FROM gm_runtime_config WHERE config_key=$1 AND enabled=TRUE', [KEY]
  );
  const mode = result.rows[0]?.config_value;
  return validMode(mode) ? mode : 'OFF';
}

function nightRemaining(now = Date.now()) {
  const day = 24 * 60 * 60 * 1000;
  return 6 * 60 * 60 * 1000 - ((now + 9 * 60 * 60 * 1000) % day);
}

function isNight(now = Date.now()) {
  return nightRemaining(now) > 0;
}

const TAG_DIGITS = '0-9０-９०-९٠-٩۰-۹০-৯๐-๙០-៩၀-၉໐-໙෦-෯᠐-᠙႐-႙';
const DIGIT_BASES = [0x30,0xFF10,0x0966,0x0660,0x06F0,0x09E6,0x0E50,0x17E0,0x1040,0x0ED0,0x0DE6,0x1810,0x1090];
const tagPattern = () => new RegExp(`[\\[［【]\\s*(?:GM\\s*)?([${TAG_DIGITS}]{1,4})\\s*[\\]］】]`, 'gi');
const tagText = phrases => phrases.map((phrase, i) => `[${1001 + i}] ${phrase.text}`).join('\n');

function googleUrl(text, lang) {
  return 'https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=' +
    encodeURIComponent(lang) + '&dt=t&q=' + encodeURIComponent(text);
}

function batches(candidates, lang) {
  const groups = new Map();
  for (const item of candidates) {
    const source = origin(item.source_text);
    if (!source || (item.type === 'OPTION' && source !== 'ko') ||
        item.source_text.length > LIMIT || [...item.source_text.matchAll(tagPattern())].some(match => match[1].length === 4)) continue;
    if (!groups.has(source)) groups.set(source, new Map());
    const phrases = groups.get(source);
    if (!phrases.has(item.source_text)) phrases.set(item.source_text, []);
    phrases.get(item.source_text).push(item);
  }
  const result = [];
  const fits = phrases => {
    const text = tagText(phrases);
    return text.length <= LIMIT && googleUrl(text, lang).length <= URL_LIMIT;
  };
  for (const phrases of groups.values()) {
    let batch = [];
    for (const [text, items] of phrases) {
      const phrase = { text, items };
      if (!fits([phrase])) continue;
      if (batch.length && !fits([...batch, phrase])) {
        result.push(batch);
        batch = [];
      }
      batch.push(phrase);
    }
    if (batch.length) result.push(batch);
  }
  return result;
}

function parseTags(data, count) {
  if (!Array.isArray(data?.[0])) throw Error('GOOGLE_RESPONSE_SHAPE');
  const joined = data[0].map(part => part?.[0] || '').join('');
  const flat = !joined.includes('\n');
  const markers = [];
  for (const match of joined.matchAll(tagPattern())) {
    if (flat ? match[1].length !== 4 : joined.slice(joined.lastIndexOf('\n', match.index - 1) + 1, match.index).trim()) continue;
    const digits = [...match[1]].map(char => {
      const code = char.charCodeAt(0);
      return code - DIGIT_BASES.find(base => code >= base && code < base + 10);
    });
    markers.push({
      index: digits.length === 4 ? Number(digits.join('')) - 1001 : -1,
      start: match.index, end: match.index + match[0].length
    });
  }
  const values = Array(count).fill('');
  if (!markers.length || joined.slice(0, markers[0].start).trim()) return values;
  const seen = new Set();
  let invalid = false;
  for (const [pos, marker] of markers.entries()) {
    const { index } = marker;
    const text = joined.slice(marker.end, markers[pos + 1]?.start).trim();
    if (index < 0 || index >= count || seen.has(index) || !text || /[\r\n]/.test(text)) {
      invalid = true;
      if (index >= 0 && index < count) values[index] = '';
    } else {
      values[index] = norm(text);
    }
    seen.add(index);
  }
  return flat && count > 1 && (invalid || values.some(value => !value)) ? Array(count).fill('') : values;
}

async function translate(phrases, lang, timeout) {
  const response = await fetch(googleUrl(tagText(phrases), lang), {
    method: 'GET', credentials: 'omit', signal: AbortSignal.timeout(timeout)
  });
  if (!response.ok) {
    const error = Error('GOOGLE_TRANSLATION_HTTP_' + response.status);
    error.status = response.status;
    throw error;
  }
  return parseTags(await response.json(), phrases.length);
}

async function locked(pool, run) {
  const db = await pool.connect();
  let acquired = false;
  let releaseError;
  try {
    acquired = (await db.query('SELECT pg_try_advisory_lock($1,$2) AS ok', LOCK)).rows[0].ok;
    if (!acquired) return;
    const cooldown = await db.query(
      'SELECT 1 FROM gm_runtime_config WHERE config_key=$1 AND updated_at > now()', [COOLDOWN]
    );
    if (!cooldown.rows.length) return await run(db);
  } catch (error) {
    if ([401, 403, 429].includes(error.status)) {
      await db.query(`INSERT INTO gm_runtime_config
        (config_key,config_value,value_type,category,mode,enabled,description,updated_at)
        VALUES ($1,'','STRING','TRANSLATION','FIXED',FALSE,'Google product translation cooldown',now()+interval '5 minutes')
        ON CONFLICT(config_key) DO UPDATE SET updated_at=EXCLUDED.updated_at`, [COOLDOWN]);
    }
    throw error;
  } finally {
    try {
      if (acquired) await db.query('SELECT pg_advisory_unlock($1,$2)', LOCK);
    } catch (error) {
      releaseError = error;
    } finally {
      db.release(releaseError);
    }
  }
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

async function fill(db, candidates, lang, deadline, nightly = false, firstProduct = null, shouldContinue = null) {
  // Reuse the locked connection for the existing upload transaction.
  const scopedPool = { connect: async () => ({ query: db.query.bind(db), release() {} }) };
  let changed = 0;
  const byType = { PRODUCT: 0, OPTION: 0 };
  const pending = batches(candidates.filter(item => origin(item.source_text) !== lang), lang);
  if (!pending.length || deadline - Date.now() < 350) return 0;
  const activity = { lang, trigger: shouldContinue ? 'MANUAL' : nightly ? 'NIGHT' : 'REALTIME', firstProduct };
  await recordProgress(db, { ...activity, state: 'RUNNING' }, 0);
  let errorCode = null;
  try {
    while (pending.length) {
      if (shouldContinue && !await shouldContinue()) break;
      const phrases = pending.shift();
      const remaining = Math.min(deadline - Date.now(), nightly ? nightRemaining() : Infinity);
      if (remaining < 250 || (nightly && !isNight())) break;
      let output;
      try {
        output = await translate(phrases, lang, Math.min(nightly || shouldContinue ? 8000 : 2000, remaining - 100));
      } catch (error) {
        if (error.status !== 400 || phrases.length < 2) throw error;
        const half = Math.ceil(phrases.length / 2);
        pending.unshift(phrases.slice(0, half), phrases.slice(half));
        continue;
      }
      for (const [index, phrase] of phrases.entries()) {
        const translated = output[index];
        if (!translated || translated.length > 10000 || translated === phrase.text) continue;
        for (const item of phrase.items) {
          if (Date.now() >= deadline || (nightly && !isNight())) return changed;
          try {
            const result = await save(scopedPool, {
              ...item,
              known_mask: 0,
              translations: [{ lang, text: translated, source: 'ON', engine: 'G' }]
            }, { onlyMissing: true });
            changed += result.changed;
            byType[item.type] += result.changed;
          } catch (error) {
            if (!skipCodes.has(error.code)) throw error;
          }
        }
      }
    }
    return changed;
  } catch (error) {
    errorCode = error.status ? 'HTTP_' + error.status : error.code || error.name;
    throw error;
  } finally {
    await recordProgress(db, { ...activity, state: errorCode ? 'ERROR' : 'WAITING', error: errorCode, saved: changed }, changed, byType);
  }
}

function searchCandidates(items) {
  const products = [], options = [];
  for (const item of items) {
    const mall_code = item.mall_code;
    if (!['CPKR', 'ALKR'].includes(mall_code)) continue;
    if (item.translate_required === 'Y') {
      products.push({ type: 'PRODUCT', mall_code, code: item.productId, source_text: item.original_product_name });
    }
    for (const option of item.options || []) {
      if (option.translate_required === 'Y') {
        options.push({ type: 'OPTION', mall_code, code: option.pi_ii_vi, source_text: option.original_option_name });
      }
    }
  }
  const unique = new Map();
  for (const item of [...products, ...options]) {
    if (item.code) unique.set(JSON.stringify([item.type, item.mall_code, item.code]), item);
  }
  return [...unique.values()];
}

async function attachSearch(pool, rows, items, langInput) {
  await display.attach(pool, rows, items, langInput);
  const lang = display.langOf(langInput);
  if (!TARGETS.includes(lang)) return;
  if (!searchCandidates(items).length) return;
  const deadline = Date.now() + SEARCH_BUDGET_MS;
  const refreshed = items.map(item => ({ ...item }));
  const recalculate = async () => {
    try {
      if (!['AUTO', 'REALTIME'].includes(await read(pool)) || Date.now() >= deadline) return;
      return await locked(pool, async db => {
        if (!['AUTO', 'REALTIME'].includes(await read(db)) || Date.now() >= deadline) return;
        // Another request may have saved the same names before we acquired the lock.
        await display.attach(db, rows, refreshed, lang);
        try {
          const firstProduct = refreshed.map(item => item.original_product_name).find(name => name && origin(name) === 'ko') || null;
          await fill(db, searchCandidates(refreshed), lang, deadline, false, firstProduct);
        } finally {
          if (Date.now() < deadline) await display.attach(db, rows, refreshed, lang);
        }
        return refreshed;
      });
    } catch (error) {
      console.warn('[GM_PRODUCT_TRANSLATION_SEARCH]', error.code || error.message);
    }
  };
  let timer;
  try {
    const result = await Promise.race([
      recalculate(),
      new Promise(resolve => { timer = setTimeout(resolve, SEARCH_BUDGET_MS); })
    ]);
    if (result) result.forEach((item, index) => Object.assign(items[index], item));
  } finally {
    clearTimeout(timer);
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
    const columns = TARGETS.map((lang, i) => `COUNT(*) FILTER (WHERE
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
    [mall, after.code, size, product ? after.tie : '', ...TARGETS]);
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
  const counts = new Map(TARGETS.map(lang => [lang, { lang, products: 0, options: 0 }]));
  const deadline = Date.now() + 5000;
  let successfulPages = 0;
  try {
    for (const source of SOURCES) {
      const field = source.type === 'PRODUCT' ? 'products' : 'options';
      for (const mall of ['CPKR', 'ALKR']) {
        if (Date.now() >= deadline) break;
        try {
          const page = await countPage(pool, source, mall, { code: '', tie: '' }, 2048);
          const scanned = Number(page.scanned);
          successfulPages++;
          let scale = 1;
          if (scanned === 2048 && Date.now() < deadline) {
            // Planner statistics provide catalog size estimates without scanning the table.
            const plan = await pool.query(`EXPLAIN (FORMAT JSON) SELECT 1 FROM public.${source.table} s
              WHERE s.mall_code=$1 ${source.active}`, [mall]);
            const total = Number(plan.rows[0]?.['QUERY PLAN']?.[0]?.Plan?.['Plan Rows']);
            if (Number.isFinite(total)) scale = Math.max(1, total / scanned);
          }
          for (const lang of TARGETS) counts.get(lang)[field] += Number(page[lang]) * scale;
        } catch (error) {
          console.warn('[GM_PRODUCT_TRANSLATION_ESTIMATE]', mall, source.type, error.code || error.name);
        }
      }
    }
    if (successfulPages) {
      cache.rows = [...counts.values()].map(row => ({
        lang: row.lang, products: coarseCount(row.products), options: coarseCount(row.options)
      }));
      cache.baseline = savedByTarget;
      cache.countedAt = new Date().toISOString();
    }
    cache.failed = !successfulPages;
  } finally {
    cache.pending = false;
  }
}

async function status(pool) {
  const result = await pool.query(
    'SELECT config_key,config_value,updated_at,enabled FROM gm_runtime_config WHERE config_key=ANY($1::text[])',
    [[KEY, COOLDOWN, PROGRESS, MANUAL]]
  );
  const rows = new Map(result.rows.map(row => [row.config_key, row]));
  const setting = rows.get(KEY);
  const mode = setting?.enabled && validMode(setting.config_value) ? setting.config_value : 'OFF';
  const activity = rows.get(PROGRESS);
  const progress = activity ? JSON.parse(activity.config_value) : {};
  const cooldown = rows.get(COOLDOWN)?.updated_at || null;
  const now = Date.now();
  let state = mode === 'REALTIME' || (mode === 'AUTO' && !isNight(now))
    ? 'WAITING_SEARCH' : 'WAITING';
  if (mode === 'OFF') state = 'OFF';
  else if (mode === 'NIGHT' && !isNight(now)) state = 'OUTSIDE_WINDOW';
  else if (cooldown && new Date(cooldown).getTime() > now) state = 'COOLDOWN';
  else if (progress.state === 'RUNNING' && now - new Date(activity.updated_at).getTime() < 30000) state = 'RUNNING';
  else if (progress.state === 'ERROR') state = 'ERROR';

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
      lang: row.lang,
      products: remainingEstimate(row.products, saved[productKey], cache.baseline[productKey]),
      options: remainingEstimate(row.options, saved[optionKey], cache.baseline[optionKey])
    };
  });
  return {
    mode, state, progress, manual: manualStatus(rows.get(MANUAL)), activityAt: activity?.updated_at || null, cooldown,
    counts: counts || null, countedAt: cache.countedAt || null,
    counting: cache.pending, countFailed: cache.failed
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

function manualStatus(row) {
  if (!row) return null;
  const task = JSON.parse(row.config_value);
  if (['RUNNING', 'STOPPING'].includes(task.state) &&
      Date.now() - new Date(row.updated_at).getTime() > 180000) {
    return { state: 'FAILED', reason: 'WORKER_EXPIRED', saved: task.saved || 0 };
  }
  return { state: task.state, reason: task.reason, saved: task.saved || 0 };
}

async function stopManual(pool) {
  const result = await pool.query(`UPDATE gm_runtime_config SET
    config_value=(config_value::jsonb || '{"state":"STOPPING"}'::jsonb)::text
    WHERE config_key=$1 AND config_value::jsonb->>'state'='RUNNING'
    AND updated_at > now()-interval '3 minutes' RETURNING updated_at`, [MANUAL]);
  return Boolean(result.rowCount);
}

async function runManual(pool, token) {
  const deadline = Date.now() + 90000;
  let saved = 0;
  let state = 'DONE';
  let reason = null;
  async function active(db) {
    const result = await db.query(`SELECT 1 FROM gm_runtime_config WHERE config_key=$1
      AND config_value::jsonb->>'token'=$2 AND config_value::jsonb->>'state'='RUNNING'`, [MANUAL, token]);
    return Boolean(result.rows.length);
  }
  try {
    let entered = false;
    const waitUntil = Date.now() + 10000;
    while (!entered && Date.now() < waitUntil && await active(pool)) {
      await locked(pool, async db => {
        entered = true;
        const languages = await englishNeeded(db) ? ['en', ...TARGETS] : TARGETS;
        let cursor = manualCursors.get(pool) || { slot: 0, code: '', tie: '' };
        const jobs = SOURCES.flatMap(source => ['CPKR', 'ALKR'].map(mall => ({ source, mall })));
        for (let page = 0; page < 8 && Date.now() < deadline && await active(db); page++) {
          const job = jobs[cursor.slot];
          const rows = await scan(db, job.source, { ...cursor, mall: job.mall }, languages);
          const last = rows[rows.length - 1];
          const next = last
            ? { slot: cursor.slot, code: last.code, tie: last.tie }
            : { slot: (cursor.slot + 1) % jobs.length, code: '', tie: '' };
          if (rows.some(row => languages.some(lang => row[lang] && row.source_text))) {
            const first = await firstKoreanProduct(db, job, rows);
            for (const lang of languages) {
              if (!await active(db)) break;
              if (Date.now() >= deadline) {
                state = 'FAILED';
                reason = 'DEADLINE';
                return;
              }
              const candidates = rows.filter(row => row[lang]).map(row => ({
                type: job.source.type, mall_code: row.mall_code, code: row.code, source_text: row.source_text
              }));
              saved += await fill(db, candidates, lang, Math.min(deadline, Date.now() + 10000),
                false, first, () => active(db));
            }
            if (await active(db)) manualCursors.set(pool, next);
            return;
          }
          cursor = next;
          manualCursors.set(pool, cursor);
        }
        reason = 'NO_CANDIDATES';
      });
      if (!entered) {
        const cooldown = await pool.query('SELECT 1 FROM gm_runtime_config WHERE config_key=$1 AND updated_at>now()', [COOLDOWN]);
        if (cooldown.rows.length) { reason = 'COOLDOWN'; break; }
        await new Promise(resolve => setTimeout(resolve, 500));
      }
    }
    if (!entered) {
      state = 'FAILED';
      reason ||= 'BUSY';
    }
  } catch (error) {
    state = 'FAILED';
    reason = error.status ? 'HTTP_' + error.status : error.code || error.name;
    console.warn('[GM_PRODUCT_TRANSLATION_MANUAL]', reason);
  } finally {
    await pool.query(`UPDATE gm_runtime_config SET
      config_value=(config_value::jsonb || jsonb_build_object(
        'state',CASE WHEN config_value::jsonb->>'state'='STOPPING' THEN 'STOPPED' ELSE $3::text END,
        'reason',CASE WHEN config_value::jsonb->>'state'='STOPPING' THEN NULL ELSE $4::text END,
        'saved',$5::bigint))::text, updated_at=clock_timestamp()
      WHERE config_key=$1 AND config_value::jsonb->>'token'=$2`, [MANUAL, token, state, reason, saved]);
  }
}

async function startManual(pool) {
  const token = randomUUID();
  const task = JSON.stringify({ token, state: 'RUNNING', saved: 0 });
  const result = await pool.query(`INSERT INTO gm_runtime_config AS c
    (config_key,config_value,value_type,category,mode,enabled,description,updated_at)
    VALUES ($1,$2,'JSON','TRANSLATION','FIXED',FALSE,'Manual product translation',clock_timestamp())
    ON CONFLICT(config_key) DO UPDATE SET config_value=EXCLUDED.config_value,updated_at=EXCLUDED.updated_at
    WHERE c.config_value::jsonb->>'state' NOT IN ('RUNNING','STOPPING')
       OR c.updated_at <= now()-interval '3 minutes'
    RETURNING updated_at`, [MANUAL, task]);
  if (!result.rowCount) return false;
  void runManual(pool, token).catch(error => console.warn('[GM_PRODUCT_TRANSLATION_MANUAL]', error.code || error.name));
  return true;
}

function start(pool) {
  const jobs = SOURCES.flatMap(source => ['CPKR', 'ALKR'].map(mall => ({
    source, mall, code: '', tie: ''
  })));
  let slot = 0;
  let batch = null;
  let running = false;
  const timer = setInterval(async () => {
    if (running || !isNight() || pool.__gmSearchPriorityActive || pool.__gmSearchPriorityQuietUntil > Date.now()) return;
    running = true;
    try {
      if (!['AUTO', 'NIGHT'].includes(await read(pool))) return;
      await locked(pool, async db => {
        if (!['AUTO', 'NIGHT'].includes(await read(db)) || !isNight() || pool.__gmSearchPriorityActive) return;
        const job = jobs[slot];
        if (!batch) {
          const languages = await englishNeeded(db) ? ['en', ...TARGETS] : TARGETS;
          const rows = await scan(db, job.source, job, languages);
          if (!rows.length) {
            job.code = '';
            job.tie = '';
            slot = (slot + 1) % jobs.length;
            return;
          }
          let firstProduct = null;
          try {
            firstProduct = await firstKoreanProduct(db, job, rows);
          } catch (error) {
            console.warn('[GM_PRODUCT_TRANSLATION_FIRST_PRODUCT]', error.code || error.name);
          }
          batch = { rows, langIndex: 0, languages, firstProduct };
        }
        // Hold the same source rows until every target language has had its turn.
        while (batch.langIndex < batch.languages.length && isNight() && !pool.__gmSearchPriorityActive) {
          const lang = batch.languages[batch.langIndex];
          const candidates = batch.rows.filter(row => row[lang]).map(row => ({
            type: job.source.type, mall_code: row.mall_code, code: row.code, source_text: row.source_text
          }));
          if (candidates.length) {
            try {
              await fill(db, candidates, lang, Date.now() + 10000, true, batch.firstProduct);
            } catch (error) {
              if ([401, 403, 429].includes(error.status)) throw error;
              console.warn('[GM_PRODUCT_TRANSLATION_NIGHT_BATCH]', lang, error.code || error.message);
            }
            batch.langIndex++;
            break;
          }
          batch.langIndex++;
        }
        if (batch.langIndex === batch.languages.length) {
          const last = batch.rows[batch.rows.length - 1];
          job.code = last.code;
          job.tie = last.tie;
          batch = null;
          slot = (slot + 1) % jobs.length;
        }
      });
    } catch (error) {
      console.warn('[GM_PRODUCT_TRANSLATION_NIGHT]', error.code || error.message);
    } finally {
      running = false;
    }
  }, 5000);
  timer.unref();
}

module.exports = { KEY, COOLDOWN, PROGRESS, MANUAL, status, startManual, stopManual, validMode, attachSearch, start, batches, isNight, parseTags, coarseCount, remainingEstimate, englishNeeded };
