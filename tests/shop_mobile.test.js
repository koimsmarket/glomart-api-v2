'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
test('MY SHOPPING clears data on logout and only loads sales on expand',{skip:!process.env.GM_SALES_UI},async()=>{
 const events={},calls=[];
 function node(){return {children:[],setAttribute(){},style:{},append(n){this.children.push(n)},prepend(n){this.children.unshift(n)},replaceChildren(){this.children=[]}};}
 const root=node();
 let id='owner';
 const window={addEventListener:(name,fn)=>events[name]=fn,GM_MEMBER:{getMemberId:()=>id,getDepositAccessToken:()=>'test'}};
 vm.runInNewContext(fs.readFileSync(process.env.GM_SALES_UI,'utf8'),{window,URL,crypto:require('node:crypto'),document:{getElementById:()=>root,createElement:node},
 localStorage:{getItem:()=>JSON.stringify({member_id:'owner',agency_id:1})},setInterval(){},clearInterval(){},
 fetch:async(url,options)=>{
  if(url.endsWith('/member/auth/verify')){
   assert.equal(JSON.parse(options.body).withdrawal.amount,20000);
   return {ok:true,json:async()=>({withdrawal_token:'proof.token'})};
  }
  assert.ok(!options.body.includes('password'));
  if(JSON.parse(options.body).action==='request')assert.equal(options.headers.Authorization,'Bearer proof.token');
  calls.push(JSON.parse(options.body));
  if(url.endsWith('/withdrawal'))return {ok:true,json:async()=>({ok:true,available:100000,gpay_available:90000,pending:0,state:'requested'})};
  if(JSON.parse(options.body).action==='option-sales'){
   const metrics={cart:8,orders:2,qty:5,cancel:0,cancelQty:0,returned:1,returnedQty:2,exchange:1,exchangeQty:1};
   return {ok:true,json:async()=>({ok:true,total:1,products:[{...metrics,mall:'CPKR',pid:'12001',options:[{...metrics,title:'Test',pi:'12001_22222_33333'}]}]})};
  }
  const totals=Object.fromEntries(['ordered','shipping','confirmed','held','excluded'].map(k=>[k,{lines:1,sales:5000,margin:85,unclassified:0}]));
  return {ok:true,json:async()=>({ok:true,totals,orders:['test-order']})};
 }});
 await events.pageshow();assert.equal(calls.length,0);
 const [panel,stats,help,payout]=root.children;
 panel.open=true;await panel.ontoggle();assert.equal(calls[0].action,'sales');
 assert.equal(panel.children[3].children[0].children.length,6);
 help.open=true;await help.ontoggle();assert.equal(calls[1].action,'list');
 payout.open=true;await payout.ontoggle();
 const box=payout.children[1],method=box.children[2],input=box.children[3].children[0],submit=box.children[5];
 assert.equal(calls[2].action,'balance');
 method.value='gpay';input.valueAsNumber=90001;input.oninput();assert.equal(submit.disabled,true);
 input.valueAsNumber=20000;input.oninput();assert.equal(submit.disabled,false);
 await submit.onclick();assert.equal(calls.length,3);const pw=box.children[6];assert.equal(pw.type,"password");pw.value="mock";await submit.onclick();assert.equal(pw.value,"");assert.equal(calls[3].amount,20000);assert.equal(calls[3].method,'gpay');
 stats.open=true;await stats.ontoggle();
 assert.equal(calls.at(-1).action,'option-sales');
 const grid=stats.children[3].children[0].children[0].children[0];
 assert.equal(grid.children[3].children[1].textContent,'1 / 2');
 assert.equal(grid.children[4].children[1].textContent,'1 / 1');
 events['gm:member-cleared']();assert.equal(root.hidden,true);assert.equal(root.children.length,0);
 id='another';await events.pageshow();assert.equal(root.children.length,2);
});
