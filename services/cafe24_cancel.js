'use strict';
// Only cancel a linked, unpaid Cafe24 order with an exact, unambiguous line match.
// A missing credential, changed order or ambiguous response keeps the local CS hold.
async function closeUnpaid(order,items,token=process.env.CAFE24_ORDER_ACCESS_TOKEN){
 const mall=process.env.CAFE24_MALL_ID||'koims1287';
 const ids=new Set([order,...items].map(x=>x.cafe24_order_no).filter(Boolean));
 const [id]=ids;
 if(!token||!/^\w+$/.test(mall)||ids.size!==1||!/^\d{8}-\d{7}$/.test(id)||!items.length)return false;
 const url='https://'+mall+'.cafe24api.com/api/v2/admin/orders/'+id;
 const headers={Authorization:'Bearer '+token,'Content-Type':'application/json'};
 async function api(path,body){
  const r=await fetch(url+path,{headers,redirect:'error',signal:AbortSignal.timeout(4000),
    ...(body?{method:'POST',body:JSON.stringify(body)}:{})});
  if(!r.ok)throw Error('cafe24_review_required');
  return r.json();
 }
 const read=async()=> (await api('?shop_no=1&embed=items,refunds')).order;
 const zero=x=>/^0+(?:\.0+)?$/.test(String(x));
 const expected=items.map(x=>String(x.pi_ii_vi).split(':')[0]+':'+Number(x.quantity)).sort();
 if(expected.some(x=>!/^\d+:[1-9]\d*$/.test(x))||new Set(expected.map(x=>x.split(':')[0])).size!==items.length)return false;
 function matches(o){
  if(!o||o.order_id!==id||!order.member_id||o.member_id!==order.member_id||o.paid!=='F'||o.payment_date||
     !Array.isArray(o.refunds)||o.refunds.length||!Array.isArray(o.items)||o.items.length!==items.length)return false;
  if(![o.initial_order_amount,o.actual_order_amount].every(a=>a&&zero(a.points_spent_amount)&&zero(a.credits_spent_amount)))return false;
  return o.items.map(x=>x.product_no+':'+Number(x.quantity)).sort().every((v,i)=>v===expected[i]);
 }
 const closed=o=>matches(o)&&o.canceled==='T'&&o.items.every(x=>['C40','C47'].includes(x.order_status));
 const o=await read();
 if(closed(o))return true;
 if(!matches(o)||o.canceled!=='F'||o.items.some(x=>x.order_status!=='N00'||x.tracking_no||x.shipping_date||x.claim_code||x.order_item_code==null))return false;
 const result=await api('/cancellation',{shop_no:1,request:{status:'canceled',reason:'고객 주문 취소 요청',
  payment_gateway_cancel:'F',recover_inventory:'T',items:o.items.map(({order_item_code,quantity})=>({order_item_code,quantity}))}});
 return result.cancellation?.order_id===id&&closed(await read());
}
module.exports={closeUnpaid};
