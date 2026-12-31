'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const main=require('../services/main_display');
test('UI market may differ from reported location',async()=>{
 assert.deepEqual(main.context({lang:'vi'}),{lang:'vi',market:'VN',shop:''});
 assert.equal(main.context({lang:'en',market:'GB'}).market,'GB');
 assert.equal(main.context({lang:'constructor'}),null);
 assert.equal(main.context({lang:'vi',shop:'../abc'}),null);
 assert.equal(main.context({lang:'kr'}).market,'KR');
});
test('normalize prices within the same unit family',()=>{
 const price=(unit_base_qty,unit_base_unit,unit_price_value)=>main.comparableUnit({unit_base_qty,unit_base_unit,unit_price_value});
 assert.deepEqual(price(1,'kg',5000),price(100,'g',500));
 assert.deepEqual(price(1,'l',800),price(100,'ml',80));
 assert.notEqual(price(100,'g',80).basis,price(100,'ml',80).basis);
 assert.deepEqual(price(10,'개',300),{basis:'개',amount:30});
 assert.equal(price(0,'g',100),null);
 assert.equal(price(1,'mixed',5),null);
});
test('search attribution and publication',async()=>{
 const {PGlite}=require(process.env.GM_PGLITE||'@electric-sql/pglite');
 const db=new PGlite();
 try{
 const sql=require('fs').readFileSync(require.resolve('../migrations/158_gm_main.sql'),'utf8');
 await db.exec(sql);await db.exec(sql);
 await db.exec(`
 CREATE TABLE gm_product_keyword_index(keyword text,product_uid text,showed_at timestamptz);
 CREATE TABLE gm_search_log(search_id bigint,search_event_id text,search_at timestamp,ui_lang_code text,lang_code text,country_code text,cpkr_result_count int);
 INSERT INTO gm_search_log VALUES (1,'abc',now(),'vi','vi','KR',1),(2,'old',now()-interval '3 hours','vi','vi','KR',1);
 CREATE TABLE gm_product_option(mall_code text,product_id text,pi_ii_vi text);
 CREATE TABLE gm_product(product_uid text,mall_code text,product_id text,item_id text,vendor_item_id text,pi_ii_vi text,product_name text,normal_price int,soldout_yn text,sale_status text,thumb_origin_url text,delivery_type text,last_seen_at timestamp);
 INSERT INTO gm_product SELECT 'p'||i,'CPKR',(10000+i)::text,'20000','30000',(10000+i)||'_20000_30000','상품',1000,'N','active','https://example.com/a','ROCKET',now() FROM generate_series(1,5)i;
 ALTER TABLE gm_product ADD product_url text, ADD created_at timestamp DEFAULT now(), ADD detail_view_count int DEFAULT 0, ADD search_count int DEFAULT 0, ADD order_count int DEFAULT 0, ADD cart_count int DEFAULT 0, ADD unit_price_value numeric, ADD unit_base_unit text, ADD unit_base_qty numeric;
 CREATE TABLE gm_product_translation(mall_code text,product_id text,ko text,en text,vi text,source_lang text,translation_status text,translation_source jsonb,tr text);
 INSERT INTO gm_product_translation SELECT 'CPKR',product_id,'상품','item','SP'||product_id,'ko','T','{}','ürün' FROM gm_product;`);
 const input={rid:'abc',lang:'vi',key:'10001_20000_30000'};
 for(const invalid of [{rid:'old'},{rid:'missing'},{key:'10001_20000_39999'},{lang:'en'}])assert.equal((await main.record(db,{...input,...invalid})).matched,false);
 const batch={...input,keys:[input.key,input.key,'10002_20000_30000']};
 assert.equal((await main.impressions(db,batch)).added,2);
 assert.equal((await main.impressions(db,batch)).added,0);
 assert.equal((await main.impressions(db,{...batch,rid:'old'})).added,0);
 assert.equal((await db.query("SELECT * FROM gm_main_candidates")).rows.length,0);
 assert.equal((await main.record(db,input)).counted,true);
 assert.equal((await main.record(db,input)).counted,false);
 assert.equal((await db.query("SELECT * FROM gm_main_candidates WHERE market='VN'")).rows[0].detail_count,1);
 for(const table of ['gm_product_view_monthly','gm_product_view_yearly']){
  const counts=(await db.query("SELECT product_uid,lang,exposure_count,visit_count FROM "+table+" ORDER BY product_uid")).rows;
  assert.deepEqual(counts,[{product_uid:'p1',lang:'vi',exposure_count:1,visit_count:1},{product_uid:'p2',lang:'vi',exposure_count:1,visit_count:0}]);
 }
 const admin=require('../services/main_admin');
 const vn={market:'VN',shop:'',lang:'vi',section:'recommended',action:'search'};
 for(const term of ['SP10004','p4','10004','상 품']){
  const result=await admin(db,{...vn,term});
  assert.ok(result.some(x=>x.product_uid==='p4'&&x.localized==='SP10004'));
 }
 assert.equal(await admin(db,{...vn,term:'상품',lang:'ko'}),null);
 assert.equal((await admin(db,{...vn,term:'%'})).length,0);
 assert.equal((await db.query('SELECT count(*)::int n FROM gm_main_detail')).rows[0].n,1);
 await db.exec(`ALTER TABLE gm_product ADD COLUMN glomart_code text, ADD COLUMN keyword text;
 UPDATE gm_product SET glomart_code='HS-01-001-0001-0001-0001|FD-02-003-0001-0002-0003',keyword='instant noodle' WHERE product_uid='p4';
 UPDATE gm_product SET glomart_code='FD-01-001-0001-0001-0001' WHERE product_uid='p3'`);
 const browse={...vn,mode:'keyword',paged:true,term:'',category:'FD-02-000-0000-0000-0000'};
 assert.deepEqual((await admin(db,browse)).map(x=>x.product_uid),['p4']);
 assert.equal((await admin(db,{...browse,term:'Instantnoodle'}))[0].localized,'SP10004');
 assert.equal((await admin(db,{...browse,term:'10003'})).length,0);
 assert.equal((await admin(db,{...browse,term:'SP10004',mode:'translated'})).length,1);
 assert.equal((await admin(db,{...browse,category:'FD-02-003-0001-0002-0003'})).length,1);
 assert.equal((await admin(db,{...browse,category:'FD-00-000-0000-0000-0000'})).length,2);
 assert.equal((await admin(db,{...browse,offset:50})).length,0);
 assert.equal(await admin(db,{...browse,category:'%'}),null);
 assert.equal(await admin(db,{...browse,offset:-1}),null);
 const original='https://www.coupang.com/vp/products/10001?itemId=20000&vendorItemId=30000&q=a%20b&rank=7';
 await db.query('UPDATE gm_product SET product_url=$1',[original]);
 const auto=await main.listing(db,input);
 assert.equal(auto.recommended[0].product_url,original);
 assert.ok([...auto.recommended,...auto.new].filter(x=>x.product_id!=='10001').every(x=>!x.product_url));
 assert.equal(auto.recommended[0].product_id,'10001');
 assert.equal(new Set([...auto.recommended,...auto.new].map(x=>x.product_id)).size,5);
 assert.ok(auto.new.length);
 const pin={...vn,uid:'p5',position:2};
 await admin(db,{...pin,action:'show'});
 await assert.rejects(()=>admin(db,{...pin,uid:'p4',action:'show'}),{code:'GM_POSITION_TAKEN'});
 const mix=await main.listing(db,input);
 assert.equal(mix.recommended[1].pinned,true);
 assert.equal(mix.recommended[1].product_id,'10005');
 assert.equal(mix.recommended[0].product_id,'10001');
 assert.equal(new Set([...mix.recommended,...mix.new].map(x=>x.product_id)).size,5);
 await admin(db,{...pin,action:'reset'});
 await db.exec(`
 INSERT INTO gm_main_display(market,shop,section,product_uid,enabled) VALUES
 ('','','recommended','p1',true),('VN','','recommended','p2',true),('VN','a','recommended','p3',true),
 ('VN','a','recommended','p1',false),('VN','','new','p4',true),('VN','','new','p5',true);
 UPDATE gm_product SET soldout_yn='Y' WHERE product_uid='p5';`);
 const cards=async ctx=>(await main.listing(db,ctx)).recommended.map(x=>x.product_id);
 assert.deepEqual(await cards(input),['10002','10001']);
 assert.deepEqual(await cards({...input,shop:'a'}),['10003','10002']);
 assert.equal((await cards({lang:'en'}))[0],'10001');
 const korean=await main.listing(db,{lang:'kr'});
 assert.equal(korean.recommended[0].title,'상품');
 assert.equal(korean.recommended[0].titles.vi,'SP10001');
 assert.equal(korean.recommended[0].titles.tr,'ürün');
 await db.exec("INSERT INTO gm_main_display(market,section,product_uid) VALUES ('KR','new','p3'); DELETE FROM gm_product_translation WHERE product_id='10003'");
 assert.equal((await main.listing(db,{lang:'ko'})).new[0].title,'상품');
 assert.ok((await main.listing(db,{lang:'en'})).new.length);
 assert.equal((await main.listing(db,input)).new[0].product_id,'10004');
 await db.exec("UPDATE gm_product SET product_name='다른상품' WHERE product_uid='p4'");
 assert.equal((await main.listing(db,input)).new.find(x=>x.product_id==='10004').title,'다른상품');
 const manage=require('../services/main_admin');
 const config={market:'VN',shop:'',section:'new',position:1,uid:'p1'};
 for(const action of ['show','hide','reset']){
  const rows=await manage(db,{...config,action});
  assert.equal(rows.find(x=>x.product_uid==='p1').enabled,action==='reset'?null:action==='show');
  assert.equal((await main.listing(db,input)).new.some(x=>x.product_id==='10001'),action==='show');
 }
 await db.exec("DELETE FROM gm_main_display; DELETE FROM gm_product_view_monthly; UPDATE gm_product SET product_name=CASE product_uid WHEN 'p1' THEN '비싼 신라면' WHEN 'p2' THEN '저렴 신라면' WHEN 'p3' THEN '신라면 큰컵' WHEN 'p4' THEN '우유' END,unit_price_value=CASE WHEN product_uid='p2' THEN 1000 ELSE 2000 END,unit_base_qty=1,unit_base_unit='kg' WHERE product_uid<>'p5';");
 const ramen=async()=>{
  const page=await main.listing(db,{lang:'ko'});
  return [...page.recommended,...page.new].filter(x=>x.title.includes('라면')).map(x=>x.product_id);
 };
 assert.deepEqual(await ramen(),['10002']);
 await db.exec("INSERT INTO gm_product_view_monthly(period_start,market,shop,lang,product_uid,exposure_count,visit_count) VALUES(date_trunc('month',current_date),'KR','','ko','p1',1,1)");
 assert.deepEqual(await ramen(),['10001']);
 await db.exec(`DELETE FROM gm_main_display;
 INSERT INTO gm_main_display(market,shop,section,position,product_uid,enabled)
 VALUES ('','AG000001','recommended',9,'p4',true),('','AG000001','recommended',5,'p2',true),('','AG000001','new',9,'p3',true);
 INSERT INTO gm_product(product_uid,mall_code,product_id,item_id,vendor_item_id,pi_ii_vi,product_name,normal_price,soldout_yn,sale_status,thumb_origin_url,delivery_type,last_seen_at)
 SELECT 'p'||i,'CPKR',(10000+i)::text,'20000','30000',(10000+i)||'_20000_30000','테스트상품'||i,1000,'N','active','https://example.com/a','ROCKET',now() FROM generate_series(10,130)i;`);
 const scope={lang:'ko',shop:'AG000001'};
 const full=await main.listing(db,{...scope,limit:'36'});
 assert.deepEqual(full.recommended.slice(0,2).map(x=>x.product_id),['10002','10004']);
 assert.equal(full.new[0].product_id,'10003');
 assert.equal(full.recommended.length,36);
 assert.equal(full.new.length,36);
 assert.equal(new Set([...full.recommended,...full.new].map(x=>x.product_id)).size,72);
 assert.equal((await main.listing(db,scope)).recommended.length,9);
 const snap=require('../services/main_snapshot');
 await db.exec(snap.schema);
 await db.exec(require("../services/main_files").schema);
 const c=main.context({...scope,lang:'km'});
 await snap.build(db,c,'2026-12-31');
 await snap.preload(db);
 assert.equal(snap.ready(db,{...c,limit:36}).new.length,36);
 assert.equal(snap.ready(db,{...c,limit:9}),undefined);
 assert.equal(snap.ready(db,{...c,shop:'',limit:36}),undefined);
 const pub=await snap.file(db,c);
 assert.equal(pub.version,'261231');
 assert.equal(JSON.parse(require('node:zlib').gunzipSync(pub.content)).recommended.length,36);
 const saved=await snap.read(db,c,36);
 assert.equal(saved.recommended.length,36);
 assert.equal(saved.new.length,36);
 assert.equal(saved.recommended[0].title,'저렴 신라면');
 assert.equal(saved.recommended[0].uid,undefined);
 assert.equal(await snap.read(db,{...c,shop:''},9),null);
 await db.exec("UPDATE gm_product SET normal_price=99 WHERE product_uid='p2'; UPDATE gm_product SET soldout_yn='Y' WHERE product_uid='p4'");
 await snap.preload(db);
 assert.match((await snap.file(db,c)).version,/^261231_[0-9]{4}$/);
 const changed=await snap.read(db,c,9);
 assert.equal(changed.recommended[0].price,99);
 assert.ok(!changed.recommended.some(r=>r.product_id==='10004'));
 await db.exec("DELETE FROM gm_main_display");
 assert.equal(await snap.read(db,c,36),null);
 }finally{await db.close();}
});test('25 language sets and comparable unit selection',()=>{
 const {rank,keys}=require('../services/main_candidates');
 const {markets}=require('../services/main_search_candidates.json');
 assert.equal(Object.keys(markets).length,25);
 for(const lang of Object.keys(markets))assert.ok(main.context({lang})&&new Set(markets[lang]).size>=10);
 const row=(name,qty,unit,value)=>({product_uid:name,product_name:name,words:keys(name),unit_base_qty:qty,unit_base_unit:unit,unit_price_value:value});
 assert.deepEqual(rank([row('사과 A',1,'kg',3000),row('사과 B',100,'g',400),row('사과 C',1,'l',10),row('사과가 쿵',1,'kg',1)],['사과'],main.comparableUnit),['사과 A','사과 B']);
});

test('search-shaped fallback belongs only to the active item and is never a stored search',()=>{
 const {fallbackSearchUrl,rankDetailUrl}=require('../services/GM_SEARCH_RANKER');
 const pid='10001',opt={productId:pid,itemId:'20000',vendorItemId:'30000'};
 const url=fallbackSearchUrl(pid,opt,'미니 약과, 1kg');
 const u=new URL(url),p=u.searchParams;
 assert.equal(u.pathname,'/vp/products/10001');
 assert.equal(p.get('itemId'),opt.itemId);
 assert.equal(p.get('vendorItemId'),opt.vendorItemId);
 assert.equal(p.get('q'),'미니 약과');
 assert.match(p.get('searchId'),/^[a-f0-9]{16}$/);
 assert.equal(p.get('sourceType'),'search');
 assert.deepEqual([...p.keys()],['itemId','vendorItemId','q','searchId','sourceType','rank','itemsCount','searchRank']);
 assert.equal(p.get('itemsCount'),'60');
 assert.equal(p.get('rank'),p.get('searchRank'));
 assert.match(p.get('rank'),/^(?:[1-9]|[1-5][0-9]|60)$/);
 assert.equal(rankDetailUrl({mall:'CPKR',pid,selectedOption:opt,productUrl:url}).rank,'CANONICAL');
 assert.equal(fallbackSearchUrl(pid,{...opt,disabled:true},'약과'),'');
 assert.equal(fallbackSearchUrl('90000',opt,'약과'),'');
 assert.equal(fallbackSearchUrl(pid,null,'약과'),'');
});
