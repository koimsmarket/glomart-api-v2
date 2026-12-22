(function(){
 'use strict';
 const box=document.getElementById('gmMainDisplay');
 const field=k=>box.querySelector('[name="'+k+'"]');
 const status=box.querySelector('output'),body=box.querySelector('tbody');
 let busy=false;
 function clear(){body.replaceChildren();status.textContent='조회해 주세요.';field('uid').value='';}
 for(const key of ['shop','market','section'])field(key).oninput=clear;
 box.addEventListener('click',async e=>{
  const action=e.target.dataset.action;
  if(!action||busy)return;
  const data={action,market:field('market').value.trim().toUpperCase(),shop:field('shop').value.trim(),
   section:field('section').value,uid:field('uid').value.trim(),position:Number(field('position').value)};
  if(action!=='list'&&!data.uid){status.textContent='상품 UID를 입력하세요.';return;}
  busy=true;status.textContent='처리 중';
  const controls=box.querySelectorAll('input,button,select');
  controls.forEach(x=>x.disabled=true);
  try{
   const res=await fetch('/api/gm/builder/main-display',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
   const out=await res.json();
   if(!out.ok)throw Error(res.status===401?'관리자 인증을 확인하세요.':res.status===400?'국가, 샵, 상품 UID, 순서를 확인하세요.':'진열 DB 상태를 확인하세요.');
   body.replaceChildren();
   for(const x of out.rows){
    const tr=body.insertRow(),button=document.createElement('button');
    button.type='button';button.textContent=x.product_uid;
    button.onclick=()=>{field('uid').value=x.product_uid;field('position').value=x.position??100;};
    tr.insertCell().append(button);
    for(const value of [x.product_name,x.normal_price,x.last_seen_at?new Date(x.last_seen_at).toLocaleString():'—',
     x.soldout_yn==='Y'?'품절':x.sale_status,x.exposures||0,x.recent||0,x.total||0,x.enabled==null?(x.total?'후보':'노출만'):x.enabled?'지정 '+x.position:'제외']){
     tr.insertCell().textContent=value;
    }
   }
   status.textContent=(action==='list'?'조회':'반영')+' 완료 · '+out.rows.length+'건 (최대 300건)';
  }catch(err){status.textContent=err.message;}
  finally{busy=false;controls.forEach(x=>x.disabled=false);}
 });
})();