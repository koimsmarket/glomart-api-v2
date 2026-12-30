'use strict';
const {normalize,keys,learn}=require('./stored_search_url');
// Bounded, idempotent correction. No schema or status changes. Compare the
// original values and row version before replacing only the URL fields.
const tables=['gm_product','gm_product_option','gm_cpkr_detail_content','gm_basket','gm_smartfit_item','gm_order_item','gm_auto_order_item'];
async function scan(client,table){
 const detail=table==='gm_cpkr_detail_content',col=detail?'page_url':'product_url';
 const fields=detail?keys:[];
 const extra=fields.map(k=>",content_json->>'"+k+"' as \""+k+"\"").join('');
 const count={checked:0,updated:0,changedConcurrently:0,encodedPlusKept:0};
 await client.query('BEGIN READ ONLY');
 try{
  await client.query('DECLARE link_rows NO SCROLL CURSOR WITH HOLD FOR SELECT ctid::text AS tid,'+col+' AS link'+extra+' FROM '+table+
   (detail?'':" WHERE "+col+" ~* '( |%20|%2b|%2520|%252b)'"));
  await client.query('COMMIT');
 }catch(e){await client.query('ROLLBACK');throw e;}
 try{
  while(true){
   const {rows}=await client.query('FETCH 200 FROM link_rows');
   if(!rows.length)break;
   for(const row of rows){
    count.checked++;
    const values=[row.tid,row.link], add=v=>'$'+values.push(v);
    const sets=[],guard=['ctid=$1::tid',col+' IS NOT DISTINCT FROM $2'];
    let json='content_json';
    for(const k of ['link',...fields]){
     const old=row[k],next=normalize(old);
     if(/[?&]q=[^&#]*%2b/i.test(next||''))count.encodedPlusKept++;
     if(old===next)continue;
     if(k==='link')sets.push(col+'='+add(next));
     else{
      guard.push("content_json->>'"+k+"'="+add(old));
      json="jsonb_set("+json+",'{"+k+"}',to_jsonb("+add(next)+"::text),false)";
     }
    }
    if(json!=='content_json')sets.push('content_json='+json);
    if(!sets.length)continue;
    const result=await client.query('UPDATE '+table+' SET '+sets.join(',')+' WHERE '+guard.join(' AND '),values);
    if(result.rowCount)count.updated++;else count.changedConcurrently++;
   }
  }
 }finally{await client.query('CLOSE link_rows');}
 return count;
}
async function run(pool){
 const c=await pool.connect();
 let locked=false;
 try{
  locked=(await c.query('SELECT pg_try_advisory_lock(72419031) AS ok')).rows[0].ok;
  if(!locked)return;
  await learn(c).catch(e=>console.warn('[link-spacing] dictionary',e.code));
  await c.query("SET lock_timeout='2s'");
  for(const t of tables){
   try{console.log('[link-spacing]',t,JSON.stringify(await scan(c,t)));}
   catch(e){console.warn('[link-spacing] skipped',t,e.code);}
  }
 }finally{
  if(locked)await c.query('SELECT pg_advisory_unlock(72419031)').catch(()=>{});
  c.release(true);
 }
}
module.exports={run};
