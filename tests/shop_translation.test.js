'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const service=require('../services/shop_translation');
const {readFileSync}=require('node:fs');
const crypto=require('node:crypto');
test('role/device selection is paired and cannot grant dispatch or admin',()=>{
 for(const [devices,roles,expected] of [[[],[],true],[['mobile','pc'],['dynamic','fill'],true],
 [['mobile'],[],false],[[],['fill'],false],[['pc'],['admin'],false],[['pc','pc'],['fill'],false],
 [['pc'],['dispatch'],false]])assert.equal(service.validConfig({devices,roles}),expected);
});
test('presence is separate from actual work and times out',()=>{
 const row={worker:'w',expires:999999,seen:1,state:'idle'};
 assert.equal(service.status({},5),'미연결');
 assert.equal(service.status(row,5),'작업 대기');
 assert.equal(service.status({...row,state:'fill'},5),'누적 번역 중');
 assert.equal(service.status({...row,state:'dynamic'},5),'Dynamic 번역 중');
 assert.equal(service.status(row,90002),'연결 끊김');
 assert.equal(service.status(row,999999),'인증 만료');
});
test('isolated PostgreSQL business and translation flow',{skip:!process.env.SHOP_TEST_PGLITE},async t=>{
 const {PGlite}=require(process.env.SHOP_TEST_PGLITE);
 const pg=new PGlite();
 t.after(()=>pg.close());
 const pool={connect:async()=>pool,release(){},async query(sql,args){
  const r=await pg.query(sql,args);return {...r,rowCount:r.rows.length||r.affectedRows};
 }};
 await pg.exec('CREATE TABLE gm_member(member_id text PRIMARY KEY,password_hash text);CREATE TABLE gm_shop_seller_terms(shop text,seller_id text,seller_kind text,effective_at timestamptz);');
 const schema=readFileSync(require.resolve('../migrations/170_shop_translation.sql'),'utf8');
 await pg.exec(schema);await pg.exec(schema);
 await pg.exec('CREATE TABLE gm_dispatch_session(member_id text,browser_hash text,login_at timestamptz);CREATE TABLE gm_dispatch_profile(member_id text,browser_hash text,pc text,enabled boolean);');
 await pg.exec(readFileSync(require.resolve('../migrations/220_business_access.sql'),'utf8'));
 const salt=crypto.randomBytes(16).toString('hex');
 const pass=crypto.randomUUID();
 const hash='pbkdf2_sha512$100000$'+salt+'$'+crypto.pbkdf2Sync(pass,salt,100000,64,'sha512').toString('hex');
 await pool.query("insert into gm_member values('test',$1)",[hash]);
 await pg.exec("insert into gm_shop_seller_terms values('AG000001','test','business',now()),('AG000002','other','individual',now());insert into gm_shop_translation_scan(lang) values('vi')");
 const Module=require('node:module'),original=Module._load;
 let route;
 await pg.exec(readFileSync(require.resolve('../migrations/152_gm_dynamic_translation.sql'),'utf8'));
 await pg.exec('CREATE TABLE gm_product(mall_code text, product_id text,product_name text);CREATE TABLE gm_product_translation(mall_code text,product_id text,ko text,vi text,translation_source jsonb,translation_engines jsonb,translation_status text,source_lang text,PRIMARY KEY(mall_code,product_id))');
 await pg.exec(`CREATE TABLE gm_runtime_config(config_key text primary key,config_value text,value_type text,category text,mode text,enabled boolean,description text,updated_at timestamptz);
 CREATE TABLE gm_scan_control(last_full timestamptz);
 CREATE TABLE gm_option_translation(mall_code text,pi_vi text,vi text);
 INSERT INTO gm_scan_control VALUES(now());
 CREATE TABLE gm_builder_missing(kind text,mall_code text,source_id text,code text,original text,registered_at timestamp,translation_code text,langs text[]);
 INSERT INTO gm_product VALUES('CPKR','real','상품');
 INSERT INTO gm_builder_missing VALUES('PRODUCT','CPKR','real','real','상품',now()-interval '1 hour','real',ARRAY['vi']);`);
 try{
  Module._load=function(id,...rest){
   if(id==='express')return {Router:()=>({post:(_,fn)=>{route=fn;}})};
   if(id==='./admin_session_gate')return {valid:r=>r.admin,sameOrigin:()=>true};
   return original.call(this,id,...rest);
  };
  require('../routes/shop_translation');
 }finally{Module._load=original;}
 async function call(action,body={},cookie='',admin=false){
  const res={code:200,set(){},cookie(n,v){this.key=n+'='+v;},clearCookie(){},status(s){this.code=s;return this;},json(data){return {...data,code:this.code,key:this.key};}};
  return route({app:{locals:{pool}},params:{action},body,headers:{cookie},get:()=>cookie.includes('gmd_session')?'mobile':'',is:()=>true,admin},res);
 }
 const config={member:'test',shop:'AG000001',roles:['dynamic','fill'],devices:['pc','mobile']};
 assert.equal((await call('configure',config)).code,403);
 assert.equal((await call('configure',{...config,member:'other'},'',true)).code,400);
 assert.equal((await call('configure',config,'',true)).shops.length,1);
 const login=device=>call('login',{member:'test',password:pass,device,consent:true});
 const sid='1'.repeat(64),browser='2'.repeat(64),cookies='__Host-gmd_session='+sid+'; __Host-gmd_browser='+browser;
 const hashMobile=s=>crypto.createHash('sha256').update(s).digest('hex');
 await pg.exec(`ALTER TABLE gm_dispatch_session ADD digest text, ADD grant_version timestamptz;
 CREATE TABLE gm_dispatch_grant(member_id text,shop text,enabled boolean,changed_at timestamptz);
 INSERT INTO gm_dispatch_grant VALUES('test','AG000001',true,now());
 INSERT INTO gm_dispatch_session VALUES('test','${hashMobile(browser)}',now(),'${hashMobile(sid)}',now());`);
 await require('../services/business_devices').register(pool,'test',hashMobile(browser),'모바일');
 assert.equal((await call('info',{},cookies+'0')).code,401);
 assert.equal((await call('info',{},cookies)).device,'mobile');
 assert.equal((await call('info',{},cookies)).code,200);
 await pg.exec(`INSERT INTO gm_product SELECT 'CPKR',i::text,'상품 '||i FROM generate_series(101,160) i;
 INSERT INTO gm_dynamic_translation_job(type,mall_code,code,source_text,lang,priority)
 SELECT 'PRODUCT','CPKR',product_id,product_name,'vi',1 FROM gm_product WHERE product_id<>'real';`);
 const batch=(await call('next',{batch:true},cookies)).tasks;
 assert.equal(batch.length,60);
 const results=batch.map(({id,token,text})=>({id,token,text:text.replace('상품','sản phẩm')}));
 const submit=rows=>call('save',{kind:'dynamic',results:rows},cookies);
 assert.equal((await submit([results[0],results[0]])).code,400);
 let queries=0;
 const query=pool.query;
 pool.query=async(...args)=>{queries++;return query(...args);};
 assert.equal((await submit(results)).saved,60);
 pool.query=query;
 assert.ok(queries<25,'batched query count '+queries);
 t.diagnostic('60 title save including session and counters: '+queries+' queries');
 assert.equal((await pg.query("SELECT count(*)::int n FROM gm_product_translation WHERE vi='sản phẩm '||product_id AND translation_engines->>'vi'='G'")).rows[0].n,60);
 assert.equal((await submit(results)).code,409);
 assert.equal((await pg.query("SELECT * FROM gm_shop_translator WHERE next_poll IS NULL AND dynamic_saved=60")).rows.length,1);
 await pg.exec(`UPDATE gm_product SET product_name=repeat('가',100) WHERE product_id<>'real';
 UPDATE gm_dynamic_translation_job SET state='waiting',source_text=repeat('가',100),result=NULL;`);
 const longBatch=(await call('next',{batch:true},cookies)).tasks;
 assert.equal(longBatch.length,37);
 await pg.exec("DELETE FROM gm_product_translation");
 const changed=longBatch[0], protectedTask=longBatch[1];
 await pg.query("UPDATE gm_product SET product_name='변경' WHERE product_id=(SELECT code FROM gm_dynamic_translation_job WHERE id=$1)",[changed.id]);
 await pg.query(`INSERT INTO gm_product_translation(mall_code,product_id,ko,vi,translation_source,translation_engines)
 SELECT 'CPKR',code,source_text,'verified','{"vi":"ON"}','{"vi":"G"}' FROM gm_dynamic_translation_job WHERE id=$1`,[protectedTask.id]);
 assert.equal((await submit(longBatch.map(({id,token})=>({id,token,text:'new title'})))).saved,36);
 assert.equal((await pg.query("SELECT state FROM gm_dynamic_translation_job WHERE id=$1",[changed.id])).rows[0].state,'failed');
 assert.equal((await pg.query("SELECT result FROM gm_dynamic_translation_job WHERE id=$1",[protectedTask.id])).rows[0].result,'verified');
 await pg.exec("DELETE FROM gm_dynamic_translation_job; DELETE FROM gm_product_translation; DELETE FROM gm_product WHERE product_id<>'real'");
 await pg.exec("UPDATE gm_biz_device SET blocked=true; UPDATE gm_builder_missing SET registered_at=now()-interval '1 hour'");
 assert.equal((await call('next',{},cookies)).code,403);
 await pg.exec("UPDATE gm_biz_device SET blocked=false; DELETE FROM gm_shop_translator");
 const pc=await login('pc'),mobile=await login('mobile');
 assert.ok(pc.key&&mobile.key);
 await pg.exec("UPDATE gm_shop_translator SET cookie_refreshed_at=now()-interval '5 years' WHERE device='pc'");
 assert.equal((await call('info',{},pc.key)).key,pc.key);
 assert.equal((await call('info',{},pc.key)).key,undefined);
 assert.equal((await pg.query("SELECT count(*)::int AS n FROM gm_shop_translator WHERE isfinite(expires)")).rows[0].n,0);
 assert.equal((await call('list',{},pc.key)).code,403);
 const {task}=await call('next',{},pc.key);
 assert.equal(task.text,'상품');
 assert.ok(!(await call('next',{},mobile.key)).task);
 const body={...task,text:'sản phẩm',code:'fake',lang:'en'};
 assert.equal((await call('save',body,mobile.key)).code,409);
 assert.equal((await call('save',body,pc.key)).saved,1);
 assert.equal((await pg.query("SELECT vi FROM gm_product_translation WHERE product_id='real'")).rows[0].vi,'sản phẩm');
 assert.equal((await call('save',body,pc.key)).code,409);
 assert.equal(Number((await call('list',{},'',true)).shops[0].connections.find(d=>d.device==='pc').saved),1);
 await pg.exec("INSERT INTO gm_product VALUES('CPKR','11','우유'); INSERT INTO gm_dynamic_translation_job(type,mall_code,code,source_text,lang,priority) VALUES('PRODUCT','CPKR','11','우유','vi',1);UPDATE gm_shop_translator SET next_poll=NULL");
 const live=(await call('next',{},mobile.key)).task;
 assert.equal(live.kind,'dynamic');assert.equal(live.text,'우유');
 const dynamic=require('../services/product/dynamic_translation');
 const workerId=crypto.randomUUID();
 // HQ cannot claim the shop's live lease.
 assert.equal((await dynamic.claimCatalog(pool,workerId)).tasks.length,0);
 assert.equal((await call('save',{...live,text:'sữa'},pc.key)).code,409);
 assert.equal((await call('save',{...live,text:'sữa'},mobile.key)).saved,1);
 assert.equal((await pg.query("SELECT vi FROM gm_product_translation WHERE product_id='11'")).rows[0].vi,'sữa');
 const devices=(await call('list',{},'',true)).shops[0].connections;
 assert.ok(devices.every(d=>d.fill.checked&&d.dynamic.checked));
 assert.equal(Number(devices.find(d=>d.device==='pc').fill.saved),1);
 assert.equal(Number(devices.find(d=>d.device==='mobile').dynamic.saved),1);
 await login('pc');assert.equal((await call('info',{},pc.key)).code,401);
 assert.equal((await call('info',{},mobile.key)).code,200);
 await call('configure',{...config,roles:[],devices:[]},'',true);
 assert.equal((await call('info',{},mobile.key)).code,401);
 assert.equal((await login('mobile')).code,401);
 // No shop devices connected. Exercise the actual HQ claim and completion path.
 await pg.exec("INSERT INTO gm_product VALUES('CPKR','12','염색약'); INSERT INTO gm_dynamic_translation_job(type,mall_code,code,source_text,lang,priority) VALUES('PRODUCT','CPKR','12','염색약','vi',1)");
 const hq=(await dynamic.claim(pool,{workerId,count:10})).tasks[0];
 assert.equal(hq.text,'염색약');
 assert.equal((await dynamic.settle(pool,{workerId,id:hq.id,token:hq.token,text:'thuốc nhuộm tóc'})).completed,true);
 assert.equal((await pg.query("SELECT vi FROM gm_product_translation WHERE product_id='12'")).rows[0].vi,'thuốc nhuộm tóc');
});
