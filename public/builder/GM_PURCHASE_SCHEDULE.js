(function(){
 const $=id=>document.getElementById(id);
 const panel=$('purchaseSchedule');
 panel.oninput=()=>panel.dataset.edited='yes';
 window.paintPurchaseSchedule=items=>{
  if(panel.dataset.edited)return;
  const row=items.find(x=>x.config_key==='purchase_schedule');
  const p=row?JSON.parse(row.config_value):{days:7,day:1,auto:false,monthly:false};
  $('confirmDays').value=p.days;$('closeDay').value=p.day;
  $('autoConfirmOn').checked=p.auto;$('monthlyCloseOn').checked=p.monthly;
  panel.disabled=false;
 };
 async function post(path,data){
  const password=await window.GMBuilderAskAdminPassword();
  if(!password)return false;
  const r=await fetch(API+'/api/gm/builder/'+path,{method:'POST',headers:{'Content-Type':'application/json','x-gm-builder-admin-password':password},body:JSON.stringify(data)});
  if(!r.ok||!(await r.json()).ok)throw Error('인증과 입력값을 확인해 주세요.');
  return true;
 }
 $('saveSchedule').onclick=async()=>{
  const status=$('scheduleMsg');
  const p={days:$('confirmDays').valueAsNumber,day:$('closeDay').valueAsNumber,auto:$('autoConfirmOn').checked,monthly:$('monthlyCloseOn').checked};
  if(!$('confirmDays').reportValidity()||!$('closeDay').reportValidity())return;
  if((p.auto||p.monthly)&&!confirm('기한이 지난 기존 주문 또는 승인된 월 정산도 처리됩니다. 선택한 자동 처리를 켤까요?'))return;
  try{
   if(await post('config',{config_key:'purchase_schedule',config_value:JSON.stringify(p),value_type:'JSON',category:'GPAY',mode:'FIXED',enabled:true,description:'배송완료 후 확정 기간 및 월 정산일'})){
    delete panel.dataset.edited;status.textContent='저장했습니다. 1분 이내에 적용됩니다.';
   }
  }catch(e){status.textContent=e.message;}
 };
 $('submitCloseReview').onclick=async()=>{
  const data={};
  for(const input of $('closeReview').querySelectorAll('[name]')){
   if(!input.reportValidity())return;
   data[input.name]=input.type==='number'?input.valueAsNumber:input.value.trim();
  }
  if(!confirm(data.recipient+' / '+data.month+' / '+data.gross+'원 정산 검토를 등록할까요? 예약일이 지났고 월 정산이 켜져 있으면 바로 처리됩니다.'))return;
  try{if(await post('purchase-confirm/review',data))$('reviewMsg').textContent='검토 등록 완료';}
  catch(e){$('reviewMsg').textContent=e.message;}
 };
})();