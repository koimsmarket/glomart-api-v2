'use strict';
const {promisify}=require('node:util');
const zip=promisify(require('node:zlib').gzip);
const {createHash}=require('node:crypto');
const stamp=ms=>new Date(ms+9*3600000).toISOString().replace(/[-:]/g,'').slice(2,13).replace('T','_');
const schema=`CREATE TABLE IF NOT EXISTS gm_main_display_file (
 shop text NOT NULL, market text NOT NULL, lang text NOT NULL,
 version text NOT NULL, signature text NOT NULL, content bytea NOT NULL,
 PRIMARY KEY (shop,market,lang))`;
function compact(data){
 const card=x=>({...x,titles:{ko:x.titles.ko,[data.lang]:x.titles[data.lang]}});
 return {...data,recommended:data.recommended.map(card),new:data.new.map(card)};
}
async function publish(db,page,cycle,old,now=Date.now()){
 const date=cycle.slice(2).replace(/-/g,'');
 const scope=[page.shop,page.market,page.lang];
 const urgent=String(process.env.GM_HOME_EMERGENCY_VERSION||'');
 // A reprice, removal or changed shop assignment must supersede the daily copy.
 const signature=createHash('sha256').update(JSON.stringify([date,
  /^\d{6}_\d{4}$/.test(urgent)&&urgent.startsWith(date+'_')?urgent:'',
  ...[page.recommended,page.new].map(list=>list.map(x=>[x.product_id,x.item_id,x.vendor_item_id,x.price,x.delivery_type,x.pinned]))])).digest('hex');
 if(!old)old=(await db.query('SELECT version,signature,content FROM gm_main_display_file WHERE shop=$1 AND market=$2 AND lang=$3',scope)).rows[0];
 if(old?.signature===signature)return old;
 const version=old?.version.slice(0,6)===date?date+'_'+stamp(now).slice(-4):date;
 // Never give two different files the same name within one minute.
 if(old&&version<=old.version)return old;
 const content=await zip(JSON.stringify({ok:true,...compact(page),version}),{level:3});
 const result=await db.query(`INSERT INTO gm_main_display_file(shop,market,lang,version,signature,content)
 VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(shop,market,lang) DO UPDATE SET
 version=excluded.version,signature=excluded.signature,content=excluded.content
 WHERE gm_main_display_file.version<excluded.version RETURNING version`,[...scope,version,signature,content]);
 if(!result.rows.length)return (await db.query('SELECT version,signature,content FROM gm_main_display_file WHERE shop=$1 AND market=$2 AND lang=$3',scope)).rows[0];
 return {signature,version,content};
}
module.exports={publish,stamp,compact,schema};
