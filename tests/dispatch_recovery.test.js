'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const root='auto-order-client/pc-runner/manual/extension/';
const source=name=>fs.readFileSync(root+name+'.js','utf8');
const home='https://www.coupang.com/';
test('logged in without ID, mismatched ID and expired are distinct',()=>{
 const links=[],ids=[];
 const c=vm.createContext({URL,location:new URL(home),getComputedStyle:()=>({}),document:{querySelectorAll:s=>s==='a[href]'?links:ids}});
 vm.runInContext(source('recovery'),c);
 const session=()=>c.coupangSession('shop');
 const visible={getClientRects:()=>[1]};
 assert.equal(session(),'unknown');
 links.push({...visible,innerText:'로그인',href:'https://login.coupang.com/login/login.pang'});
 assert.equal(session(),'expired');
 links[0]={...visible,innerText:'로그아웃',href:'https://login.coupang.com/login/logout.pang'};
 assert.equal(session(),'signed');
 ids.push({...visible,dataset:{loginId:'other'}});
 assert.equal(session(),'mismatch');
 ids[0].dataset.loginId='Shop';assert.equal(session(),'matched');
});
test('Chrome login navigation only once on expiry, no submit, no password handling',async()=>{
 for(const initial of ['matched','signed','expired','mismatch','unknown']){
  const visits=[];
  let state=initial;
  const c=vm.createContext({URL,delay:async()=>{},inject:async()=>state,chrome:{storage:{session:{remove:async()=>{}}},tabs:{
   update:async(id,opts)=>{visits.push(opts.url);state='matched';},
   get:async()=>({status:'complete',url:home})
  }}});
  vm.runInContext(source('recovery'),c);
  assert.equal(await c.recoverLogin(1,'shop'),initial==='expired'?'matched':initial);
  assert.deepEqual(visits,initial==='expired'?['https://login.coupang.com/login/login.pang?rtnUrl='+encodeURIComponent(home)]:[]);
 }
});
test('restart never repeats an uncertain checkout, manual order, missing marker or verify',async()=>{
 for(const [phase,jobState,auto] of [['checkout','CHECKING',true],['review','CHECKING',true],[undefined,'CHECKING',true],['login','VERIFY',true],['login','CHECKING',false],['login','CHECKING',true]]){
  let attempts=0;
  const c=vm.createContext({URL,chrome:{runtime:{onMessage:{addListener(){}}},tabs:{query:async()=>[],create:async()=>({id:2})},storage:{session:{set:async()=>{}},local:{get:async()=>({'prepared-7':phase})}}}});
  c.importScripts=(...names)=>names.forEach(n=>vm.runInContext(fs.readFileSync(root+n,'utf8'),c));
  vm.runInContext(source('worker'),c);
  c.inject=async()=>({profile:{id:1,mall:'CPKR',login:'shop'},job:{id:7,state:jobState},automation:auto});
  c.loaded=async()=>{};c.recoverLogin=async()=>'matched';c.handle=async()=>attempts++;
  await c.restart(1,'1');
  assert.equal(attempts,Number(phase==='login'&&jobState==='CHECKING'&&auto));
 }
});
