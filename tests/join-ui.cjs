const {chromium}=require('playwright'),fs=require('fs'),assert=require('node:assert/strict'),path=require('path');
const life=process.argv[2],mobile=process.argv[3];
const client=fs.readFileSync(path.join(life,'GM_SIGNUP_CHECK.js'),'utf8');
const template=fs.readFileSync(mobile,'utf8');
assert(template.replace(/\r\n/g,'\n').includes(client.replace(/\r\n/g,'\n')));
const fixed=client.match(/var emailConflict="([^"]+)"/)[1];
assert(!client.includes('var alternate='));
const home=fs.readFileSync(path.join(life,'index.html'),'utf8');
const label=home.match(/<span hidden id="gmSignupEmailConflict".*?<\/span>/)[0];
assert(label.includes('data-gm-ui-capture')&&label.includes('>'+fixed+'</span>'));
const mock='<html lang="ko"><form id="joinForm"><table><tr class="idCheck"><td><input name="member_id"><button type="button" class="btnBasic" disabled onclick="window.ids++">ID</button></td></tr><tr class="emailCheck"><td><input name="email1"><p id="msg"></p></td></tr></table><button id="gmJoinSubmit" type="button" disabled onclick="window.joins++">Join</button></form><script>window.ids=0;window.joins=0;</script><script>'+client+'</script>';
(async()=>{const b=await chromium.launch({executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',headless:true});
try{
for(const guppy of [false,true]){
 const p=await b.newPage({viewport:{width:360,height:740}});
 const errors=[];p.on('pageerror',e=>errors.push(e.message));p.setDefaultTimeout(4000);
 const calls=[];let reject='',hold=null;
 await p.addInitScript(()=>{window.device_lang='ko-KR'});
 await p.route('**/*',async r=>{
 const url=new URL(r.request().url());
 if(url.pathname==='/api/gm/signup/check'){
  const body=r.request().postDataJSON();calls.push(body);
  assert(Object.keys(body).every(k=>['check','id','email','scope'].includes(k)));
  const available={id:reject!=='id',email:reject!=='email'};
  if(hold)await new Promise(done=>{hold=done});
  return r.fulfill({status:reject==='network'?503:200,json:{ok:true,scope:body.scope,available}});
 }
 if(url.pathname==='/join')return r.fulfill({contentType:'text/html; charset=utf-8',body:guppy?fs.readFileSync(path.join(life,'login.html'),'utf8'):mock});
 if(url.pathname.endsWith('.js')||url.pathname.endsWith('.css'))return r.fulfill({path:path.join(life,url.pathname.slice('/guppy/'.length))});
 return r.abort();
 });
 await p.goto('https://m.glomart.kr/join?mode=join');
 const id=guppy?'#joinId':'[name=member_id]',email=guppy?'#joinEmail':'[name=email1]',dup=guppy?'#checkIdBoth':'.btnBasic',submit=guppy?'#checkJoin':'#gmJoinSubmit';
 console.log('ready',guppy,errors,await p.locator('[role=status]').count());const stats=p.locator('[role=status]');
 async function expect(i,txt){await p.waitForFunction(([n,t])=>document.querySelectorAll('[role=status]')[n].textContent.includes(t),[i,txt])}
 await p.fill(id,'test88');reject='id';await p.click(dup);await expect(0,'등록');
 reject='';await p.click(dup);await expect(0,'사용 가능');
 reject='email';await p.fill(email,'nobody@example.com');await p.locator(email).blur();await expect(1,'다른 이메일');
 reject='';
 if(!guppy){
   await p.evaluate(()=>document.querySelector('#msg').textContent='이미 사용중인 이메일입니다.');
   await p.click(submit);await expect(1,'다른 이메일');
   assert.equal(await p.evaluate(()=>window.joins),0);
 }
 await p.fill(email,'other@example.com');await p.locator(email).blur();await expect(1,'사용 가능');
 assert.equal(await p.inputValue(id),'test88');
 if(guppy){await p.fill('#joinName','Sample');await p.fill('#joinPw','Dw9!mkVs');await p.fill('#joinPw2','Dw9!mkVs');await p.check('#acceptTerms')}
 reject='email';await p.click(submit);await expect(1,'다른 이메일');assert.equal(calls.at(-1).check,'both');
 reject='network';await p.click(submit);await expect(0,'다시');
 if(!guppy)assert.equal(await p.evaluate(()=>window.joins),0);
 reject='';hold=true;await p.click(submit);await expect(1,'확인 중');
 await p.fill(id,'test89');assert.equal(typeof hold,'function');hold();hold=null;await expect(1,'사용 가능');
 assert.equal(await stats.nth(0).textContent(),'');
 if(!guppy)assert.equal(await p.evaluate(()=>window.joins),0);
 await p.click(submit);await expect(0,'사용 가능');
 assert.deepEqual(calls.at(-1),{check:'both',id:'test89',email:'other@example.com',...(guppy?{scope:'guppy-glomart'}:{})});
 if(guppy)assert.match(await p.textContent('#joinMsg'),/완료/);
 else assert.deepEqual(await p.evaluate(()=>[window.ids,window.joins]),[1,1]);
 assert.deepEqual(errors,[]);console.log('PASS',guppy?'Guppy':'Glomart fixture',calls.map(c=>c.check));await p.close();
}
const page=await b.newPage();
await page.addInitScript(()=>{window.device_lang='en-US'});
const version='gm_v2_261219_1200';
await page.route('**/*',async r=>{
 const url=new URL(r.request().url()),p=url.pathname;
 if(p==='/join')return r.fulfill({contentType:'text/html; charset=utf-8',body:fs.readFileSync(path.join(life,'login.html'),'utf8')});
 if(p==='/guppy/index.html')return r.fulfill({contentType:'text/html; charset=utf-8',body:'<body>'+label+'<input value="test@example.com"></body>'});
 if(p.startsWith('/guppy/')&&(p.endsWith('.js')||p.endsWith('.css')))return r.fulfill({path:path.join(life,p.slice(7))});
 if(p==='/api/gm/signup/check')return r.fulfill({json:{ok:true,available:{email:false}}});
 if(p.endsWith('/auto/meta'))return r.fulfill({json:{ready:true,ok:true,version}});
 if(p.endsWith('/en/'+version+'.json'))return r.fulfill({json:{version,lang:'en',items:[{dict_key:'GM_9999',source_text:fixed,value:'TEST_PACK_VALUE'}]}});
 return r.abort();
});
await page.goto('https://m.glomart.kr/join?mode=join');
await page.fill('#joinEmail','test@example.com');await page.locator('#joinEmail').blur();
await page.waitForFunction(()=>document.querySelector('[data-gm-ui-capture]')?.textContent==='TEST_PACK_VALUE',null,{timeout:4000});
await page.fill('#joinEmail','changed@example.com');
assert.equal(await page.locator('[data-gm-ui-capture]').count(),0);
await page.evaluate(()=>{
  delete window.Patch_Dic_en;
  window.GM_UI_JSON_PACK_V003.ensure=()=>new Promise(done=>{window.finishPack=done});
});
await page.locator('#joinEmail').blur();
await page.waitForFunction(()=>!!window.finishPack,null,{timeout:4000});
await page.fill('#joinEmail','new@example.com');
await page.evaluate(source=>{
 window.Patch_Dic_en=[['GM_9999',source,'STALE_MESSAGE']];
 window.finishPack();
},fixed);
assert.equal(await page.locator('[role=status]').nth(1).textContent(),'');
console.log('PASS dictionary pack, reset and delayed response');
await page.goto('https://fixture.invalid/guppy/index.html');
const runtime=fs.readFileSync(path.join(life,'lang/GM_PATCH_RUNTIME.js'),'utf8');
await page.addScriptTag({content:runtime.replace('function collectUiCaptureItems(root){','window.collectTest=collectUiCaptureItems;function collectUiCaptureItems(root){')});
const captured=await page.evaluate(()=>{
 const scan=()=>window.collectTest(document.body).map(x=>x.text);
 const guest=scan();
 window.GM_GUPPY_LAYOUT={state:{auth:'LOGGED_IN',authMember:'derzon'}};
 window.AndroidGM={gmLifeToken:()=>'test-fixture-only'};
 return [guest,scan(),scan()];
});
assert.deepEqual(captured,[[],[fixed],[]]);
console.log('PASS admin collection and deduplication');
}finally{await b.close()}})()