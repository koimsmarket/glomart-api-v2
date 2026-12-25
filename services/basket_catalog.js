'use strict';
// Basket prices use the same public normal_price as detail-fast. Never
// substitute the representative variant for a different item/vendor.
const sql = `
WITH wanted AS (
  SELECT * FROM unnest($1::text[], $2::text[], $3::text[]) AS k(mall,pid,sku)
), quotes AS (
  SELECT k.mall,k.sku,p.normal_price,p.soldout_yn,p.sale_status,p.updated_at,
         p.product_name AS label,TRUE AS enabled,1 AS priority
  FROM wanted k JOIN gm_product p ON p.mall_code=k.mall AND p.product_id=k.pid
   AND (p.pi_ii_vi=k.sku OR (k.mall='ALKR' AND k.sku=k.pid))
  UNION ALL
  SELECT k.mall,k.sku,o.normal_price,o.soldout_yn,o.sale_status,o.updated_at,
         COALESCE(NULLIF(o.option_display_name,''),o.option_name),
         COALESCE(o.active_yn,'Y')='Y',0
  FROM wanted k JOIN gm_product_option o ON o.mall_code=k.mall AND o.product_id=k.pid AND o.pi_ii_vi=k.sku
)
SELECT DISTINCT ON(mall,sku) * FROM quotes
ORDER BY mall,sku,updated_at DESC NULLS LAST,priority DESC`;
function apply(row,q){
  const price=Number(q?.normal_price);
  row.catalog_status=!q?'unknown':String(q.soldout_yn).toUpperCase()==='Y'?'soldout':
    !q.enabled||String(q.sale_status).toLowerCase()!=='active'?'inactive':
    !Number.isSafeInteger(price)||price<=0?'unknown':'available';
  if(row.catalog_status!=='available')return;
  row.amount=price;
  const name=String(row.product_name||'');
  const label=String(q.label||'').trim();
  const suffix=/\d+\s*개$/;
  if(/,\s*\d+\s*개$/.test(name)&&suffix.test(label)&&
    (/^\d+\s*개$/.test(label)||label.replace(suffix,'')===name.replace(suffix,''))&&
    (!row.option_name||row.option_name===name||/^\d+\s*개$/.test(row.option_name))){
    const pack=label.match(suffix)[0];
    row.product_name=name.replace(suffix,pack);
    if(row.option_name)row.option_name=pack;
    if(row.option_value===name||/^\d+\s*개$/.test(row.option_value))row.option_value=pack;
  }
}
async function quote(db,rows){
  const ext=rows.filter(r=>['CPKR','ALKR'].includes(r.mall_code));
  if(!ext.length)return;
  const result=await db.query(sql,[ext.map(r=>r.mall_code),ext.map(r=>String(r.pi_ii_vi).split('_')[0]),ext.map(r=>r.pi_ii_vi)]);
  const byKey=new Map(result.rows.map(q=>[q.mall+'|'+q.sku,q]));
  for(const r of ext)apply(r,byKey.get(r.mall_code+'|'+r.pi_ii_vi));
}
function matches(rows,expected){
  return Array.isArray(expected)&&rows.length===expected.length&&rows.every(r=>{
    const e=expected.find(x=>x&&x.key===r.cart_item_key);
    return e&&e.sku===r.pi_ii_vi&&e.mall===r.mall_code&&Number(e.amount)===Number(r.amount)
      &&(!r.catalog_status||r.catalog_status==='available');
  });
}
module.exports={quote,matches};
