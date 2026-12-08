'use strict';

const { LANGS } = require('../product/i18n_source_sync');
const FIELDS = ['title', 'description'];
const ENTITIES = Object.freeze({
  space: { table: 'gm_smartfit_space', id: 'space_id', title: 'space_title_source' },
  template: { table: 'gm_smartfit_template', id: 'template_id', title: 'template_title_source' }
});
const isId = value => typeof value === 'string' && /^(0|[1-9]\d{0,18})$/.test(value) &&
  BigInt(value) <= 9223372036854775807n;
const isText = value => typeof value === 'string' && value.trim() !== '';
const eligible = "s.visibility='public' AND COALESCE(s.search_visible,'T')='T' AND s.is_active='T' AND COALESCE(s.is_deleted,'F')='F'";

function config(kind) {
  return Object.hasOwn(ENTITIES,kind) ? ENTITIES[kind] : null;
}

function rowQuery(entity) {
  return `SELECT s.${entity.id}::text AS id,s.source_lang,s.${entity.title} AS title,
    s.description,to_jsonb(t) AS stored
    FROM public.${entity.table} s
    LEFT JOIN public.${entity.table}_translation t ON t.${entity.id}=s.${entity.id}`;
}

function eligibleFields(row) {
  if (!LANGS.includes(row.source_lang) || (row.stored && row.stored.source_lang !== row.source_lang)) return [];
  return FIELDS.filter(field => {
    const snapshot = row.stored?.[field + '_' + row.source_lang];
    return isText(row[field]) && (!isText(snapshot) || snapshot === row[field]);
  });
}

async function nextPc(pool, input) {
  const entity = config(input?.kind);
  const after = input?.after ?? '0';
  if (!entity || !isId(after)) return { invalid:true };
  const limit = 16;
  const result = await pool.query(`${rowQuery(entity)}
    WHERE ${eligible} AND s.${entity.id}>$1::bigint AND s.source_lang=ANY($2::text[])
    ORDER BY s.${entity.id} LIMIT $3`, [after,LANGS,limit]);
  const items = [];
  for (const row of result.rows) {
    const fields = {};
    for (const field of eligibleFields(row)) {
      const missing = LANGS.filter(lang => lang !== row.source_lang && !isText(row.stored?.[field+'_'+lang]));
      if (missing.length) fields[field] = { text:row[field], missing };
    }
    if (Object.keys(fields).length) items.push({ id:row.id,title:row.title,sourceLang:row.source_lang,fields });
  }
  return { items, after:result.rows.at(-1)?.id||after, done:result.rows.length<limit };
}

async function savePc(pool, input) {
  const {kind,id,sourceLang,lang,fields} = input || {};
  const entity=config(kind);
  const entries = fields && typeof fields==='object' && !Array.isArray(fields) ? Object.entries(fields) : [];
  if (!entity || !isId(id) || id==='0' || !LANGS.includes(sourceLang) || !LANGS.includes(lang) ||
      sourceLang===lang || !entries.length || entries.some(([field,value])=>
        !FIELDS.includes(field)||!isText(value?.source)||value.source.length>4000||
        !isText(value?.text)||value.text.length>10000)) return {invalid:true};

  const db=await pool.connect();
  let saved=0;
  try {
    await db.query('BEGIN');
    const query=await db.query(`${rowQuery(entity)} WHERE ${eligible}
      AND s.${entity.id}=$1::bigint FOR UPDATE OF s`,[id]);
    const row=query.rows[0];
    if (row?.source_lang===sourceLang) {
      const allowed=eligibleFields(row);
      for (const [field,value] of entries) {
        const target=field+'_'+lang;
        const original=field+'_'+sourceLang;
        if (!allowed.includes(field)||row[field]!==value.source||isText(row.stored?.[target])) continue;
        const r=await db.query(`INSERT INTO public.${entity.table}_translation AS t
          (${entity.id},source_lang,"${original}","${target}",translation_engines)
          VALUES ($1,$2,$3,$4,jsonb_build_object($5::text,'G'))
          ON CONFLICT (${entity.id}) DO UPDATE SET
          "${original}"=COALESCE(NULLIF(t."${original}",''),EXCLUDED."${original}"),
          "${target}"=EXCLUDED."${target}",
          translation_engines=COALESCE(t.translation_engines,'{}'::jsonb)||EXCLUDED.translation_engines
          WHERE t.source_lang=EXCLUDED.source_lang
            AND (t."${original}" IS NULL OR t."${original}"='' OR t."${original}"=$3)
            AND NULLIF(btrim(t."${target}"),'') IS NULL`,
        [id,sourceLang,value.source,value.text.trim(),lang]);
        saved+=r.rowCount;
      }
    }
    await db.query('COMMIT');
    return {saved,skipped:entries.length-saved};
  } catch(error) {
    try { await db.query('ROLLBACK'); } catch(_) {}
    throw error;
  } finally {
    db.release();
  }
}

module.exports={nextPc,savePc};
