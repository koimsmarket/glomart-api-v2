'use strict';
// Search matches are candidates, never exposure, rank or visit records.
// Prices, availability, recent arrivals and actual visits come from the live DB.
const feed=require('./main_search_candidates.json');
const cache=new WeakMap();
const basic='생수 두유 물티슈 세탁세제 샴푸 치약 화장지 키친타월 수건 현미 양파'.split(' ');
const generic='가위 수분크림 핸드크림 선크림 세럼 로션 스킨 마스크팩 동화책 그림책 안약 선글라스 바스마티 안남미 라면 즉석밥 김치 오일 올리브유 식용유 화장지 우유 장갑 사과 망고 냉동새우 소고기 삼겹살'.split(' ');
const aliases={신라면:'라면',불닭볶음면:'라면',비빔면:'라면',인도미:'라면',미고랭:'라면',쌀국수면:'쌀국수',베트남쌀국수:'쌀국수',냉동망고:'망고',건망고:'망고',필리핀망고:'망고',포기김치:'김치',스위트칠리소스:'칠리소스',베트남커피:'커피',바나나맛우유:'우유',조미김:'도시락김',안남미:'장립종',바스마티:'장립종'};
const key=w=>aliases[w]||w;
const terms=[...new Set([...Object.values(feed.markets).flat(),...generic])].sort((a,b)=>b.length-a.length);
const compact=s=>String(s||'').toLowerCase().replace(/[\s-]+/g,'');
const noise=/사과가\s*쿵|너라면|보드북|동화책|그림책|단권|이노시톨|브러[시쉬]|마사지기|젖병|헤어\s*식초|우유맛|마라탕재료|양꼬치\s*양념|계란간장|목뼈|토마토\s*스튜|샴푸솔|반려|강아지|고양이|사료|인형|장난감|모형|스티커|케이스|젖꼭지|세척솔|수세미|실리콘몰드|거치대|정리함|베개|메밀껍질|비누망|커큐민|사과식초|수건걸이|영양제|계란껍질|계란과자|계란판|화장지걸이|주물럭|장식용|고무줄|선크림용기/;
function keys(name){
 const title=compact(name).split(',')[0];
 const matches=terms.filter(w=>title.includes(w)).map(key);
 if(matches.length)return [...new Set(matches)];
 // Do not merge unrelated products when no keyword is available.
 return title.length>3?['title:'+title.replace(/[0-9]+(kg|g|ml|l|개|매|입)/g,'').slice(0,10)]:[];
}
const fields='product_uid,product_name,normal_price,unit_price_value,unit_base_unit,unit_base_qty,created_at,last_seen_at';
const active="mall_code='CPKR' AND sale_status='active' AND soldout_yn='N' AND normal_price>0 AND thumb_origin_url LIKE 'https://%' AND last_seen_at IS NOT NULL";
async function catalog(db,refresh=false){
 const now=Date.now(),old=cache.get(db);
 if(!refresh&&old&&old.until>now)return old.value;
 const value=(async()=>{
  const [{rows:fresh},{rows:popular},indexed]=await Promise.all([
   db.query(`SELECT ${fields} FROM gm_product WHERE ${active} ORDER BY created_at DESC NULLS LAST,last_seen_at DESC,product_uid LIMIT 500`),
   db.query(`SELECT ${fields} FROM gm_product WHERE ${active} ORDER BY detail_view_count DESC,order_count DESC,cart_count DESC,search_count DESC,last_seen_at DESC,product_uid LIMIT 140`),
  // Recheck a bounded slice of the live search index without advancing search counters.
   db.query( `SELECT DISTINCT k.product_uid FROM unnest($1::text[]) AS w(term)
    CROSS JOIN LATERAL (SELECT product_uid FROM gm_product_keyword_index
     WHERE keyword=w.term ORDER BY showed_at ASC NULLS FIRST,product_uid LIMIT 8) k`,[Object.keys(feed.matches)])
  ]);
  const ids=[...new Set([...Object.values(feed.matches).flat(),...indexed.rows.map(r=>r.product_uid)])];
  const matched=(await db.query(`SELECT ${fields} FROM gm_product WHERE ${active} AND product_uid=ANY($1::text[])`,[ids])).rows;
  const pool=new Map();
  for(const r of [...matched,...fresh,...popular]){
   if(pool.has(r.product_uid))continue;
   r.words=keys(r.product_name);
   pool.set(r.product_uid,r);
  }
  return {pool,fresh:new Set(fresh.map(r=>r.product_uid)),popular:popular.map(r=>r.product_uid)};
 })();
 if(refresh){
  const ready=await value;
  if(cache.get(db)===old)cache.set(db,{value,until:Date.now()+120000});
  return ready;
 }
 if(typeof db.connect==='function')cache.set(db,{value,until:now+120000});
 try{return await value;}catch(e){cache.delete(db);throw e;}
}
function rank(rows,words,unit){
 const groups=new Map();
 for(const r of rows){
  if(noise.test(r.product_name))continue;
  const word=words.find(w=>r.words.includes(key(w))&&compact(r.product_name).includes(w));
  if(!word)continue;
  const k=key(word);
  if(!groups.has(k))groups.set(k,[]);
  groups.get(k).push({uid:r.product_uid,u:unit(r),price:Number(r.normal_price)});
 }
 const result=[];
 for(const word of words){
  const g=groups.get(key(word));if(!g)continue;
  groups.delete(key(word));
  const counts=new Map();
  for(const {u} of g)if(u)counts.set(u.basis,(counts.get(u.basis)||0)+1);
  const basis=[...counts].sort((a,b)=>b[1]-a[1])[0]?.[0];
  const prices=g.filter(x=>x.u&&x.u.basis===basis).sort((a,b)=>a.u.amount-b.u.amount||a.price-b.price);
  const preferred=prices.length?prices:g;
  result.push(preferred.slice(0,3).map(x=>x.uid));
 }
 return [0,1,2].flatMap(i=>result.map(g=>g[i]).filter(Boolean));
}
async function choices(db,ctx,unit){
 const args=[ctx.shop,ctx.market,ctx.lang];
 const [{pool,fresh,popular},{rows:manual},visitRows]=await Promise.all([
  catalog(db),
  db.query(`SELECT DISTINCT ON (section,product_uid) section,product_uid,position,enabled,
 (shop<>'')::int*2+(market<>'')::int AS specificity FROM gm_main_display WHERE shop IN ('',$1)
 AND market IN ('',$2) AND starts_at<=now() AND (ends_at IS NULL OR ends_at>now())
 ORDER BY section,product_uid,specificity DESC`,args.slice(0,2)),
  db.query(`SELECT product_uid,sum(visit_count) AS visits FROM gm_product_view_monthly
 WHERE market=$2 AND shop=$1 AND lang=$3 AND period_start >= date_trunc('month',current_date)-interval '1 month'
 GROUP BY product_uid HAVING sum(visit_count)>0 ORDER BY visits DESC,product_uid LIMIT 90`,args)
 ]);
 const excluded=new Set(manual.map(x=>x.product_uid));
 const visits=visitRows.rows.map(x=>x.product_uid);
 const words=[...feed.markets[ctx.lang],...basic];
 const available=[...pool.values()].filter(r=>!excluded.has(r.product_uid));
 const recent=available.filter(r=>fresh.has(r.product_uid));
 const picks=manual.filter(x=>x.enabled).sort((a,b)=>b.specificity-a.specificity||a.position-b.position);
 const append=(section,ids)=>{
  for(const uid of new Set(ids))if(!excluded.has(uid)&&(visits.includes(uid)||!noise.test(pool.get(uid)?.product_name)))picks.push({section,product_uid:uid,specificity:-1,visited:visits.includes(uid)});
 };
 append('recommended',[...visits,...rank(available,words,unit),...popular]);
 append('new',[...visits.filter(id=>fresh.has(id)),...rank(recent,words,unit),...rank(recent,terms,unit).slice(0,70),...[...fresh].slice(0,140)]);
 return picks;
}
// Refresh shared candidate IDs before expiry without blocking shop requests.
function warm(db){
 const tick=async()=>{
  const entry=cache.get(db);
  if(!entry||entry.until-Date.now()<=30000){
   try{await catalog(db,!!entry);}catch(e){console.warn('[main catalog]',e.code);}
  }
  setTimeout(tick,30000).unref();
 };
 setTimeout(tick,3000).unref();
}
module.exports={choices,keys,rank,warm};
