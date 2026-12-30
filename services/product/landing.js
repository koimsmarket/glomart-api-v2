'use strict';

// Parse a copy. Never decode query parameters on an already external link.
function landing(raw){
  let value=String(raw||'').trim();
  for(let i=0;value && i<4;i++){
    try{
      if(!/^https?:\/\//i.test(value)){value=decodeURIComponent(value);continue;}
      const u=new URL(value);
      if(u.username||u.password||u.port)return null;
      if(/^(?:koims1287\.cafe24\.com|(?:www\.|m\.)?glomart\.kr)$/i.test(u.hostname) && /\/gm_detail\.html$/i.test(u.pathname)){
        value=['product_url','productUrl','pageUrl','sourceUrl','url'].map(k=>u.searchParams.get(k)).find(Boolean);
        continue;
      }
      const m=u.pathname.match(/^\/v[pm]\/products\/(\d+)\/?$/i);
      if(u.protocol!=='https:'||!/^(?:(?:www|m)\.)?coupang\.com$/i.test(u.hostname)||!m)return null;
      const ids=k=>[...u.searchParams].filter(([key])=>key.toLowerCase()===k).map(([,v])=>v);
      const ii=ids('itemid'),vi=ids('vendoritemid');
      if(ii.length!==1||vi.length!==1||!ii.concat(vi).every(x=>/^\d+$/.test(x)))return null;
      return {value:require('./stored_search_url').normalize(value),pid:m[1],iid:ii[0],vid:vi[0],context:['rank','searchId','q','searchRank','sourceType'].some(k=>u.searchParams.get(k))};
    }catch(_){return null;}
  }
  return null;
}
function observed(p,id){
  const source=String(p.source||p.collector_source||p.collectorSource||'').trim();
  const search=/^(connector-tab|ldjson-search)$/i.test(source);
  if(!search && (!/detail|collector/i.test(source)||/search|unavailable/i.test(source)))return '';
  const candidates=(search?[p.url,p.detailHref,p.product_url,p.productUrl,p.pageUrl]:
    [p.pageUrl,p.page_url,p.detailHref,p.sourceUrl,p.source_url,p.url,p.product_url,p.productUrl])
    .map(landing).filter(x=>x && x.pid===String(id.productId||id.product_id) &&
      x.iid===String(id.itemId||id.item_id) && x.vid===String(id.vendorItemId||id.vendor_item_id));
  return (candidates.find(x=>x.context)||candidates[0]||{}).value||'';
}
// The caller handles changed identity separately. Preserve the richer same-option link.
function preferStored(table){
  const pattern='[?&](rank|searchId|q|searchRank|sourceType)=[^&#]+';
  return "(" + table + ".product_url ~* ('/v[pm]/products/' || EXCLUDED.product_id || '/?[?]') AND " +
    table + ".product_url ~* ('[?&]itemId=' || EXCLUDED.item_id || '([&#]|$)') AND " +
    table + ".product_url ~* ('[?&]vendorItemId=' || EXCLUDED.vendor_item_id || '([&#]|$)') AND " +
    table + ".product_url ~ '" + pattern + "' AND EXCLUDED.product_url !~ '" + pattern + "')";
}
function basketEntry(raw,key){
  const x=landing(raw);
  const [pid,iid,vid]=String(key).replace(/^CPKR_/i,'').split('_');
  return x && x.context && x.pid===pid && (x.vid!==vid || x.iid===iid) ? x.value : '';
}
async function orderLanding(client,key,src,previous){
  const pi=String(key).replace(/^CPKR_/i,'');
  if(!/^\d+_\d+_\d+$/.test(pi))return '';
  const [pid,iid,vid]=pi.split('_');
  const matches=x=>x && x.pid===pid && x.iid===iid && x.vid===vid;
  const links=[src.product_url,src.source_url,src.sourceUrl,src.url,src.productUrl,src.pageUrl,src.detailHref].map(landing);
  const exact=links.filter(matches);
  const saved=landing(previous);
  // A search entry may open another weight of the same product. It is never a SKU.
  const entry=x=>x && x.pid===pid && x.context && (matches(x)||x.vid!==vid);
  const original=entry(saved)?saved:links.find(entry);
  if(original)return original.value;
  const result=await client.query("SELECT product_url FROM gm_product_option WHERE mall_code='CPKR' AND product_id=$1 AND item_id=$2 AND vendor_item_id=$3 UNION ALL SELECT product_url FROM gm_product WHERE mall_code='CPKR' AND product_id=$1 AND item_id=$2 AND vendor_item_id=$3",[pid,iid,vid]);
  const stored=result.rows.map(r=>landing(r.product_url)).filter(matches);
  const best=stored.find(x=>x.context)||exact[0]||stored[0]||(matches(saved)&&saved);
  return best?best.value:'';
}
module.exports={basketEntry,landing,observed,preferStored,orderLanding};
