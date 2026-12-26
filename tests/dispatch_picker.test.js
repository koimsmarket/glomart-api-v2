'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
function picker(profiles,current){
 const panel={},location={};
 const root={children:[],append(e){this.children.push(e)}};
 const document={createElement:()=>({...root,style:{},replaceChildren(){this.children=[]},children:[],setAttribute(){}}),getElementById:()=>panel};
 const source=fs.readFileSync('public/dispatch/manual.js','utf8');
 vm.runInNewContext(source.slice(0,source.indexOf('function form('))+'profilePicker(root,profiles,current)',{document,location,root,profiles,current});
 const [select,launch,edit,remove]=root.children[1].children;
 return {select,launch,edit,remove,panel,location};
}
test('empty dropdown, active profile, explicit launch and wrong-profile guard',()=>{
 const empty=picker([]);
 assert.ok(empty.select.disabled&&empty.launch.disabled&&empty.edit.disabled&&empty.remove.disabled);
 const list=[{id:'2',mall:'CPKR',login:'one',pc:'x',profile:'a'},{id:'8',mall:'ALKR',login:'two',pc:'x',profile:'b'}];
 const {select,launch,panel,location}=picker(list,list[0]);
 assert.equal(select.children[1].selected,true);
 assert.match(select.children[2].textContent,/알리 · two/);
 select.value='8';select.onchange();
 assert.ok(panel.hidden);assert.ok(!select.disabled);assert.equal(location.href,undefined);
 launch.onclick();assert.equal(location.href,'glomart-dispatch://open/8');
 select.value='2';select.onchange();assert.ok(launch.disabled&&!panel.hidden);
});

test('standby survives network and gateway interruptions but stops on profile or policy rejection',async()=>{
 const source=fs.readFileSync('public/dispatch/manual.js','utf8');
 for(const failure of [409,'disabled']){
  let tick,calls=0;
  const root={children:[],append(e){this.children.push(e)}};
  const document={documentElement:{hasAttribute:()=>true},createElement:()=>({...root,isConnected:true,children:[]})};
  const fetch=async()=>{
   calls++;
   if(calls===1)throw new TypeError('offline');
   if(calls===2)return {status:503};
   if(calls===3)return {status:200,ok:true,json:async()=>({busy:true})};
   return {status:failure===409?409:200,ok:failure!==409,json:async()=>({disabled:true})};
  };
  vm.runInNewContext(source.slice(0,source.indexOf('function mall('))+source.slice(source.indexOf('let armed='),source.indexOf("window.addEventListener('gm-prepared'"))+
   "autoControls(root,{id:1,login:'test',mall:'CPKR'},true)",{document,root,fetch,AbortSignal,localStorage:{getItem:()=>null},setInterval:f=>{tick=f},setTimeout:()=>{}});
  await new Promise(resolve=>setImmediate(resolve));
  for(let i=0;i<4;i++){tick();await new Promise(resolve=>setImmediate(resolve));}
  assert.equal(calls,4);
 }
});
