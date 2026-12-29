/* GM_SEARCH_RANKER_V002 | Search-only ranking and keyword exposure rotation.
 * NEVER use this module in collector, upsert, queue or image OCR paths.
 * rankResults remains a pure compatibility helper; recordShown is DB-backed. */
'use strict';
const VERSION = 'GM_SEARCH_RANKER_V002_KEYWORD_ROTATION';
function tokens(s) {
  return String(s == null ? '' : s).normalize('NFKC').toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(/\s+/).filter(Boolean);
}
function folded(s) { return tokens(s).join(''); }
function getTitle(item) {
  if (!item || typeof item !== 'object') return '';
  return String(item.product_name ?? item.productName ?? item.name ?? item.title ?? item.goods_name ?? '');
}
function relevance(query, title) {
  const q = tokens(query), t = tokens(title);
  if (!q.length || !t.length) return 0;
  const tq = q.join(''), tt = t.join('');
  if (tq === tt) return 100;
  if (tt.includes(tq)) return 92;
  // Match tokens in original order; each target token may be used only once.
  // Joined-form also recognizes spacing differences e.g. 옛날통닭 / 옛날 통닭.
  const used = new Set(); let hits=0, ordered=0, streak=0, best=0, prev=-1;
  for (const part of q) {
    let at=-1;
    for (let i=0;i<t.length;i++) {
      if (!used.has(i) && (t[i]===part || t[i].includes(part) || part.includes(t[i]))) { at=i;break; }
    }
    if(at>=0){used.add(at);hits++;if(at>prev){ordered++;streak=at===prev+1?streak+1:1;best=Math.max(best,streak);}else{streak=0;}prev=at;}
    else {streak=0;}
  }
  const coverage = hits/q.length;
  const order = hits>0?ordered/hits:0;
  const consecutive= best/q.length;
  const prefix=tt.startsWith(q[0])?1:0;
  const score=40*coverage+30*order*coverage+20*consecutive+10*prefix;
  return Math.max(0,Math.min(99,Math.round(score*100)/100));
}
function rankResults(keyword, items, options={}) {
  if (!Array.isArray(items)) return items;
  const sort = String(options.sort ?? 'relevance').toLowerCase();
  if (sort!=='relevance' && sort!=='default') return items;
  if (!keyword || items.length < 2) return items;
  try {
    return items.map((item,index)=>({item,index,score:relevance(keyword,getTitle(item))}))
      .sort((a,b)=>b.score-a.score || a.index-b.index).map(x=>x.item);
  } catch (_) { return items; }
}
// GM_PRODUCT_KEYWORD_INDEX_V003: one row per product+keyword; no keyword-only UNIQUE.
// The keyword is matched exactly to the separately indexed MAIN/SUB tokens.
// Only this ranking module chooses exposure order. Search routes merely execute its query.
function keywordRotationQuery(productCols, activeWhere) {
  return `SELECT ${productCols.split(',').map(c => 'p.' + c.trim()).join(',')}
` +
    `FROM gm_product_keyword_index k
` +
    `JOIN gm_product p ON p.product_uid = k.product_uid
` +
    `WHERE k.keyword=$1 AND p.mall_code=$2 AND ${activeWhere}
` +
    `  AND NOT (k.product_uid = ANY($4::text[]))\n` +
    `ORDER BY k.showed_at ASC NULLS FIRST, k.product_uid ASC
` +
    `LIMIT $3`;
}
// No implicit impression on search or pagination. Call only after a client has
// actually rendered the product cards, and only for the requested keyword.
async function recordShown(pool, searchKeyword, productUids) {
  const keyword=String(searchKeyword||'').trim();
  const uids=[...new Set((Array.isArray(productUids)?productUids:[])
    .map(v=>String(v||'').trim()).filter(Boolean))].slice(0,200);
  if(!keyword || !uids.length) return 0;
  const result=await pool.query(`UPDATE gm_product_keyword_index k
     SET showed_at=NOW()
     FROM gm_product p
     WHERE k.keyword=$1 AND k.product_uid=ANY($2::text[])
       AND p.product_uid=k.product_uid
       AND p.mall_code IN ('CPKR','ALKR')
       AND COALESCE(p.sale_status,'active')='active'
       AND COALESCE(p.soldout_yn,'N')<>'Y'`,[keyword,uids]);
  return result.rowCount||0;
}
// Temporary URL policy is owned ONLY here, not by route/Runtime.
// Change DETAIL_URL_PRIORITY only after sufficient real URL hit/success telemetry.
const DETAIL_URL_PRIORITY=Object.freeze(['PRODUCT','OPTION','DETAIL','CANONICAL']);
const DETAIL_URL_POLICY='STORED_SEARCH_FIRST_V038';
// Reserved hex namespace for locally generated search IDs. No extra query fields.
function isGeneratedSearch(u){
  return u.searchParams.has('gm_main')||/^676d7236[0-9a-f]{8}$/.test(u.searchParams.get('searchId')||'');
}
function exactDetailUrl(raw,pid,iid,vid){
  if(typeof raw!=='string'||!raw||!pid||!iid||!vid)return '';
  try{
    const u=new URL(raw),m=u.pathname.match(/^\/v[pm]\/products\/(\d{5,})\/?$/i);
    if(u.protocol!=='https:'||!/(^|\.)coupang\.com$/i.test(u.hostname)||!m||m[1]!==pid)return '';
    if(u.username||u.password||u.port||isGeneratedSearch(u))return '';
    for(const name of ['itemId','vendorItemId']){
      const ids=[...u.searchParams.keys()].filter(k=>k.toLowerCase()===name.toLowerCase());
      if(ids.length!==1||u.searchParams.get(name)!==(name==='itemId'?iid:vid))return '';
    }
    return raw; // Return the original bytes; never rebuild a stored URL.
  }catch(_){return '';}
}
// Only for a server-selected option without a stored search URL.
// This context is never a recorded search or a ranking signal.
function fallbackSearchUrl(pid,opt,title){
  const iid=String(opt?.itemId||opt?.item_id||''),vid=String(opt?.vendorItemId||opt?.vendor_item_id||'');
  if(!opt||opt.disabled||String(opt.productId||opt.product_id)!==String(pid)||
     ![pid,iid,vid].every(id=>/^\d{5,20}$/.test(id)))return '';
  const q=String(title||'').split(',')[0].trim().slice(0,120);
  if(!q)return '';
  const crypto=require('node:crypto');
  const searchId='676d7236'+crypto.randomBytes(4).toString('hex');
  const rank=crypto.randomInt(1,61);
  return 'https://www.coupang.com/vp/products/'+pid+'?'+new URLSearchParams({
    itemId:iid,vendorItemId:vid,q,searchId,sourceType:'search',rank,itemsCount:60,searchRank:rank
  }).toString().replace(/\+/g,'%20');
}
function rankDetailUrl(args){
  args=args||{};
  const mall=String(args.mall||'').toUpperCase();
  const pid=String(args.pid||'').trim();
  const opt=args.selectedOption||null;
  const iid=opt&&String(opt.itemId||opt.item_id||'').trim();
  const vid=opt&&String(opt.vendorItemId||opt.vendor_item_id||'').trim();
  const empty={url:'',rank:'NONE',policy:DETAIL_URL_POLICY};
  if(mall!=='CPKR'||!opt||!/^\d{5,}$/.test(pid)||!/^\d{5,}$/.test(iid)||!/^\d{5,}$/.test(vid)||String(opt.productId||opt.product_id||'')!==pid)return empty;
  const urls={
    CANONICAL:'https://www.coupang.com/vp/products/'+pid+'?itemId='+encodeURIComponent(iid)+'&vendorItemId='+encodeURIComponent(vid),
    DETAIL:exactDetailUrl(args.detailUrl,pid,iid,vid),
    PRODUCT:exactDetailUrl(args.productUrl,pid,iid,vid),
    OPTION:exactDetailUrl(args.optionUrl,pid,iid,vid)
  };
  // Prefer original search-context URLs, even over a stored minimal URL.
  for(const source of ['PRODUCT','OPTION','DETAIL']){
    if(urls[source] && /^\d+$/.test(new URL(urls[source]).searchParams.get('rank')||'')) return {url:urls[source],rank:source,policy:DETAIL_URL_POLICY};
  }
  for(const source of ['PRODUCT','OPTION','DETAIL']){
    if(!urls[source])continue;
    const params=new URL(urls[source]).searchParams;
    if(['searchId','searchRank','q','sourceType'].some(k=>params.get(k)))return {url:urls[source],rank:source,policy:DETAIL_URL_POLICY};
  }
  for(const source of DETAIL_URL_PRIORITY){
    if(urls[source])return {url:urls[source],rank:source,policy:DETAIL_URL_POLICY};
  }
  return empty;
}
// Ranking input only. Does not affect actual reviews, sales or template scores.
function shopBonus(){return Math.LN2;}
module.exports={shopBonus,VERSION,rankResults,relevance,tokens,keywordRotationQuery,recordShown,
  DETAIL_URL_PRIORITY,DETAIL_URL_POLICY,rankDetailUrl,fallbackSearchUrl,isGeneratedSearch};
