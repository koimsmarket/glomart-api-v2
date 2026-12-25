'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const file=require.resolve('../routes/builder/ui_dictionary_auto'),routes={};
const ui=require('../services/multilingual/ui/ui_dictionary_v2');
const router={post:(p,...handlers)=>routes[p]=handlers.at(-1),use(){},get:(p,...handlers)=>routes[p]=handlers.at(-1)};
const loader=id=>id==='express'?{Router:()=>router,json:()=>{}}:id==='./core'?{dbFrom:req=>req.db}:id.endsWith('ui_dictionary_v2')?ui:id.endsWith('auto_publish')?{scheduleAutomation(){}}:id.startsWith('.')?{}:require(id);
new Function('require','module','fetch',fs.readFileSync(file,'utf8'))(loader,{},async(url,opt)=>({ok:opt.headers['X-GM-Life-Token']==='valid',json:async()=>({ok:true})}));
const capture='/api/gm/ui-dictionary/v2/runtime-capture';
async function call(path,db,body,token='valid'){
 const res={status(n){this.code=n;return this},json(data){this.data=data}};
 await routes[path]({db,body:{member_id:'derzon',source_app:'GUPPY',...body},get:k=>k==='X-GM-Life-Token'?token:''},res);
 return res;
}
function storage(old='기존 문구'){
 const pending=[],sqls=[],db={pending,sqls,connect:async()=>db,release(){},async query(sql,p){
 sqls.push(sql);let rows=[];
 if(sql.startsWith('SELECT gm_code,kr'))rows=[{gm_code:'GM_1234',kr:old}];
 if(sql.startsWith('SELECT kr FROM'))rows=[{kr:old}];
 if(sql.startsWith('SELECT gm_code,source_text'))rows=pending;
 if(sql.startsWith('INSERT INTO gm_ui_dictionary_pending')){
 const [gm_code,source_text_ko,previous_text_ko,page_name,source_file,source_locator,source_type,change_type]=p;
 pending.push({pending_id:pending.length+1,gm_code,source_text_ko,previous_text_ko,page_name,source_file,source_locator,source_type,change_type});rows=pending.slice(-1);
 }
 if(sql.startsWith('SELECT pending_id FROM gm_ui_dictionary_pending WHERE status='))rows=pending;
 if(sql.startsWith('SELECT * FROM gm_ui_dictionary_pending'))rows=pending.slice(0,1);
 return {rows,rowCount:rows.length};
 }};
 return db;
}
test('speech alternatives never enter pending; old entries are masked and blocked on both approval paths',async()=>{
 const locator='button.gmSttChoice:134',phrase='시험 → 시범 · 예시 문장 · confidence 0.86';
 for(const path of [capture,capture.replace('/v2/','/')]){
  const db=storage(),items=[['예시 문장',locator],[phrase,'button:134'],['원문 예시','div.gmSttOriginal'],['문장 직접 수정','button']].map(([text,locator])=>({text,locator,page:'/guppy/'}));
  assert.equal((await call(path,db,{items})).data.ok,true);
  assert.deepEqual(db.pending.map(p=>p.source_text_ko),['문장 직접 수정']);
 }
 for(const body of [{pending_ids:[1]},{auto_only:true}]){
  const db=storage();
  db.pending.push({pending_id:1,change_type:'NEW',source_type:'RUNTIME',source_file:'RUNTIME:GUPPY',source_locator:locator,source_text_ko:phrase,previous_text_ko:phrase,review_note:phrase});
  const prefix='/api/gm/builder/ui-dictionary-auto/';
  const list=(await call(prefix+'pending',db,{})).data;
  assert.equal(list.items[0].review_hold,'AUTHORED_CONVERSATION');
  assert.ok(!JSON.stringify(list).includes('예시 문장'));
  const result=await call(prefix+'approve',db,body);
  assert.equal(result.data.ok,true);
  assert.ok(!db.sqls.some(q=>/^(INSERT|UPDATE)/i.test(q.trim())));
 }
});
test('option counters are templates across batches and legacy review',async()=>{
 for(const path of [capture,capture.replace('/v2/','/')]){
  const db=storage(),item=text=>({text,locator:'button.gm-white-choice-row.gm-option-disabled:15',page:'/product/gm_detail.html'});
  for(const n of [15,25,10]){
   const res=await call(path,db,{source_app:'GLOMART',items:[item(n+'개 품절'),item(n+'개 묶음배송')]});
   assert.equal(res.data.ok,true);
  }
  assert.deepEqual(db.pending.map(p=>p.source_text_ko),['%d개 품절','%d개 묶음배송']);
  db.pending[0].source_text_ko='15개 품절';
  const list=await call('/api/gm/builder/ui-dictionary-auto/pending',db,{});
  assert.equal(list.data.items[0].source_text_ko,'%d개 품절');
  assert.equal(list.data.items[0].review_hold,'');
  await call(path,db,{source_app:'GLOMART',items:[item('30개 품절')]});
  assert.equal(db.pending.length,2);
 }
});
test('both endpoints require verified derzon before database access',async()=>{
 for(const path of [capture,capture.replace('/v2/','/')]){
 const db=storage();
 for(const token of ['','invalid'])assert.equal((await call(path,db,{},token)).code,403);
 assert.equal((await call(path,db,{member_id:'other'})).data.skipped,'NOT_DERZON');
 assert.equal(db.sqls.length,0);
 }
});
test('fixed defaults only, normalized duplicates within and across requests',async()=>{
 const db=storage(),items=[['포털','guppy-web-default'],['포털','guppy-web-default'],['가족·친구','guppy-record-default:family'],['내 폴더','guppy-web-default'],['내 대화','guppy-record-default:family'],['개인 이름','.gmFriendInfo'],['내 기록','.roomText'],['내 문서.pdf','button'],['기존 문구','button']].map(([text,locator])=>({text,locator,page:'/guppy/'}));
 for(let i=0;i<2;i++)assert.equal((await call(capture,db,{items})).data.ok,true);
 assert.deepEqual(db.pending.map(p=>p.source_text_ko),['포털','가족·친구']);
 assert.ok(db.sqls.some(s=>s.includes('pg_advisory_xact_lock')));
});
test('CHANGED deduplicates and requires fresh original before translation reset',async()=>{
 for(const stale of [true,false]){
 const db=storage(),items=[{text:'수정된 문구',gm_code:'GM_1234',locator:'button',page:'/guppy/'}];
 for(let i=0;i<2;i++)await call(capture,db,{items});
 assert.equal(db.pending.length,1);assert.equal(db.pending[0].change_type,'CHANGED');
 if(stale)db.pending[0].previous_text_ko='다른 원문';
 const r=await call('/api/gm/builder/ui-dictionary-auto/approve',db,{pending_ids:[1]});
 assert.equal(r.data.applied,stale?0:1);
 const updates=db.sqls.filter(s=>s.includes("translation_status='RECHECK'"));
 assert.equal(updates.length,stale?0:1);
 if(!stale)assert.ok(ui.FOREIGN.every(l=>updates[0].includes(l+"=''")));
 }
});

test('late old cell does not block valid new translation',async()=>{
 const db=storage(),items=['과거 문구','기존 문구'].map((kr,i)=>({gm_code:'GM_1234',lang:i?'en':'fr',kr,value:'translated'}));
 let result;
 await router.runUpload({db,body:{items}},{set(){return this},json(x){result=x}});
 assert.equal(result.stale,1);assert.equal(result.saved,1);
 assert.ok(!db.sqls.some(s=>s.includes('SET fr=')));
});
test('25 local JSON packs, changed source invalidates prepared draft',async t=>{
 const dir=fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(),'guppy-test-'));
 const prior=process.env.GM_UI_AUTO_PACK_ROOT;
 process.env.GM_UI_AUTO_PACK_ROOT=dir;
 t.after(()=>{if(prior===undefined)delete process.env.GM_UI_AUTO_PACK_ROOT;else process.env.GM_UI_AUTO_PACK_ROOT=prior;fs.rmSync(dir,{recursive:true,force:true})});
 const pub=require('../services/multilingual/ui/ui_dictionary_auto_publish');
 const row={gm_code:'GM_1000',kr:'포털',...Object.fromEntries(ui.FOREIGN.map(l=>[l,'portal-'+l]))};
 const db={query:async sql=>({rows:sql.includes('FROM gm_ui_dictionary')?[row]:[]})};
 await pub.prepareDraft(db);row.kr='검색';
 assert.equal((await pub.publishPreparedByAdmin(db)).error,'UI_JSON_SOURCE_CHANGED_REPREPARE_REQUIRED');
 row.kr='포털';const result=await pub.publishPreparedByAdmin(db);
 assert.ok(result.ready);assert.equal(pub.LANGS.length,25);
 for(const lang of pub.LANGS){
 const pack=require('../services/pack_storage').read(require('node:path').join(dir,result.version,lang+'.json'));
 assert.equal(pack.items[0].value,row[lang]);
 }
});

test('simultaneous requests share a pending candidate after transaction lock',async()=>{
 const db=storage(),query=db.query;let tail=Promise.resolve();
 db.connect=async()=>{let unlock;return {release(){},async query(sql,p){
 if(sql.includes('pg_advisory_xact_lock')){const prev=tail;tail=new Promise(resolve=>{unlock=resolve});await prev;}
 if(sql==='COMMIT'||sql==='ROLLBACK')unlock();
 return query(sql,p);
 }}};
 const items=['포털','즐겨찾기','동영상','뉴스','방송','교육','스포츠','일반 웹','KBS 뉴스','MBC 뉴스','SBS 뉴스'].map(text=>({text,locator:'guppy-web-default',page:'/guppy/'}));
 const replies=await Promise.all([call(capture,db,{items}),call(capture,db,{items})]);
 assert.equal(replies[1].data.stats.reused,11);
 assert.equal(db.pending.length,11);
});

test('personal ledger only accepts fixed labels once; no amounts, recipients or raw ledger rows',async()=>{
 const db=storage(),items=[['선물','title'],['잔액','balance'],['받는 사람','peer'],['선물 받음','title'],['잔액 1,000 G','balance'],['개인 이름','peer'],['선물','peer'],['보낸 사람','peer'],['잔액 확인 필요','balance']].map(([text,k])=>({text,locator:'gpay-ledger:'+k,page:'/guppy/',source_app:'GUPPY',source_surface:'GPAY'}));
 items.push({text:'고객 이름',locator:'.gmLedgerRow header b',page:'/guppy/',source_app:'GUPPY'});
 for(let i=0;i<2;i++)assert.equal((await call(capture,db,{items})).data.ok,true);
 assert.deepEqual(db.pending.map(p=>p.source_text_ko),['선물','잔액','받는 사람','선물 받음','보낸 사람','잔액 확인 필요']);
});

test('message body and live values are never queued, but static controls and templates are',async()=>{
 for(const path of [capture,capture.replace('/v2/','/')]){
 const db=storage();
 const items=[['대화 본문','div.gmDirectLongPart:161'],['대화 내용','.gmDirectLongContent'],['다운로드 중 57%','button'],['더보기 · 현재 24개','id:gmSearchMoreBtn'],['ko 언어팩 삭제','button'],['미설치 6개 전체 다운로드','button'],['전체 복사','button'],['%d명 선택','.gmGroupSheet'],['8개 언어 엔진·모델','span'],['직장·업무','.gmRecordDefaultCategory'],['개인 분류','.gmRecordDefaultCategory']].map(([text,locator])=>({text,locator,page:'/guppy/'}));
 await call(path,db,{items});
 assert.deepEqual(db.pending.map(r=>r.source_text_ko),['전체 복사','%d명 선택','8개 언어 엔진·모델','직장·업무']);
 }
});
test('legacy pending rows blocked on list, selected approval and bulk approval',async()=>{
 const prefix='/api/gm/builder/ui-dictionary-auto/';
 for(const [app,text,locator,reason] of [
 ['GUPPY','대화 내용','div.gmDirectLongPart:1','AUTHORED_CONVERSATION'],
 ['GLOMART','더보기 · 현재 90개','id:gmSearchMoreBtn','UI_VARIABLE_INSTANCE'],
 ['GLOMART','상품검색','h2','ALREADY_IN_DICTIONARY']]){
 const db=storage('상품 검색');
 db.pending.push({pending_id:1,source_text_ko:text,source_locator:locator,source_file:'RUNTIME:'+app,source_type:'RUNTIME',change_type:'NEW'});
 const item=(await call(prefix+'pending',db,{})).data.items[0];
 assert.equal(item.review_hold,reason);
 if(reason==='AUTHORED_CONVERSATION')assert.equal(item.source_text_ko,'');
 for(const auto_only of [true,false]){
 const r=await call(prefix+'approve',db,{pending_ids:[1],auto_only});
 assert.equal(r.data.applied,0);assert.equal(r.data.skipped[0].reason,reason);
 }
 assert.ok(!db.sqls.some(s=>/^(INSERT|UPDATE|DELETE)/.test(s)));
 }
});
test('collect fixed Wi-Fi pack guidance once while filtering live device and language states',async()=>{
 const db=storage();
 const labels=[
  '현재 언어의 ML Kit 언어팩만 다운로드합니다. Wi-Fi 사용을 권장합니다',
  '해당 언어에 필요한 공통 경량 모델 파일을 다운로드합니다. 파일 다운로드 완료는 번역 엔진 준비 완료를 뜻하지 않습니다. Wi-Fi 사용을 권장합니다',
  '설치된 모델 제외 · 중국어 간체/번체는 한 번만 다운로드 · Wi-Fi 권장'
 ];
 const items=labels.concat(['Wi-Fi 연결 중 en-vi 번역','Wi-Fi 연결 Android 31','번역 ko ↔ en','Wi-Fi 연결 test@example.org']).map(text=>({text:text+'.',page:'/',locator:'span:lang-pack-fixed'}));
 for(let i=0;i<2;i++)assert.equal((await call(capture,db,{source_app:'GLOMART',items})).data.ok,true);
 assert.deepEqual(db.pending.map(p=>p.source_text_ko),labels);
});
