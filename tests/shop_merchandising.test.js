'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const {manage,boosts,normalize}=require('../services/shop_merchandising');
const {shopBonus}=require('../services/GM_SEARCH_RANKER');
test('keyword match and stable boost',()=>{
 assert.equal(normalize('  ＡB   C '),'ab c');
 assert.equal(normalize('a'.repeat(81)),'');
 assert.ok(shopBonus()>0);
 assert.equal(shopBonus(365*86400),shopBonus());
});
test('agency isolation, display swap, visibility and keyword lifetime',{skip:!process.env.GM_PGLITE},async()=>{
 const {PGlite}=require(process.env.GM_PGLITE);
 const db=new PGlite();
 try{
 for(const name of ['158_gm_main','159_shop_keyword','159_shop_keyword'])await db.exec(fs.readFileSync('migrations/'+name+'.sql','utf8'));
 await db.exec(`create table gm_product(product_uid text,product_id text,product_name text,normal_price int,mall_code text,sale_status text,soldout_yn text,last_seen_at timestamp,thumb_origin_url text,item_id text,vendor_item_id text);
 insert into gm_product select 'u'||i,(12000+i)::text,'p'||i,300,'CPKR','active','N',now(),'https://img','22222','33333' from generate_series(1,3)i;
 create table gm_smartfit_template(template_id bigint,template_title_source text,template_title_ko text,visibility text,is_active text,is_deleted text,search_visible text);
 insert into gm_smartfit_template values (1,'abc',null,'public','T','F','T'),(2,'def',null,'private','T','F','T');`);
 const pool={connect:async()=>({query:db.query.bind(db),release(){}}),query:db.query.bind(db)};
 const shop='AG000001',keyword='a b';
 const act=(kind,action='list',uid,position,more={})=>manage(pool,{kind,shop,keyword,action,uid,position,...more});
 const rec='recommended';
 assert.equal((await act(rec,'search',null,null,{term:'p'})).length,3);
 await act(rec,'put','u1',1);await act(rec,'put','u2',2);
 assert.equal(await act(rec,'put','u3',2),null);
 assert.equal(await act('new','put','u2',3),null);
 await act(rec,'put','u2',1);
 assert.deepEqual((await act(rec)).map(x=>x.uid),['u2','u1']);
 assert.equal((await act(rec,'list',null,null,{shop:'AG000002'})).length,0);
 await act('new','put','u3',4);assert.equal((await act('new'))[0].position,4);
 assert.equal(await act('smartfit','put','2'),null);
 await act('smartfit','put','1');await act('product','put','u1');
 assert.equal((await act('product'))[0].title,'p1');
 assert.equal((await act('smartfit'))[0].title,'abc');
 assert.equal((await boosts(db,{shop,keyword:'A  B'})).items.length,2);
 assert.equal((await boosts(db,{shop,keyword:'a'})).items.length,0);
 assert.equal((await boosts(db,{shop:'AG000002',keyword})).items.length,0);
 await db.exec("update gm_shop_keyword_boost set created_at=now()-interval '1 year'");
 await act('product','remove','12001');
 assert.equal((await boosts(db,{shop,keyword})).items.length,1);
 await act('product','put','u1');
 assert.equal((await boosts(db,{shop,keyword})).items.length,2);
 }finally{await db.close();}
});
