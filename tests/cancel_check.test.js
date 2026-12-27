'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const dir='auto-order-client/pc-runner/manual/extension/';
function fixture(){
 const listeners={},messages=[],links=[],navigation=[],nodes={};
 const ctx={window:{addEventListener:(k,h)=>listeners[k]=h},document:{
  links,body:{innerText:'',append(){}},getElementById:id=>nodes[id]||={},createElement:()=>({style:{},showModal(){}})},
  chrome:{runtime:{sendMessage:async msg=>messages.push(msg)}},
  location:{origin:'https://www.coupang.com',replace:url=>navigation.push(url)}};
 vm.createContext(ctx);
 for(const f of ['cancel-input.js','cancel-check.js'])vm.runInContext(fs.readFileSync(dir+f,'utf8'),ctx);
 return {ctx,listeners,messages,links,navigation};
}
test('Chrome diagnostic: only verified logout link enables guard and trusted input fires once',()=>{
 const {ctx,listeners,messages,links,navigation}=fixture();
 assert.equal(ctx.armInput(),false);
 links.push({origin:'https://login.coupang.com',pathname:'/login/logout.pang',innerText:'로그아웃',getClientRects:()=>[{}]});
 assert.equal(ctx.armInput(),true);
 listeners.click({isTrusted:false});
 assert.equal(messages.length,0);
 let blocked=0;
 for(const type of ['pointerdown','click','keydown'])listeners[type]({isTrusted:true,preventDefault(){blocked++;},stopImmediatePropagation(){}});
 assert.equal(blocked,3);
 assert.equal(messages.length,2);assert.ok(messages[0].signedOut&&messages[1].intervention);
 assert.equal(navigation.length,1);assert.equal(new URL(navigation[0]).pathname,'/login/logout.pang');
});
test('diagnostic cannot arm on checkout or on lookalike origin',()=>{
 const {ctx,links}=fixture();
 links.push({origin:'https://login.coupang.com.invalid',pathname:'/login/logout.pang',innerText:'로그아웃',getClientRects:()=>[{}]});
 assert.equal(ctx.armInput(),false);
 links[0].origin='https://login.coupang.com';ctx.location.origin='https://checkout.coupang.com';
 assert.equal(ctx.armInput(),false);
});
