'use strict';
const flags = Object.fromEntries('koKR enUS zhCN viVN jaJP twTW thTH uzUZ neNP kmKH idID tlPH mnMN myMM kkKZ siLK ruRU bnBD urPK loLA hiIN trTR faIR esES frFR'.split(' ').map(x=>[x.slice(0,2),x.slice(2)]));
function context(input){
 const raw=String(input.lang||'').toLowerCase();
 const lang=({kr:'ko',vn:'vi',cn:'zh',jp:'ja'})[raw]||raw;
 if(!Object.hasOwn(flags,lang)) return null;
 const market=String(input.market||flags[lang]).toUpperCase(),shop=String(input.shop||'');
 return /^[A-Z]{2}$/.test(market)&&/^[A-Za-z0-9_-]{0,64}$/.test(shop)?{lang,market,shop}:null;
}
function increment(period){
 const table='gm_product_view_'+period+'ly';
 return `INSERT INTO ${table}(period_start,market,shop,lang,product_uid,exposure_count,visit_count)
 SELECT date_trunc('${period}',now() AT TIME ZONE 'Asia/Seoul')::date,$4,$6,$5,product_uid,$7::int,1-$7::int
 FROM saved ORDER BY product_uid
 ON CONFLICT(period_start,market,shop,lang,product_uid) DO UPDATE SET
 exposure_count=${table}.exposure_count+excluded.exposure_count,
 visit_count=${table}.visit_count+excluded.visit_count`;
}
async function track(db,input,exposure){
 const ctx=context(input),rid=String(input.rid||'');
 const keys=exposure?input.keys:[input.key];
 if(!ctx||!/^[-A-Za-z0-9_.:]{1,160}$/.test(rid)||!Array.isArray(keys)||!keys.length||keys.length>100||
    keys.some(k=>typeof k!=='string'||!/^\d{5,20}_\d{5,20}_\d{5,20}$/.test(k)))return null;
 const save=exposure?
  'INSERT INTO gm_main_impression(search_id,product_uid) SELECT search_id,product_uid FROM hit':
  'INSERT INTO gm_main_detail(search_id,product_uid,reported_country,market,lang,shop) SELECT search_id,product_uid,country_code,$4,$5,$6 FROM hit';
 const result=await db.query(`
 WITH hit AS (
 SELECT DISTINCT ON (p.product_id) s.search_id,p.product_uid,s.country_code
 FROM gm_search_log s CROSS JOIN unnest($2::text[]) AS k(code)
 JOIN gm_product p ON p.mall_code='CPKR' AND p.product_id=split_part(k.code,'_',1)
 WHERE s.search_event_id=$1 AND s.search_at BETWEEN localtimestamp-interval '2 hours' AND localtimestamp
 AND lower(coalesce(nullif(s.ui_lang_code,''),s.lang_code))=ANY($3::text[])
 AND s.cpkr_result_count>0
 AND (p.pi_ii_vi=k.code OR EXISTS (SELECT 1 FROM gm_product_option o
 WHERE o.mall_code=p.mall_code AND o.product_id=p.product_id AND o.pi_ii_vi=k.code))
 ORDER BY p.product_id,(p.pi_ii_vi=k.code) DESC NULLS LAST,p.product_uid
 ), saved AS (
 ${save} ORDER BY product_uid ON CONFLICT DO NOTHING RETURNING product_uid
 ), monthly AS (${increment('month')}), yearly AS (${increment('year')})
 SELECT EXISTS(SELECT FROM hit) AS matched, EXISTS(SELECT FROM saved) AS counted,
 (SELECT count(*)::int FROM saved) AS added,(SELECT count(*)::int FROM hit) AS matches`,
 [rid,keys,[ctx.lang,({ko:'kr',vi:'vn',ja:'jp',zh:'cn'})[ctx.lang]||ctx.lang],ctx.market,ctx.lang,ctx.shop,exposure?1:0]);
 return result.rows[0];
}
const record=(db,input)=>track(db,input,false);
const impressions=(db,input)=>track(db,input,true);
const {normUnit}=require('./unit_price');
function comparableUnit(row){
 const unit=normUnit(row.unit_base_unit),qty=Number(row.unit_base_qty),value=Number(row.unit_price_value);
 if(!(qty>0&&value>0&&Number.isFinite(qty)&&Number.isFinite(value)))return null;
 const scales=new Map([['mg',['100g',0.001]],['g',['100g',1]],['kg',['100g',1000]],['ml',['100ml',1]],['l',['100ml',1000]]]);
 const scale=scales.get(unit);
 if(!scale&&!/^(개|매|롤|정|캡슐|포|병|캔|켤레|장|팩|봉|세트|박스|상자|묶음)$/.test(unit))return null;
 const amount=scale?value*100/(qty*scale[1]):value/qty;
 return Number.isFinite(amount)&&amount>0?{basis:scale?scale[0]:unit,amount}:null;
}
async function listing(db,input){
 const ctx=context(input);
 if(!ctx) return null;
 const out={...ctx,recommended:[],new:[]};
 // Return only validated language strings for the fixed set of cards.
 const rows=(await db.query(`
 WITH scoped AS (
 SELECT DISTINCT ON (section,product_uid) d.*,
 (shop<>'')::int*2+(market<>'')::int AS specificity
 FROM gm_main_display d WHERE shop IN ('',$1) AND market IN ('',$2)
 AND starts_at<=now() AND (ends_at IS NULL OR ends_at>now())
 ORDER BY section,product_uid,specificity DESC
 ), valid AS (
 SELECT d.section,d.position,d.specificity,p.product_uid,p.product_id,p.item_id,p.vendor_item_id,
 p.thumb_origin_url AS image,p.normal_price AS price,p.last_seen_at,p.delivery_type,
 p.unit_price_value,p.unit_base_unit,p.unit_base_qty,p.product_name,to_jsonb(t) AS translations
 FROM scoped d JOIN gm_product p USING(product_uid)
 LEFT JOIN gm_product_translation t ON t.mall_code=p.mall_code AND t.product_id=p.product_id
 WHERE d.enabled AND p.mall_code='CPKR' AND p.sale_status='active' AND p.soldout_yn='N'
 AND p.normal_price>0 AND p.thumb_origin_url LIKE 'https://%'
 AND p.last_seen_at IS NOT NULL AND p.product_id ~ '^[0-9]{5,20}$'
 AND p.item_id ~ '^[0-9]{5,20}$' AND p.vendor_item_id ~ '^[0-9]{5,20}$'
 )
 SELECT * FROM valid
 ORDER BY specificity DESC,position,product_uid`,[ctx.shop,ctx.market])).rows;
 const clean=x=>String(x||'').trim().replace(/\s+/g,' ');
 const seen=new Set();
 for(const r of rows){
  const name=clean(r.product_name),src=/[가-힣ㄱ-ㅎㅏ-ㅣ]/.test(name)?'ko':/^[ -~]+$/.test(name)?'en':null;
  if(!name)continue;
  const t=r.translations||{},titles={};
  if(src)titles[src]=name;
  if(src&&clean(t[src])===name&&(!t.source_lang||t.source_lang===src)){
   for(const lang of Object.keys(flags)){
    if(lang===src||!clean(t[lang]))continue;
    const tag=clean(t.translation_source?.['__original_'+lang]);
    if((tag||t.translation_status==='U')&&tag!==name)continue;
    titles[lang]=clean(t[lang]);
   }
  }
  const title=titles[ctx.lang]||(ctx.lang==='ko'?name:'');
  if(!title)continue;
  const id=r.section+'/'+r.product_id;
  if(seen.has(id)||out[r.section].length>=36)continue;
  seen.add(id);
  const {product_id,item_id,vendor_item_id,image,price,last_seen_at,delivery_type}=r;
  out[r.section].push({product_id,item_id,vendor_item_id,image,price,last_seen_at,delivery_type,title,titles,unit:comparableUnit(r)});
 }
 return out;
}
module.exports={context,record,impressions,listing,comparableUnit};