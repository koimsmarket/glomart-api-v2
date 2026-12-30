'use strict';
const express = require('express');
const crypto = require('crypto');
const r2 = require('../services/r2');
const createSmartfitDeleteService = require('../services/smartfit_delete_service');
const router = express.Router();

const VERSION = 'GM_SMARTFIT_SERVER_V089_ORDER_SNAPSHOT_V004';
function r2EnvStatus(){
  return {
    account: !!String(process.env.R2_ACCOUNT_ID || '').trim(),
    access: !!String(process.env.R2_ACCESS_KEY_ID || '').trim(),
    secret: !!String(process.env.R2_SECRET_ACCESS_KEY || '').trim(),
    bucket: !!String(process.env.R2_BUCKET_NAME || '').trim(),
    endpoint: !!String(process.env.R2_ENDPOINT || '').trim(),
    publicBase: !!String(process.env.R2_PUBLIC_BASE_URL || process.env.R2_PUBLIC_BASE || process.env.GM_R2_PUBLIC_BASE || '').trim()
  };
}
console.log('[GM_SMARTFIT_ROUTE] loaded', VERSION);
console.log('[SMARTFIT_R2_ENV_BOOT]', r2EnvStatus());

router.get('/api/gm/smartfit/health', (_req,res)=>{
  res.json({ok:true,version:VERSION,routes:['space/detail','template/detail','item/list','image/prepare','image/commit']});
});

function db(req){ return req.app.locals.db || req.app.locals.pool; }
function s(v){ return v === undefined || v === null ? '' : String(v).replace(/[\u00A0\u200B-\u200D\uFEFF]/g,' ').replace(/\s+/g,' ').trim(); }
function n(v,d=0){ const x=Number(String(v??'').replace(/,/g,'')); return Number.isFinite(x)?x:d; }
function i(v,d=0){ const x=Math.round(n(v,d)); return Number.isFinite(x)?x:d; }
function ok(res,data={}){ res.json({ ok:true, version:VERSION, ...data }); }
function fail(res,status,error,extra={}){ res.status(status).json({ ok:false, version:VERSION, error, ...extra }); }

// V051: keyword input is validated at the mobile Save action. Server silently
// discards bad/duplicate incoming terms; never sends keyword validation failures.
function smartfitKeywordPairsV051(rawSource,rawDisplay,rawKo,oldRow,keywordRows){
  const split=v=>String(v==null?'':v).split(',').map(s).filter(Boolean);
  const structured=Array.isArray(keywordRows);
  const incoming=structured?keywordRows.map(x=>({source:s(x&&x.source),display:s(x&&x.display||x&&x.source),ko:s(x&&x.ko)})) : null;
  const source=structured?incoming.map(x=>x.source):split(rawSource);
  const display=structured?incoming.map(x=>x.display):split(rawDisplay);
  const ko=structured?incoming.map(x=>x.ko):split(rawKo);
  const normalized=x=>s(x).normalize('NFC').toLocaleLowerCase('ko');
  const count=x=>Array.from(x).length;
  const fallback=()=>({
    search_source:oldRow?s(oldRow.search_source):'',
    display_keyword:oldRow?s(oldRow.display_keyword):'',
    search_ko:oldRow?s(oldRow.search_ko):'',
    keyword_count:oldRow?i(oldRow.keyword_count,0):0
  });
  if(source.length!==display.length||source.length!==ko.length){
    console.warn('[SMARTFIT_V051] KW_PAIR_MISMATCH_SKIP',{source:source.length,display:display.length,ko:ko.length});
    return fallback();
  }
  const accepted=[],seen=new Set();
  for(let j=0;j<ko.length;j++){
    const entry={source:source[j],display:display[j],ko:ko[j]};
    const canonical=normalized(entry.ko);
    if(!entry.source||!entry.display||!canonical||seen.has(canonical)||accepted.length>=10){
      console.warn('[SMARTFIT_V051] KW_IGNORED',{reason:seen.has(canonical)?'duplicate':'empty_or_count',position:j});continue;
    }
    const next=accepted.concat([entry]);
    if(['source','display','ko'].some(field=>count(next.map(x=>x[field]).join(', '))>125)){
      console.warn('[SMARTFIT_V051] KW_IGNORED',{reason:'chars',position:j});continue;
    }
    seen.add(canonical);accepted.push(entry);
  }
  return {search_source:accepted.map(x=>x.source).join(', '),
    display_keyword:accepted.map(x=>x.display).join(', '),
    search_ko:accepted.map(x=>x.ko).join(', '),keyword_count:accepted.length};
}

function pad2(x){ return String(x).padStart(2,'0'); }
function nowText(){ const d=new Date(Date.now()+9*60*60*1000); return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth()+1)}-${pad2(d.getUTCDate())} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}`; }
function yn(v,def='F'){
  const x=s(v).toUpperCase();
  if(['T','Y','YES','TRUE','1','PUBLIC'].includes(x)) return 'T';
  if(['F','N','NO','FALSE','0','PRIVATE','HIDDEN'].includes(x)) return 'F';
  return def;
}
function visibilityOf(v, def='private'){
  const x=s(v || def).toLowerCase();
  if(['draft','private','public'].includes(x)) return x;
  if(['t','y','yes','true','1'].includes(x)) return 'public';
  if(['f','n','no','false','0'].includes(x)) return 'private';
  return def;
}
function publicVisibility(v){ return visibilityOf(v,'private') === 'public' ? 'T' : 'F'; }
function normLang(v){
  const x=s(v).toLowerCase();
  const map={ kr:'ko', jp:'ja', cn:'zh', vn:'vi', 'zh-cn':'zh', 'zh_tw':'tw', 'zh-tw':'tw' };
  return map[x] || x || 'ko';
}
const LANGS = new Set(['ko','en','zh','vi','ja','tw','th','uz','ne','km','id','tl','mn','my','kk','si','ru','bn','ur','lo','hi','tr','fa','es','fr','ot']);
function safeLang(v){ const x=normLang(v); return LANGS.has(x) ? x : 'ot'; }
function nullableId(v){
  const raw=s(v);
  if(!raw || raw==='0' || raw.toLowerCase()==='null' || raw.toLowerCase()==='undefined') return null;
  const x=i(raw,0);
  return x>0 ? x : null;
}
function boolFlag(v, def='F'){
  const x=s(v).toUpperCase();
  if(['T','Y','YES','TRUE','1','ON'].includes(x)) return 'T';
  if(['F','N','NO','FALSE','0','OFF'].includes(x)) return 'F';
  return def;
}

async function getTemplateCollectionLock(client, templateId){
  const id=i(templateId,0);
  if(!id) return { collection_count:0, is_locked:false };
  const table=(await client.query("SELECT to_regclass('public.gm_smartfit_collection') AS name")).rows[0];
  if(!table || !table.name) return { collection_count:0, is_locked:false };
  const cols=(await client.query(`SELECT column_name FROM information_schema.columns
    WHERE table_schema='public' AND table_name='gm_smartfit_collection'
      AND column_name IN ('is_active','is_deleted')`)).rows.map(x=>x.column_name);
  let sql=`SELECT COUNT(*)::int AS n
    FROM gm_smartfit_collection c
    JOIN gm_smartfit_template t ON t.template_id=c.template_id
    WHERE c.template_id=$1 AND c.member_id<>t.creator_member_id`;
  if(cols.indexOf('is_active')>=0) sql += " AND c.is_active='T'";
  if(cols.indexOf('is_deleted')>=0) sql += " AND COALESCE(c.is_deleted,'F')<>'T'";
  const r=await client.query(sql,[id]);
  const count=Number((r.rows[0]||{}).n||0);
  return { collection_count:count, is_locked:count>0 };
}

async function getSmartfitItemSchema(client){
  const rows=(await client.query(`SELECT column_name FROM information_schema.columns
    WHERE table_schema='public' AND table_name='gm_smartfit_item'`)).rows;
  const cols=new Set(rows.map(x=>String(x.column_name||'')));
  if(!cols.has('template_id') || !cols.has('item_id')) throw new Error('gm_smartfit_item schema invalid');
  const sortCol=cols.has('sort_order')?'sort_order':(cols.has('sort_no')?'sort_no':'item_id');
  return {cols,sortCol};
}

/* GM_SF_I18N_V005: server stores the Korean product source, never a user's translated UI label.
 * Resolve by precise mall/option identity first, then canonical product UID (PID).
 * No English-to-Korean machine back-translation and no changes to order attributes. */
/* V014: Supplement available catalog fields only. Never reject a SmartFit save
 * because a product/option source row or ancillary shipping column is absent.
 * A savepoint prevents an unavailable catalog table from aborting the transaction. */
async function resolveSmartfitKoreanSourceV005(client,row){
  const mall=s(row.mall_code).toUpperCase(), pi=s(row.pi_ii_vi);
  const pid=mall==='CPKR'?(pi.match(/^(\d+)_/)||[])[1]:'';
  const uid=pid?'CPKR_'+pid:s(row.source_uid||'');
  await client.query('SAVEPOINT sf_catalog_optional_v014');
  try{
    const product=(await client.query(`SELECT * FROM gm_product
      WHERE mall_code=$1 AND (pi_ii_vi=$2 OR ($3<>'' AND product_uid=$3))
      ORDER BY CASE WHEN pi_ii_vi=$2 THEN 0 ELSE 1 END LIMIT 1`,[mall,pi,uid])).rows[0]||{};
    const option=(await client.query('SELECT * FROM gm_product_option WHERE mall_code=$1 AND pi_ii_vi=$2 LIMIT 1',[mall,pi])).rows[0]||{};
    const empty=v=>v===null||v===undefined||s(v)==='';
    if(/[가-힣]/.test(s(product.product_name)))row.product_name=s(product.product_name);
    if(/[가-힣]/.test(s(option.option_name)))row.option_name=s(option.option_name);
    for(const field of ['product_url','thumb_url','thumb_file_name','amount','amount_type','delivery_type','delivery_fee',
      'source_mall','source_uid','internal_product_code','cafe24_product_no','gm_internal_link',
      'jeju_delivery_yn','jeju_extra_delivery_fee','island_delivery_yn','island_extra_delivery_fee',
      'delivery_eta_text','delivery_day_min','delivery_day_max','free_delivery_threshold']){
      if(empty(row[field]) && !empty(option[field]))row[field]=option[field];
      if(empty(row[field]) && !empty(product[field]))row[field]=product[field];
    }
    await client.query('RELEASE SAVEPOINT sf_catalog_optional_v014');
  }catch(err){
    await client.query('ROLLBACK TO SAVEPOINT sf_catalog_optional_v014');
    await client.query('RELEASE SAVEPOINT sf_catalog_optional_v014');
    console.warn('[SMARTFIT_CATALOG_OPTIONAL_V014]',{mall,pi,error:String(err&&err.message||err)});
  }
  return row;
}

async function loadTemplateItemsCompat(client, templateId){
  const schema=await getSmartfitItemSchema(client);
  const where=['template_id=$1'];
  if(schema.cols.has('is_active')) where.push("is_active='T'");
  if(schema.cols.has('is_deleted')) where.push("COALESCE(is_deleted,'F')<>'T'");
  const aliases=schema.sortCol==='item_id'
    ? 'item_id AS sort_no, item_id AS sort_order'
    : `${schema.sortCol} AS sort_no, ${schema.sortCol} AS sort_order`;
  const sql=`SELECT *, ${aliases} FROM gm_smartfit_item WHERE ${where.join(' AND ')} ORDER BY ${schema.sortCol},item_id`;
  return client.query(sql,[templateId]);
}

// Operating gm_smartfit_item contract: product identity is stored in pi_ii_vi.
// product_uid remains an API compatibility label only. Never add a product_uid DB column here.
function itemIdentity(raw, mall){
  const explicit=s(raw.pi_ii_vi || raw.piIiVi || '');
  if(explicit) return explicit;
  const uid=s(raw.product_uid || raw.productUid || raw.product_no || raw.productNo || '');
  const prefix=s(mall)+'_';
  return uid.startsWith(prefix) ? uid.slice(prefix.length) : uid;
}
function itemApiUid(mall, identity){
  const code=s(mall), id=s(identity);
  return id ? (id.startsWith(code+'_') ? id : code+'_'+id) : '';
}
function itemRoleNumber(v){
  if(v === null || v === undefined || s(v)==='' || s(v).toUpperCase()==='ETC') return null;
  const number=Number(v);
  return Number.isInteger(number) && number>0 ? number : null;
}
function itemCompatRow(row){
  const out=Object.assign({},row);
  if(!out.product_uid) out.product_uid=itemApiUid(out.mall_code,out.pi_ii_vi || out.source_uid);
  if(out.qty==null) out.qty=i(out.quantity,1);
  if(out.sort_no==null) out.sort_no=i(out.sort_order!=null?out.sort_order:out.item_id,0);
  if(out.sort_order==null) out.sort_order=i(out.sort_no,0);
  return out;
}

function getSmartfitDeleteService(){
  return createSmartfitDeleteService({ r2, isOwnerOrAdmin, getTemplateCollectionLock });
}

async function assertSpaceOwnerIfSet(client, member, spaceId){
  if(!spaceId) return null;
  const r=await client.query("SELECT * FROM gm_smartfit_space WHERE space_id=$1 AND is_active=$2 AND COALESCE(is_deleted,'F')<>'T' LIMIT 1 FOR UPDATE",[spaceId,'T']);
  const row=r.rows[0];
  if(!row) throw new Error('space not found');
  if(!(await isOwnerOrAdmin(client, member, row.owner_member_id || row.creator_member_id))) throw new Error('space permission denied');
  return row;
}

const ALLOWED_HOSTS = [
  'youtube.com','www.youtube.com','m.youtube.com','youtu.be',
  'vimeo.com','www.vimeo.com',
  'instagram.com','www.instagram.com',
  'facebook.com','www.facebook.com','m.facebook.com',
  'x.com','www.x.com','twitter.com','www.twitter.com',
  'tiktok.com','www.tiktok.com','m.tiktok.com',
  'pinterest.com','www.pinterest.com',
  'threads.net','www.threads.net',
  'blog.naver.com','m.blog.naver.com',
  'tistory.com','www.tistory.com',
  'brunch.co.kr','www.brunch.co.kr',
  'cafe.daum.net','m.cafe.daum.net',
  'band.us','www.band.us',
  'google.com','www.google.com','maps.google.com','www.google.com',
  'map.naver.com','m.map.naver.com',
  'map.kakao.com','place.map.kakao.com',
];
const BLOCKED_EXT = /\.(apk|exe|msi|dmg|pkg|bat|cmd|scr|js|vbs|ps1|zip|rar|7z|torrent)(?:$|[?#])/i;
function allowedByTld(host){ return /\.go\.kr$|\.ac\.kr$|\.edu$|\.gov$/.test(host); }
function normalizeLink(raw){
  let v=s(raw);
  if(!v) return '';
  if(/[\s<>"'`]/.test(v)) throw new Error('링크에 사용할 수 없는 문자가 있습니다.');
  if(!/^https?:\/\//i.test(v)) v='https://' + v;
  let u;
  try{ u=new URL(v); }catch(_){ throw new Error('올바른 링크 형식이 아닙니다.'); }
  const proto=u.protocol.toLowerCase();
  if(proto !== 'http:' && proto !== 'https:') throw new Error('http/https 링크만 등록할 수 있습니다.');
  if(BLOCKED_EXT.test(u.pathname)) throw new Error('다운로드/실행 파일 링크는 등록할 수 없습니다.');
  const host=u.hostname.toLowerCase().replace(/^www\./,'www.');
  const bare=host.replace(/^www\./,'');
  const okHost = ALLOWED_HOSTS.includes(host) || ALLOWED_HOSTS.includes(bare) || allowedByTld(host) || /\.tistory\.com$/.test(host);
  if(!okHost) throw new Error('허용된 사이트 링크만 등록할 수 있습니다.');
  return u.toString();
}
function normalizeLinks(body){
  const out={};
  for(let k=1;k<=6;k++){
    const key='link0'+k;
    out[key]=normalizeLink(body[key] || body['link'+k] || '');
  }
  return out;
}
function validateDescription(text){
  const v=s(text);
  if(!v) return '';
  // Email addresses are allowed; only mask them for the bare-domain URL check.
  const urlCheck=v.replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, ' ');
  if(/https?:\/\//i.test(v) || /www\./i.test(urlCheck) || /[a-z0-9.-]+\.(com|net|org|kr|co|io|shop|store|site|link|me)(?:\/|\b)/i.test(urlCheck)) throw new Error('소개글에는 인터넷 주소(URL)를 입력할 수 없습니다.');
  if(/<\s*\/?\s*[a-z][^>]*>/i.test(v)) throw new Error('소개글에는 HTML 태그를 입력할 수 없습니다.');
  return v;
}

// GM_SF_TRANSLATION_V003: shared, persistent title/description assets only.
// The source row is the lock and the authority. No translation date or source-copy DB column.
const SF_ASSET_LANGS_V003=['ko','en','zh','vi','ja','tw','th','uz','ne','km','id','tl','mn','my','kk','si','ru','bn','ur','lo','hi','tr','fa','es','fr'];
const SF_ASSET_FIELDS_V003=['title','description'];
function sfAssetSpecV003(type){
  if(type!=='space'&&type!=='template')throw new Error('invalid resource type');
  return {table:'gm_smartfit_'+type,asset:'gm_smartfit_'+type+'_translation',id:type+'_id',title:type+'_title_source'};
}
function sfAssetOriginalV003(type,row){
  const spec=sfAssetSpecV003(type);
  return {source_lang:s(row&&row.source_lang),title:s(row&&row[spec.title]),description:s(row&&row.description)};
}
function sfAssetSameV003(a,b){return a.source_lang===b.source_lang&&a.title===b.title&&a.description===b.description;}
function sfAssetEngineV003(v){return ['G','A','M'].includes(v)?v:null;}
function sfAssetPackV003(type,row,asset){
  const original=sfAssetOriginalV003(type,row), languages={};
  if(asset&&s(asset.source_lang)===original.source_lang){
    const meta=asset.translation_engines||{};
    for(const l of SF_ASSET_LANGS_V003){
      const entry={};
      for(const field of SF_ASSET_FIELDS_V003){
        const v=asset[field+'_'+l];
        if(typeof v==='string'&&v.trim())entry[field]=v;
      }
      if(Object.keys(entry).length){
        entry.engines={title:sfAssetEngineV003(meta[l]&&meta[l].title),description:sfAssetEngineV003(meta[l]&&meta[l].description)};
        languages[l]=entry;
      }
    }
  }
  if(SF_ASSET_LANGS_V003.includes(original.source_lang))languages[original.source_lang]={title:original.title,description:original.description,engines:{title:null,description:null}};
  return {original,languages};
}
async function sfAssetAttachV003(pool,type,rows){
  if(!rows.length)return rows;
  const spec=sfAssetSpecV003(type),ids=[...new Set(rows.map(x=>String(x[spec.id]||'')).filter(x=>/^\d+$/.test(x)))];
  if(!ids.length)return rows;
  try{
    // Read the current source AND translations in the same statement. A concurrent edit
    // must never attach a newer translation to an older list snapshot.
    const r=await pool.query(`SELECT a.*,p.${spec.id} AS _id,p.source_lang AS _source,p.${spec.title} AS _title,p.description AS _description
      FROM ${spec.table} p LEFT JOIN ${spec.asset} a ON a.${spec.id}=p.${spec.id} WHERE p.${spec.id}=ANY($1::bigint[])`,[ids]);
    const map=new Map(r.rows.map(x=>[String(x._id),x]));
    return rows.map(row=>{const x=map.get(String(row[spec.id]));
      if(!x||!sfAssetSameV003(sfAssetOriginalV003(type,row),{source_lang:s(x._source),title:s(x._title),description:s(x._description)}))return row;
      return Object.assign({},row,{content_translation:sfAssetPackV003(type,row,x)});
    });
  }catch(e){console.warn('[GM_SF_ASSET_V003] DOWNLOAD_FAILED',{type,code:e.code||'',message:String(e.message||e)});return rows;}
}
async function sfAssetAttachOneV003(pool,type,row){return (await sfAssetAttachV003(pool,type,[row]))[0];}
// Called inside the existing source save transaction, with the source row already locked.
// A title edit never clears description translations and vice versa.
async function sfAssetSourceSaveV003(client,type,old,row){
  const spec=sfAssetSpecV003(type),next=sfAssetOriginalV003(type,row),prev=old&&sfAssetOriginalV003(type,old);
  const sourceChanged=!prev||prev.source_lang!==next.source_lang;
  const fields=SF_ASSET_FIELDS_V003.filter(f=>sourceChanged||prev[f]!==next[f]);
  if(!fields.length)return;
  const id=row[spec.id];
  const stored=(await client.query(`SELECT translation_engines,source_lang FROM ${spec.asset} WHERE ${spec.id}=$1`,[id])).rows[0];
  const meta=stored&&stored.translation_engines&&typeof stored.translation_engines==='object'?stored.translation_engines:{};
  if(stored&&s(stored.source_lang)!==next.source_lang){for(const f of SF_ASSET_FIELDS_V003)if(!fields.includes(f))fields.push(f);}
  const cols=[spec.id,'source_lang','translation_engines'], vals=[id,next.source_lang,null];
  for(const l of SF_ASSET_LANGS_V003){
    if(meta[l]&&typeof meta[l]==='object'){for(const f of fields)delete meta[l][f];if(!Object.keys(meta[l]).length)delete meta[l];}
    else if(meta[l]!==undefined)delete meta[l];
    for(const f of fields){cols.push(f+'_'+l);vals.push(l===next.source_lang?next[f]:null);}
  }
  vals[2]=JSON.stringify(meta);
  const placeholders=cols.map((_,j)=>'$'+(j+1));
  await client.query(`INSERT INTO ${spec.asset} (${cols.join(',')}) VALUES (${placeholders.join(',')}) ON CONFLICT (${spec.id}) DO UPDATE SET ${cols.slice(1).map(c=>c+'=EXCLUDED.'+c).join(',')}`,vals);
}
router.post('/api/gm/smartfit/content-translation/upsert',async(req,res)=>{
  const b=req.body||{},type=s(b.resource_type),id=s(b.resource_id),member=s(b.member_id),target=s(b.target_lang);
  if(!['space','template'].includes(type)||!/^\d+$/.test(id)||!member||!SF_ASSET_LANGS_V003.includes(target))return fail(res,400,'invalid translation request');
  const pool=db(req);let client;
  try{
    if(!await getMember(pool,member))return fail(res,401,'login required');
    const spec=sfAssetSpecV003(type);client=await pool.connect();await client.query('BEGIN');
    const row=(await client.query(`SELECT * FROM ${spec.table} WHERE ${spec.id}=$1 AND is_active='T' AND COALESCE(is_deleted,'F')<>'T' FOR UPDATE`,[id])).rows[0];
    if(!row){await client.query('ROLLBACK');return fail(res,404,'resource not found');}
    const owner=type==='space'?(row.owner_member_id||row.creator_member_id):row.creator_member_id;
    let allowed=s(owner)===member||(row.visibility==='public'&&s(row.search_visible||'T')==='T');
    if(!allowed&&type==='template')allowed=!!(await client.query("SELECT 1 FROM gm_smartfit_collection WHERE template_id=$1 AND member_id=$2 AND is_active='T' AND COALESCE(is_deleted,'F')<>'T' LIMIT 1",[id,member])).rows.length;
    if(!allowed){await client.query('ROLLBACK');return fail(res,403,'permission denied');}
    const original=sfAssetOriginalV003(type,row),submitted=b.original||{};
    if(!sfAssetSameV003(original,{source_lang:s(submitted.source_lang),title:s(submitted.title),description:s(submitted.description)})){
      await client.query('ROLLBACK');return fail(res,409,'translation source changed');
    }
    if(target===original.source_lang){await client.query('ROLLBACK');return fail(res,400,'source language is not a translation target');}
    const existing=(await client.query(`SELECT * FROM ${spec.asset} WHERE ${spec.id}=$1`,[id])).rows[0];
    if(existing&&s(existing.source_lang)!==original.source_lang)await sfAssetSourceSaveV003(client,type,null,row);
    const current=existing&&s(existing.source_lang)===original.source_lang?existing:{};
    const meta=Object.assign({},current.translation_engines||{}),entry=Object.assign({},meta[target]||{});
    const cols=[spec.id,'source_lang','translation_engines'],vals=[id,original.source_lang,null];
    if(SF_ASSET_LANGS_V003.includes(original.source_lang))for(const f of SF_ASSET_FIELDS_V003){cols.push(f+'_'+original.source_lang);vals.push(original[f]);}
    const values=b.values||{},engines=b.engines||{};
    for(const f of SF_ASSET_FIELDS_V003){
      const value=typeof values[f]==='string'?values[f].trim():'',engine=sfAssetEngineV003(engines[f]);
      if(!original[f]||!value||!engine||value.length>(f==='title'?4000:20000)||s(current[f+'_'+target]))continue;
      cols.push(f+'_'+target);vals.push(value);entry[f]=engine;
    }
    if(Object.keys(entry).length)meta[target]=entry;vals[2]=JSON.stringify(meta);
    const result=await client.query(`INSERT INTO ${spec.asset} (${cols.join(',')}) VALUES (${cols.map((_,j)=>'$'+(j+1)).join(',')}) ON CONFLICT (${spec.id}) DO UPDATE SET ${cols.slice(1).map(c=>c+'=EXCLUDED.'+c).join(',')} RETURNING *`,vals);
    await client.query('COMMIT');ok(res,{resource_type:type,resource_id:id,content_translation:sfAssetPackV003(type,row,result.rows[0])});
  }catch(e){if(client)try{await client.query('ROLLBACK');}catch(_){}console.error('[GM_SF_ASSET_V003] UPSERT_FAILED',String(e.message||e));fail(res,500,'translation save failed');}
  finally{if(client)client.release();}
});

function imageCount(v){ return Math.max(0, Math.min(r2.CURRENT_UI_IMAGE_LIMIT, i(v,0))); }
function displayAuthor(row){
  row=row||{};
  return { member_id:s(row.owner_member_id || row.creator_member_id || row.member_id), nickname:s(row.author_nickname || row.member_nickname || '') };
}
async function getMember(pool, memberId){
  const id=s(memberId); if(!id) return null;
  try{ return (await pool.query('SELECT member_id, member_name, member_name_en, member_nickname, member_grade, member_grade_code FROM gm_member WHERE member_id=$1 LIMIT 1',[id])).rows[0] || null; }
  catch(_){ return null; }
}
async function memberNickname(pool, memberId){
  const m=await getMember(pool, memberId);
  return s(m && (m.member_nickname || m.member_name_en || m.member_name || m.member_id));
}
function isAdmin(row){
  const code=s(row && (row.member_grade_code || row.grade_code)).toUpperCase();
  const grade=s(row && (row.member_grade || row.grade)).toUpperCase();
  return ['9','09','ADMIN','MANAGER'].includes(code) || /관리자|ADMIN|MANAGER/.test(grade);
}
async function isOwnerOrAdmin(pool, memberId, ownerId){
  if(s(memberId) && s(memberId)===s(ownerId)) return true;
  return isAdmin(await getMember(pool, memberId));
}
function coalesceTitle(row){ return s(row.template_title_source || row.template_title_ko || row.template_title_gm_lang || row.template_title_en || row.template_title || row.title); }
function coalesceSpaceTitle(row){ return s(row.space_title_source || row.space_title_ko || row.space_title_gm_lang || row.space_title_en || row.space_title || row.title); }
function addImageUrls(row, type){
  const count=imageCount(row.image_count);
  const id=type==='space' ? i(row.space_id,0) : i(row.template_id,0);
  let images=[];
  try{ if(id>0) images=r2.imageFiles(type,id,count); }catch(_){ images=[]; }
  // GM_SF_IMAGE_V004: reuse existing updated_at, no migration or image-version column.
  // The fixed R2 object key is refreshed when its parent record's server timestamp changes.
  const modified=row && row.updated_at;
  const version=modified instanceof Date ? modified.toISOString() : s(modified || '');
  if(version) images=images.map(file=>Object.assign({},file,{
    url:file.url ? file.url+(file.url.includes('?')?'&':'?')+'gmiv='+encodeURIComponent(version) : '',
    small_url:file.small_url ? file.small_url+(file.small_url.includes('?')?'&':'?')+'gmiv='+encodeURIComponent(version) : ''
  }));
  return Object.assign({}, row, { image_count:count, image_files:images });
}

/* GM_SMARTFIT_R2_DIRECT_UPLOAD_V038
 * 사용자 기기: 회전/리사이즈/WebP/썸네일 생성 후 R2 Presigned PUT URL로 직접 업로드.
 * Cloudtype: ID·소유권 확인, 서명 URL 발급, R2 HEAD/COPY/DELETE, image_count 갱신만 담당.
 * 이미지 본문은 Cloudtype를 통과하지 않는다.
 */
async function assertImageOwner(pool, type, id, member){
  if(type==='space'){
    const row=(await pool.query("SELECT space_id, owner_member_id, creator_member_id, image_count FROM gm_smartfit_space WHERE space_id=$1 AND is_active='T' AND COALESCE(is_deleted,'F')<>'T' LIMIT 1",[id])).rows[0];
    if(!row) throw new Error('space not found');
    if(!(await isOwnerOrAdmin(pool,member,row.owner_member_id || row.creator_member_id))) throw new Error('permission denied');
    return row;
  }
  const row=(await pool.query("SELECT template_id, creator_member_id, image_count FROM gm_smartfit_template WHERE template_id=$1 AND is_active='T' AND COALESCE(is_deleted,'F')<>'T' LIMIT 1",[id])).rows[0];
  if(!row) throw new Error('template not found');
  if(!(await isOwnerOrAdmin(pool,member,row.creator_member_id))) throw new Error('permission denied');
  return row;
}
function parseImageManifest(raw){
  let manifest=raw;
  if(typeof manifest==='string'){ try{ manifest=JSON.parse(manifest); }catch(_){ throw new Error('invalid image manifest'); } }
  if(!Array.isArray(manifest)) throw new Error('image manifest required');
  return manifest;
}
router.get('/api/gm/smartfit/r2/health', async (_req,res)=>{
  try{ ok(res,{ r2:await r2.health(), direct_upload:true }); }
  catch(e){ fail(res,503,'r2 unavailable',{ detail:String(e.message||e) }); }
});
router.post('/api/gm/smartfit/image/prepare', express.json({limit:'128kb'}), async (req,res)=>{
  const pool=db(req);
  try{
    const b=req.body||{};
    console.log('[SMARTFIT_R2_ENV_PREPARE]', r2EnvStatus());
    const type=r2.normalizeType(b.resource_type || b.type || b.mode);
    const id=r2.normalizeId(b.resource_id || b.id || b.space_id || b.template_id);
    const member=s(b.member_id || b.memberId || '');
    if(!member) return fail(res,401,'login required');
    await assertImageOwner(pool,type,id,member);
    const changes=parseImageManifest(b.changes || b.manifest || []);
    const requestId=crypto.randomUUID().replace(/-/g,'');
    const prepared=r2.prepareDirectUpload({type,id,plan:changes,requestId,expiresSeconds:600});
    console.log('[SMARTFIT_IMAGE_PREPARE] DONE',{resource_type:type,resource_id:id,request_id:requestId,upload_count:prepared.uploads.length});
    ok(res,{resource_type:type,resource_id:id,...prepared,current_limit:r2.CURRENT_UI_IMAGE_LIMIT,reserved_limit:r2.RESERVED_IMAGES_PER_ID});
  }catch(e){
    console.error('[SMARTFIT_IMAGE_PREPARE] FAIL',String(e&&e.message||e));
    fail(res,400,'image prepare failed',{detail:String(e.message||e)});
  }
});
router.post('/api/gm/smartfit/image/commit', express.json({limit:'128kb'}), async (req,res)=>{
  const pool=db(req);
  const startedAt=Date.now();
  try{
    const b=req.body||{};
    const type=r2.normalizeType(b.resource_type || b.type || b.mode);
    const id=r2.normalizeId(b.resource_id || b.id || b.space_id || b.template_id);
    const member=s(b.member_id || b.memberId || '');
    if(!member) return fail(res,401,'login required');
    const ownerRow=await assertImageOwner(pool,type,id,member);
    const changes=parseImageManifest(b.changes || b.manifest || []);
    const requestId=s(b.request_id || b.requestId).replace(/[^a-zA-Z0-9_-]/g,'');
    if(!requestId) return fail(res,400,'request_id required');
    const finalImageCount=Math.max(0,Math.min(r2.CURRENT_UI_IMAGE_LIMIT,Number(b.image_count)||0));
    const result=await r2.applyPreparedImagePlan({type,id,oldCount:imageCount(ownerRow.image_count),plan:changes,requestId,imageCount:finalImageCount});
    // Return the confirmed DB timestamp and matching immutable R2 URLs to the mobile cache.
    // clock_timestamp() is the actual completion time, not the transaction start.
    const saved=type==='space'
      ? await pool.query('UPDATE gm_smartfit_space SET image_count=$1, updated_at=clock_timestamp() WHERE space_id=$2 RETURNING *',[result.image_count,id])
      : await pool.query('UPDATE gm_smartfit_template SET image_count=$1, updated_at=clock_timestamp() WHERE template_id=$2 RETURNING *',[result.image_count,id]);
    if(!saved.rows.length) throw new Error('image owner disappeared during commit');
    const withUrls=addImageUrls(saved.rows[0],type);
    console.log('[SMARTFIT_IMAGE_FINALIZE_V057] DONE',{resource_type:type,resource_id:id,image_count:result.image_count,ms:Date.now()-startedAt});
    ok(res,{resource_type:type,resource_id:id,image_count:result.image_count,images:withUrls.image_files,image_files:withUrls.image_files,updated_at:saved.rows[0].updated_at,operations:result.operations});
  }catch(e){
    console.error('[SMARTFIT_IMAGE_COMMIT] FAIL',{message:String(e&&e.message||e),restore_error:e&&e.restore_error,ms:Date.now()-startedAt});
    fail(res,400,'image commit failed',{detail:String(e.message||e),restore_error:e&&e.restore_error});
  }
});

router.post('/api/gm/smartfit/image/delete', async (req,res)=>{
  const pool=db(req);
  try{
    const b=req.body||{};
    const type=r2.normalizeType(b.resource_type || b.type || b.mode);
    const id=r2.normalizeId(b.resource_id || b.id || b.space_id || b.template_id);
    const member=s(b.member_id || b.memberId || '');
    if(!member) return fail(res,401,'login required');
    await assertImageOwner(pool,type,id,member);
    const keys=[];
    for(let imageNo=1; imageNo<=r2.RESERVED_IMAGES_PER_ID; imageNo++) keys.push(r2.keyFor(type,id,imageNo,'image'),r2.keyFor(type,id,imageNo,'small'));
    await r2.deleteKeys(keys);
    if(type==='space') await pool.query('UPDATE gm_smartfit_space SET image_count=0, updated_at=CURRENT_TIMESTAMP WHERE space_id=$1',[id]);
    else await pool.query('UPDATE gm_smartfit_template SET image_count=0, updated_at=CURRENT_TIMESTAMP WHERE template_id=$1',[id]);
    ok(res,{ resource_type:type, resource_id:id, image_count:0, deleted:true });
  }catch(e){ fail(res,400,'image delete failed',{ detail:String(e.message||e) }); }
});


router.get('/api/gm/smartfit/category/list', async (req,res)=>{
  try{
    const pool=db(req);
    const r=await pool.query(`SELECT category_code, parent_code, depth, leaf_yn, display_order, category_name_ko, category_name_en, category_name_gm_lang, is_active
      FROM gm_smartfit_category WHERE is_active='T' ORDER BY depth, display_order, category_code`);
    ok(res,{ items:r.rows, count:r.rowCount });
  }catch(e){ fail(res,500,'category list failed',{ detail:String(e.message||e) }); }
});
router.get('/api/gm/smartfit/category/search', async (req,res)=>{
  try{
    const pool=db(req); const q=s(req.query.q || req.query.keyword || '');
    if(!q) return ok(res,{ items:[], count:0 });
    const p='%'+q+'%';
    const r=await pool.query(`SELECT * FROM gm_smartfit_category WHERE is_active='T' AND (category_name_ko ILIKE $1 OR category_name_en ILIKE $1 OR category_name_gm_lang ILIKE $1 OR search_ko ILIKE $1 OR search_source ILIKE $1) ORDER BY depth, display_order LIMIT 100`, [p]);
    ok(res,{ items:r.rows, count:r.rowCount });
  }catch(e){ fail(res,500,'category search failed',{ detail:String(e.message||e) }); }
});

router.get('/api/gm/smartfit/space/list', async (req,res)=>{
  try{
    const pool=db(req); const member=s(req.query.member_id || req.query.memberId || '');
    const mine=s(req.query.mine || '')==='1' || s(req.query.scope)==='mine' || !!member;
    const category=s(req.query.category_no || req.query.category_code || req.query.category || '');
    const limit=Math.min(100, Math.max(1, i(req.query.limit,80)));
    const params=[]; const where=[`sp.is_active='T'`, `COALESCE(sp.is_deleted,'F')<>'T'`];
    if(category){ params.push(category); where.push(`sp.category_no=$${params.length}`); }
    if(mine && member){ params.push(member); where.push(`sp.owner_member_id=$${params.length}`); }
    else { where.push(`sp.visibility='public'`); where.push(`COALESCE(sp.search_visible,'T')='T'`); }
    params.push(limit); const lim='$'+params.length;
    const r=await pool.query(`SELECT sp.*, m.member_name, m.member_nickname FROM gm_smartfit_space sp LEFT JOIN gm_member m ON m.member_id=sp.owner_member_id WHERE ${where.join(' AND ')} ORDER BY sp.updated_at DESC LIMIT ${lim}`, params);
    ok(res,{ items:await sfAssetAttachV003(pool,'space',r.rows.map(x=>addImageUrls(Object.assign({},x,{ title:coalesceSpaceTitle(x), author:displayAuthor(x) }),'space'))), count:r.rowCount });
  }catch(e){ fail(res,500,'space list failed',{ detail:String(e.message||e) }); }
});

/* GM_SMARTFIT_SAVE_FLOW_V034
 * 기본정보 저장 단계에서는 image_count를 변경하지 않는다.
 * 신규 레코드는 image_count=0으로 생성하고, 수정은 기존 값을 유지한다.
 * 이미지 선택/변경은 기본정보 저장 성공 후 prepare → 사용자기기 R2 직접 PUT → commit이 완료된 뒤에만 image_count를 갱신한다.
 */
router.post('/api/gm/smartfit/space/save', async (req,res)=>{
  console.log('[SMARTFIT_SAVE_DB] SPACE_START', { member_id:s((req.body||{}).member_id || (req.body||{}).memberId), mode:s((req.body||{}).mode), title:s((req.body||{}).space_title_source || (req.body||{}).space_title || (req.body||{}).space_name) });
  const pool=db(req); const client=await pool.connect();
  try{
    const b=req.body||{}; const member=s(b.member_id || b.memberId || b.creator_member_id || b.owner_member_id);
    if(!member) return fail(res,401,'login required');
    const spaceId=i(b.space_id || b.spaceId,0);
    let sourceLang=safeLang(b.source_lang || b.gm_lang || 'ko');
    const title=s(b.space_title_source || b.space_title || b.spaceTitle || b.space_name || b.spaceName || '');
    if(!title) return fail(res,400,'space title required');
    const nick=s(b.author_nickname || b.authorNickname || '') || await memberNickname(client, member);
    const desc=validateDescription(b.space_description || b.description || b.space_desc || '');
    const links=normalizeLinks(b);
    const visibility=visibilityOf(b.visibility || b.is_public || 'private','private');
    await client.query('BEGIN');
    let saved;
    if(spaceId){
      const old=(await client.query('SELECT * FROM gm_smartfit_space WHERE space_id=$1 FOR UPDATE',[spaceId])).rows[0];
      if(!old) throw new Error('space not found');
      if(!(await isOwnerOrAdmin(client, member, old.owner_member_id || old.creator_member_id))) throw new Error('permission denied');
      sourceLang=safeLang(old.source_lang);
      const r=await client.query(`UPDATE gm_smartfit_space SET source_lang=$1, space_title_source=$2, space_title_ko=$3, author_nickname=$4, category_no=$5, image_count=$6,
        link01=$7, link02=$8, link03=$9, link04=$10, link05=$11, link06=$12, description=$13, visibility=$14, search_visible=$15,
        is_deleted='F', deleted_at=NULL, deleted_by=NULL, updated_at=CURRENT_TIMESTAMP WHERE space_id=$16 RETURNING *`,
        [sourceLang,title,s(b.title_ko || b.space_title_ko || ''),nick,s(b.category_no || b.category_code || 'ENTIRE'),imageCount(old.image_count),links.link01,links.link02,links.link03,links.link04,links.link05,links.link06,desc,visibility,publicVisibility(visibility),spaceId]);
      saved=r.rows[0];
      await sfAssetSourceSaveV003(client,'space',old,saved);
    }else{
      const r=await client.query(`INSERT INTO gm_smartfit_space (creator_member_id, owner_member_id, source_lang, space_title_source, space_title_ko, author_nickname, category_no, image_count,
        link01, link02, link03, link04, link05, link06, description, visibility, search_visible)
        VALUES ($1,$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING *`,
        [member,sourceLang,title,s(b.title_ko || b.space_title_ko || ''),nick,s(b.category_no || b.category_code || 'ENTIRE'),0,links.link01,links.link02,links.link03,links.link04,links.link05,links.link06,desc,visibility,publicVisibility(visibility)]);
      saved=r.rows[0];
      await sfAssetSourceSaveV003(client,'space',null,saved);
    }
    await client.query('COMMIT');
    console.log('[SMARTFIT_SAVE_DB] SPACE_DONE', { space_id:saved && saved.space_id, image_count:imageCount(saved && saved.image_count) });
    ok(res,{ space:await sfAssetAttachOneV003(client,'space',addImageUrls(Object.assign({},saved,{ title:coalesceSpaceTitle(saved), author:displayAuthor(saved) }),'space')) });
  }catch(e){ try{await client.query('ROLLBACK');}catch(_){} fail(res,400,'space save failed',{ detail:String(e.message||e) }); }
  finally{ client.release(); }
});

router.get('/api/gm/smartfit/template/list', async (req,res)=>{
  try{
    const pool=db(req);
    const q=s(req.query.q || req.query.keyword || '');
    const category=s(req.query.category_no || req.query.category_code || req.query.category || '');
    const member=s(req.query.member_id || req.query.memberId || '');
    const viewer=s(req.query.viewer_member_id || req.query.viewerMemberId || '');
    const mine=s(req.query.mine || '')==='1' || s(req.query.scope)==='mine' || !!member;
    const root=s(req.query.root || '')==='1';
    const spaceId=nullableId(req.query.space_id || req.query.spaceId);
    const limit=Math.min(100, Math.max(1, i(req.query.limit,80)));

    const commonWhere=[`t.is_active='T'`, `COALESCE(t.is_deleted,'F')<>'T'`];
    const commonParams=[];
    if(q){ commonParams.push('%'+q+'%'); const p=commonParams.length; commonWhere.push(`(t.template_title_source ILIKE $${p} OR t.template_title_ko ILIKE $${p} OR t.search_source ILIKE $${p} OR EXISTS (SELECT 1 FROM gm_smartfit_keyword_index k WHERE k.template_id=t.template_id AND k.keyword_ko ILIKE $${p}))`); }
    if(category){ commonParams.push(category); commonWhere.push(`t.category_no=$${commonParams.length}`); }

    const selectSql=`SELECT t.*, sp.space_title_source, sp.space_title_ko, sp.author_nickname AS space_author_nickname,
      m.member_name, m.member_nickname, m.member_nickname AS author_nickname`;
    const joinSql=` FROM gm_smartfit_template t
      LEFT JOIN gm_smartfit_space sp ON sp.space_id=t.space_id
      LEFT JOIN gm_member m ON m.member_id=t.creator_member_id`;

    if(mine && member){
      const ownedParams=commonParams.slice();
      const ownedWhere=commonWhere.slice();
      ownedParams.push(member); ownedWhere.push(`t.creator_member_id=$${ownedParams.length}`);
      if(spaceId !== null){ ownedParams.push(spaceId); ownedWhere.push(`t.space_id=$${ownedParams.length}`); }
      else if(root) ownedWhere.push(`t.space_id IS NULL`);
      ownedParams.push(limit);
      const owned=(await pool.query(`${selectSql}, 'OWNED'::text AS list_type, NULL::timestamp AS collected_at${joinSql}
        WHERE ${ownedWhere.join(' AND ')} ORDER BY t.ranking_score DESC, t.updated_at DESC LIMIT $${ownedParams.length}`,ownedParams)).rows;

      const importedParams=commonParams.slice();
      const importedWhere=commonWhere.slice();
      importedParams.push(member);
      importedWhere.push(`c.member_id=$${importedParams.length}`);
      importedWhere.push(`c.is_active='T'`);
      importedWhere.push(`COALESCE(c.is_deleted,'F')<>'T'`);
      importedWhere.push(`t.creator_member_id<>$${importedParams.length}`);
      importedParams.push(limit);
      const imported=(await pool.query(`${selectSql}, 'IMPORTED'::text AS list_type, c.collected_at${joinSql}
        INNER JOIN gm_smartfit_collection c ON c.template_id=t.template_id
        WHERE ${importedWhere.join(' AND ')} ORDER BY c.collected_at DESC, t.updated_at DESC LIMIT $${importedParams.length}`,importedParams)).rows;

      const mapRow=x=>addImageUrls(Object.assign({},x,{ title:coalesceTitle(x), author:displayAuthor(x) }),'template');
      const allItems=await sfAssetAttachV003(pool,'template',owned.concat(imported).map(mapRow));
      const ownedItems=allItems.slice(0,owned.length), importedItems=allItems.slice(owned.length);
      return ok(res,{ items:ownedItems.concat(importedItems), owned:ownedItems, imported:importedItems, count:ownedItems.length+importedItems.length, owned_count:ownedItems.length, imported_count:importedItems.length, limit });
    }

    const params=commonParams.slice();
    const where=commonWhere.slice();
    if(spaceId !== null){ params.push(spaceId); where.push(`t.space_id=$${params.length}`); }
    else if(root) where.push(`t.space_id IS NULL`);
    where.push(`t.visibility='public'`); where.push(`COALESCE(t.search_visible,'T')='T'`);
    // gm_smartfit_collection is keyed by the ORIGINAL template_id, not a page copy.
    // Do not use member_id here: it selects the separate My Fit list branch above.
    let membershipSql='NULL::boolean AS is_collected';
    if(viewer){
      params.push(viewer);
      const viewerParam=params.length;
      where.push(`t.creator_member_id<>$${viewerParam}`);
      membershipSql=`EXISTS (SELECT 1 FROM gm_smartfit_collection c WHERE c.template_id=t.template_id AND c.member_id=$${viewerParam} AND c.is_active='T' AND COALESCE(c.is_deleted,'F')<>'T') AS is_collected`;
    }
    params.push(limit);
    const r=await pool.query(`${selectSql}, 'PUBLIC'::text AS list_type, NULL::timestamp AS collected_at, ${membershipSql}${joinSql}
      WHERE ${where.join(' AND ')} ORDER BY t.ranking_score DESC, t.updated_at DESC LIMIT $${params.length}`, params);
    ok(res,{ items:await sfAssetAttachV003(pool,'template',r.rows.map(x=>addImageUrls(Object.assign({},x,{ title:coalesceTitle(x), author:displayAuthor(x) }),'template'))), count:r.rowCount, limit });
  }catch(e){ console.error('[SMARTFIT_TEMPLATE_LIST_ERROR_V070]', e && (e.stack || e.message || e)); fail(res,500,'template list failed',{ detail:String(e.message||e) }); }
});

router.post('/api/gm/smartfit/template/save', async (req,res)=>{
  console.log('[SMARTFIT_SAVE_DB] TEMPLATE_START', { member_id:s((req.body||{}).member_id || (req.body||{}).memberId), space_id:s((req.body||{}).space_id || ''), title:s((req.body||{}).template_title_source || (req.body||{}).template_title || (req.body||{}).title) });
  const pool=db(req); const client=await pool.connect();
  try{
    const b=req.body||{}; const member=s(b.member_id || b.memberId || b.creator_member_id || b.creatorMemberId);
    if(!member) return fail(res,401,'login required');
    const templateId=i(b.template_id || b.templateId,0);
    let sourceLang=safeLang(b.source_lang || b.gm_lang || 'ko');
    const title=s(b.template_title_source || b.template_title || b.templateTitle || b.title || '');
    if(!title) return fail(res,400,'template title required');
    const desc=validateDescription(b.template_description || b.description || b.template_desc || '');
    const links=normalizeLinks(b);
    const visibility=visibilityOf(b.visibility || b.is_public || 'private','private');
    const spaceIdValue=nullableId(b.space_id || b.spaceId);
    const searchSource=s(b.search_source || b.search || '');
    const displayKeyword=b.display_keyword===undefined?searchSource:s(b.display_keyword);
    const searchKo=b.display_keyword===undefined?s(b.search_ko || ''):s(b.search_ko);
    // V026: the Korean title is the canonical cross-language SEARCH value.
    // Its translation is prepared by the existing mobile keyword/content flow.
    const suppliedTitleKo=s(b.template_title_ko || b.title_ko || '');
    // Korean keyword validation is non-fatal here; old keywords survive an invalid edit.
    let keywordValuesV051=null;
    /*
     * 운영 DB별 마이그레이션 차이를 흡수한다.
     * product_id 컬럼이 없는 DB에서도 기존 기본 컬럼으로 상품 저장이 가능해야 한다.
     * 컬럼 검사는 트랜잭션 시작 전에 실행하여 저장 트랜잭션을 오염시키지 않는다.
     */
    const itemSchema=await getSmartfitItemSchema(client);
    for(const col of ['pi_ii_vi','quantity','member_id','product_name','item_role']){
      if(!itemSchema.cols.has(col)) throw new Error('SmartFit item required column missing: '+col);
    }
    console.log('[SMARTFIT_SAVE_SCHEMA_CURRENT]', {template_id:templateId, schema:'pi_ii_vi/quantity/item_id', item_count:Array.isArray(b.items)?b.items.length:0});
    await client.query('BEGIN');
    console.log('[SMARTFIT_SAVE_V136] STEP1_BEGIN');
    await assertSpaceOwnerIfSet(client, member, spaceIdValue);
    let saved;
    let productLocked=false;
    const committedItems=[]; // V016: IDs gathered during mutations, no post-COMMIT SELECT.
    let existingContentJson=null;
    if(templateId){
      const old=(await client.query('SELECT * FROM gm_smartfit_template WHERE template_id=$1 FOR UPDATE',[templateId])).rows[0];
      if(!old) throw new Error('template not found');
      existingContentJson=old.content_json;
      keywordValuesV051=smartfitKeywordPairsV051(searchSource,displayKeyword,searchKo,old,b.keyword_rows);
      sourceLang=safeLang(old.source_lang); // The stored author language is immutable on edit.
      if(!(await isOwnerOrAdmin(client, member, old.creator_member_id))) throw new Error('permission denied');
      // Only an unchanged original title may reuse an existing Korean title.
      // Never silently retain an obsolete translation after an edit.
      var savedTitleKoV026=sourceLang==='ko' ? title :
        (suppliedTitleKo || (title===s(old.template_title_source) ? s(old.template_title_ko) : ''));
      if(savedTitleKoV026.length>240) throw new Error('template_title_ko too long');
      console.log('[SMARTFIT_SAVE_V139] STEP2_COLLECTION_CHECK', { template_id:templateId });
      let collectedCount=0;
      /*
       * gm_smartfit_collection은 실제 퍼가기 이력이다.
       * 저장 과정에서는 이 이력을 삭제/비활성화하지 않는다.
       * 레코드가 1건이라도 있으면 이미 다른 사용자가 퍼간 원본이므로 수정은 절대 허용하지 않는다.
       */
      const collectionTable=(await client.query("SELECT to_regclass('public.gm_smartfit_collection') AS name")).rows[0];
      if(collectionTable && collectionTable.name){
        const cols=(await client.query(`SELECT column_name FROM information_schema.columns
          WHERE table_schema='public' AND table_name='gm_smartfit_collection'
            AND column_name IN ('is_active','is_deleted')`)).rows.map(x=>x.column_name);
        let sql=`SELECT COUNT(*)::int AS n
          FROM gm_smartfit_collection c
          JOIN gm_smartfit_template t ON t.template_id=c.template_id
          WHERE c.template_id=$1 AND c.member_id<>t.creator_member_id`;
        if(cols.indexOf('is_active')>=0) sql += " AND c.is_active='T'";
        if(cols.indexOf('is_deleted')>=0) sql += " AND COALESCE(c.is_deleted,'F')<>'T'";
        const cr=await client.query(sql,[templateId]);
        collectedCount=Number((cr.rows[0]||{}).n||0);
        console.log('[SMARTFIT_SAVE_V139] COLLECTION_CHECK_DONE',{
          template_id:templateId,
          collected_count:collectedCount
        });
      }else{
        console.warn('[SMARTFIT_SAVE_V139] COLLECTION_TABLE_MISSING_SKIP',{template_id:templateId});
      }
      productLocked=collectedCount>0;
      console.log('[SMARTFIT_SAVE_V141] PRODUCT_LOCK_STATUS',{template_id:templateId,product_locked:productLocked,collected_count:collectedCount});
      console.log('[SMARTFIT_SAVE_V136] STEP3_TEMPLATE_UPDATE', { template_id:templateId, collected_count:collectedCount });
      const r=await client.query(`UPDATE gm_smartfit_template SET space_id=$1, source_lang=$2, template_title_source=$3, template_title_ko=$4, category_no=$5, image_count=$6,
        link01=$7, link02=$8, link03=$9, link04=$10, link05=$11, link06=$12, description=$13, search_source=$14, search_ko=$15, keyword_count=$16, content_json=$17::jsonb,
        visibility=$18, search_visible=$19, display_keyword=$21, is_deleted='F', updated_at=CURRENT_TIMESTAMP WHERE template_id=$20 RETURNING *`,
        [spaceIdValue,sourceLang,title,savedTitleKoV026,s(b.category_no || b.category_code || 'ENTIRE'),imageCount(old.image_count),links.link01,links.link02,links.link03,links.link04,links.link05,links.link06,desc,keywordValuesV051.search_source,keywordValuesV051.search_ko,keywordValuesV051.keyword_count,JSON.stringify(b.content_json || b.contentJson || b.content || {}),visibility,publicVisibility(visibility),templateId,keywordValuesV051.display_keyword]);
      saved=r.rows[0];
      await sfAssetSourceSaveV003(client,'template',old,saved);
    }else{
      keywordValuesV051=smartfitKeywordPairsV051(searchSource,displayKeyword,searchKo,null,b.keyword_rows);
      var savedTitleKoV026=sourceLang==='ko' ? title : suppliedTitleKo;
      if(savedTitleKoV026.length>240) throw new Error('template_title_ko too long');
      const r=await client.query(`INSERT INTO gm_smartfit_template (space_id, creator_member_id, source_lang, template_title_source, template_title_ko, category_no, image_count,
        link01, link02, link03, link04, link05, link06, description, search_source, search_ko, keyword_count, content_json, visibility, search_visible, display_keyword)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18::jsonb,$19,$20,$21) RETURNING *`,
        [spaceIdValue,member,sourceLang,title,savedTitleKoV026,s(b.category_no || b.category_code || 'ENTIRE'),0,links.link01,links.link02,links.link03,links.link04,links.link05,links.link06,desc,keywordValuesV051.search_source,keywordValuesV051.search_ko,keywordValuesV051.keyword_count,JSON.stringify(b.content_json || b.contentJson || b.content || {}),visibility,publicVisibility(visibility),keywordValuesV051.display_keyword]);
      saved=r.rows[0];
      await sfAssetSourceSaveV003(client,'template',null,saved);
    }
    let savedItemCount=0;
    let receivedItemCount=0;
    let normalizedItemCount=0;
    if(Array.isArray(b.items)){
      receivedItemCount=b.items.length;
      const merged=new Map();
      for(const raw of b.items){
        const mallCode=s(raw.mall_code || raw.mallCode || 'CPKR')||'CPKR';
        const identity=itemIdentity(raw,mallCode);
        if(!identity){ console.warn('[SMARTFIT_ITEM_SKIP_V014]',{reason:'identity_missing',mall_code:mallCode}); continue; }
        const key=mallCode+'|'+identity;
        const qty=Math.max(1,i(raw.quantity ?? raw.qty,1));
        if(merged.has(key)){
          const previous=merged.get(key);
          previous.quantity=Math.min(999,previous.quantity+qty);
          // Do not let the later duplicate erase fields from the first basket row.
        }else{
          // Preserve order fields from the basket snapshot. Do not rely on later product lookups.
          const pick=(...keys)=>{for(const k of keys){if(Object.prototype.hasOwnProperty.call(raw,k) && raw[k]!==undefined)return raw[k];}return null;};
          const optionalInt=(...keys)=>{const v=pick(...keys);return v===null || v===''?null:i(v,0);};
          merged.set(key,{
            item_id:i(raw.item_id,0),
            item_role:itemRoleNumber(raw.item_role ?? raw.role),
            mall_code:mallCode,
            pi_ii_vi:identity,
            quantity:qty,
            product_name:s(raw.product_name || raw.productName || ''),
            option_name:s(raw.option_name || raw.optionName || ''),
            option_value:s(raw.option_value || raw.optionValue || ''),
            product_url:s(raw.product_url || raw.productUrl || ''),
            thumb_url:s(raw.thumb_url || raw.thumbUrl || raw.thumb_origin_url || ''),
            thumb_file_name:s(raw.thumb_file_name || raw.thumbFileName || ''),
            amount:optionalInt('amount'),
            amount_type:s(pick('amount_type','amountType') || 'unit'),
            delivery_type:pick('delivery_type','deliveryType'),
            delivery_fee:optionalInt('delivery_fee','deliveryFee') ?? 0,
            source_mall:pick('source_mall','sourceMall'),
            source_uid:pick('source_uid','sourceUid'),
            internal_product_code:pick('internal_product_code','internalProductCode'),
            cafe24_product_no:pick('cafe24_product_no','cafe24ProductNo'),
            gm_internal_link:optionalInt('gm_internal_link','gmInternalLink') ?? 0,
            cart_item_key:pick('cart_item_key','cartItemKey'),
            jeju_delivery_yn:pick('jeju_delivery_yn','jejuDeliveryYn'),
            jeju_extra_delivery_fee:optionalInt('jeju_extra_delivery_fee','jejuExtraDeliveryFee'),
            island_delivery_yn:pick('island_delivery_yn','islandDeliveryYn'),
            island_extra_delivery_fee:optionalInt('island_extra_delivery_fee','islandExtraDeliveryFee'),
            delivery_eta_text:pick('delivery_eta_text','deliveryEtaText'),
            delivery_day_min:optionalInt('delivery_day_min','deliveryDayMin'),
            delivery_day_max:optionalInt('delivery_day_max','deliveryDayMax'),
            free_delivery_threshold:optionalInt('free_delivery_threshold','freeDeliveryThreshold'),
            eta_source_updated_at:pick('eta_source_updated_at','etaSourceUpdatedAt'),
            eta_snapshot_saved_at:pick('eta_snapshot_saved_at','etaSnapshotSavedAt'),
            member_id:member
          });
        }
      }
      normalizedItemCount=merged.size;

      console.log('[SMARTFIT_ITEM_SAVE_V072] PREPARE',{
        template_id:saved.template_id,
        received:receivedItemCount,
        normalized:normalizedItemCount
      });

      /*
       * 퍼가기 이후에는 상품 구성만 고정한다.
       * 제목·설명·공간·카테고리·공개 여부 등 템플릿 일반정보는 계속 수정 가능하다.
       */
      // Additions to locked templates insert only NEW rows; existing item IDs and data remain intact.
      const orderColumns=[
        'amount','amount_type','delivery_type','delivery_fee','thumb_file_name',
        'source_mall','source_uid','internal_product_code','cafe24_product_no',
        'gm_internal_link','cart_item_key','jeju_delivery_yn','jeju_extra_delivery_fee',
        'island_delivery_yn','island_extra_delivery_fee','delivery_eta_text',
        'delivery_day_min','delivery_day_max','free_delivery_threshold',
        'eta_source_updated_at','eta_snapshot_saved_at'
      ];
      const writableColumns=['item_role','member_id','mall_code','pi_ii_vi','quantity',
        'product_name','option_name','option_value','product_url','thumb_url',...orderColumns]
        .filter(c=>itemSchema.cols.has(c));
      async function insertSmartfitRow(row,itemId){
        await resolveSmartfitKoreanSourceV005(client,row);
        row.product_url=require('../services/product/stored_search_url').normalize(row.product_url);
        const fields=['template_id','item_id',...writableColumns];
        const values=fields.map(f=>f==='template_id'?saved.template_id:(f==='item_id'?itemId:row[f]));
        const placeholders=fields.map((_,idx)=>'$'+(idx+1));
        await client.query('INSERT INTO gm_smartfit_item ('+fields.join(',')+') VALUES ('+placeholders.join(',')+')',values);
      }
      async function updateSmartfitRow(row,itemId){
        // Editing the quantity must never erase previously stored order metadata.
        // Existing product source and optional fields are preserved if missing in the draft.
        const existing=(await client.query('SELECT * FROM gm_smartfit_item WHERE template_id=$1 AND item_id=$2 FOR UPDATE',
          [saved.template_id,itemId])).rows[0];
        if(!existing)throw new Error('smartfit item missing during update');
        const fields=writableColumns.filter(f=>f!=='member_id'&&f!=='mall_code'&&f!=='pi_ii_vi');
        const patch=Object.assign({},existing,row);
        for(const f of fields){if(row[f]===null||row[f]===undefined||row[f]==='')patch[f]=existing[f];}
        patch.product_url=require('../services/product/stored_search_url').normalize(patch.product_url);
        const vals=fields.map(f=>patch[f]);
        await client.query('UPDATE gm_smartfit_item SET '+fields.map((f,k)=>f+'=$'+(k+3)).join(',')+
          ' WHERE template_id=$1 AND item_id=$2',[saved.template_id,itemId,...vals]);
      }
      if(productLocked){
        // A collected template protects existing rows, but NEW products may be appended.
        // Match by mall+identity; never trust client-supplied item_id or amounts to change protected rows.
        const existingRows=(await loadTemplateItemsCompat(client,saved.template_id)).rows;
        const existingByKey=new Map();
        for(const old of existingRows){
          const key=s(old.mall_code||'CPKR')+'|'+s(old.pi_ii_vi);
          if(existingByKey.has(key))throw new Error('duplicate existing template product identity');
          existingByKey.set(key,old);
        }
        const incomingByKey=new Map(Array.from(merged.values()).map(row=>[row.mall_code+'|'+row.pi_ii_vi,row]));
        for(const [key,old] of existingByKey){
          const input=incomingByKey.get(key);
          if(!input || input.quantity!==Math.max(1,i(old.quantity,1)) || input.item_role!==itemRoleNumber(old.item_role)){
            throw new Error('collected template existing products cannot be modified or deleted');
          }
        }
        let nextItemId=existingRows.reduce((n,row)=>Math.max(n,i(row.item_id,0)),0);
        let appended=0;
        for(const [key,row] of incomingByKey){
          if(existingByKey.has(key))continue;
          nextItemId++;
          await insertSmartfitRow(row,nextItemId);
          committedItems.push(Object.assign({},row,{item_id:nextItemId}));
          appended++;
        }
        for(const old of existingRows)committedItems.push(itemCompatRow(old));
        savedItemCount=existingRows.length+appended;
        if(savedItemCount!==normalizedItemCount)throw new Error('locked template append count mismatch');
        console.log('[SMARTFIT_LOCKED_APPEND_V011]',{template_id:saved.template_id,existing:existingRows.length,appended:appended});
        {
          // Preserve the previously saved metadata of collected/protected products.
          const previousMeta=Array.isArray(existingContentJson&&existingContentJson.item_meta)?existingContentJson.item_meta:[];
          const previousMap=new Map(previousMeta.map(x=>[s(x.mall_code||'CPKR')+'|'+itemIdentity(x,s(x.mall_code||'CPKR')),x]));
          const metadata=existingRows.map(x=>{const key=s(x.mall_code||'CPKR')+'|'+s(x.pi_ii_vi);return previousMap.get(key)||x;});
          for(const [key,row] of incomingByKey)if(!existingByKey.has(key))metadata.push(row);
          await client.query(`UPDATE gm_smartfit_template SET content_json=jsonb_set(COALESCE(content_json,'{}'::jsonb),'{item_meta}',$2::jsonb,true) WHERE template_id=$1`,[saved.template_id,JSON.stringify(metadata)]);
        }
      }else{
        // V014: preserve persistent item IDs; update only changed rows and delete only absent rows.
        const previous=(await loadTemplateItemsCompat(client,saved.template_id)).rows;
        const previousByKey=new Map();
        let maxId=0;
        for(const old of previous){
          const key=s(old.mall_code||'CPKR')+'|'+s(old.pi_ii_vi);
          previousByKey.set(key,old);
          maxId=Math.max(maxId,i(old.item_id,0));
        }
        const incomingKeys=new Set();
        for(const row of merged.values()){
          const key=row.mall_code+'|'+row.pi_ii_vi;
          incomingKeys.add(key);
          const old=previousByKey.get(key);
          if(old){
            await updateSmartfitRow(row,i(old.item_id,0));
            committedItems.push(Object.assign({},row,{item_id:i(old.item_id,0)}));
          }else{
            maxId++;
            await insertSmartfitRow(row,maxId);
            committedItems.push(Object.assign({},row,{item_id:maxId}));
          }
          savedItemCount++;
        }
        for(const [key,old] of previousByKey){
          if(!incomingKeys.has(key))await client.query('DELETE FROM gm_smartfit_item WHERE template_id=$1 AND item_id=$2',
            [saved.template_id,old.item_id]);
        }
        const sourceMeta=Array.from(merged.values()).map(x=>Object.assign({},x));
        await client.query(`UPDATE gm_smartfit_template SET
          content_json=jsonb_set(COALESCE(content_json,'{}'::jsonb),'{item_meta}',$2::jsonb,true)
          WHERE template_id=$1`,[saved.template_id,JSON.stringify(sourceMeta)]);
        console.log('[SMARTFIT_ITEM_MUTATION_V014]',{template_id:saved.template_id,before:previous.length,after:savedItemCount});
      }
      console.log('[SMARTFIT_ITEM_SAVE_V072] DONE',{
        template_id:saved.template_id,
        received:receivedItemCount,
        normalized:normalizedItemCount,
        saved:savedItemCount
      });
    }
    console.log('[SMARTFIT_SAVE_V136] STEP6_COMMIT', { template_id:saved && saved.template_id, saved_item_count:savedItemCount, product_locked:productLocked });
    await client.query('COMMIT');
    console.log('[SMARTFIT_SAVE_DB] TEMPLATE_DONE', { template_id:saved && saved.template_id, image_count:imageCount(saved && saved.image_count) });
    // V016: return the IDs assigned by INSERT/UPDATE, without a confirmation query.
    ok(res,{ template:await sfAssetAttachOneV003(client,'template',addImageUrls(Object.assign({},saved,{ title:coalesceTitle(saved), author:displayAuthor(saved) }),'template')), received_item_count:receivedItemCount, normalized_item_count:normalizedItemCount, saved_item_count:savedItemCount, product_locked:productLocked, committed_items:committedItems });
  }catch(e){
    try{await client.query('ROLLBACK');}catch(_){}
    console.error('[SMARTFIT_SAVE_V136][ERROR]', {
      message:String((e&&e.message)||e||''),
      detail:String((e&&e.detail)||''),
      code:String((e&&e.code)||''),
      constraint:String((e&&e.constraint)||''),
      table:String((e&&e.table)||''),
      column:String((e&&e.column)||''),
      stack:String((e&&e.stack)||'')
    });
    fail(res,400,'template save failed',{
      detail:String((e&&e.message)||e||''),
      db_detail:String((e&&e.detail)||''),
      code:String((e&&e.code)||''),
      constraint:String((e&&e.constraint)||''),
      table:String((e&&e.table)||''),
      column:String((e&&e.column)||'')
    });
  }
  finally{ client.release(); }
});

/* Static routes must precede /template/:template_id. */
router.get('/api/gm/smartfit/space/detail', async (req,res)=>{
  try{
    const pool=db(req); const id=i(req.query.space_id || req.query.spaceId,0);
    const member=s(req.query.member_id || req.query.memberId || '');
    if(!member) return fail(res,401,'login required');
    if(!id) return fail(res,400,'space_id required');
    const r=await pool.query("SELECT * FROM gm_smartfit_space WHERE space_id=$1 AND owner_member_id=$2 AND is_active='T' AND COALESCE(is_deleted,'F')<>'T' LIMIT 1",[id,member]);
    const space=r.rows[0]; if(!space) return fail(res,404,'space not found');
    ok(res,{ space:await sfAssetAttachOneV003(pool,'space',addImageUrls(Object.assign({},space,{ title:coalesceSpaceTitle(space), author:displayAuthor(space) }),'space')) });
  }catch(e){ console.error('[SMARTFIT_SPACE_DETAIL_ERROR_V043]', e && (e.stack || e.message || e)); fail(res,500,'space detail failed',{ detail:String(e.message||e) }); }
});


/* Existing collection table read API for Mobile SmartFit. No search/vector/product-search change. */
router.get('/api/gm/smartfit/collection/list', async (req,res)=>{
  try{
    const pool=db(req);
    const member=s(req.query.member_id || req.query.memberId || '');
    const limit=Math.min(100, Math.max(1, i(req.query.limit,100)));
    if(!member) return fail(res,401,'login required');
    const r=await pool.query(`SELECT t.*, c.collected_at,
        sp.space_title_source, sp.space_title_ko,
        m.member_name, m.member_nickname, m.member_nickname AS author_nickname
      FROM gm_smartfit_collection c
      JOIN gm_smartfit_template t ON t.template_id=c.template_id
      LEFT JOIN gm_smartfit_space sp ON sp.space_id=t.space_id
      LEFT JOIN gm_member m ON m.member_id=t.creator_member_id
      WHERE c.member_id=$1
        AND c.is_active='T'
        AND COALESCE(c.is_deleted,'F')<>'T'
        AND t.is_active='T'
        AND COALESCE(t.is_deleted,'F')<>'T'
      ORDER BY c.collected_at DESC, t.updated_at DESC
      LIMIT $2`, [member,limit]);
    ok(res,{ items:await sfAssetAttachV003(pool,'template',r.rows.map(x=>addImageUrls(Object.assign({},x,{ title:coalesceTitle(x), author:displayAuthor(x) }),'template'))), count:r.rowCount, limit });
  }catch(e){ console.error('[SMARTFIT_COLLECTION_LIST_ERROR_V091]', e && (e.stack || e.message || e)); fail(res,500,'collection list failed',{ detail:String(e.message||e) }); }
});

router.post('/api/gm/smartfit/collection/add', async (req,res)=>{
  const client=await db(req).connect();
  try{
    const b=req.body||{};
    const member=s(b.member_id || b.memberId || '');
    const templateId=i(b.template_id || b.templateId,0);
    if(!member) return fail(res,401,'login required');
    if(!templateId) return fail(res,400,'template_id required');
    await client.query('BEGIN');
    const template=(await client.query("SELECT template_id, creator_member_id, visibility, search_visible, is_active, is_deleted, content_json FROM gm_smartfit_template WHERE template_id=$1 FOR UPDATE",[templateId])).rows[0];
    if(!template || template.is_active!=='T' || template.is_deleted==='T') throw new Error('template not found');
    if(template.creator_member_id===member) throw new Error('own template cannot be collected');
    if(template.visibility!=='public') throw new Error('private template cannot be collected');
    if(template.search_visible!=='T') throw new Error('template cannot be collected');
    const itemCols=(await client.query(`SELECT column_name FROM information_schema.columns
      WHERE table_schema='public' AND table_name='gm_smartfit_item' AND column_name IN ('is_deleted')`)).rows.map(x=>x.column_name);
    let itemCountSql='SELECT COUNT(*)::int AS n FROM gm_smartfit_item WHERE template_id=$1';
    if(itemCols.indexOf('is_deleted')>=0) itemCountSql += " AND COALESCE(is_deleted,'F')<>'T'";
    const sourceItemCount=Number((((await client.query(itemCountSql,[templateId])).rows[0])||{}).n||0);
    if(sourceItemCount<=0) throw new Error('template has no products');
    const r=await client.query(`INSERT INTO gm_smartfit_collection (member_id, template_id, collected_at, is_active, is_deleted)
      VALUES ($1,$2,CURRENT_TIMESTAMP,'T','F')
      ON CONFLICT (member_id, template_id) DO UPDATE SET is_active='T', is_deleted='F', deleted_at=NULL, deleted_by=NULL, collected_at=CURRENT_TIMESTAMP
      RETURNING *`,[member,templateId]);
    await client.query(`UPDATE gm_smartfit_template t SET collection_count=(SELECT COUNT(*) FROM gm_smartfit_collection c WHERE c.template_id=t.template_id AND c.member_id<>t.creator_member_id AND c.is_active='T' AND COALESCE(c.is_deleted,'F')<>'T'), updated_at=CURRENT_TIMESTAMP WHERE t.template_id=$1`,[templateId]);
    await client.query('COMMIT');
    ok(res,{collection:r.rows[0],template_id:templateId});
  }catch(e){ try{await client.query('ROLLBACK');}catch(_){} fail(res,400,'collection add failed',{detail:String(e.message||e)}); }
  finally{client.release();}
});

router.post('/api/gm/smartfit/collection/remove', async (req,res)=>{
  const client=await db(req).connect();
  try{
    const b=req.body||{}; const member=s(b.member_id||b.memberId||''); const templateId=i(b.template_id||b.templateId,0);
    if(!member) return fail(res,401,'login required'); if(!templateId) return fail(res,400,'template_id required');
    await client.query('BEGIN');
    await client.query("UPDATE gm_smartfit_collection SET is_active='F', is_deleted='T', deleted_at=CURRENT_TIMESTAMP, deleted_by=$1 WHERE member_id=$1 AND template_id=$2",[member,templateId]);
    await client.query("UPDATE gm_smartfit_collection_item_delta SET is_active='F', is_deleted='T', updated_at=CURRENT_TIMESTAMP WHERE member_id=$1 AND template_id=$2",[member,templateId]);
    await client.query(`UPDATE gm_smartfit_template t SET collection_count=(SELECT COUNT(*) FROM gm_smartfit_collection c WHERE c.template_id=t.template_id AND c.member_id<>t.creator_member_id AND c.is_active='T' AND COALESCE(c.is_deleted,'F')<>'T'), updated_at=CURRENT_TIMESTAMP WHERE t.template_id=$1`,[templateId]);
    await client.query('COMMIT'); ok(res,{template_id:templateId,removed:true});
  }catch(e){ try{await client.query('ROLLBACK');}catch(_){} fail(res,400,'collection remove failed',{detail:String(e.message||e)}); }
  finally{client.release();}
});

router.get('/api/gm/smartfit/template/detail', async (req,res)=>{
  try{
    const pool=db(req); const id=i(req.query.template_id || req.query.templateId,0);
    const member=s(req.query.member_id || req.query.memberId || '');
    if(!member) return fail(res,401,'login required');
    if(!id) return fail(res,400,'template_id required');
    // Owner, active collector or public viewer may read a template; only public
    // viewers can use the new collect button. Mutable membership is returned live.
    const r=await pool.query(`SELECT t.*, EXISTS (
      SELECT 1 FROM gm_smartfit_collection c
      WHERE c.template_id=t.template_id AND c.member_id=$2
        AND c.is_active='T' AND COALESCE(c.is_deleted,'F')<>'T'
    ) AS is_collected
      FROM gm_smartfit_template t
      WHERE t.template_id=$1 AND t.is_active='T' AND COALESCE(t.is_deleted,'F')<>'T'
        AND (t.creator_member_id=$2 OR
             (t.visibility='public' AND COALESCE(t.search_visible,'T')='T') OR
             EXISTS(SELECT 1 FROM gm_smartfit_collection c
               WHERE c.template_id=t.template_id AND c.member_id=$2
                 AND c.is_active='T' AND COALESCE(c.is_deleted,'F')<>'T'))
      LIMIT 1`,[id,member]);
    const template=r.rows[0]; if(!template) return fail(res,404,'template not found');
    const lock=await getTemplateCollectionLock(pool,id);
    template.collection_count=lock.collection_count;
    template.is_locked=lock.is_locked;
    const items=await loadTemplateItemsCompat(pool,id);
    const meta=Array.isArray(template.content_json&&template.content_json.item_meta)?template.content_json.item_meta:[];
    const metaMap=new Map(meta.map(x=>[s(x.mall_code||'')+'|'+s(x.product_uid||''),x]));
    const mergedItems=items.rows.map(row=>{const out=itemCompatRow(row);return Object.assign({},metaMap.get(s(out.mall_code||'')+'|'+s(out.product_uid||''))||{},out);});
    ok(res,{ template:await sfAssetAttachOneV003(pool,'template',addImageUrls(Object.assign({},template,{ title:coalesceTitle(template), author:displayAuthor(template) }),'template')), items:mergedItems });
  }catch(e){ console.error('[SMARTFIT_TEMPLATE_DETAIL_V085] FAIL',{code:e&&e.code,message:String(e&&e.message||e),detail:e&&e.detail,hint:e&&e.hint,stack:e&&e.stack}); fail(res,500,'template detail failed',{ detail:String(e.message||e), code:e&&e.code||'' }); }
});

/* GM_SF_SESSION_V001: When reading a selected template, recover verified Korean
 * source strings from the existing product/option tables in two BATCH queries.
 * No new server columns, no writes to SmartFit or product tables, no fake
 * Korean translation, and no blocking when an old product has been removed. */
async function attachSmartfitOriginalNamesV001(client,rows){
 if(!rows.length)return;
 const records=rows.map(r=>{
   const mall=s(r.mall_code).toUpperCase(),pi=s(r.pi_ii_vi);
   const pid=s(r.product_id)||(mall==='CPKR'?(pi.match(/^(\d+)_/)||[])[1]:'');
   return {mall,pi,uid:s(r.product_uid)||(pid?mall+'_'+pid:'')};
 });
 const products=records.filter(x=>x.mall&&x.uid);
 const options=records.filter(x=>x.mall&&x.pi);
 const [productRows,optionRows]=await Promise.all([
   products.length?client.query(`SELECT p.mall_code,p.product_uid,p.product_name
     FROM gm_product p JOIN UNNEST($1::text[],$2::text[]) AS k(mall_code,product_uid)
     ON p.mall_code=k.mall_code AND p.product_uid=k.product_uid`,
      [products.map(x=>x.mall),products.map(x=>x.uid)]):Promise.resolve({rows:[]}),
   options.length?client.query(`SELECT o.mall_code,o.pi_ii_vi,
        COALESCE(NULLIF(o.option_display_name,''),o.option_name) AS original_option_name
     FROM gm_product_option o JOIN UNNEST($1::text[],$2::text[]) AS k(mall_code,pi_ii_vi)
     ON o.mall_code=k.mall_code AND o.pi_ii_vi=k.pi_ii_vi`,
      [options.map(x=>x.mall),options.map(x=>x.pi)]):Promise.resolve({rows:[]})
 ]);
 const key=(mall,id)=>s(mall).toUpperCase()+'\u0000'+s(id);
 const pmap=new Map(productRows.rows.map(r=>[key(r.mall_code,r.product_uid),r]));
 const omap=new Map(optionRows.rows.map(r=>[key(r.mall_code,r.pi_ii_vi),r]));
 const isKorean=v=>/[가-힣]/.test(s(v));
 rows.forEach((row,index)=>{
   const r=records[index],p=pmap.get(key(r.mall,r.uid)),o=omap.get(key(r.mall,r.pi));
   if(p&&isKorean(p.product_name))row.product_name=s(p.product_name);
   if(o&&s(o.original_option_name))row.option_name=s(o.original_option_name);
   // Explicit source fields are display/IndexedDB metadata only, not DB columns.
   if(isKorean(row.product_name))row.original_product_name=s(row.product_name);
   if(s(row.option_name)&&(o||isKorean(row.option_name)))row.original_option_name=s(row.option_name);
 });
}

/* GM_SF_I18N_V005: initial-read only: query existing product/option translation tables.
 * Explicit SHA-256 source-version match is mandatory. This is NOT called on flag change. */
async function attachSmartfitCurrentTranslationV005(client,rows,target){
 if(target==='ko'||!LANGS.has(target)||target==='ot')return;
 const tableLang='"'+target+'"'; // strict allowlist above, never arbitrary SQL identifier
 const productIds=rows.map(r=>s(r.product_id||(s(r.pi_ii_vi).match(/^(\d+)_/)||[])[1]||''));
 const optionIds=rows.map(r=>{const p=s(r.pi_ii_vi).split('_');return p.length===3?p[0]+'_'+p[2]:'';});
 const malls=rows.map(r=>s(r.mall_code).toUpperCase());
 if(!rows.length)return;
 const [p,o]=await Promise.all([
  client.query(`SELECT t.mall_code,t.product_id,t.${tableLang} AS translated,t.source_hash,t.source_lang,t.translation_status,t.ko
    FROM UNNEST($1::text[],$2::text[]) x(mall_code,product_id)
    JOIN gm_product_translation t ON t.mall_code=x.mall_code AND t.product_id=x.product_id`,[malls,productIds]),
  client.query(`SELECT t.mall_code,t.pi_vi,t.${tableLang} AS translated,t.source_hash,t.source_lang,t.translation_status,t.ko
    FROM UNNEST($1::text[],$2::text[]) x(mall_code,pi_vi)
    JOIN gm_option_translation t ON t.mall_code=x.mall_code AND t.pi_vi=x.pi_vi`,[malls,optionIds])
 ]);
 const key=(mall,id)=>mall+'\u0000'+id;
 const pmap=new Map(p.rows.map(x=>[key(x.mall_code,x.product_id),x]));
 const omap=new Map(o.rows.map(x=>[key(x.mall_code,x.pi_vi),x]));
 function valid(record,source){return record&&s(record.translated)&&s(record.translated)!==s(source)&&
   (!s(record.source_lang)||s(record.source_lang)==='ko')&&s(record.translation_status).toUpperCase()!=='U'&&
   (s(record.source_hash)===crypto.createHash('sha256').update(s(source)).digest('hex')||
    (!s(record.source_hash)&&s(record.ko)===s(source)));}
 rows.forEach((r,i)=>{
  const p=pmap.get(key(malls[i],productIds[i])),o=omap.get(key(malls[i],optionIds[i]));
  if(valid(p,r.product_name))r.translated_name=s(p.translated);
  if(valid(o,r.option_name))r.translated_option_name=s(o.translated);
  r.i18n_lang=target;
 });
}

router.get('/api/gm/smartfit/item/list', async (req,res)=>{
  try{
    const pool=db(req);
    const templateId=i(req.query.template_id || req.query.templateId,0);
    const member=s(req.query.member_id || req.query.memberId || '');
    const q=s(req.query.q || req.query.keyword || '');
    const requestedLang=safeLang(req.query.gm_lang||req.query.lang||'ko');
    const limit=Math.min(120, Math.max(1, i(req.query.limit,120)));
    if(!templateId) return fail(res,400,'template_id required');
    const template=(await pool.query(`SELECT template_id, creator_member_id, visibility, search_visible, is_active, is_deleted, content_json
      FROM gm_smartfit_template WHERE template_id=$1 LIMIT 1`,[templateId])).rows[0];
    if(!template || template.is_active!=='T' || template.is_deleted==='T') return fail(res,404,'template not found');
    let collected=false;
    if(member){
      const cr=await pool.query("SELECT 1 FROM gm_smartfit_collection WHERE member_id=$1 AND template_id=$2 AND is_active='T' AND COALESCE(is_deleted,'F')<>'T' LIMIT 1",[member,templateId]);
      collected=cr.rowCount>0;
    }
    const owner=!!member && template.creator_member_id===member;
    const publicReadable=template.visibility==='public' && template.search_visible==='T';
    if(!owner && !collected && !publicReadable) return fail(res,403,'template item access denied');

    // V301: gm_smartfit_item has existed in more than one schema generation.
    // Read through the existing compatibility loader instead of assuming
    // product_uid/qty/sort_order/is_active/is_deleted are present.
    const base=await loadTemplateItemsCompat(pool,templateId);
    let items=base.rows.map((row)=>{
      const out=Object.assign({},row);
      if(out.qty==null) out.qty=i(out.quantity,1);
      if(out.quantity==null) out.quantity=i(out.qty,1);
      if(out.sort_no==null) out.sort_no=i(out.sort_order!=null?out.sort_order:out.item_id,0);
      if(out.sort_order==null) out.sort_order=i(out.sort_no,0);
      if(!out.product_uid) out.product_uid=itemApiUid(out.mall_code,out.pi_ii_vi||out.source_uid);
      if(!out.thumb_url) out.thumb_url=s(out.thumb_origin_url||'');
      if(out.sale_price==null) out.sale_price=i(out.amount,0);
      return out;
    });
    if(q){
      const needle=q.toLowerCase();
      items=items.filter((row)=>[row.product_uid,row.product_name,row.mall_product_name,row.option_name,row.option_value]
        .some((v)=>s(v).toLowerCase().includes(needle)));
    }
    items=items.slice(0,limit);
    const itemMeta=Array.isArray(template.content_json&&template.content_json.item_meta)?template.content_json.item_meta:[];
    const itemMetaMap=new Map(itemMeta.map(x=>{const m=s(x.mall_code||'');return [m+'|'+itemIdentity(x,m),x];}));
    items=items.map(row=>Object.assign({},itemMetaMap.get(s(row.mall_code||'')+'|'+s(row.pi_ii_vi||''))||{},row));
    if(member && collected){
      let d=[];
      try{
        d=(await pool.query(`SELECT * FROM gm_smartfit_collection_item_delta
          WHERE member_id=$1 AND template_id=$2 AND is_active='T' AND COALESCE(is_deleted,'F')<>'T'
          ORDER BY sort_no, delta_id`,[member,templateId])).rows;
      }catch(deltaError){
        // Migration may be deployed one step later than the route. Base template items must still render.
        if(deltaError && deltaError.code==='42P01') console.warn('[SMARTFIT_DELTA_TABLE_PENDING]',{template_id:templateId,member_id:member});
        else throw deltaError;
      }
      const bySource=new Map(); const adds=[];
      d.forEach(x=>{ if(x.source_item_id) bySource.set(String(x.source_item_id),x); else if(x.action_type==='ADD') adds.push(x); });
      items=items.reduce((out,row)=>{
        const delta=bySource.get(String(row.item_id));
        if(!delta){ out.push(row); return out; }
        if(delta.action_type==='EXCLUDE') return out;
        if(delta.action_type==='REPLACE') out.push(Object.assign({},row,{mall_code:delta.mall_code||row.mall_code,product_id:delta.product_id||row.product_id,product_uid:delta.product_uid||row.product_uid,qty:delta.qty||row.qty,sort_no:delta.sort_no||row.sort_no,personal_delta_yn:'T'}));
        else out.push(row);
        return out;
      },[]);
      if(adds.length){
        const puids=adds.map(x=>x.product_uid).filter(Boolean);
        const productMap=new Map();
        if(puids.length){ const pr=await pool.query(`SELECT * FROM gm_product WHERE product_uid=ANY($1::text[])`,[puids]); pr.rows.forEach(x=>productMap.set(String(x.product_uid),x)); }
        adds.forEach(x=>{ const p=productMap.get(String(x.product_uid))||{}; items.push({item_id:'D'+x.delta_id,template_id:templateId,item_role:'ETC',mall_code:x.mall_code,product_id:x.product_id,product_uid:x.product_uid,qty:x.qty,sort_no:x.sort_no,product_name:p.product_name,mall_product_name:p.mall_product_name,option_name:p.option_name,option_value:p.option_value,sale_price:p.mall_sale_price,final_supply_price:p.final_supply_price,product_url:p.product_url,thumb_url:p.thumb_origin_url,delivery_type:p.delivery_type,delivery_fee:p.delivery_fee,delivery_eta_text:p.delivery_eta_text,soldout_yn:p.soldout_yn,personal_delta_yn:'T'}); });
      }
      items.sort((a,b)=>(i(a.sort_no,0)-i(b.sort_no,0)) || String(a.item_id).localeCompare(String(b.item_id)));
    }
    try{await attachSmartfitOriginalNamesV001(pool,items);}catch(sourceError){console.warn('[GM_SF_ORIGINAL_READ]',String(sourceError&&sourceError.message||sourceError));}
    await attachSmartfitCurrentTranslationV005(pool,items,requestedLang);
    ok(res,{ items, count:items.length, template_id:templateId, limit, access:{owner,collected,public:publicReadable} });
  }catch(e){
    console.error('[SMARTFIT_ITEM_LIST_ERROR_V067]',{
      template_id:i(req.query.template_id || req.query.templateId,0),
      member_id:s(req.query.member_id || req.query.memberId || ''),
      code:e && e.code,
      detail:String(e && (e.stack || e.message) || e)
    });
    fail(res,500,'item list failed',{ detail:String(e.message||e), code:s(e&&e.code) });
  }
});

router.get('/api/gm/smartfit/template/:template_id/detail', (req,res)=>{
  const qs=new URLSearchParams();
  qs.set('template_id',String(req.params.template_id||''));
  if(req.query.member_id) qs.set('member_id',String(req.query.member_id));
  res.redirect(307,`/api/gm/smartfit/template/detail?${qs.toString()}`);
});
router.get('/api/gm/smartfit/template/:template_id/items', (req,res)=>{
  const qs=new URLSearchParams();
  qs.set('template_id',String(req.params.template_id||''));
  if(req.query.member_id) qs.set('member_id',String(req.query.member_id));
  if(req.query.q) qs.set('q',String(req.query.q));
  if(req.query.limit) qs.set('limit',String(req.query.limit));
  res.redirect(307,`/api/gm/smartfit/item/list?${qs.toString()}`);
});

router.get('/api/gm/smartfit/template/:template_id', async (req,res)=>{
  try{
    const pool=db(req); const id=i(req.params.template_id,0);
    if(!id) return fail(res,404,'template not found');
    const r=await pool.query('SELECT * FROM gm_smartfit_template WHERE template_id=$1 AND is_active=$2 AND COALESCE(is_deleted,\'F\')<>\'T\'', [id,'T']);
    const template=r.rows[0]; if(!template) return fail(res,404,'template not found');
    const lock=await getTemplateCollectionLock(pool,id);
    template.collection_count=lock.collection_count;
    template.is_locked=lock.is_locked;
    const items=await loadTemplateItemsCompat(pool,id);
    ok(res,{ template:await sfAssetAttachOneV003(pool,'template',addImageUrls(Object.assign({},template,{ title:coalesceTitle(template), author:displayAuthor(template) }),'template')), items:items.rows, media:[] });
  }catch(e){ fail(res,500,'template detail failed',{ detail:String(e.message||e) }); }
});

router.post('/api/gm/smartfit/space/favorite', async (req,res)=>{
  try{
    const pool=db(req); const b=req.body||{}; const member=s(b.member_id || b.memberId || ''); const spaceId=i(b.space_id || b.spaceId,0);
    if(!member) return fail(res,401,'login required'); if(!spaceId) return fail(res,400,'space_id required');
    const old=(await pool.query('SELECT * FROM gm_smartfit_space WHERE space_id=$1 LIMIT 1',[spaceId])).rows[0];
    if(!old) return fail(res,404,'space not found');
    if(!(await isOwnerOrAdmin(pool, member, old.owner_member_id || old.creator_member_id))) return fail(res,403,'permission denied');
    const flag=boolFlag(b.favorite_yn || b.favorite || b.on, old.favorite_yn==='T'?'F':'T');
    const r=await pool.query("UPDATE gm_smartfit_space SET favorite_yn=$1, updated_at=CURRENT_TIMESTAMP WHERE space_id=$2 RETURNING *",[flag,spaceId]);
    ok(res,{ space:await sfAssetAttachOneV003(pool,'space',addImageUrls(Object.assign({},r.rows[0],{ title:coalesceSpaceTitle(r.rows[0]), author:displayAuthor(r.rows[0]) }),'space')) });
  }catch(e){ fail(res,400,'space favorite failed',{ detail:String(e.message||e) }); }
});

router.post('/api/gm/smartfit/template/favorite', async (req,res)=>{
  try{
    const pool=db(req); const b=req.body||{}; const member=s(b.member_id || b.memberId || ''); const templateId=i(b.template_id || b.templateId,0);
    if(!member) return fail(res,401,'login required'); if(!templateId) return fail(res,400,'template_id required');
    const old=(await pool.query('SELECT * FROM gm_smartfit_template WHERE template_id=$1 LIMIT 1',[templateId])).rows[0];
    if(!old) return fail(res,404,'template not found');
    if(!(await isOwnerOrAdmin(pool, member, old.creator_member_id))) return fail(res,403,'permission denied');
    const flag=boolFlag(b.favorite_yn || b.favorite || b.on, old.favorite_yn==='T'?'F':'T');
    const r=await pool.query("UPDATE gm_smartfit_template SET favorite_yn=$1, updated_at=CURRENT_TIMESTAMP WHERE template_id=$2 RETURNING *",[flag,templateId]);
    ok(res,{ template:await sfAssetAttachOneV003(pool,'template',addImageUrls(Object.assign({},r.rows[0],{ title:coalesceTitle(r.rows[0]), author:displayAuthor(r.rows[0]) }),'template')) });
  }catch(e){ fail(res,400,'template favorite failed',{ detail:String(e.message||e) }); }
});

router.post('/api/gm/smartfit/template/move', async (req,res)=>{
  const pool=db(req); const client=await pool.connect();
  try{
    const b=req.body||{}; const member=s(b.member_id || b.memberId || '');
    if(!member) return fail(res,401,'login required');
    const ids=Array.isArray(b.template_ids || b.templateIds) ? (b.template_ids || b.templateIds).map(x=>i(x,0)).filter(Boolean) : [i(b.template_id || b.templateId,0)].filter(Boolean);
    if(!ids.length) return fail(res,400,'template_id required');
    const spaceId=nullableId(b.space_id || b.spaceId);
    await client.query('BEGIN');
    await assertSpaceOwnerIfSet(client, member, spaceId);
    const templates=await client.query('SELECT template_id, creator_member_id, image_count FROM gm_smartfit_template WHERE template_id = ANY($1::bigint[]) FOR UPDATE',[ids]);
    if(templates.rowCount !== ids.length) throw new Error('template not found');
    for(const t of templates.rows){ if(!(await isOwnerOrAdmin(client, member, t.creator_member_id))) throw new Error('permission denied'); }
    const r=await client.query('UPDATE gm_smartfit_template SET space_id=$1, updated_at=CURRENT_TIMESTAMP WHERE template_id = ANY($2::bigint[]) RETURNING *',[spaceId,ids]);
    await client.query('COMMIT');
    ok(res,{ items:await sfAssetAttachV003(pool,'template',r.rows.map(x=>addImageUrls(Object.assign({},x,{ title:coalesceTitle(x), author:displayAuthor(x) }),'template'))), count:r.rowCount, space_id:spaceId });
  }catch(e){ try{await client.query('ROLLBACK');}catch(_){} fail(res,400,'template move failed',{ detail:String(e.message||e) }); }
  finally{ client.release(); }
});

router.post('/api/gm/smartfit/space/trash', async (req,res)=>{
  const pool=db(req); const client=await pool.connect(); const startedAt=Date.now();
  let logSpaceId=0;
  try{
    const b=req.body||{}; const member=s(b.member_id || b.memberId || ''); const spaceId=i(b.space_id || b.spaceId,0); logSpaceId=spaceId;
    console.log('[SMARTFIT_SPACE_TRASH]',{step:'START',space_id:spaceId,member_id:member,elapsed_ms:0});
    if(!member) return fail(res,401,'login required'); if(!spaceId) return fail(res,400,'space_id required');
    await client.query('BEGIN');
    const old=(await client.query('SELECT * FROM gm_smartfit_space WHERE space_id=$1 FOR UPDATE',[spaceId])).rows[0];
    if(!old) throw new Error('space not found');
    if(!(await isOwnerOrAdmin(client, member, old.owner_member_id || old.creator_member_id))) throw new Error('permission denied');
    const trash=boolFlag(b.trash_yn || b.trash || b.on,'T');
    let detachedCount=0;
    if(trash==='T'){
      const linkedTemplates=await client.query('SELECT template_id FROM gm_smartfit_template WHERE space_id=$1 FOR UPDATE',[spaceId]);
      const before=linkedTemplates.rowCount;
      const detached=await client.query('UPDATE gm_smartfit_template SET space_id=NULL, updated_at=CURRENT_TIMESTAMP WHERE space_id=$1 RETURNING template_id',[spaceId]);
      detachedCount=detached.rowCount;
      if(detachedCount!==before) throw new Error(`space template detach count mismatch: expected=${before}, updated=${detachedCount}`);
      const remained=i(((await client.query('SELECT COUNT(*)::int AS n FROM gm_smartfit_template WHERE space_id=$1',[spaceId])).rows[0]||{}).n,0);
      console.log('[SMARTFIT_SPACE_TRASH]',{step:'DETACH_TEMPLATE',space_id:spaceId,expected:before,updated:detachedCount,remaining:remained,elapsed_ms:Date.now()-startedAt});
      if(remained!==0) throw new Error(`space template detach incomplete: remained=${remained}`);
    }
    const r=await client.query("UPDATE gm_smartfit_space SET is_deleted=$1::char(1), deleted_at=CASE WHEN $1::char(1)='T' THEN CURRENT_TIMESTAMP ELSE NULL END, deleted_by=CASE WHEN $1::char(1)='T' THEN $2::varchar ELSE NULL END, updated_at=CURRENT_TIMESTAMP WHERE space_id=$3::bigint RETURNING *",[trash,member,spaceId]);
    await client.query('COMMIT');
    console.log('[SMARTFIT_SPACE_TRASH]',{step:'COMPLETE',space_id:spaceId,trashed:trash==='T',detached_template_count:detachedCount,elapsed_ms:Date.now()-startedAt});
    ok(res,{ space:r.rows[0], trashed:trash==='T', detached_templates:trash==='T', detached_template_count:detachedCount });
  }catch(e){ try{await client.query('ROLLBACK');}catch(_){} console.error('[SMARTFIT_SPACE_TRASH]',{step:'FAIL',space_id:logSpaceId,detail:String(e&&e.message||e),elapsed_ms:Date.now()-startedAt}); fail(res,400,'space trash failed',{ detail:String(e.message||e) }); }
  finally{ client.release(); }
});

router.post('/api/gm/smartfit/template/trash', async (req,res)=>{
  const pool=db(req); const client=await pool.connect(); const startedAt=Date.now();
  let logTemplateId=0;
  try{
    const b=req.body||{}; const member=s(b.member_id || b.memberId || ''); const templateId=i(b.template_id || b.templateId,0); logTemplateId=templateId;
    console.log('[SMARTFIT_TEMPLATE_TRASH]',{step:'START',template_id:templateId,member_id:member,elapsed_ms:0});
    if(!member) return fail(res,401,'login required'); if(!templateId) return fail(res,400,'template_id required');
    await client.query('BEGIN');
    const old=(await client.query('SELECT * FROM gm_smartfit_template WHERE template_id=$1 FOR UPDATE',[templateId])).rows[0];
    if(!old) throw new Error('template not found');
    if(!(await isOwnerOrAdmin(client, member, old.creator_member_id))) throw new Error('permission denied');
    const trash=boolFlag(b.trash_yn || b.trash || b.on,'T');
    if(trash==='T'){
      const lock=await getTemplateCollectionLock(client,templateId);
      if(lock.collection_count>0) throw new Error('collected template cannot be deleted; change visibility to private');
    }
    const r=await client.query("UPDATE gm_smartfit_template SET is_deleted=$1::char(1), deleted_at=CASE WHEN $1::char(1)='T' THEN CURRENT_TIMESTAMP ELSE NULL END, deleted_by=CASE WHEN $1::char(1)='T' THEN $2::varchar ELSE NULL END, updated_at=CURRENT_TIMESTAMP WHERE template_id=$3::bigint RETURNING *",[trash,member,templateId]);
    await client.query('COMMIT');
    console.log('[SMARTFIT_TEMPLATE_TRASH]',{step:'COMPLETE',template_id:templateId,trashed:trash==='T',elapsed_ms:Date.now()-startedAt});
    ok(res,{ template:r.rows[0], trashed:trash==='T' });
  }catch(e){ try{await client.query('ROLLBACK');}catch(_){} console.error('[SMARTFIT_TEMPLATE_TRASH]',{step:'FAIL',template_id:logTemplateId,detail:String(e&&e.message||e),elapsed_ms:Date.now()-startedAt}); fail(res,400,'template trash failed',{ detail:String(e.message||e) }); }
  finally{ client.release(); }
});


/* GM_SMARTFIT_TRASH_FLOW_V088
 * Collection UI compatibility routes.
 * Permanent delete delegates to smartfit_delete_service.js so the verified
 * R2 -> dependent rows -> root DB deletion order remains single-sourced.
 */
router.get('/api/gm/smartfit/trash/list', async (req,res)=>{
  try{
    const pool=db(req);
    const member=s(req.query.member_id || req.query.memberId || '');
    const type=s(req.query.target_type || req.query.targetType || req.query.type || '').toLowerCase();
    if(!member) return fail(res,401,'login required');
    if(type!=='space' && type!=='template') return fail(res,400,'target_type must be space or template');
    let r;
    if(type==='space'){
      r=await pool.query(`SELECT * FROM gm_smartfit_space
        WHERE owner_member_id=$1 AND is_active='T' AND COALESCE(is_deleted,'F')='T'
        ORDER BY deleted_at DESC NULLS LAST, space_id DESC`,[member]);
      return ok(res,{target_type:type,items:r.rows.map(x=>addImageUrls(Object.assign({},x,{title:coalesceSpaceTitle(x),author:displayAuthor(x)}),'space')),count:r.rowCount});
    }
    r=await pool.query(`SELECT * FROM gm_smartfit_template
      WHERE creator_member_id=$1 AND is_active='T' AND COALESCE(is_deleted,'F')='T'
      ORDER BY deleted_at DESC NULLS LAST, template_id DESC`,[member]);
    ok(res,{target_type:type,items:r.rows.map(x=>addImageUrls(Object.assign({},x,{title:coalesceTitle(x),author:displayAuthor(x)}),'template')),count:r.rowCount});
  }catch(e){ fail(res,500,'trash list failed',{detail:String(e&&e.message||e)}); }
});

router.post('/api/gm/smartfit/trash/restore', async (req,res)=>{
  const pool=db(req); const client=await pool.connect();
  try{
    const b=req.body||{};
    const member=s(b.member_id || b.memberId || '');
    const type=s(b.target_type || b.targetType || b.type || '').toLowerCase();
    const rawIds=Array.isArray(b.target_ids || b.targetIds) ? (b.target_ids || b.targetIds) : [b.target_id || b.targetId || b.space_id || b.template_id];
    const ids=Array.from(new Set(rawIds.map(x=>i(x,0)).filter(Boolean)));
    if(!member) return fail(res,401,'login required');
    if(type!=='space' && type!=='template') return fail(res,400,'target_type must be space or template');
    if(!ids.length) return fail(res,400,'target_ids required');
    await client.query('BEGIN');
    const restored=[];
    for(const id of ids){
      if(type==='space'){
        const old=(await client.query('SELECT * FROM gm_smartfit_space WHERE space_id=$1 FOR UPDATE',[id])).rows[0];
        if(!old) throw new Error(`space not found: ${id}`);
        if(!(await isOwnerOrAdmin(client,member,old.owner_member_id||old.creator_member_id))) throw new Error('permission denied');
        const r=await client.query("UPDATE gm_smartfit_space SET is_deleted='F', deleted_at=NULL, deleted_by=NULL, updated_at=CURRENT_TIMESTAMP WHERE space_id=$1 RETURNING space_id",[id]);
        if(r.rowCount!==1) throw new Error(`space restore failed: ${id}`);
      }else{
        const old=(await client.query('SELECT * FROM gm_smartfit_template WHERE template_id=$1 FOR UPDATE',[id])).rows[0];
        if(!old) throw new Error(`template not found: ${id}`);
        if(!(await isOwnerOrAdmin(client,member,old.creator_member_id))) throw new Error('permission denied');
        const r=await client.query("UPDATE gm_smartfit_template SET is_deleted='F', deleted_at=NULL, deleted_by=NULL, updated_at=CURRENT_TIMESTAMP WHERE template_id=$1 RETURNING template_id",[id]);
        if(r.rowCount!==1) throw new Error(`template restore failed: ${id}`);
      }
      restored.push(id);
    }
    await client.query('COMMIT');
    ok(res,{restored:true,target_type:type,target_ids:restored,count:restored.length});
  }catch(e){ try{await client.query('ROLLBACK');}catch(_){} fail(res,400,'trash restore failed',{detail:String(e&&e.message||e)}); }
  finally{ client.release(); }
});

router.post('/api/gm/smartfit/trash/permanent-delete', async (req,res)=>{
  const pool=db(req);
  try{
    const b=req.body||{};
    const member=s(b.member_id || b.memberId || '');
    const type=s(b.target_type || b.targetType || b.type || '').toLowerCase();
    const rawIds=Array.isArray(b.target_ids || b.targetIds) ? (b.target_ids || b.targetIds) : [b.target_id || b.targetId || b.space_id || b.template_id];
    const ids=Array.from(new Set(rawIds.map(x=>i(x,0)).filter(Boolean)));
    if(!member) return fail(res,401,'login required');
    if(type!=='space' && type!=='template') return fail(res,400,'target_type must be space or template');
    if(!ids.length) return fail(res,400,'target_ids required');
    const deleted=[]; const blocked=[];
    for(const id of ids){
      const client=await pool.connect();
      try{
        await client.query('BEGIN');
        // Repair historical creator-owned counts under this deletion transaction.
        // Actual collection ownership is checked live; a stored count alone cannot lock deletion.
        if(type==='template'){
          const lock=await getTemplateCollectionLock(client,id);
          if(lock.is_locked){
            const err=new Error('active external collection');
            err.smartfitBlockReason='IN_USE';
            throw err;
          }
          const repaired=await client.query(
            'UPDATE gm_smartfit_template SET collection_count=$1 WHERE template_id=$2 AND collection_count IS DISTINCT FROM $1 RETURNING template_id',
            [lock.collection_count,id]
          );
          if(repaired.rowCount) console.info('[SMARTFIT_DELETE_COUNT_REPAIRED]',{template_id:id,actual_count:lock.collection_count});
        }
        const result=type==='space'
          ? await getSmartfitDeleteService().deleteSpace(client,member,id)
          : await getSmartfitDeleteService().deleteTemplate(client,member,id);
        await client.query('COMMIT');
        deleted.push(result);
      }catch(e){
        try{await client.query('ROLLBACK');}catch(_){}
        const st=(e&&e.deleteState)||{};
        const reason=e&&e.smartfitBlockReason==='IN_USE'?'IN_USE':'DELETE_ERROR';
        console.error('[SMARTFIT_PERMANENT_DELETE_FAIL]',{target_type:type,id,reason,detail:String(e&&e.message||e)});
        blocked.push({id,target_type:type,reason,detail:String(e&&e.message||e),image_deleted:!!st.image_deleted,item_deleted_count:Number(st.item_deleted_count||0),db_deleted:!!st.db_deleted});
      }finally{ client.release(); }
    }
    ok(res,{target_type:type,deleted,deleted_count:deleted.length,blocked,blocked_count:blocked.length});
  }catch(e){ fail(res,400,'trash permanent delete failed',{detail:String(e&&e.message||e)}); }
});

router.post('/api/gm/smartfit/space/delete', async (req,res)=>{
  const pool=db(req); const client=await pool.connect();
  try{
    const b=req.body||{}; const member=s(b.member_id || b.memberId || ''); const spaceId=i(b.space_id || b.spaceId,0);
    if(!member) return fail(res,401,'login required'); if(!spaceId) return fail(res,400,'space_id required');
    await client.query('BEGIN');
    const result=await getSmartfitDeleteService().deleteSpace(client,member,spaceId);
    await client.query('COMMIT');
    ok(res,result);
  }catch(e){
    try{await client.query('ROLLBACK');}catch(_){}
    const st=(e&&e.deleteState)||{};
    fail(res,400,'space delete failed',{ detail:String(e&&e.message||e), image_deleted:!!st.image_deleted, db_deleted:!!st.db_deleted });
  } finally{ client.release(); }
});

router.post('/api/gm/smartfit/template/delete', async (req,res)=>{
  const pool=db(req); const client=await pool.connect();
  try{
    const b=req.body||{}; const member=s(b.member_id || b.memberId || ''); const templateId=i(b.template_id || b.templateId,0);
    if(!member) return fail(res,401,'login required'); if(!templateId) return fail(res,400,'template_id required');
    await client.query('BEGIN');
    const result=await getSmartfitDeleteService().deleteTemplate(client,member,templateId);
    await client.query('COMMIT');
    ok(res,result);
  }catch(e){
    try{await client.query('ROLLBACK');}catch(_){}
    const st=(e&&e.deleteState)||{};
    fail(res,400,'template delete failed',{ detail:String(e&&e.message||e), image_deleted:!!st.image_deleted, item_deleted_count:Number(st.item_deleted_count||0), template_deleted:!!st.template_deleted, db_deleted:!!st.db_deleted });
  } finally{ client.release(); }
});

router.get('/api/gm/smartfit/product/search', async (req,res)=>{
  try{
    const pool=db(req);
    const q=s(req.query.q || req.query.keyword || '');
    const category=s(req.query.category_code || req.query.category || '');
    const mall=s(req.query.mall_code || req.query.mall || '');
    const limit=Math.min(80, Math.max(1, i(req.query.limit, 30)));
    const offset=Math.max(0, i(req.query.offset, 0));
    const params=[]; const where=[];
    if(q){ params.push('%'+q+'%'); const p='$'+params.length; where.push(`(product_name ILIKE ${p} OR mall_product_name ILIKE ${p} OR option_name ILIKE ${p} OR option_value ILIKE ${p} OR product_uid ILIKE ${p} OR pi_ii_vi ILIKE ${p} OR category_keyword ILIKE ${p})`); }
    if(category){ params.push(category); where.push(`(glomart_code=$${params.length} OR gm_category=$${params.length})`); }
    if(mall){ params.push(mall); where.push(`mall_code=$${params.length}`); }
    params.push(limit); const lim='$'+params.length; params.push(offset); const off='$'+params.length;
    const r=await pool.query(`SELECT product_uid, mall_code, pi_ii_vi, glomart_code, gm_category, product_name, mall_product_name, option_name, option_value, mall_sale_price, final_supply_price, delivery_type, delivery_fee, delivery_eta_text, product_url, thumb_origin_url, thumb_file_name, soldout_yn, hit_count, updated_at FROM gm_product ${where.length?'WHERE '+where.join(' AND '):''} ORDER BY COALESCE(updated_at, created_at) DESC NULLS LAST LIMIT ${lim} OFFSET ${off}`, params);
    ok(res,{ items:r.rows, count:r.rowCount, limit, offset });
  }catch(e){ fail(res,500,'product search failed',{ detail:String(e.message||e) }); }
});

router.post('/api/gm/smartfit/build-cart', async (req,res)=>{
  try{
    const pool=db(req); const member=s(req.body?.member_id || req.body?.memberId || '');
    const templateIds=(Array.isArray(req.body?.template_ids)?req.body.template_ids:Array.isArray(req.body?.templateIds)?req.body.templateIds:[req.body?.template_id || req.body?.templateId]).map(x=>i(x,0)).filter(Boolean);
    if(!templateIds.length) return fail(res,400,'template_ids required');
    const r=await pool.query(`SELECT t.template_id, t.creator_member_id, t.category_no, t.template_title_source, t.template_title_ko,
        i.item_id, i.item_role, i.mall_code, i.pi_ii_vi, i.quantity
      FROM gm_smartfit_template t JOIN gm_smartfit_item i ON i.template_id=t.template_id
      WHERE t.template_id = ANY($1::bigint[]) AND t.is_active='T' AND COALESCE(t.is_deleted,'F')<>'T'
      ORDER BY array_position($1::bigint[], t.template_id), i.item_id`, [templateIds]);
    const batchId='SFB_'+Date.now()+'_'+Math.random().toString(16).slice(2,8);
    const items=r.rows.map(row=>({ batch_id:batchId, template_id:row.template_id, creator_member_id:row.creator_member_id, category_no:row.category_no, template_title:s(row.template_title_source || row.template_title_ko), item_id:row.item_id, item_role:row.item_role, mall_code:row.mall_code, product_uid:itemApiUid(row.mall_code,row.pi_ii_vi), pi_ii_vi:row.pi_ii_vi, original_qty:i(row.quantity,1), selected_qty:i(row.quantity,1), is_selected:true, sort_no:row.item_id }));
    ok(res,{ batch_id:batchId, template_ids:templateIds, items, count:items.length, member_id:member, note:'candidate payload only; basket/order tables are not modified' });
  }catch(e){ fail(res,500,'build cart failed',{ detail:String(e.message||e) }); }
});


/* SmartFit creator message V100
 * Permanent storage is one state row per template.
 * gm_smartfit_message_receiver is temporary queue work only and is deleted after app-message creation.
 * Additional sends are ALWAYS night queue. Relation total >= 10,000 is classified as paid target;
 * billing calculation is intentionally not implemented yet.
 */
function smartfitPaidRelationLimit(){ return Math.max(1, i(process.env.SMARTFIT_MESSAGE_PAID_RELATION_LIMIT || 10000,10000)); }
async function assertTemplateCreator(pool, templateId, memberId){
  const row=(await pool.query(`SELECT template_id,space_id,creator_member_id,template_title_source,template_title_ko,visibility,is_active,is_deleted
    FROM gm_smartfit_template WHERE template_id=$1 LIMIT 1`,[templateId])).rows[0];
  if(!row) throw new Error('template not found');
  if(!(await isOwnerOrAdmin(pool,memberId,row.creator_member_id))) throw new Error('permission denied');
  return row;
}
function nextNightKstSql(){
  return `CASE
    WHEN (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Seoul')::time < TIME '02:15'
      THEN ((CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Seoul')::date + TIME '02:15') AT TIME ZONE 'Asia/Seoul'
    ELSE (((CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Seoul')::date + 1) + TIME '02:15') AT TIME ZONE 'Asia/Seoul'
  END`;
}
function relationCounts(row){
  row=row||{};
  const a=[];
  for(let d=1;d<=5;d++) a.push(Number(row[`up_${d}_count`]||0)+Number(row[`down_${d}_count`]||0));
  return a;
}
async function smartfitMessageAssets(pool, template, member){
  let relation={};
  try{ relation=(await pool.query(`SELECT * FROM gm_member_relation_count WHERE member_id=$1 LIMIT 1`,[member])).rows[0]||{}; }catch(_e){}
  const rel=relationCounts(relation); const relationTotal=rel.reduce((a,b)=>a+b,0);
  let subs={total_count:0,outside_relation_count:0,relation_1_count:0,relation_2_count:0,relation_3_count:0,relation_4_count:0,relation_5_count:0};
  if(template.space_id){
    try{
      subs=(await pool.query(`SELECT COUNT(*)::bigint AS total_count,
        COUNT(*) FILTER (WHERE relation_depth=0)::bigint AS outside_relation_count,
        COUNT(*) FILTER (WHERE relation_depth=1)::bigint AS relation_1_count,
        COUNT(*) FILTER (WHERE relation_depth=2)::bigint AS relation_2_count,
        COUNT(*) FILTER (WHERE relation_depth=3)::bigint AS relation_3_count,
        COUNT(*) FILTER (WHERE relation_depth=4)::bigint AS relation_4_count,
        COUNT(*) FILTER (WHERE relation_depth=5)::bigint AS relation_5_count
        FROM gm_smartfit_space_subscriber WHERE space_no=$1::text AND active_yn='Y'`,[template.space_id])).rows[0]||subs;
    }catch(_e){}
  }
  return {relation,relation_counts:rel,relation_total:relationTotal,subscribers:{
    total_count:Number(subs.total_count||0),outside_relation_count:Number(subs.outside_relation_count||0),
    relation_1_count:Number(subs.relation_1_count||0),relation_2_count:Number(subs.relation_2_count||0),relation_3_count:Number(subs.relation_3_count||0),relation_4_count:Number(subs.relation_4_count||0),relation_5_count:Number(subs.relation_5_count||0)
  }};
}
async function templateMessageState(pool,templateId,creator){
  await pool.query(`INSERT INTO gm_smartfit_template_message_state(template_id,creator_member_id) VALUES($1,$2)
    ON CONFLICT(template_id) DO UPDATE SET creator_member_id=EXCLUDED.creator_member_id`,[templateId,creator]);
  return (await pool.query(`SELECT * FROM gm_smartfit_template_message_state WHERE template_id=$1 LIMIT 1`,[templateId])).rows[0]||{};
}

/* Creator-level message preference: N blocks messages from this creator. */
router.get('/api/gm/smartfit/creator/message/preference', async (req,res)=>{
  try{
    const pool=db(req); const member=s(req.query.member_id||req.query.memberId); const creator=s(req.query.creator_member_id||req.query.creatorMemberId);
    if(!member) return fail(res,401,'login required'); if(!creator) return fail(res,400,'creator_member_id required');
    const row=(await pool.query(`SELECT message_accept_yn FROM gm_smartfit_subscribe WHERE member_id=$1 AND creator_member_id=$2 LIMIT 1`,[member,creator])).rows[0];
    ok(res,{member_id:member,creator_member_id:creator,message_receive_yn:row&&row.message_accept_yn==='N'?'N':'Y',message_accept_yn:row&&row.message_accept_yn==='N'?'N':'Y'});
  }catch(e){ fail(res,500,'message preference failed',{detail:String(e.message||e)}); }
});
router.post('/api/gm/smartfit/creator/message/reject', async (req,res)=>{
  try{
    const pool=db(req),b=req.body||{}; const member=s(b.member_id||b.memberId),creator=s(b.creator_member_id||b.creatorMemberId);
    if(!member) return fail(res,401,'login required'); if(!creator) return fail(res,400,'creator_member_id required'); if(member===creator) return fail(res,400,'self creator is not allowed');
    const r=await pool.query(`INSERT INTO gm_smartfit_subscribe(member_id,creator_member_id,message_accept_yn) VALUES($1,$2,'N')
      ON CONFLICT(member_id,creator_member_id) DO UPDATE SET message_accept_yn='N' RETURNING *`,[member,creator]);
    ok(res,{item:r.rows[0],message_receive_yn:'N'});
  }catch(e){ fail(res,500,'message reject failed',{detail:String(e.message||e)}); }
});
router.post('/api/gm/smartfit/creator/message/allow', async (req,res)=>{
  try{
    const pool=db(req),b=req.body||{}; const member=s(b.member_id||b.memberId),creator=s(b.creator_member_id||b.creatorMemberId);
    if(!member) return fail(res,401,'login required'); if(!creator) return fail(res,400,'creator_member_id required');
    const r=await pool.query(`DELETE FROM gm_smartfit_subscribe WHERE member_id=$1 AND creator_member_id=$2 AND message_accept_yn='N'`,[member,creator]);
    ok(res,{deleted:r.rowCount,message_receive_yn:'Y'});
  }catch(e){ fail(res,500,'message allow failed',{detail:String(e.message||e)}); }
});

router.get('/api/gm/smartfit/template/message/summary', async (req,res)=>{
  const pool=db(req), templateId=i(req.query.template_id||req.query.templateId,0), member=s(req.query.member_id||req.query.memberId);
  if(!member) return fail(res,401,'login required'); if(!templateId) return fail(res,400,'template_id required');
  try{
    const template=await assertTemplateCreator(pool,templateId,member);
    const assets=await smartfitMessageAssets(pool,template,member);
    const st=await templateMessageState(pool,templateId,member);
    const current=assets.relation_counts;
    const last=[1,2,3,4,5].map(d=>Number(st[`last_relation_${d}_count`]||0));
    const newly=current.map((n,idx)=>Math.max(0,n-last[idx]));
    const lastSent=[1,2,3,4,5].map(d=>Number(st[`last_sent_relation_${d}_count`]||0));
    const paidLimit=smartfitPaidRelationLimit();
    const paid=assets.relation_total>=paidLimit;
    const sub=assets.subscribers;
    const relationSubscriber=[1,2,3,4,5].map(d=>Number(sub[`relation_${d}_count`]||0));
    const hasSent=!!st.last_sent_at;
    const newRelationTotal=newly.reduce((a,b)=>a+b,0);
    const lastOutsideSubscriber=Number(st.last_outside_subscriber_count||0);
    const newOutsideSubscriber=Math.max(0,Number(sub.outside_relation_count||0)-lastOutsideSubscriber);
    const firstTargetCount=assets.relation_total+Number(sub.outside_relation_count||0);
    const newTargetCount=hasSent?(newRelationTotal+newOutsideSubscriber):firstTargetCount;
    const isPublic=visibilityOf(template.visibility||template.search_visible,'private')==='public';
    ok(res,{template,relation:{
      relation_1_count:current[0],relation_2_count:current[1],relation_3_count:current[2],relation_4_count:current[3],relation_5_count:current[4],relation_total_count:assets.relation_total,
      new_relation_1_count:newly[0],new_relation_2_count:newly[1],new_relation_3_count:newly[2],new_relation_4_count:newly[3],new_relation_5_count:newly[4],new_relation_total_count:newRelationTotal
    },subscribe:{total_count:sub.total_count,outside_relation_count:sub.outside_relation_count,
      relation_1_count:relationSubscriber[0],relation_2_count:relationSubscriber[1],relation_3_count:relationSubscriber[2],relation_4_count:relationSubscriber[3],relation_5_count:relationSubscriber[4],
      last_outside_relation_count:lastOutsideSubscriber,new_outside_relation_count:newOutsideSubscriber
    },delivery:{
      last_sent_at:st.last_sent_at||null,last_serial_no:Number(st.send_serial||0),
      sent_relation_1_count:lastSent[0],sent_relation_2_count:lastSent[1],sent_relation_3_count:lastSent[2],sent_relation_4_count:lastSent[3],sent_relation_5_count:lastSent[4],
      sent_subscriber_count:Number(st.last_sent_subscriber_count||0),sent_total_count:Number(st.last_sent_total_count||0),
      has_sent_yn:hasSent?'Y':'N',send_mode:hasSent?(newTargetCount>0?'ADDITIONAL':'NONE'):'FIRST',
      first_target_count:firstTargetCount,new_target_count:newTargetCount,
      additional_send_yn:(hasSent&&newTargetCount>0)?'Y':'N',
      public_yn:isPublic?'Y':'N',paid_target_yn:paid?'Y':'N',paid_relation_limit:paidLimit,billing_ready_yn:'N',pending_yn:st.pending_serial_no?'Y':'N'
    }});
  }catch(e){
    const message=String(e&&e.message||e); if(message==='template not found')return fail(res,404,message); if(message==='permission denied')return fail(res,403,message);
    fail(res,500,'template message summary failed',{detail:message});
  }
});

function langKey(v){
  const x=s(v).toLowerCase().replace('_','-'); if(!x)return 'ko'; if(x.startsWith('zh-tw')||x.startsWith('zh-hk')||x.startsWith('zh-mo'))return 'tw'; if(x.startsWith('zh'))return 'zh'; return x.split('-')[0]||'ko';
}
router.post('/api/gm/smartfit/template/message/send', express.json({limit:'96kb'}), async (req,res)=>{
  const pool=db(req), client=await pool.connect();
  try{
    const b=req.body||{},templateId=i(b.template_id||b.templateId,0),member=s(b.member_id||b.memberId),message=s(b.message);
    if(!member)return fail(res,401,'login required'); if(!templateId)return fail(res,400,'template_id required'); if(!message)return fail(res,400,'message required');
    const template=await assertTemplateCreator(client,templateId,member);
    if(visibilityOf(template.visibility||template.search_visible,'private')!=='public') return fail(res,409,'public template required for message');
    await client.query('BEGIN');
    const assets=await smartfitMessageAssets(client,template,member);
    const paidLimit=smartfitPaidRelationLimit();
    if(assets.relation_total>=paidLimit){
      await client.query(`INSERT INTO gm_smartfit_template_message_state(template_id,creator_member_id,paid_target_yn,updated_at) VALUES($1,$2,'Y',CURRENT_TIMESTAMP)
        ON CONFLICT(template_id) DO UPDATE SET paid_target_yn='Y',updated_at=CURRENT_TIMESTAMP`,[templateId,member]);
      await client.query('COMMIT');
      return res.status(402).json({ok:false,error:'paid target',code:'SMARTFIT_MESSAGE_PAID_TARGET',relation_total_count:assets.relation_total,paid_relation_limit:paidLimit,billing_ready_yn:'N'});
    }
    const st=await templateMessageState(client,templateId,member);
    if(st.pending_serial_no){await client.query('ROLLBACK');return fail(res,409,'message send already pending',{pending_serial_no:Number(st.pending_serial_no)});}
    const isAdditional=!!st.last_sent_at;
    const serial=Number(st.send_serial||0)+1;
    const titleMap=(b.title_translations&&typeof b.title_translations==='object')?b.title_translations:{};
    const messageMap=(b.message_translations&&typeof b.message_translations==='object')?b.message_translations:{};
    const sourceTitle=s(template.template_title_source||template.template_title_ko||'SmartFit');

    const candidates=await client.query(`WITH RECURSIVE network(member_id,relation_depth,path) AS (
        SELECT $1::varchar,0,ARRAY[$1::varchar]
        UNION ALL
        SELECT edge.member_id,n.relation_depth+1,n.path||edge.member_id
        FROM network n CROSS JOIN LATERAL (
          SELECT m.member_id FROM gm_member m WHERE m.recommender_id=n.member_id
          UNION SELECT m.recommender_id FROM gm_member m WHERE m.member_id=n.member_id AND COALESCE(m.recommender_id,'')<>''
        ) edge
        WHERE n.relation_depth<5 AND NOT edge.member_id=ANY(n.path)
      ), rel AS (
        SELECT member_id,MIN(relation_depth)::smallint relation_depth FROM network
        WHERE relation_depth BETWEEN 1 AND 5 AND member_id<>$1 GROUP BY member_id
      ), accepted_rel AS (
        SELECT r.member_id,r.relation_depth,'RELATION'::varchar AS source_type
        FROM rel r JOIN gm_member m ON m.member_id=r.member_id
        LEFT JOIN gm_member_relation_count rc ON rc.member_id=r.member_id
        WHERE r.relation_depth<=COALESCE(rc.message_accept_relation_depth,5)
          AND ($4::timestamp IS NULL OR COALESCE(m.recommender_updated_at,m.created_at)>$4::timestamp)
          AND COALESCE(m.allow_message_share,'Y')='Y'
          AND NOT EXISTS(SELECT 1 FROM gm_smartfit_subscribe x WHERE x.member_id=r.member_id AND x.creator_member_id=$1 AND x.message_accept_yn='N')
      ), subs AS (
        SELECT s.member_id,NULL::smallint AS relation_depth,'SUBSCRIBER'::varchar AS source_type
        FROM gm_smartfit_space_subscriber s JOIN gm_member m ON m.member_id=s.member_id
        WHERE $3::bigint IS NOT NULL AND s.space_no=$3::text AND s.active_yn='Y' AND s.relation_depth=0
          AND ($4::timestamp IS NULL OR s.subscribed_at>$4::timestamp)
          AND COALESCE(m.allow_message_share,'Y')='Y'
          AND NOT EXISTS(SELECT 1 FROM gm_smartfit_subscribe x WHERE x.member_id=s.member_id AND x.creator_member_id=$1 AND x.message_accept_yn='N')
      ), merged AS (
        SELECT DISTINCT ON(member_id) member_id,relation_depth,source_type FROM (SELECT * FROM accepted_rel UNION ALL SELECT * FROM subs) z
        ORDER BY member_id, CASE WHEN source_type='RELATION' THEN 0 ELSE 1 END, relation_depth NULLS LAST
      )
      SELECT z.member_id,z.relation_depth,z.source_type,
        COALESCE((SELECT d.device_lang FROM gm_member_device d WHERE d.member_id=z.member_id AND d.push_enabled='Y' AND d.token_status='ACTIVE' ORDER BY d.last_seen_at DESC LIMIT 1),m.language_code,'ko') AS device_lang
      FROM merged z LEFT JOIN gm_member m ON m.member_id=z.member_id`,[member,templateId,template.space_id||null,st.last_sent_at||null]);

    let inserted=0;
    for(const row of candidates.rows){
      const lk=langKey(row.device_lang); const localizedTitle=s(titleMap[lk]||titleMap.ko||sourceTitle); const localizedMessage=s(messageMap[lk]||messageMap.ko||message);
      const ir=await client.query(`INSERT INTO gm_smartfit_message_receiver(serial_no,template_id,receiver_member_id,device_lang,relation_depth,title,message,source_type,send_status)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(template_id,receiver_member_id) DO UPDATE SET serial_no=EXCLUDED.serial_no,device_lang=EXCLUDED.device_lang,relation_depth=EXCLUDED.relation_depth,title=EXCLUDED.title,message=EXCLUDED.message,source_type=EXCLUDED.source_type,send_status=EXCLUDED.send_status,sent_at=NULL,read_at=NULL,failed_reason=NULL
        RETURNING message_no`,[serial,templateId,row.member_id,s(row.device_lang).slice(0,10),row.relation_depth,localizedTitle,localizedMessage,row.source_type,isAdditional?'QUEUED_NIGHT':'QUEUED']);
      inserted+=ir.rowCount;
    }
    const rel=assets.relation_counts, sub=assets.subscribers;
    await client.query(`INSERT INTO gm_smartfit_template_message_state(template_id,creator_member_id,send_serial,pending_serial_no,pending_started_at,
      pending_relation_1_count,pending_relation_2_count,pending_relation_3_count,pending_relation_4_count,pending_relation_5_count,pending_outside_subscriber_count,
      pending_sent_relation_1_count,pending_sent_relation_2_count,pending_sent_relation_3_count,pending_sent_relation_4_count,pending_sent_relation_5_count,pending_sent_subscriber_count,pending_sent_total_count,paid_target_yn,updated_at)
      VALUES($1,$2,$3,$3,CURRENT_TIMESTAMP,$4,$5,$6,$7,$8,$9,0,0,0,0,0,0,0,'N',CURRENT_TIMESTAMP)
      ON CONFLICT(template_id) DO UPDATE SET creator_member_id=EXCLUDED.creator_member_id,send_serial=EXCLUDED.send_serial,pending_serial_no=EXCLUDED.pending_serial_no,pending_started_at=CURRENT_TIMESTAMP,
      pending_relation_1_count=EXCLUDED.pending_relation_1_count,pending_relation_2_count=EXCLUDED.pending_relation_2_count,pending_relation_3_count=EXCLUDED.pending_relation_3_count,pending_relation_4_count=EXCLUDED.pending_relation_4_count,pending_relation_5_count=EXCLUDED.pending_relation_5_count,pending_outside_subscriber_count=EXCLUDED.pending_outside_subscriber_count,
      pending_sent_relation_1_count=0,pending_sent_relation_2_count=0,pending_sent_relation_3_count=0,pending_sent_relation_4_count=0,pending_sent_relation_5_count=0,pending_sent_subscriber_count=0,pending_sent_total_count=0,paid_target_yn='N',updated_at=CURRENT_TIMESTAMP`,
      [templateId,member,serial,rel[0],rel[1],rel[2],rel[3],rel[4],sub.outside_relation_count]);
    if(inserted>0){
      const eventKey=`SMARTFIT_MESSAGE_SEND:${templateId}:${serial}`;
      const nextSql=isAdditional?nextNightKstSql():'CURRENT_TIMESTAMP';
      await client.query(`INSERT INTO gm_event_queue(event_type,event_key,payload,status,next_retry_at,created_at,updated_at)
        VALUES('SMARTFIT_MESSAGE_SEND',$1,$2::jsonb,'PENDING',${nextSql},CURRENT_TIMESTAMP,CURRENT_TIMESTAMP) ON CONFLICT(event_key) DO NOTHING`,
        [eventKey,JSON.stringify({template_id:templateId,serial_no:serial,creator_member_id:member,additional_send_yn:isAdditional?'Y':'N'})]);
    }else{
      await client.query(`UPDATE gm_smartfit_template_message_state SET pending_serial_no=NULL,pending_started_at=NULL,updated_at=CURRENT_TIMESTAMP WHERE template_id=$1`,[templateId]);
    }
    await client.query('COMMIT');
    ok(res,{template_id:templateId,serial_no:serial,candidate_count:candidates.rowCount,new_receiver_count:inserted,queued_count:inserted,night_queue:isAdditional,scheduled_mode:isAdditional?'NIGHT_KST_0215':'IMMEDIATE',additional_send_yn:isAdditional?'Y':'N',paid_target_yn:'N',status:inserted?(isAdditional?'QUEUED_NIGHT':'QUEUED'):'NO_NEW_RECEIVER'});
  }catch(e){try{await client.query('ROLLBACK');}catch(_e){} fail(res,400,'template message send failed',{detail:String(e.message||e)});}finally{client.release();}
});

module.exports = router;
