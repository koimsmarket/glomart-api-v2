const test=require('node:test'),assert=require('node:assert/strict');
const wait=n=>new Promise(r=>setTimeout(r,n));
const path=process.env.GM_ACTIVITY_UI;
const card='<li data-gm-result-card data-product-uid="CPKR_12001_22222_33333"><div class="description"></div></li>';
async function load(t,url,admin=true){
 const {JSDOM}=require('jsdom');
 const dom=new JSDOM('<ul id="gmSearchList">'+card+card+'</ul><main><div id="prdDetailContent"></div></main>',{url:'https://m.glomart.kr/product/'+url,runScripts:'outside-only'});
 const w=dom.window,d=w.document,calls=[];
 t.after(()=>{w.dispatchEvent(new w.Event('pagehide'));w.close()});
 w.GM_MEMBER={getMemberId:()=>admin?'owner':'buyer'};
 w.localStorage.setItem('GM_AGENT_SESSION_V002',JSON.stringify({member_id:'owner',agency_id:1,token:'mock'}));
 const p={pid:'12001',mall:'CPKR',orders:7,pin:{section:'new',product_uid:'CPKR_12001_22222_33333'},options:[{pi:'12001_22222_33333',label:'3kg 3kg'},{pi:'12001_22223_33334',label:'4kg'}]};
 w.confirm=()=>true;
 w.fetch=async(url,opt)=>{
  const b=JSON.parse(opt.body);calls.push(b);
  if(b.action==='representative')p.pin.product_uid='CPKR_'+b.pi;
  return {ok:true,json:async()=>({ok:true,products:[p]})};
 };
 w.eval(require('fs').readFileSync(path,'utf8'));
 await wait(240);
 return {w,d,calls};
}
test('category batches unique products, excludes private totals from snapshots and clears on logout',{skip:!path},async t=>{
 const {w,d,calls}=await load(t,'gm_search.html?gm_category_search=1');
 assert.deepEqual(calls.map(c=>c.pids),[['12001']]);
 const selector='[data-gm-shop-activity]';
 assert.match(d.querySelector(selector).shadowRoot.textContent,/주문 7/);
 assert.ok(!d.body.innerHTML.includes('주문 7'));
 d.querySelector('ul').innerHTML=card;
 await wait(230);assert.equal(d.querySelectorAll(selector).length,1);assert.equal(calls.length,1);
 w.dispatchEvent(new w.Event('gm:member-cleared'));assert.equal(d.querySelector(selector),null);
});
test('no shop data for buyers or ordinary keyword searches',{skip:!path},async t=>{
 for(const [url,owner] of [['gm_search.html?gm_category_search=1',false],['gm_search.html',true],['gm_detail.html?gm_key=12001_22222_33333',false]]){
  const {d,calls}=await load(t,url,owner);
  assert.equal(calls.length,0);assert.equal(d.querySelector('[data-gm-shop-activity]'),null);
 }
});
test('detail loads on expand and rechecks after switching featured option',{skip:!path},async t=>{
 const {d,calls}=await load(t,'gm_detail.html?gm_key=CPKR_12001_22222_33333');
 const root=d.querySelector('[data-gm-shop-activity]').shadowRoot;
 assert.equal(calls.length,0);root.querySelector('details').open=true;await wait(50);
 assert.equal(root.querySelector('strong').textContent,'3kg');
 root.querySelector('button').click();await wait(50);
 assert.deepEqual(calls.map(c=>c.action),['option-sales','representative','option-sales']);
 assert.equal(calls[1].pi,'12001_22223_33334');
 assert.equal(root.querySelectorAll('article')[1].querySelector('b').textContent,'대표 옵션');
});
