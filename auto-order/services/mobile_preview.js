'use strict';
const {landing}=require('../../services/product/landing');
const recover=require('./dispatch_link');
const fail=()=>{throw Object.assign(new Error('모바일 발주 조건을 다시 확인하세요.'),{status:409});};
function prepare(view,margin){
 const {job,items,delivery,profile,payment,saleAmount}=view;
 const item=items?.[0], link=landing(item?.product_url);
 const amount=Number(saleAmount);
 if(!job||job.state!=='CHECKING'||job.vendor_no||job.cost||!profile?.id||
    String(job.profile_id)!==String(profile.id)||job.mall!=='CPKR'||payment?.preferred!=='MONEY'||
    String(payment.money_profile)!==String(profile.id)||items?.length!==1||Number(item.quantity)!==1||
    !item.product_name?.trim()||!item.option_value?.trim()||!link||new URL(link.value).origin!=='https://www.coupang.com'||
    [link.pid,link.iid,link.vid].join('_')!==String(item.pi_ii_vi).replace(/^CPKR_/,'')||
    !Number.isSafeInteger(amount)||amount<=0||!Number.isInteger(margin)||margin<0||margin>=10000||
    !['receiver_name','phone','receiver_zipcode','receiver_address1','receiver_address2','delivery_memo'].every(k=>delivery?.[k]?.trim())||
    !['open','code'].includes(delivery.entry?.mode)||delivery.entry.mode==='code'&&!delivery.entry.code?.trim())fail();
 return {order:job.order_no,job:String(job.id),mode:'PREVIEW_ONLY',method:'MONEY',
  maxCost:Number(BigInt(amount)*BigInt(10000-margin)/10000n),
  sku:[link.pid,link.iid,link.vid].join('_'),url:link.value,title:item.product_name,option:item.option_value,quantity:1,
  delivery:{name:delivery.receiver_name,phone:delivery.phone,zip:delivery.receiver_zipcode,
   road:delivery.receiver_address1,detail:delivery.receiver_address2,memo:delivery.delivery_memo,entry:delivery.entry}};
}
// Called inside the dispatch session transaction. Claim uses the same browser,
// work, profile and job locks as the desktop runner. Never transfer a PC session.
async function preview(db,actor,run,profileId){
 if(!profileId||actor.hq||!actor.browser)return {task:null};
 const view=await run(db,actor,'view',{}), p=view.profile;
 if(!view.shopRunner||!p||p.mall!=='CPKR'||String(p.id)!==profileId||view.job||
    view.payment?.preferred!=='MONEY'||String(view.payment.money_profile)!==profileId)return {task:null};
 const w=view.queue.find(x=>Number(x.received_item_count)===1);
 if(!w)return {task:null};
 const locked=(await db.query(`SELECT c.margin_bp FROM gm_dispatch_auto x CROSS JOIN gm_dispatch_policy c
 WHERE c.enabled AND x.work_id=$1 AND x.owner_id=$2 AND NOT x.held AND x.job_id IS NULL
 AND x.note IS NULL AND x.quote IS NULL FOR UPDATE OF x FOR SHARE OF c`,[w.work_id,actor.id])).rows[0];
 if(!locked)return {task:null};
 await run(db,actor,'claim',{work:w.work_id,order:w.order_no,profile:p.id,mall:p.mall,login:p.login});
 const claimed=await run(db,actor,'view',{entryForRunner:true});
 if(claimed.job?.order_no!==w.order_no||claimed.items?.length!==1)fail();
 await recover(db,w.order_no,claimed.items[0]);
 const task=prepare(claimed,Number(locked.margin_bp));
 const hold=await db.query("UPDATE gm_dispatch_auto SET held=true,note='모바일 준비 · 결제 금지' WHERE work_id=$1 AND job_id=$2 AND NOT held RETURNING work_id",[w.work_id,task.job]);
 if(hold.rows.length!==1)fail();
 return {task};
}
// Re-read the paid order and its delivery details before committing changes.
// A changed, released or cancelled order can never start a second claim here.
async function recheck(db,actor,run,profileId,b){
 if(!profileId||actor.hq||!actor.browser||!/^\d+$/.test(String(b.job)))fail();
 const view=await run(db,actor,'view',{entryForRunner:true});
 if(!view.shopRunner||String(view.profile?.id)!==profileId||String(view.job?.id)!==b.job||
    view.job.order_no!==b.order||!view.automation?.held||view.automation.note!=='모바일 준비 · 결제 금지'||
    !view.delivery||view.items?.length!==1)fail();
 const policy=(await db.query('SELECT margin_bp FROM gm_dispatch_policy WHERE enabled FOR SHARE')).rows[0];
 if(!policy)fail();
 await recover(db,b.order,view.items[0]);
 const task=prepare(view,Number(policy.margin_bp));
 if(b.result!==undefined){
  const note={ready:'모바일 준비 완료 · 결제 금지',blocked:'모바일 준비 보류 · 확인 필요'}[b.result];
  if(!['ready','blocked'].includes(b.result))fail();
  await db.query('UPDATE gm_dispatch_auto SET note=$2 WHERE job_id=$1 AND held',[task.job,note]);
  return {recorded:true};
 }
 return {task};
}
module.exports={prepare,preview,recheck};
