'use strict';
const up=x=>String(x??'').trim().toUpperCase();
const pre=new Set(['','ORDERED','NOT_ORDERED','READY','PENDING','READY_TO_ORDER','PREPARING','NOT_SHIPPED','WAIT_PAYMENT','PAID','PAYMENT_COMPLETED','N00','N10','N20']);
const shipped=new Set(['SHIPPED','SHIPPING','IN_TRANSIT','DELIVERED','OUT_FOR_DELIVERY','DISPATCHED','COMPLETE','COMPLETED','SHIPPING_STARTED','N30','N40','N50','배송중','배송완료','출고완료']);
function reason(row,states){
 if(row.shipping_started_at||row.shipping_completed_at||row.delivered_at||row.shipped_at||up(row.tracking_number)||states.some(x=>shipped.has(x)))return 'shipped';
 if([row.cancelable_yn,row.cancellable_yn,row.cancel_possible_yn,row.cancel_allowed_yn,row.cancelable,row.cancellable,row.can_cancel].some(v=>['N','FALSE','0'].includes(up(v)))||
    states.some(x=>/제작|취소불가|생산중|PRODUCTION|MANUFACT|CUSTOMIZ|MAKING|NOT_CANCEL|NON_CANCEL|UNCANCEL|CANCEL_BLOCK|CANCEL_UNAVAILABLE|CANCEL_DISABLED|CANCELLED|CANCELED|RETURNED|EXCHANGED/.test(x)))return 'locked';
 return states.some(x=>!pre.has(x))?'unknown':'';
}
module.exports=function cancellationPolicy(order,items){
 const parent=reason(order,[order.seller_status,order.shipping_status,order.order_status,order.production_status].map(up));
 const lines=items.map(i=>({key:String(i.pi_ii_vi||'').trim(),reason:reason(i,[i.item_order_status,i.item_shipping_status,i.production_status].map(up))}));
 const knownBlocked=lines.some(l=>l.reason==='locked'||l.reason==='shipped');
 const blocked=knownBlocked||parent==='locked'||parent==='shipped';
 // A shipment flag on the order alone cannot identify a safe remaining line.
 const unidentified=parent==='locked'||(parent==='shipped'&&!lines.some(l=>l.reason==='shipped'));
 const unknown=parent==='unknown'||lines.some(l=>l.reason==='unknown');
 const eligible=blocked&&!unidentified?lines.filter((l,index)=>!l.reason&&l.key&&
   (parent!=='shipped'||up(items[index].item_shipping_status))).map(l=>l.key):[];
 return {blocked,unknown,eligible,lines};
};

