'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
function picker(profiles,current){
 const panel={},location={};
 const root={children:[],append(e){this.children.push(e)}};
 const document={createElement:()=>({...root,style:{},replaceChildren(){this.children=[]},children:[],setAttribute(){}}),getElementById:()=>panel};
 const source=fs.readFileSync('public/dispatch/manual.js','utf8');
 vm.runInNewContext(source.slice(0,source.indexOf('function openLink('))+'profilePicker(root,profiles,current)',{document,location,root,profiles,current});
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
