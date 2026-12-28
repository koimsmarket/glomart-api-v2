'use strict';
function readShipment(url,text,now=new Date()){
 const u=new URL(url),field=k=>u.searchParams.getAll(k).join(',');
 if(u.origin!=='https://mc.coupang.com'||u.pathname!=='/ssr/desktop/shiptrack')return;
 const vendor=field('orderId'),invoice=field('invoiceNumber'),item=field('vendorItemIds');
 if(![vendor,invoice,item].every(v=>/^[1-9]\d{6,24}$/.test(v)))return;
 const clean=text.replace(/\s+/g,'');
 const labels=clean.match(/로켓배송송장번호\d+/g);
 if(labels?.length!==1||labels[0]!=='로켓배송송장번호'+invoice)return;
 const stages=[
  ['shipped',/고객님이주문하신상품이배송시작되었습니다/],
  ['in_transit',/고객님이주문하신상품이배송중입니다/],
  ['delivered',/고객님이주문하신상품이배송(?:이)?완료되었습니다/]
 ].filter(([,pattern])=>pattern.test(clean));
 if(stages.length!==1)return;
 const stage=stages[0][0];
 const relative=clean.match(/(오늘|내일|모레)\([월화수목금토일]\)도착/);
 const arrival=stage!=='delivered'&&relative?new Date(now.getTime()+9*3600000+['오늘','내일','모레'].indexOf(relative[1])*86400000).toISOString().slice(0,10):null;
 return {vendor,invoice,item,stage,arrival};
}
if(typeof module!=='undefined')module.exports=readShipment;
else if(typeof importScripts==='undefined'&&typeof document!=='undefined'&&location.hash!=='#gm-shipment-read') (async()=>{
 for(let n=0;n<15;n++){
  const data=readShipment(location.href,document.body?.innerText||'');
  if(data){
   const ok=await chrome.runtime.sendMessage({shipment:data});
   if(ok)return;
   if(n>=3)return;
  }
  await new Promise(resolve=>setTimeout(resolve,1000));
 }
})().catch(()=>{});
