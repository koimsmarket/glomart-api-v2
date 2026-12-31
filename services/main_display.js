'use strict';
const {rankDetailUrl}=require('./GM_SEARCH_RANKER');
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
 const clean=x=>String(x||'').trim().replace(/\s+/g,' ');
function localize(r,lang){
  const name=clean(r.product_name),src=/[가-힣ㄱ-ㅎㅏ-ㅣ]/.test(name)?'ko':/^[ -~]+$/.test(name)?'en':null;
  if(!name)return null;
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
  return {title:titles[lang]||titles.ko||name,titles};
}
async function productsFor(db,ids){
 const products=(await db.query(`
 SELECT p.product_uid,p.product_id,p.item_id,p.vendor_item_id,p.product_url,
 p.thumb_origin_url AS image,p.normal_price AS price,p.last_seen_at,p.delivery_type,
 p.unit_price_value,p.unit_base_unit,p.unit_base_qty,p.product_name,t.translations
 FROM gm_product p
 LEFT JOIN LATERAL (SELECT to_jsonb(tr.*) AS translations FROM gm_product_translation tr
  WHERE tr.mall_code=p.mall_code AND tr.product_id=p.product_id LIMIT 1) t ON true
 WHERE p.product_uid=ANY($1::text[]) AND p.mall_code='CPKR' AND p.sale_status='active' AND p.soldout_yn='N'
 AND p.normal_price>0 AND p.thumb_origin_url LIKE 'https://%'
 AND p.last_seen_at IS NOT NULL AND p.product_id ~ '^[0-9]{5,20}$'
 AND p.item_id ~ '^[0-9]{5,20}$' AND p.vendor_item_id ~ '^[0-9]{5,20}$'`,[ids])).rows;
 return products;
}
async function listing(db,input,prepare=false){
 const ctx=context(input);
 if(!ctx) return null;
 const limit=String(input.limit)==='36'?36:9;
 const out={...ctx,recommended:[],new:[]};
 const candidates=require('./main_candidates');
 const choices=await candidates.choices(db,ctx,comparableUnit);
 const ids=[...new Set(choices.map(x=>x.product_uid))];
 const products=await productsFor(db,ids);
 const lookup=new Map(products.map(r=>[r.product_uid,r]));
 const rows=choices.filter(x=>lookup.has(x.product_uid)).map(x=>({...lookup.get(x.product_uid),...x}));
 const slots={recommended:[],new:[]};
 const keywords=new Set();
 function reserve(r){
  seen.add(r.product_id);
  for(const k of candidates.keys(r.product_name))keywords.add(k);
 }
 const seen=new Set(),automatic={recommended:[],new:[]};
 for(const r of rows){
  const translated=localize(r,ctx.lang);
  if(!translated)continue;
  const {title,titles}=translated;
  if(r.specificity<0){automatic[r.section].push({r,title,titles});continue;}
  if(seen.has(r.product_id))continue;
  const target=slots[r.section];
  // Shop positions order the shop picks. Market-only builder positions stay absolute.
  const requested=r.specificity>=2?target.length:Number(r.position)-1;
  const index=requested>=0&&requested<9&&!target[requested]?requested:
    Array.from({length:9},(_,i)=>i).find(i=>!target[i]);
  if(index===undefined)continue;
  target[index]={r,title,titles};
  reserve(r);
 }
 // Claim slots for real visits before either section uses search candidates.
 for(const section of ['recommended','new']){
  const queue=automatic[section];
  while(queue[0]?.r.visited){
   const index=Array.from({length:9},(_,i)=>i).find(i=>!slots[section][i]);
   if(index===undefined)break;
   const card=queue.shift(),r=card.r;
   if(seen.has(r.product_id)||candidates.keys(r.product_name).some(k=>keywords.has(k)))continue;
   slots[section][index]=card;
   reserve(r);
  }
 }
 function append(r,title,titles){
  const {product_id,item_id,vendor_item_id,image,price,last_seen_at,delivery_type}=r;
  const ranked=rankDetailUrl({mall:'CPKR',pid:product_id,selectedOption:r,productUrl:r.product_url});
  const product_url=ranked.rank==='PRODUCT'?ranked.url:'';
  out[r.section].push({...(prepare?{uid:r.product_uid}:{}),product_url,product_id,item_id,vendor_item_id,image,price,last_seen_at,delivery_type,title,titles,pinned:r.specificity>=0,unit:comparableUnit(r)});
 }
 for(let i=0;i<limit;i++){
  for(const section of ['recommended','new']){
   const fixed=slots[section][i];
   if(fixed){append(fixed.r,fixed.title,fixed.titles);continue;}
   const queue=automatic[section];
   while(queue.length){
    const {r,title,titles}=queue.shift();
    if(seen.has(r.product_id)||candidates.keys(r.product_name).some(k=>keywords.has(k)))continue;
    reserve(r);
    append(r,title,titles);
    break;
   }
  }
 }
 return out;
}
module.exports={localize,productsFor,languages:Object.keys(flags),context,record,impressions,listing,comparableUnit};