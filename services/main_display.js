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
 ), pool AS MATERIALIZED (
 SELECT p.product_uid,p.created_at,p.last_seen_at,p.detail_view_count,p.order_count,
        p.cart_count,p.search_count
 FROM gm_product p WHERE p.mall_code='CPKR' AND p.sale_status='active' AND p.soldout_yn='N'
 AND p.normal_price>0 AND p.thumb_origin_url LIKE 'https://%' AND p.last_seen_at IS NOT NULL
 AND NOT EXISTS (SELECT 1 FROM scoped x WHERE x.product_uid=p.product_uid)

 ), local_hits AS (
 SELECT product_uid,sum(visit_count) AS visits FROM gm_product_view_monthly
 WHERE market=$2 AND shop=$1 AND lang=$3 AND period_start >= date_trunc('month',current_date)-interval '1 month'
 GROUP BY product_uid
 ), latest AS (SELECT * FROM pool ORDER BY created_at DESC,last_seen_at DESC,product_uid LIMIT 500),
 auto_new AS (
 SELECT 'new'::text AS section,p.product_uid, -1 AS specificity,
 row_number() OVER (ORDER BY h.visits DESC NULLS LAST,p.detail_view_count DESC,p.order_count DESC,p.cart_count DESC,p.search_count DESC,p.created_at DESC,p.product_uid) AS position
 FROM latest p LEFT JOIN local_hits h USING(product_uid)
 ORDER BY position LIMIT 60
 ), auto_rec AS (
 SELECT 'recommended'::text AS section,p.product_uid,-1 AS specificity,
 row_number() OVER (ORDER BY h.visits DESC NULLS LAST,p.detail_view_count DESC,p.order_count DESC,p.cart_count DESC,p.search_count DESC,p.last_seen_at DESC,p.product_uid) AS position
 FROM pool p LEFT JOIN local_hits h USING(product_uid)
 ORDER BY position LIMIT 90
 ), choices AS (
 SELECT section,product_uid,specificity,position FROM scoped WHERE enabled
 UNION ALL SELECT * FROM auto_new UNION ALL SELECT * FROM auto_rec
 ), valid AS (
 SELECT d.section,d.position,d.specificity,p.product_uid,p.product_id,p.item_id,p.vendor_item_id,
 p.thumb_origin_url AS image,p.normal_price AS price,p.last_seen_at,p.delivery_type,
 p.unit_price_value,p.unit_base_unit,p.unit_base_qty,p.product_name,to_jsonb(t) AS translations
 FROM choices d JOIN gm_product p USING(product_uid)
 LEFT JOIN gm_product_translation t ON t.mall_code=p.mall_code AND t.product_id=p.product_id
 WHERE p.mall_code='CPKR' AND p.sale_status='active' AND p.soldout_yn='N'
 AND p.normal_price>0 AND p.thumb_origin_url LIKE 'https://%'
 AND p.last_seen_at IS NOT NULL AND p.product_id ~ '^[0-9]{5,20}$'
 AND p.item_id ~ '^[0-9]{5,20}$' AND p.vendor_item_id ~ '^[0-9]{5,20}$'
 )
 SELECT * FROM valid
 ORDER BY specificity DESC,position,section DESC,product_uid`,[ctx.shop,ctx.market,ctx.lang])).rows;
 const clean=x=>String(x||'').trim().replace(/\s+/g,' ');
 const slots={recommended:[],new:[]};
 const seen=new Set(),automatic={recommended:[],new:[]};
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
  if(r.specificity<0){automatic[r.section].push({r,title,titles});continue;}
  if(seen.has(r.product_id))continue;
  const target=slots[r.section];
  // More specific rules arrive first. Reserve only the requested slot.
  const requested=Number(r.position)-1;
  const index=requested>=0&&requested<9&&!target[requested]?requested:
    Array.from({length:9},(_,i)=>i).find(i=>!target[i]);
  if(index===undefined)continue;
  target[index]={r,title,titles};
  seen.add(r.product_id);
 }
 function append(r,title,titles){
  const {product_id,item_id,vendor_item_id,image,price,last_seen_at,delivery_type}=r;
  out[r.section].push({product_id,item_id,vendor_item_id,image,price,last_seen_at,delivery_type,title,titles,unit:comparableUnit(r)});
 }
 for(let i=0;i<9;i++){
  for(const section of ['recommended','new']){
   const fixed=slots[section][i];
   if(fixed){append(fixed.r,fixed.title,fixed.titles);continue;}
   const queue=automatic[section];
   while(queue.length){
    const {r,title,titles}=queue.shift();
    if(seen.has(r.product_id))continue;
    seen.add(r.product_id);
    append(r,title,titles);
    break;
   }
  }
 }
 return out;
}
module.exports={context,record,impressions,listing,comparableUnit};