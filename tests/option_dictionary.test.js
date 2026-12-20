'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const {extract,collect,control,busy}=require('../services/product/option_dictionary');
test('yield when connections are scarce',()=>{
  assert.ok(busy({__gmSearchPriorityActive:true}));
  assert.ok(busy({__gmSearchPriorityQuietUntil:Date.now()+5000}));
  assert.ok(busy({waitingCount:0,idleCount:1,totalCount:10,options:{max:10}}));
  assert.ok(busy({waitingCount:1}));
  assert.ok(busy({waitingCount:0,idleCount:0,totalCount:9,options:{max:10}}));
  assert.ok(!busy({waitingCount:0,idleCount:4,totalCount:7,options:{max:10}}));
});
function parse(original,en,extra={}){
  return extract({mall:'CPKR',code:'a',key:'1_2',pid:'1',vid:'2',copies:1,active:true,
    original,translation:{ko:original,en,...extra}});
}
test('comma fragments, repeated counts, mixed labels, no Latin-only phrases',()=>{
  const items=parse('500g, 2개, 검정색, 검정색，500g x 1개','500g, 2 pcs, Black, Black, 500g x 1 pc');
  assert.deepEqual(items.map(i=>i.phrase),['%d개','검정색','500g x 1개']);
  assert.equal(items[0].translations.en,'%d pcs');
  assert.equal(parse('1,000개, 블랙','1,000 pcs, Black')[0].translations.en,'%d pcs');
  assert.deepEqual(parse('500g, XL, 12','500g, XL, 12'),[]);
});
test('unsafe pairings never generate votes',()=>{
  for(const [value,extra] of [['Black'],['Black, 3 pcs'],['Black, 2 pcs',{ko:'이전'}],
    ['Black, 2 pcs',{translation_review_status:{en:'RETRY'}}],['Black, 2 pcs',{translation_source:{en:'OFF'}}]]){
    assert.ok(parse('검정, 2개',value,extra).every(x=>!x.translations.en));
  }
});
test('migration, seed, incremental updates, long labels and conflicts',{skip:!process.env.PGLITE_MODULE},async()=>{
  const {PGlite}=require(process.env.PGLITE_MODULE);
  const db=new PGlite();
  try{
    await db.exec(`CREATE TABLE gm_scan_changes(kind text,mall text,key text,saved boolean);
      CREATE TABLE gm_product_option(mall_code text,product_id text,vendor_item_id text,pi_ii_vi text,
        active_yn text,option_display_name text,option_name text);
      CREATE INDEX gm_scan_option_lookup ON gm_product_option(mall_code,(product_id||'_'||coalesce(vendor_item_id,'')));
      CREATE TABLE gm_option_translation(mall_code text,pi_vi text,ko text,en text,PRIMARY KEY(mall_code,pi_vi));
      INSERT INTO gm_product_option VALUES ('CPKR','1','a','x','Y','검정, 2개',NULL),
        ('ALKR','1','a','y','Y','','검정, 3개'),('CPKR','2','a','z','Y',repeat('한',3500),NULL);
      INSERT INTO gm_option_translation VALUES ('CPKR','1_a','검정, 2개','Black, 2 pcs'),
        ('ALKR','1_a','검정, 3개','Dark, 3 pcs');`);
    const sql=fs.readFileSync(require.resolve('../migrations/157_gm_option_dictionary.sql'),'utf8');
    // In-memory PGlite runs fixtures in template1. Production retains the postgres guard.
    await db.exec(sql.replace("current_database()<>'postgres'","current_database()<>'template1'"));
    assert.equal((await collect(db)).paused,true);
    assert.equal((await control(db,'start')).enabled,true);
    assert.equal((await collect(db)).added,3);
    assert.equal(Number((await control(db,'status')).added),3);
    const statuses=async()=> (await db.query("SELECT status FROM gm_option_dictionary_status WHERE phrase='검정'")).rows[0].status;
    assert.equal(await statuses(),'CANDIDATE');
    const votes=async()=> (await db.query("SELECT status FROM gm_option_dictionary_votes WHERE phrase='검정'")).rows;
    assert.deepEqual(await votes(),[{status:'CONFLICT'},{status:'CONFLICT'}]);
    const notify="INSERT INTO gm_scan_changes VALUES('OPTION','CPKR','1_a',true),('OPTION','CPKR','1_a',false),('PRODUCT','CPKR','1_a',false)";
    await db.exec("UPDATE gm_option_translation SET en='Dark, 2 pcs' WHERE mall_code='CPKR';"+notify);
    await control(db,'stop');
    assert.equal((await collect(db)).paused,true);
    assert.equal((await control(db,'status')).pending,true);
    await control(db,'start');
    assert.deepEqual(await collect(db),{processed:2,added:0});
    assert.deepEqual(await votes(),[{status:'CANDIDATE'}]);
    await db.exec("UPDATE gm_product_option SET option_display_name='빨강, 2개' WHERE pi_ii_vi='x';"+notify);
    assert.equal((await collect(db)).added,1);
    assert.equal(await statuses(),'PENDING');
    await db.exec("DELETE FROM gm_product_option WHERE mall_code='ALKR'; INSERT INTO gm_scan_changes VALUES('OPTION','ALKR','1_a',false)");
    await collect(db);
    assert.equal(await statuses(),'INACTIVE');
    assert.equal((await collect(db)).processed,0);
  }finally{await db.close();}
});
