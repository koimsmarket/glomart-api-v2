'use strict';
const DEFAULT_SHOP='AG000001';
function check(ok,message='발주 권한이 없습니다.',status=403){
 if(!ok) throw Object.assign(new Error(message),{status});
}
function field(s,max=80){
 check(typeof s==='string' && s.trim() && s.length<=max && !/[\x00-\x1f]/.test(s),'입력값을 확인하세요.',400);
 return s.trim();
}
const business=`SELECT seller_id,seller_kind FROM gm_shop_seller_terms
 WHERE shop=$1 AND effective_at<=now() ORDER BY effective_at DESC FETCH FIRST 1 ROW WITH TIES`;
async function verifySeller(db,shop,id){
 const r=(await db.query(business,[shop])).rows;
 check(r.length===1 && r[0].seller_id===id && r[0].seller_kind==='business','현재 등록사업자 정보가 일치하지 않습니다.');
}
async function grant(db,id){
 const g=(await db.query('SELECT * FROM gm_dispatch_grant WHERE member_id=$1 AND enabled FOR SHARE',[id])).rows[0];
 check(g);
 if(g.kind==='BUSINESS')await verifySeller(db,g.shop,id);
 return g;
}
const eligible=`w.work_type='ORDER' AND a.order_status='NOT_ORDERED' AND a.cancel_status='NONE'
 AND a.return_status='NONE' AND a.exchange_status='NONE' AND nullif(a.mall_order_no,'') IS NULL
 AND upper(trim(g.payment_status)) IN ('PAID','PAYMENT_COMPLETE','PAYMENT_COMPLETED','COMPLETED','COMPLETE','DONE','SUCCESS','SETTLED')
 AND upper(coalesce(g.customer_status,'')) !~ 'CANCEL|RETURN|REFUND|EXCHANGE|PURCHASE_CONFIRMED'
 AND upper(coalesce(g.seller_status,'')) !~ 'CANCEL|RETURN|REFUND|EXCHANGE'
 AND upper(coalesce(g.order_status,'')) !~ 'CANCEL|RETURN|REFUND|EXCHANGE'
 AND NOT EXISTS(SELECT FROM gm_auto_order_work x WHERE x.auto_order_no=a.auto_order_no AND x.work_type='ORDER' AND x.work_id<>w.work_id)
 AND a.received_item_count>0 AND a.ordered_item_count=0
 AND a.received_item_count=(SELECT count(*) FROM gm_auto_order_item i WHERE i.auto_order_no=a.auto_order_no
 AND i.quantity>0 AND i.mall_code=a.mall_code AND i.ordered_quantity=0 AND nullif(i.mall_order_no,'') IS NULL AND i.item_order_status='NOT_ORDERED')`;
const source=` FROM gm_auto_order_work w JOIN gm_auto_order a USING(auto_order_no)
 JOIN gm_order g ON g.order_no=a.order_no `;
const available=`SELECT w.work_id,a.auto_order_no,a.order_no,a.received_item_count,w.requested_at,
 coalesce(t.shop,'`+DEFAULT_SHOP+`') AS sales_shop, d.member_id AS assignee,d.assigned_at::text AS revision
 `+source+` LEFT JOIN gm_order_shop_attribution t ON t.order_no=g.order_no
 LEFT JOIN gm_dispatch_assignment d ON d.work_id=w.work_id
 WHERE a.mall_code=$1 AND coalesce(t.state,'unassigned') IN ('assigned','unassigned')
 AND `+eligible+` AND w.work_status='READY' AND a.process_status='READY'
 AND coalesce(w.mall_account_id,w.lock_token,a.mall_account_id,w.lock_admin_id,w.lock_mall_account_id) IS NULL
 AND NOT EXISTS(SELECT FROM gm_dispatch_auto x WHERE x.work_id=w.work_id AND x.held AND x.job_id IS NULL AND x.quote IS NOT NULL)
 AND (w.admin_id IS NULL OR w.admin_id=d.member_id) AND a.admin_id IS NULL
 AND NOT EXISTS(SELECT FROM gm_dispatch_job j WHERE j.order_no=a.order_no AND j.mall=a.mall_code AND state<>'RELEASED')`;
const ready=available+' AND d.shop=$2 AND d.member_id=$3 AND w.admin_id=d.member_id';
async function run(db,actor,action,b={},verifiedMobileProfile=null){
 const rows=async(sql,p=[])=>(await db.query(sql,p)).rows;
 const one=async(...args)=>(await rows(...args))[0];
 const log=details=>rows('INSERT INTO gm_dispatch_log(actor,action,details) VALUES($1,$2,$3)',[actor.id,action,JSON.stringify(details)]);
 const conflict=(ok)=>check(ok,'작업 상태가 변경되었거나 발주할 수 없습니다. 새로고침 후 확인하세요.',409);
 async function finish(j,w,no,payer,confirmed,evidence){
  const result=await rows(`INSERT INTO gm_dispatch_result(job_id,sales_shop,assigned_shop,operator_id,operator_kind,payer_shop,recorded_by,confirmed_by,confirmed_at,evidence)
   SELECT $1,(SELECT shop FROM gm_order_shop_attribution WHERE order_no=$2 AND state='assigned'),$3,$4,kind,$5,$6,$7,
   CASE WHEN $7::text IS NOT NULL THEN now() END,$8 FROM gm_dispatch_grant WHERE member_id=$4 RETURNING job_id`,
   [j.id,j.order_no,j.shop,j.member_id,payer,actor.id,confirmed?actor.id:null,evidence]);
  conflict(result.length===1);
  if(j.state!=='DONE')await rows("UPDATE gm_dispatch_job SET state='DONE',vendor_no=$2,cost=$3,changed_at=now() WHERE id=$1",[j.id,no,b.cost]);
  await rows("UPDATE gm_auto_order_work SET work_status='COMPLETED',completed_at=now(),updated_at=now() WHERE work_id=$1",[j.work_id]);
  await rows("UPDATE gm_auto_order SET process_status='COMPLETED',order_status='ORDERED',ordered_item_count=received_item_count,mall_order_no=$2,updated_at=now() WHERE auto_order_no=$1",[w.auto_order_no,no]);
  await rows("UPDATE gm_auto_order_item SET ordered_quantity=quantity,item_order_status='ORDERED',process_status='COMPLETED',mall_order_no=$2,updated_at=now() WHERE auto_order_no=$1",[w.auto_order_no,no]);
  await require('./dispatch_preparing')(db,w.auto_order_no);
 }
 const auto=require('./dispatch_auto');
 if(action==='priceNotice'){
  check(actor.hq&&b.confirmed===true&&/^\d{8}-A\d{7}$/.test(b.order));
  check(await require('./dispatch_notice').recover(db,b.order),'미열람 가격 초과 안내가 없거나 이미 발송 대기 또는 완료 상태입니다.',409);
  await log({order:b.order});
  return {queued:true};
 }
 const payers=()=>rows(`SELECT DISTINCT shop FROM gm_dispatch_grant g WHERE enabled AND
  (shop='AG000001' OR (kind='BUSINESS' AND EXISTS(SELECT FROM gm_shop_seller_terms t
   WHERE t.seller_id=g.member_id AND t.shop=g.shop AND t.seller_kind='business' AND t.effective_at<=now()
   AND NOT EXISTS(SELECT FROM gm_shop_seller_terms z WHERE z.shop=t.shop AND z.effective_at<=now()
   AND (z.effective_at>t.effective_at OR (z.effective_at=t.effective_at AND z.seller_id<>t.seller_id)))))) ORDER BY shop`);
 if(action==='savePayment'||action==='shopPayment'){
  const local=action==='shopPayment';
  if(local){
   const operator=await grant(db,actor.id);
   check(!actor.hq&&operator.shop===b.shop&&(operator.kind==='BUSINESS'||(actor.id==='derzon'&&operator.shop===DEFAULT_SHOP)));
   check(actor.version===undefined||String(operator.changed_at)===actor.version);
  }else check(actor.hq);
  const code=field(b.shop,24);
  conflict((await payers()).some(x=>x.shop===code));
  const {preferred}=b;
  const card=preferred==='CARD'?b.card:null,money=preferred==='MONEY'?b.money:null,transfer=preferred==='TRANSFER'?b.transfer:null;
  const issuer=card?b.issuer:null,last4=card?b.last4:null;
  const bank=transfer?field(b.bank,24):null,suffix=transfer?b.accountLast4:null;
  const pid=card||money||transfer;
  check(preferred===null?(!b.money&&!b.card&&!b.transfer):typeof pid==='string'&&/^[1-9]\d{0,17}$/.test(pid),'선택한 결제수단의 쿠팡 계정을 확인하세요.',400);
  if(card)check(['하나','우리','신한','KB국민','BC','삼성','롯데','현대','NH농협','기업','기타'].includes(issuer)&&typeof last4==='string'&&/^\d{4}$/.test(last4),'카드사와 카드 끝 4자리를 확인하세요.',400);
  if(transfer)check(/^[가-힣a-zA-Z ]{1,24}$/.test(bank)&&typeof suffix==='string'&&/^\d{4}$/.test(suffix),'은행명과 계좌 끝 4자리를 확인하세요.',400);
  if(pid)conflict(await one("SELECT id FROM gm_dispatch_profile WHERE enabled AND shop=$1 AND mall='CPKR' AND id=$2 AND ($3::text IS NULL OR member_id=$3) FOR SHARE",[code,pid,local?actor.id:null]));
  const params=[code,card,issuer,last4,money,preferred,transfer,bank,suffix];
  if(String(b.revision)==='0')await rows('INSERT INTO gm_dispatch_payment(shop,card_profile,issuer,last4,money_profile,preferred,transfer_profile,bank,account_last4) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',params);
  else conflict(await one(`UPDATE gm_dispatch_payment SET
   card_profile=CASE WHEN $6::text IS NULL OR $6='CARD' THEN $2 ELSE card_profile END,
   issuer=CASE WHEN $6::text IS NULL OR $6='CARD' THEN $3 ELSE issuer END,
   last4=CASE WHEN $6::text IS NULL OR $6='CARD' THEN $4 ELSE last4 END,
   money_profile=CASE WHEN $6::text IS NULL OR $6='MONEY' THEN $5 ELSE money_profile END,
   preferred=$6::text,transfer_profile=CASE WHEN $6::text IS NULL OR $6='TRANSFER' THEN $7 ELSE transfer_profile END,
   bank=CASE WHEN $6::text IS NULL OR $6='TRANSFER' THEN $8 ELSE bank END,
   account_last4=CASE WHEN $6::text IS NULL OR $6='TRANSFER' THEN $9 ELSE account_last4 END,
   revision=revision+1 WHERE shop=$1 AND revision=$10 RETURNING shop`,[...params,b.revision]));
  await log({shop:code,preferred,profile:pid});return {};
 }
 if(action==='payerConfirm'){
  check(actor.hq);
  const evidence=field(b.evidence,160);
  conflict(b.confirmed===true&&await one(`UPDATE gm_dispatch_result r SET confirmed_by=$1,confirmed_at=now(),evidence=$2
   FROM gm_dispatch_job j WHERE j.id=r.job_id AND j.state='DONE' AND j.id=$3 AND j.order_no=$4 AND r.payer_shop=$5
   AND r.confirmed_at IS NULL RETURNING r.job_id`,[actor.id,evidence,b.job,b.order,b.payer]));
  await log({job:b.job,payer:b.payer});return {};
 }
 if(action==='policy')return auto.policy(db,actor,b);
 const recovery=action==='reconcile';
 if(recovery)check(actor.hq);
 if(action==='hqShipment'){
  check(actor.hq&&b.confirmed===true&&/^\d{8}-A\d{7}$/.test(b.order));
  return require('./dispatch_shipment')(db,b,actor.id,null);
 }
 if(action==='paidImport'){
  // An offline purchase is already final. Never claim a profile or enqueue a runner.
  check(actor.hq && b.confirmed===true && b.mall==='CPKR');
  const order=field(b.order),no=field(b.vendor,30);
  check(/^\d{8}-A\d{7}$/.test(order)&&/^[1-9]\d{8,24}$/.test(no)&&Number.isSafeInteger(b.cost)&&b.cost>0&&b.cost<=999999999999,'쿠팡 주문번호와 금액을 확인하세요.',400);
  const p=await one("SELECT * FROM gm_dispatch_profile WHERE id=$1 AND enabled AND mall='CPKR' FOR SHARE",[b.profile]);
  conflict(p && p.member_id===b.member && p.shop===b.payer);
  const operator=await grant(db,p.member_id);
  conflict(operator.shop===p.shop && (await payers()).some(x=>x.shop===p.shop));
  const matches=await rows(available+' AND a.order_no=$2 FOR UPDATE OF g,w,a',[p.mall,order]);
  const w=matches[0];
  conflict(matches.length===1 && String(w.work_id)===String(b.work) && (w.assignee ? w.assignee===p.member_id && w.revision===b.revision : w.revision==null && b.revision==null) && w.sales_shop===p.shop && Number(w.received_item_count)===1);
  conflict(!await one("SELECT 1 FROM gm_auto_order WHERE mall_code=$1 AND lower(mall_order_no)=lower($2)",[p.mall,no]));
  const j=await one(`INSERT INTO gm_dispatch_job(work_id,profile_id,order_no,mall,shop,member_id,state,vendor_no,cost)
    VALUES($1,$2,$3,$4,$5,$6,'DONE',$7,$8) RETURNING *`,[w.work_id,p.id,order,p.mall,p.shop,p.member_id,no,b.cost]);
  await finish(j,w,no,p.shop,true,'본사 쿠팡 주문상세 대조 · 기결제 등록');
  await log({job:j.id,order,profile:p.id,vendor:no,cost:b.cost,payer:p.shop});
  return {order,vendor:no,cost:b.cost};
 }
 if(action==='selection'||action==='assign'){
  check(actor.hq);
  const order=field(b.order),mall=b.mall;
  check(['CPKR','ALKR'].includes(mall),'주문처를 확인하세요.',400);
  if(action==='assign'){
   check(b.confirmed===true && Object.hasOwn(b,'revision'),'배정 내용을 확인하세요.',400);
   // Lock first, then read the current revision in a fresh statement.
   conflict(await one("SELECT work_id FROM gm_auto_order_work WHERE work_id=$1 AND work_status='READY' FOR UPDATE",[b.work]));
  }
  const candidates=await rows(available+' AND a.order_no=$2'+(action==='assign'?' FOR UPDATE OF g,a':''),[mall,order]);
  check(candidates.length===1,'현재 배정할 수 없습니다. 결제·취소·기존 배정 상태를 확인하세요.',409);
  const w=candidates[0];
  if(action==='selection'){
   const people=await rows(`SELECT g.member_id,g.shop,g.kind,
    (SELECT count(*) FROM gm_dispatch_profile p WHERE p.enabled AND p.shop=g.shop AND p.member_id=g.member_id AND p.mall=$1) AS profiles
    FROM gm_dispatch_grant g WHERE g.enabled ORDER BY (g.shop=$2) DESC,g.member_id`,[mall,w.sales_shop]);
   const profiles=mall==='CPKR'&&Number(w.received_item_count)===1
    ?await rows('SELECT id,member_id FROM gm_dispatch_profile WHERE enabled AND shop=$1 AND mall=$2',[w.sales_shop,mall]):[];
   return {work:w.work_id,shop:w.sales_shop,order,mall,people,profiles:profiles.filter(p=>!w.assignee||p.member_id===w.assignee),assignee:w.assignee,revision:w.revision};
  }
  conflict(String(w.work_id)===String(b.work) && b.revision===w.revision);
  const member=b.member===null?null:field(b.member,64);
  if(member){
   const target=await grant(db,member);
   conflict(target.shop===b.shop);
   await rows(`INSERT INTO gm_dispatch_assignment(work_id,member_id,shop,assigned_by)
     VALUES($1,$2,$3,$4) ON CONFLICT(work_id) DO UPDATE SET member_id=$2,shop=$3,assigned_by=$4,assigned_at=clock_timestamp()`,[w.work_id,member,target.shop,actor.id]);
  }else{
   conflict(w.assignee);
   await rows('DELETE FROM gm_dispatch_assignment WHERE work_id=$1',[w.work_id]);
  }
  await rows('UPDATE gm_auto_order_work SET admin_id=$2,updated_at=now() WHERE work_id=$1',[w.work_id,member]);
  if(actor.id!=='AUTO'){
   if(!member||!await one('SELECT 1 FROM gm_dispatch_policy WHERE enabled'))await auto.hold(db,w.work_id);
   else await rows(`INSERT INTO gm_dispatch_auto(work_id,owner_id,held) VALUES($1,$2,false)
     ON CONFLICT(work_id) DO UPDATE SET owner_id=$2,offline_since=NULL,held=false
     WHERE gm_dispatch_auto.job_id IS NULL AND gm_dispatch_auto.quote IS NULL AND gm_dispatch_auto.note IS NULL`,[w.work_id,member]);
  }
  await log({work:w.work_id,order,mall,salesShop:w.sales_shop,from:w.assignee,to:member,shop:member?b.shop:null});
  return {};
 }
 if(['admin','grant','disable','release'].includes(action)){
  check(actor.hq);
  if(action==='admin')return {
   payers:await payers(),
   payments:await rows('SELECT * FROM gm_dispatch_payment ORDER BY shop'),
   pending:await rows("SELECT r.*,j.vendor_no,j.cost,j.order_no FROM gm_dispatch_result r JOIN gm_dispatch_job j ON j.id=r.job_id WHERE j.state='DONE' AND confirmed_at IS NULL ORDER BY recorded_at"),
   stats:await rows(`SELECT to_char(r.recorded_at AT TIME ZONE 'Asia/Seoul','YYYY-MM') AS month,r.payer_shop,r.operator_id,count(*) AS n,sum(j.cost) AS cost
    FROM gm_dispatch_result r JOIN gm_dispatch_job j ON j.id=r.job_id WHERE j.state='DONE' AND confirmed_at IS NOT NULL
    GROUP BY 1,2,3 ORDER BY 1 DESC,2,3 LIMIT 100`),
   grants:await rows('SELECT member_id,shop,kind,enabled FROM gm_dispatch_grant ORDER BY shop,member_id'),
   profiles:await rows('SELECT id,shop,member_id,mall FROM gm_dispatch_profile WHERE enabled ORDER BY shop,id'),
   jobs:await rows("SELECT id,order_no,shop,member_id,profile_id,mall,state FROM gm_dispatch_job WHERE state IN ('CHECKING','VERIFY') ORDER BY id")
  };
  if(action==='grant'){
   const id=field(b.member,64),shop=field(b.shop,18),kind=b.kind;
   check(/^AG[0-9]{6,16}$/.test(shop)&&['HQ','BUSINESS'].includes(kind)&&typeof b.enabled==='boolean','권한 설정을 확인하세요.',400);
   const old=await one('SELECT * FROM gm_dispatch_grant WHERE member_id=$1 FOR UPDATE',[id]);
   if(b.enabled){
    check(await one('SELECT 1 FROM gm_member WHERE member_id=$1',[id]),'회원이 없습니다.',400);
    if(kind==='BUSINESS')await verifySeller(db,shop,id);
    if(old && old.shop!==shop)conflict(!await one('SELECT 1 FROM gm_dispatch_profile WHERE member_id=$1 AND enabled',[id]));
   }else conflict(old && old.shop===shop && old.kind===kind);
   await rows(`INSERT INTO gm_dispatch_grant VALUES($1,$2,$3,$4,$5,now())
     ON CONFLICT(member_id) DO UPDATE SET shop=$2,kind=$3,enabled=$4,approved_by=$5,changed_at=now()`,[id,shop,kind,b.enabled,actor.id]);
   await log({id,shop,kind,enabled:b.enabled});
   return {};
  }
  if(action==='disable'){
   conflict(await one('UPDATE gm_dispatch_profile SET enabled=false WHERE id=$1 AND enabled RETURNING id',[b.id]));
   conflict(!await one("SELECT 1 FROM gm_dispatch_job WHERE profile_id=$1 AND state IN ('CHECKING','VERIFY')",[b.id]));
   await log({profile:b.id});
   return {};
  }
  // Only HQ may clear an unfinished job, after verifying no vendor purchase exists.
  const reason=field(b.reason,240);
  const j=await one("SELECT * FROM gm_dispatch_job WHERE id=$1 AND state IN ('CHECKING','VERIFY') FOR UPDATE",[b.id]);
  conflict(j && b.noPurchase===true && j.order_no===b.order);
  await rows("UPDATE gm_dispatch_job SET state='RELEASED',changed_at=now() WHERE id=$1",[j.id]);
  const w=await one(`UPDATE gm_auto_order_work SET work_status='READY',admin_id=NULL,mall_account_id=NULL,started_at=NULL,updated_at=now()
    WHERE work_id=$1 AND work_status='RUNNING' RETURNING auto_order_no`,[j.work_id]);
  if(w)await rows("UPDATE gm_auto_order SET process_status='READY',admin_id=NULL,mall_account_id=NULL,updated_at=now() WHERE auto_order_no=$1 AND process_status='RUNNING'",[w.auto_order_no]);
  await rows('DELETE FROM gm_dispatch_assignment WHERE work_id=$1',[j.work_id]);
  await auto.hold(db,j.work_id);
  await log({job:j.id,reason});
  return {};
 }
 const g=recovery?{}:await grant(db,actor.id);
 if(!recovery && actor.version!==undefined)check(String(g.changed_at)===actor.version,'발주 권한이 변경됐습니다. 다시 로그인하세요.',401);
 const id=g.member_id,shop=g.shop;
 if(action==='nightShipments')return require('./night_shipments').reconcile({db,g,b,action,check,conflict,run,actor});
 if(action==='mobilePending'||action==='mobileReceipt')return require('./dispatch_mobile').mobile({db,g,b,action,check,conflict,run,actor});
 if(['delegateStatus','delegateCancel','delegateRevoke'].includes(action)){
  check(!actor.hq&&(g.kind==='BUSINESS'||(shop===DEFAULT_SHOP&&id==='derzon')));
  return require('./cancel_delegation').owner(db,actor,g,action,b,check);
 }
 if(action==='orders')return require('./dispatch_orders')(rows,shop,id,b,db);
 if(action==='bind'){
  check(['CPKR','ALKR'].includes(b.mall) && actor.browser && b.confirmed===true,'현재 Chrome 프로필과 쇼핑몰 로그인을 확인하세요.',400);
  const p=await one(`INSERT INTO gm_dispatch_profile(shop,member_id,mall,login,pc,profile,browser_hash)
   VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id`,[shop,id,b.mall,field(b.login,160),field(b.pc),field(b.profile),actor.browser]);
  await log({profile:p.id,shop});
  return {};
 }
 if(action==='profileEdit'||action==='profileDelete'){
  check(b.confirmed===true && /^[1-9][0-9]{0,17}$/.test(String(b.id)),'계정과 변경 내용을 확인하세요.',400);
  const before=await one('SELECT id,mall,pc,profile,login,browser_hash=$4 AS local FROM gm_dispatch_profile WHERE enabled AND id=$1 AND member_id=$2 AND shop=$3 FOR UPDATE',[b.id,id,shop,actor.browser]);
  check(before,'본인 샵에 등록한 발주 계정만 관리할 수 있습니다.',403);
  check(['mall','login','pc','profile'].every(k=>before[k]===b.before?.[k]),'계정 정보가 변경됐습니다. 새로고침 후 다시 확인하세요.',409);
  const active=await one("SELECT id,order_no,state FROM gm_dispatch_job WHERE profile_id=$1 AND state IN ('CHECKING','VERIFY') FOR UPDATE",[before.id]);
  if(active && active.state==='CHECKING' && action==='profileEdit'){
   check(before.local && b.noPurchase===true && String(b.job)===String(active.id) && b.order===active.order_no,
    '상품 확인 중입니다. 연결된 Chrome에서 새로고침하고 공급처 미주문 확인 후 수정하세요.',409);
  }else if(active)check(false,'주문 '+active.order_no+' · '+(active.state==='VERIFY'?'결제 결과 확인 필요':'상품 확인 중')+'. 공급처 주문 내역을 확인하고 미주문인 경우에만 본사에서 미발주 확인 후 해제하세요.',409);
  let after=null;
  if(action==='profileEdit'){
   after=await one('UPDATE gm_dispatch_profile SET pc=$2,profile=$3,login=$4 WHERE id=$1 RETURNING id,mall,pc,profile,login',[before.id,field(b.pc),field(b.profile),field(b.login,160)]);
  }else await rows('UPDATE gm_dispatch_profile SET enabled=false WHERE id=$1',[before.id]);
  await log({shop,profile:before.id,loginChanged:!!after&&after.login!==before.login,job:active?.id,noPurchase:!!active});
  return {};
 }
 if(action==='profileReconnect'){
  check(actor.recentLogin===true,'재연결하려면 발주 로그아웃 후 다시 로그인하세요.',403);
  check(actor.browser && b.confirmed===true && /^[1-9][0-9]{0,17}$/.test(String(b.id)),'연결할 프로필을 확인하세요.',400);
  const target=await one('SELECT id,mall,login,pc,profile,xmin::text AS revision FROM gm_dispatch_profile WHERE enabled AND id=$1 AND member_id=$2 AND shop=$3 FOR UPDATE',[b.id,id,shop]);
  check(target,'본인의 등록 프로필만 연결할 수 있습니다.');
  conflict(['revision','mall','login','pc','profile'].every(k=>target[k]===b.before?.[k]));
  check(!await one('SELECT id FROM gm_dispatch_profile WHERE enabled AND browser_hash=$1',[actor.browser]),'이 브라우저에 이미 연결된 계정이 있습니다.',409);
  const job=await one("SELECT id,state,member_id,shop,mall FROM gm_dispatch_job WHERE profile_id=$1 AND state IN ('CHECKING','VERIFY') FOR UPDATE",[target.id]);
  check(!job || (job.state==='CHECKING' && job.member_id===id && job.shop===shop && job.mall===target.mall),'진행 중인 주문의 담당자 또는 결제 상태를 먼저 확인하세요.',409);
  conflict(await one('UPDATE gm_dispatch_profile SET browser_hash=$2 WHERE id=$1 AND enabled AND xmin::text=$3 RETURNING id',[target.id,actor.browser,target.revision]));
  await log({shop,profile:target.id,job:job?.id});
  return {};
 }
 if(action==='ledger')return require('./dispatch_ledger').read(db,g,b);
 if(action==='profiles')return {profiles:await rows('SELECT id,pc,profile,mall,login,xmin::text AS revision FROM gm_dispatch_profile WHERE enabled AND shop=$1 AND member_id=$2 ORDER BY id',[shop,id])};
 // Only the internal receipt verifier can supply the fifth argument. Never rebind a PC.
 const p=verifiedMobileProfile&&action==='receipt'
  ?await one("SELECT id,mall,login,pc,profile FROM gm_dispatch_profile WHERE enabled AND id=$1 AND member_id=$2 AND shop=$3 FOR UPDATE",[verifiedMobileProfile,id,shop])
  :recovery?await one("SELECT id,mall FROM gm_dispatch_profile WHERE id=$1 FOR UPDATE",[b.profile]):await one(`SELECT id,mall,login,pc,profile FROM gm_dispatch_profile
 WHERE enabled AND browser_hash=$1 AND member_id=$2 AND shop=$3 FOR UPDATE`,[actor.browser,id,shop]);
 // Restore only an existing receipt listener. This action never authorizes a charge.
 if(action==='paymentPrompt'||action==='receiptBinding'){
  check(!actor.hq&&p?.mall==='CPKR'&&typeof b.checkout==='string'&&/^[1-9]\d{6,24}$/.test(b.checkout));
  const d=(await one("SELECT details FROM gm_dispatch_log WHERE action='bindCheckout' AND details->>'checkout'=$1 ORDER BY id DESC LIMIT 1",[b.checkout]))?.details;
  conflict(d&&Number.isSafeInteger(d.cost)&&d.cost>0);
  let work,order,extra;
  if(d.secondary){
   conflict(d.owner===id&&d.shop===shop&&String(d.profile)===String(p.id));
   const active=await one(`SELECT 1 FROM gm_dispatch_auto x JOIN gm_dispatch_assignment da USING(work_id)
    WHERE work_id=$1 AND x.held AND x.quote=$2 AND x.owner_id=$3 AND x.job_id IS NULL
    AND da.member_id=$3 AND da.shop=$4 AND da.assigned_at::text=$5 FOR UPDATE OF x,da`,[d.work,d.cost,id,shop,d.revision]);
   conflict(active);
   work=d.work;order=d.order;extra={secondary:true,work,revision:d.revision};
  }else{
   const j=await one("SELECT * FROM gm_dispatch_job WHERE id=$1 AND profile_id=$2 AND member_id=$3 AND shop=$4 AND state IN ('CHECKING','VERIFY') AND vendor_no IS NULL FOR UPDATE",[d.job,p.id,id,shop]);
   conflict(j&&(await one("SELECT details FROM gm_dispatch_log WHERE action='bindCheckout' AND details->>'job'=$1 ORDER BY id DESC LIMIT 1",[String(j.id)])).details.checkout===b.checkout);
   work=j.work_id;order=j.order_no;extra={job:j.id};
  }
  conflict(await one('SELECT 1'+source+" WHERE w.work_id=$1 AND a.order_no=$2 AND a.mall_code='CPKR' AND w.work_status='RUNNING' AND a.process_status='RUNNING' AND "+eligible+' FOR UPDATE OF w,a,g',[work,order]));
  if(action==='paymentPrompt')await rows("INSERT INTO gm_dispatch_push(order_no,kind,auth_checkout,auth_shop,auth_work) VALUES($1,'auth',$2,$3,$4) ON CONFLICT DO NOTHING",[order,b.checkout,shop,String(work)]);
  return {binding:{...extra,order,checkout:b.checkout,cost:d.cost,profile:p.id,login:p.login}};
 }
 if(action==='ledgerSync'){
  check(!actor.hq&&p?.mall==='CPKR'&&String(p.id)===String(b.profile)&&p.login===b.login);
  return require('./dispatch_ledger').sync(db,g,p,b);
 }
 const j=p && await one("SELECT * FROM gm_dispatch_job WHERE profile_id=$1 AND state IN ('CHECKING','VERIFY') FOR UPDATE",[p.id]);
 if(j&&!recovery)check(j.member_id===id&&j.shop===shop&&j.mall===p.mall);
 if(['shopCertificate','certificateStatus','expenseNumber'].includes(action)){
  check(!actor.hq&&(g.kind==='BUSINESS'||(shop===DEFAULT_SHOP&&id==='derzon')));
  return require('./dispatch_certificate')(db,{action,b,shop,id,check,log,p,j});
 }
 if(p?.mall==='CPKR'&&((action==='poll'&&!b.stop)||['verify','bindCheckout','claim','prepareNext'].includes(action))){
  const transfer=await one("SELECT 1 FROM gm_dispatch_payment WHERE shop=$1 AND preferred='TRANSFER' FOR SHARE",[shop]);
  if(transfer){
   const reason='계좌이체는 쿠팡에서 직접 확인해 주세요. 자동 결제는 지원하지 않습니다.';
   if(action==='poll'){
    await rows('DELETE FROM gm_dispatch_presence WHERE profile_id=$1',[p.id]);
    return {registrationRequired:true,note:reason};
   }
   check(false,reason,409);
  }
  const money=await one("SELECT money_profile FROM gm_dispatch_payment WHERE shop=$1 AND preferred='MONEY' FOR SHARE",[shop]);
  if(money&&(String(p.id)!==String(money.money_profile)||!await one("SELECT 1 FROM gm_dispatch_certificate WHERE shop=$1 AND owner_id=$2 FOR SHARE",[shop,id]))){
   const reason='쿠페이머니 발주 중지 · 샵 사업자등록번호와 결제 프로필을 확인하세요.';
   if(action==='poll'){
    await rows('DELETE FROM gm_dispatch_presence WHERE profile_id=$1',[p.id]);
    return {registrationRequired:true,note:reason};
   }
   check(false,reason,409);
  }
 }
 // A second order can own a checkout without releasing an unrelated manual review.
 // Keep the work RUNNING until a receipt matches the immutable checkout binding.
 if((action==='bindCheckout'||action==='receipt')&&b.secondary===true){
  check(!actor.hq&&p?.mall==='CPKR'&&String(p.id)===String(b.profile)&&p.login===b.login&&
   (g.kind==='BUSINESS'||(shop===DEFAULT_SHOP&&id==='derzon')));
  const {order,checkout,cost,revision,work}=b;
  conflict(typeof checkout==='string'&&/^[1-9]\d{6,24}$/.test(checkout)&&Number.isSafeInteger(cost)&&cost>0);
  await rows("SELECT pg_advisory_xact_lock(hashtext('gm-checkout'),hashtext($1))",[checkout]);
  const binding=await one("SELECT details FROM gm_dispatch_log WHERE action='bindCheckout' AND details->>'checkout'=$1 ORDER BY id DESC LIMIT 1",[checkout]);
  if(action==='bindCheckout'){
   conflict(!binding&&j&&String(j.id)===b.current);
   const r=await run(db,actor,'prepareNext',{profile:b.profile,login:p.login,order,revision,current:b.current,amount:b.amount,
    autoNext:true,reserved:true,entryForRunner:true});
   conflict(String(r.work)===String(work)&&r.item.pi_ii_vi===b.sku&&Number(r.item.quantity)===1&&
    BigInt(cost)*10000n<=BigInt(b.amount)*BigInt(10000-r.margin));
   const saved=await one("SELECT details FROM gm_dispatch_log WHERE actor=$1 AND action='prepareNext' AND details->>'order'=$2 ORDER BY id DESC LIMIT 1",[id,order]);
   conflict(saved?.details.cost===cost&&String(saved.details.work)===String(work)&&saved.details.revision===revision&&String(saved.details.profile)===String(p.id));
   const w=await one("UPDATE gm_auto_order_work SET work_status='RUNNING',mall_account_id=$2,started_at=now(),updated_at=now() WHERE work_id=$1 AND work_status='READY' RETURNING auto_order_no",[work,'profile:'+p.id]);
   conflict(w&&await one("UPDATE gm_auto_order SET process_status='RUNNING',admin_id=$2,mall_account_id=$3,updated_at=now() WHERE auto_order_no=$1 AND process_status='READY' RETURNING auto_order_no",[w.auto_order_no,id,'profile:'+p.id]));
   await rows("UPDATE gm_dispatch_auto SET quote=$2,note='결제 결과 확인 대기' WHERE work_id=$1",[work,cost]);
   await log({secondary:true,checkout,order,cost,work,revision,profile:p.id,shop,owner:id,preferred:'MONEY',arrival:require('./dispatch_arrival')(b.arrival)});
   return {linked:true};
  }
  const d=binding?.details;
  conflict(d?.secondary&&d.order===order&&d.owner===id&&d.shop===shop&&d.profile===p.id&&d.cost===cost&&d.revision===revision&&
   String(d.work)===String(work)&&typeof b.vendor==='string'&&/^[1-9]\d{8,24}$/.test(b.vendor));
  const w=await one('SELECT w.auto_order_no'+source+` JOIN gm_dispatch_auto x USING(work_id)
   JOIN gm_dispatch_assignment da USING(work_id) WHERE w.work_id=$1 AND a.order_no=$2 AND a.mall_code='CPKR'
   AND w.work_status='RUNNING' AND a.process_status='RUNNING' AND da.member_id=$3 AND da.shop=$4 AND da.assigned_at::text=$5
   AND x.held AND x.owner_id=$3 AND x.job_id IS NULL AND x.quote=$6 AND `+eligible+' FOR UPDATE OF g,w,a,x,da',[work,order,id,shop,revision,cost]);
  conflict(w&&!await one('SELECT 1 FROM gm_auto_order WHERE mall_code=$1 AND mall_order_no=$2',[p.mall,b.vendor]));
  const done=await one(`INSERT INTO gm_dispatch_job(work_id,profile_id,order_no,mall,shop,member_id,state,vendor_no,cost)
    VALUES($1,$2,$3,$4,$5,$6,'DONE',$7,$8) RETURNING *`,[work,p.id,order,p.mall,shop,id,b.vendor,cost]);
  await finish(done,w,b.vendor,shop,g.kind==='BUSINESS','쿠팡 주문완료 화면 대조 '+checkout);
  await rows("UPDATE gm_dispatch_auto SET held=false,job_id=$2,note=NULL WHERE work_id=$1",[work,done.id]);
  await log({job:done.id,order,vendor:b.vendor,cost,checkout,arrival:require('./dispatch_arrival')(b.receiptArrival)||d.arrival});
  return {order,vendor:b.vendor};
 }
 if(action==='prepareNext'){
  // Read-only second address form while the current checkout remains locked.
  check(!actor.hq&&p?.mall==='CPKR'&&String(p.id)===String(b.profile)&&p.login===b.login&&j?.state==='CHECKING'&&
   !j.vendor_no&&String(j.id)===String(b.current)&&j.order_no!==b.order);
  const policy=await one('SELECT margin_bp FROM gm_dispatch_policy WHERE enabled FOR SHARE');
  conflict(policy);
  const w=await one(ready+' AND a.order_no=$4 FOR UPDATE OF g,w,a',[p.mall,shop,id,field(b.order)]);
  const multi=b.multiPreview===true;
  conflict(w&&(multi?Number(w.received_item_count)>1:Number(w.received_item_count)===1));
  const hold=await one('SELECT * FROM gm_dispatch_auto WHERE work_id=$1 FOR UPDATE',[w.work_id]);
  const note=b.autoNext===true?'자동 준비 · 결제 금지':'주문서 준비 중 · 결제 금지';
  conflict(!hold?.job_id&&!hold?.quote&&(!hold?.note||hold.note===note));
  if(b.autoNext===true){
   conflict(!multi&&b.revision===w.revision&&hold?.owner_id===id&&!j.cost&&
    !await one('SELECT 1 FROM gm_dispatch_auto WHERE job_id=$1',[j.id])&&
    !!await one("SELECT 1 FROM gm_dispatch_payment WHERE shop=$1 AND preferred='MONEY' AND money_profile=$2 FOR SHARE",[shop,p.id]));
   if(b.reserved===true)conflict(hold.held&&hold.note===note);
   else conflict(!hold.held&&!hold.note);
  }
  const result=await one(`SELECT a.actual_payment_amount AS amount,g.receiver_name,coalesce(nullif(g.receiver_safe_phone,''),nullif(g.receiver_mobile,''),g.receiver_phone) phone,
    g.receiver_zipcode,g.receiver_address1,g.receiver_address2,g.delivery_memo`+source+' WHERE w.work_id=$1',[w.work_id]);
  const {amount,...delivery}=result;
  conflict(Number.isSafeInteger(b.amount)&&Number(amount)>0&&Number(amount)===b.amount);
  if(multi){
   conflict(!b.reserve&&!b.reserved&&!hold?.note&&b.entryForRunner===true);
   const lines=await rows('SELECT pi_ii_vi,quantity FROM gm_auto_order_item WHERE auto_order_no=$1 ORDER BY pi_ii_vi',[w.auto_order_no]);
   conflict(lines.length===Number(w.received_item_count)&&Array.isArray(b.lines)&&b.lines.length===lines.length&&
    lines.every((x,i)=>x.pi_ii_vi&&x.pi_ii_vi===b.lines[i]?.pi_ii_vi&&Number(x.quantity)===b.lines[i].quantity));
   await require('../../services/order_entry').read(db,w.order_no,delivery);
   return {delivery,revision:w.revision,margin:policy.margin_bp,work:w.work_id};
  }
  const item=await one(`SELECT product_name,option_name,option_value,quantity,source_uid,pi_ii_vi,COALESCE(NULLIF(to_jsonb(i)->>'product_url',''),
   (SELECT CASE WHEN count(*)=1 THEN min(o.product_url) END FROM gm_order_item o WHERE o.order_no=i.order_no AND o.pi_ii_vi=i.pi_ii_vi AND o.mall_code=i.mall_code)) AS product_url
    FROM gm_auto_order_item i WHERE auto_order_no=$1`,[w.auto_order_no]);
  await require('./dispatch_link')(db,w.order_no,item);
  conflict(item&&Number(item.quantity)>0);
  if(b.reserve===true){
   conflict(!hold?.note&&b.revision===w.revision&&Number.isSafeInteger(b.cost)&&b.cost>0&&BigInt(b.cost)*10000n<=BigInt(Number(amount))*BigInt(10000-policy.margin_bp));
   await rows(`INSERT INTO gm_dispatch_auto(work_id,held,owner_id,note) VALUES($1,true,$2,$3)
    ON CONFLICT(work_id) DO UPDATE SET held=true,owner_id=$2,note=EXCLUDED.note`,[w.work_id,id,note]);
   await log({work:w.work_id,order:w.order_no,profile:p.id,cost:b.cost,revision:w.revision});
  }
  if(hold?.note)conflict(b.revision===w.revision&&String(hold.owner_id)===id&&b.reserved===true);
  if(b.entryForRunner===true)await require('../../services/order_entry').read(db,w.order_no,delivery);
  const reservation={delivery,item,revision:w.revision,margin:policy.margin_bp,work:w.work_id};
  // Recheck both assignments under the same profile/job locks. Never combine a write.
  if(b.withCurrent===true&&b.autoNext===true&&!b.reserve&&b.entryForRunner===true)
   return {reservation,current:await currentView()};
  return reservation;
 }
 if(action==='shipmentNext'){
  check(!actor.hq&&p?.mall==='CPKR');
  return require('./shipment_refresh').take(p.id);
 }
 if(action==='runnerShipment'){
  check(!actor.hq&&p?.mall==='CPKR');
  return require('./dispatch_shipment')(db,b,id,p.id);
 }
 if(action==='cardJobs'){
  check(!actor.hq&&p?.mall==='CPKR');
  const jobs=await rows("SELECT j.vendor_no FROM gm_dispatch_job j JOIN gm_dispatch_result r ON r.job_id=j.id WHERE j.state='DONE' AND j.mall='CPKR' AND j.profile_id=$1 AND j.shop=$2 AND j.member_id=$3 AND r.payer_shop=$2 AND r.confirmed_at IS NOT NULL ORDER BY j.id DESC LIMIT 1000",[p.id,shop,id]);
  return {vendors:jobs.map(x=>x.vendor_no)};
 }
 if(action==='cardTax'){
  check(!actor.hq&&p?.mall==='CPKR');
  const {vendor,taxable,nonTaxable,vat,total}=b;
  check(typeof vendor==='string'&&/^[1-9]\d{8,24}$/.test(vendor)&&
    [taxable,nonTaxable,vat,total].every(x=>Number.isSafeInteger(x)&&x>=0&&x<=999999999999)&&
    total>0&&taxable+nonTaxable+vat===total&&vat<=Math.ceil(taxable/10),'전표 금액을 확인하세요.',400);
  const done=await one(`SELECT j.id,j.order_no FROM gm_dispatch_job j JOIN gm_dispatch_result r ON r.job_id=j.id
    JOIN gm_auto_order_work w ON w.work_id=j.work_id JOIN gm_auto_order a ON a.auto_order_no=w.auto_order_no
    WHERE j.mall='CPKR' AND j.state='DONE' AND j.vendor_no=$1 AND j.profile_id=$2 AND j.member_id=$3
    AND j.shop=$4 AND r.payer_shop=$4 AND r.confirmed_at IS NOT NULL AND j.cost=$5
    AND a.mall_order_no=j.vendor_no AND a.order_status='ORDERED' AND a.cancel_status='NONE' AND a.return_status='NONE' AND a.exchange_status='NONE' FOR UPDATE OF j,a`,[vendor,p.id,id,shop,total]);
  conflict(done);
  const values=[done.id,vendor,taxable,nonTaxable,vat,total];
  const inserted=await one('INSERT INTO gm_dispatch_card_tax(job_id,vendor_no,taxable,non_taxable,vat,total) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(job_id) DO NOTHING RETURNING job_id',values);
  if(inserted)await log({job:done.id});
  else conflict(await one('SELECT job_id FROM gm_dispatch_card_tax WHERE job_id=$1 AND vendor_no=$2 AND taxable=$3 AND non_taxable=$4 AND vat=$5 AND total=$6',values));
  return {order:done.order_no,vendor,total};
 }
 if(action==='poll')return auto.poll(db,actor,p,j,{...b,shop});
 if(action==='preflight'){
  check(p&&p.mall==='CPKR'&&p.login===b.login&&String(p.id)===String(b.profile)&&b.confirmed===true,'연결된 쿠팡 계정 확인 필요',409);
  const w=await one(ready+' AND a.order_no=$4 FOR UPDATE OF g,w,a',[p.mall,shop,id,field(b.order)]);
  conflict(w);
  const result=await auto.preflight(db,w,b);
  if(b.detail)await log({work:w.work_id,profile:p.id,order:w.order_no,cost:b.cost,note:result.note});
  return result;
 }
 if(action==='view')return currentView(b.order);
 async function currentView(requestedOrder){
  const result={id,shop,profile:p,job:j,queue:[],shopRunner:g.kind==='BUSINESS'||(shop===DEFAULT_SHOP&&id==='derzon')};
  if(p?.mall==='CPKR')result.payment=await one('SELECT revision,preferred,card_profile,money_profile,issuer,last4,transfer_profile,bank,account_last4 FROM gm_dispatch_payment WHERE shop=$1',[shop]);
  if(j)result.salesShop=(await one("SELECT shop FROM gm_order_shop_attribution WHERE order_no=$1 AND state='assigned'",[j.order_no]))?.shop;
  if(requestedOrder){
   const order=field(requestedOrder);
   check(p && p.mall===b.mall && String(p.id)===String(b.profile),'지정한 발주 프로필을 확인하세요.',409);
   if(j)check(j.order_no===order,'이 프로필에 진행 중인 다른 주문이 있습니다. 본사에서 먼저 확인하세요.',409);
   else result.queue=await rows(ready+' AND a.order_no=$4',[p.mall,shop,id,order]);
  }else if(p&&!j)result.queue=await rows(ready+' ORDER BY w.priority DESC,w.requested_at,w.work_id LIMIT 100',[p.mall,shop,id]);
  if(j){
   if(j.state==='VERIFY')result.payers=(await payers()).filter(x=>g.kind==='HQ'||x.shop===shop);
   result.saleAmount=(await one('SELECT a.actual_payment_amount'+source+'WHERE w.work_id=$1',[j.work_id]))?.actual_payment_amount;
   result.automation=await one('SELECT note,quote,held FROM gm_dispatch_auto WHERE job_id=$1',[j.id]);
   result.delivery=await one(`SELECT g.receiver_name,coalesce(nullif(g.receiver_safe_phone,''),nullif(g.receiver_mobile,''),g.receiver_phone) phone,
    g.receiver_zipcode,g.receiver_address1,g.receiver_address2,g.delivery_memo`+source+'WHERE w.work_id=$1 AND w.work_status=\'RUNNING\' AND '+eligible,[j.work_id]);
   if(b.entryForRunner===true&&!actor.hq&&j.mall==='CPKR'&&j.state==='CHECKING'&&!j.vendor_no&&result.delivery)
    await require('../../services/order_entry').read(db,j.order_no,result.delivery);
   result.items=await rows(`SELECT product_name,option_name,option_value,quantity,mall_sale_price,source_uid,pi_ii_vi,
    COALESCE(NULLIF(to_jsonb(i)->>'product_url',''),(
      SELECT CASE WHEN count(*)=1 THEN min(o.product_url) END
      FROM gm_order_item o WHERE o.order_no=i.order_no AND o.pi_ii_vi=i.pi_ii_vi AND o.mall_code=i.mall_code
    )) AS product_url FROM gm_auto_order_item i
    JOIN gm_auto_order_work USING(auto_order_no) WHERE work_id=$1 ORDER BY auto_order_item_id`,[j.work_id]);
   if(p.mall==='CPKR'){
    for(const item of result.items){
     const link=require('../../services/product/landing').landing(item.product_url);
     const [pid,,vid]=String(item.pi_ii_vi||'').replace(/^CPKR_/,'').split('_');
     if(link?.context && link.pid===pid && link.vid!==vid)item.entry_only=true;
    }
   }
  }
  return result;
 }
 check(p && String(b.profile)===String(p.id),'현재 연결된 프로필을 확인하세요.');
 if(action==='claim'){
  conflict(!j && b.login===p.login);
  const w=await one(ready+' AND w.work_id=$4 FOR UPDATE OF g,w,a',[p.mall,shop,id,b.work]);
  conflict(w && (!b.order || (w.order_no===b.order && b.mall===p.mall)));
  const job=await one(`INSERT INTO gm_dispatch_job(work_id,profile_id,order_no,mall,shop,member_id,state)
    VALUES($1,$2,$3,$4,$5,$6,'CHECKING') RETURNING id`,[w.work_id,p.id,w.order_no,p.mall,shop,id]);
  await rows("UPDATE gm_auto_order_work SET work_status='RUNNING',admin_id=$2,mall_account_id=$3,started_at=now(),updated_at=now() WHERE work_id=$1",[w.work_id,id,'profile:'+p.id]);
  await rows("UPDATE gm_auto_order SET process_status='RUNNING',admin_id=$2,mall_account_id=$3,updated_at=now() WHERE auto_order_no=$1",[w.auto_order_no,id,'profile:'+p.id]);
  await rows("UPDATE gm_dispatch_auto SET job_id=$2,note='상품 준비 중' WHERE work_id=$1 AND NOT held",[w.work_id,job.id]);
  await log({job:job.id,work:w.work_id,profile:p.id,operator:id,kind:g.kind,assignedShop:shop,salesShop:w.sales_shop});
  return {};
 }
 conflict(j && String(b.job)===String(j.id));
 const w=await one(`SELECT w.auto_order_no`+source+`WHERE w.work_id=$1 AND w.work_status='RUNNING' AND a.process_status='RUNNING' AND `+eligible+' FOR UPDATE OF g,w,a',[j.work_id]);
 if(action==='report'){
  conflict(w&&b.login===p.login);
  const result=await auto.report(db,j,b);
  if(!b.probe)await log({job:j.id,cost:b.cost,note:result.note});
  return result;
 }
 if(action==='receipt'||action==='bindCheckout'){
  conflict(w && p.mall==='CPKR' && j.order_no===b.order && b.login===p.login && ['CHECKING','VERIFY'].includes(j.state));
  conflict(/^[1-9]\d{6,24}$/.test(field(b.checkout,25)) && Number.isSafeInteger(b.cost) && b.cost>0);
  if(action==='bindCheckout'){
   conflict(j.state==='CHECKING');
   const item=await one(`SELECT count(*) AS n FROM gm_auto_order_item WHERE auto_order_no=$1`,[w.auto_order_no]);
   conflict(Number(item.n)===1);
   await rows("SELECT pg_advisory_xact_lock(hashtext('gm-checkout'),hashtext($1))",[b.checkout]);
   conflict(!await one("SELECT 1 FROM gm_dispatch_log WHERE action='bindCheckout' AND details->>'checkout'=$1 AND details->>'job'<>$2",[b.checkout,String(j.id)]));
   const payment=await one('SELECT preferred,card_profile,money_profile,issuer,last4,transfer_profile,bank,account_last4 FROM gm_dispatch_payment WHERE shop=$1 AND preferred IS NOT NULL FOR SHARE',[shop]);
   if(payment)conflict(String(payment.preferred==='CARD'?payment.card_profile:payment.money_profile)===String(p.id));
   await log({job:String(j.id),checkout:b.checkout,cost:b.cost,preferred:payment?.preferred,arrival:require('./dispatch_arrival')(b.arrival)});
   return {payment};
  }
  const binding=await one(`SELECT details FROM gm_dispatch_log WHERE action='bindCheckout' AND details->>'job'=$1 ORDER BY id DESC LIMIT 1`,[String(j.id)]);
  conflict(binding?.details.checkout===b.checkout && binding.details.cost===b.cost && /^[1-9]\d{8,24}$/.test(field(b.vendor,25)));
  const prep=await one('SELECT held,quote FROM gm_dispatch_auto WHERE job_id=$1 FOR UPDATE',[j.id]);
  conflict(!prep || (!prep.held && Number(prep.quote)===b.cost));
  conflict((await payers()).some(x=>x.shop===shop));
  conflict(!await one("SELECT 1 FROM gm_auto_order WHERE mall_code=$1 AND lower(mall_order_no)=lower($2)",[p.mall,b.vendor]));
  await finish(j,w,b.vendor,shop,g.kind==='BUSINESS','쿠팡 주문완료 화면 대조 '+b.checkout);
  const receiptArrival=require('./dispatch_arrival')(b.receiptArrival);
  const arrival=receiptArrival||binding.details.arrival||null;
  await log({job:j.id,order:j.order_no,vendor:b.vendor,cost:b.cost,checkout:b.checkout,arrival,
   arrivalSource:receiptArrival?'receipt':arrival?'checkout':null});
  return {order:j.order_no,vendor:b.vendor};
 }
 if(action==='verify'){
  check(b.login===p.login,'구매 ID가 변경됐습니다. 새로고침 후 공급처 계정을 다시 확인하세요.',409);
  conflict(w && j.state==='CHECKING' && b.confirmed===true);
  if(await one('SELECT 1 FROM gm_dispatch_auto WHERE job_id=$1',[j.id])){
   const result=await auto.report(db,j,{cost:b.cost});
   check(result.okToVerify,'실제 총액과 마진을 확인하세요. 조건 미달 시 결제를 중지하세요.',409);
   await log({job:j.id,quote:b.cost});
  }
  await rows("UPDATE gm_dispatch_job SET state='VERIFY',changed_at=now() WHERE id=$1",[j.id]);
 }else{
  conflict((action==='done'||recovery) && j.state==='VERIFY' && b.confirmed===true);
  if(recovery)conflict(j.order_no===b.order && field(b.reason,240));
  const no=field(b.vendor,100);
  check(/^[A-Za-z0-9_-]+$/.test(no)&&Number.isSafeInteger(b.cost)&&b.cost>0&&b.cost<=999999999999,'공급처 주문번호와 실제 결제액을 확인하세요.',400);
  conflict(!await one("SELECT 1 FROM gm_auto_order WHERE mall_code=$1 AND lower(mall_order_no)=lower($2)",[p.mall,no]));
  conflict(w);
  const payer=field(b.payer,18);
  check((recovery||g.kind==='HQ'||payer===shop)&&(await payers()).some(x=>x.shop===payer),'대금 부담 사업자를 확인하세요.');
  const confirmed=recovery||payer===j.shop;
  await finish(j,w,no,payer,confirmed,recovery?b.reason:null);
 }
 await log(recovery?{job:j.id,reason:b.reason}:{job:j.id});
 return {};
}
module.exports={run,grant,check,available,ready};
