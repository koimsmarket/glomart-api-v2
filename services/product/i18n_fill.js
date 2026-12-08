'use strict';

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
const countCache = new WeakMap();
const SOURCES = [
  { type: 'PRODUCT', table: 'gm_product', code: 'product_id', text: 'product_name', translation: 'gm_product_translation', key: 'product_id', join: 's.product_id', active: '' },
  { type: 'OPTION', table: 'gm_product_option', code: 'pi_ii_vi', text: 'option_display_name', translation: 'gm_option_translation', key: 'pi_vi', join: "s.product_id||'_'||s.vendor_item_id", active: "AND COALESCE(s.active_yn,'Y')='Y' AND s.vendor_item_id <> ''" }
];

function validMode(mode) {
  return MODES.includes(mode);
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

async function recordProgress(db, activity, saved) {
  try {
    await db.query(`INSERT INTO gm_runtime_config AS c
      (config_key,config_value,value_type,category,mode,enabled,description,updated_at)
      VALUES ($1,($2::jsonb || jsonb_build_object('completed',$3::bigint))::text,
        'JSON','TRANSLATION','FIXED',FALSE,'Product translation fill progress',clock_timestamp())
      ON CONFLICT(config_key) DO UPDATE SET config_value=(
        $2::jsonb || jsonb_build_object('completed',
          COALESCE((c.config_value::jsonb->>'completed')::bigint,0)+$3::bigint)
      )::text, updated_at=clock_timestamp()`, [PROGRESS, JSON.stringify(activity), saved]);
  } catch (error) {
    console.warn('[GM_PRODUCT_TRANSLATION_PROGRESS]', error.code || error.name);
  }
}

async function fill(db, candidates, lang, deadline, nightly = false) {
  // Reuse the locked connection for the existing upload transaction.
  const scopedPool = { connect: async () => ({ query: db.query.bind(db), release() {} }) };
  let changed = 0;
  const pending = batches(candidates.filter(item => origin(item.source_text) !== lang), lang);
  if (!pending.length || deadline - Date.now() < 350) return 0;
  const activity = { lang, trigger: nightly ? 'NIGHT' : 'REALTIME' };
  await recordProgress(db, { ...activity, state: 'RUNNING' }, 0);
  let errorCode = null;
  try {
    while (pending.length) {
      const phrases = pending.shift();
      const remaining = Math.min(deadline - Date.now(), nightly ? nightRemaining() : Infinity);
      if (remaining < 250 || (nightly && !isNight())) break;
      let output;
      try {
        output = await translate(phrases, lang, Math.min(nightly ? 8000 : 2000, remaining - 100));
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
    await recordProgress(db, { ...activity, state: errorCode ? 'ERROR' : 'WAITING', error: errorCode, saved: changed }, changed);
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
          await fill(db, searchCandidates(refreshed), lang, deadline);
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

async function scan(db, source, lang, cursor) {
  const result = await db.query(`WITH page AS MATERIALIZED (
    SELECT s.mall_code,s.${source.code} AS code,${normalizedName(source)} AS original,${source.join} AS translation_code
    FROM public.${source.table} s
    WHERE s.mall_code=$1 AND s.${source.code}>$2 ${source.active}
    ORDER BY s.${source.code} LIMIT 256
  )
  SELECT p.mall_code,p.code,p.original AS source_text,
    (${missingName(source, { column: lang, value: '$3' })}) AS missing
  FROM page p LEFT JOIN public.${source.translation} t ON t.mall_code=p.mall_code AND t.${source.key}=p.translation_code
  ORDER BY p.code`, [cursor.mall, cursor.code, lang]);
  return result.rows;
}

async function countPage(pool, source, mall, after, size) {
  const db = await pool.connect();
  try {
    await db.query('BEGIN READ ONLY');
    await db.query("SET LOCAL statement_timeout = '4s'");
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

async function countMissing(pool, cache) {
  const counts = new Map(TARGETS.map(lang => [lang, { lang, products: 0, options: 0 }]));
  cache.scanned = 0;
  cache.failed = false;
  try {
    for (const source of SOURCES) {
      const field = source.type === 'PRODUCT' ? 'products' : 'options';
      for (const mall of ['CPKR', 'ALKR']) {
        let after = { code: '', tie: '' };
        let size = 2048;
        while (true) {
          let page;
          try {
            page = await countPage(pool, source, mall, after, size);
          } catch (error) {
            if (error.code !== '57014' || size <= 128) throw error;
            size = Math.max(128, Math.floor(size / 2));
            await new Promise(resolve => setTimeout(resolve, 150));
            continue;
          }
          const scanned = Number(page.scanned);
          for (const lang of TARGETS) counts.get(lang)[field] += Number(page[lang]);
          cache.scanned += scanned;
          if (scanned < size) break;
          after = { code: page.last_code, tie: page.last_tie };
          await new Promise(resolve => setTimeout(resolve, 100));
        }
      }
    }
    cache.rows = [...counts.values()];
    cache.countedAt = new Date().toISOString();
  } catch (error) {
    cache.failed = true;
    console.warn('[GM_PRODUCT_TRANSLATION_COUNTS]', error.code || error.name);
  } finally {
    cache.attempted = Date.now();
    cache.pending = false;
  }
}

async function status(pool) {
  const result = await pool.query(
    'SELECT config_key,config_value,updated_at,enabled FROM gm_runtime_config WHERE config_key=ANY($1::text[])',
    [[KEY, COOLDOWN, PROGRESS]]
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
  if (!cache.pending && now - cache.attempted >= 300000) {
    cache.attempted = now;
    cache.pending = true;
    void countMissing(pool, cache);
  }
  return {
    mode, state, progress, activityAt: activity?.updated_at || null, cooldown,
    counts: cache.rows, countedAt: cache.countedAt || null,
    counting: cache.pending, scanned: cache.scanned || 0, countFailed: cache.failed
  };
}

function start(pool) {
  const cursors = new Map();
  const jobs = TARGETS.flatMap(lang => SOURCES.map(source => ({ lang, source })));
  let slot = 0;
  let running = false;
  const timer = setInterval(async () => {
    if (running || !isNight() || pool.__gmSearchPriorityActive || pool.__gmSearchPriorityQuietUntil > Date.now()) return;
    running = true;
    try {
      if (!['AUTO', 'NIGHT'].includes(await read(pool))) return;
      await locked(pool, async db => {
        if (!['AUTO', 'NIGHT'].includes(await read(db)) || !isNight() || pool.__gmSearchPriorityActive) return;
        const { lang, source } = jobs[slot++ % jobs.length];
        const key = lang + ':' + source.type;
        const cursor = cursors.get(key) || { mall: 'CPKR', code: '' };
        const rows = await scan(db, source, lang, cursor);
        const candidates = rows.filter(row => row.missing).map(row => ({ ...row, type: source.type }));
        await fill(db, candidates, lang, Date.now() + 10000, true);
        if (rows.length) {
          cursors.set(key, { mall: cursor.mall, code: rows[rows.length - 1].code });
        } else {
          cursors.set(key, { mall: cursor.mall === 'CPKR' ? 'ALKR' : 'CPKR', code: '' });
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

module.exports = { KEY, COOLDOWN, PROGRESS, status, validMode, attachSearch, start, batches, isNight, parseTags };
