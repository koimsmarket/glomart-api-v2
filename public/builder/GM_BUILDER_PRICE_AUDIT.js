(function(){'use strict';
const $=id=>document.getElementById(id);let scanId='',offset=0,rows=[];
const fmt=v=>v==null?'—':Number(v).toLocaleString('ko-KR');
const priceLabel={normal_price:'글로마트 판매가격 (normal_price)',sell_price:'글로마트 판매가격 (sell_price)',mall_sale_price:'쇼핑몰 구입원가 후보 (mall_sale_price)',raw_price:'쇼핑몰 원가 (raw_price)'};
const issueLabel={OK:'정상',MARGIN_MISMATCH:'마진 불일치',SELL_PRICE_MISMATCH:'판매가격 불일치 또는 값 없음',SOURCE_MISSING:'쇼핑몰 원가 누락',PRICE_MISSING:'판매가격 누락',SELL_PRICE_MISSING:'판매가격 누락'};
const kindLabel={option:'옵션',product:'상품'};
const showIssue=v=>(issueLabel[v]||v)+' ('+v+')';
const esc=v=>String(v==null?'':v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
async function request(url,options){const r=await fetch(url,Object.assign({credentials:'same-origin',cache:'no-store'},options||{}));const j=await r.json();if(!r.ok||!j.ok)throw Error(j.error||'HTTP '+r.status);return j;}
function status(s){$('status').textContent=s;}
function clear(){priceSchemaReady=false;scanId='';offset=0;rows=[];$('rows').innerHTML='<tr><td colspan="13">검사 전</td></tr>';$('next').disabled=true;$('prev').disabled=true;}
async function scan(){clear();$('scan').disabled=true;status('전체 가격 검증 및 집계 중…');try{const j=await request('/api/gm/builder/price-audit/scan?mall='+encodeURIComponent($('mall').value));scanId=j.scan_id;const counts=j.counts||[];const total=counts.reduce((n,r)=>n+Number(r.count),0),bad=counts.filter(r=>r.issue!=='OK').reduce((n,r)=>n+Number(r.count),0);$('counts').innerHTML='<span>전체 검사 대상 '+fmt(total)+'건</span><span>가격별 정상·불일치 건수는 아래 두 표에서 각각 확인</span>';const split=j.counts_by_column||[];
const descriptions={OK:'마진 정책으로 계산한 정상 판매가격과 현재 저장된 판매가격이 같습니다.',MARGIN_MISMATCH:'현재 저장된 판매가격이 마진 정책으로 계산한 가격보다 높거나 낮습니다. 원가 확인 후 교정 대상입니다.',SELL_PRICE_MISMATCH:'sell_price가 예상 판매가격과 다르거나 값이 없습니다. 컬럼 상태 확인이 필요합니다.',SOURCE_MISSING:'쇼핑몰 구입원가 후보가 없거나 0원이어서 정상 판매가격을 계산할 수 없습니다.',PRICE_MISSING:'normal_price 판매가격이 없거나 0원입니다.',SELL_PRICE_MISSING:'sell_price 판매가격이 비어 있습니다.'};
for(const [column,id] of [['normal_price','normalCounts'],['sell_price','sellCounts']]){
 const items=split.filter(r=>r.price_column===column);
 const schemaOk=!!j.columns?.ready;
 $(id).innerHTML=items.length?'<table class="audit-summary-table"><thead><tr><th>구분</th><th>DB 컬럼 / 항목명</th><th>건수</th><th>부연설명</th></tr></thead><tbody>'+items.map(r=>{
 const source=r.issue==='SOURCE_MISSING';const col=source?'mall_sale_price':column;
 const name=source?'쇼핑몰 구입원가 후보':column==='normal_price'?'글로마트 판매가격':'글로마트 판매가격 (별도 컬럼)';
 const extra=column==='sell_price'&&!schemaOk?' DB 컬럼 확인 실패로 실제 가격 불일치로 확정할 수 없습니다.':'';
 return '<tr><td>'+esc(kindLabel[r.kind]||r.kind)+'</td><td><code>'+esc(col)+'</code> · '+esc(name)+' · '+esc(showIssue(r.issue))+'</td><td>'+fmt(r.count)+'건</td><td>'+esc((descriptions[r.issue]||'검사 결과를 확인하세요.')+extra)+'</td></tr>';}).join('')+'</tbody></table>':'<p>집계 자료 없음 (서버 응답 확인 필요)</p>';
}
priceSchemaReady=!!j.columns?.ready;
setPriceButtons();
if(!priceSchemaReady)status('sell_price 스키마 확인 필요: 버튼은 표시·선택할 수 있지만 실제 실행은 서버 사전 검사에서 차단됩니다.');
else status('집계 완료. mall_sale_price 원가 정확성을 별도 확인해야 합니다.');
await list();}catch(e){status('검사 실패: '+e.message);}finally{$('scan').disabled=false;}}
async function list(){if(!scanId)return;try{const j=await request('/api/gm/builder/price-audit/list?scan_id='+encodeURIComponent(scanId)+'&offset='+offset+'&limit=100');rows=j.rows||[];$('rows').innerHTML=rows.map(r=>'<tr><td>'+esc(kindLabel[r.kind]||r.kind)+'</td><td>'+esc(r.mall_code)+'</td><td>'+esc(r.product_id)+'</td><td>'+esc(r.item_id)+'</td><td>'+esc(r.vendor_item_id)+'</td><td>'+fmt(r.raw)+'</td><td>'+((Number(r.margin_rate)||0)*100).toFixed(0)+'%</td><td>'+fmt(r.current)+'</td><td>'+esc(showIssue(r.normal_issue))+'</td><td>'+fmt(r.sell_current)+'</td><td>'+esc(showIssue(r.sell_issue))+'</td><td>'+fmt(r.expected)+'</td><td>'+fmt(r.expected==null?null:Number(r.expected)-Number(r.current||0))+'</td></tr>').join('')||'<tr><td colspan="13">불일치 없음</td></tr>';$('page').textContent='조회 '+(offset+1)+' ~ '+(offset+rows.length)+'건 (상세 조회 전용 · 전체 교정은 아래 서버 작업 사용)';$('prev').disabled=offset===0;$('next').disabled=rows.length<100;}catch(e){status('목록 오류: '+e.message);}}
$('scan').onclick=scan;$('prev').onclick=()=>{offset=Math.max(0,offset-100);list();};$('next').onclick=()=>{offset+=100;list();};
let jobId='',priceSchemaReady=false,jobRunning=false;
function setPriceButtons(){for(const id of ['priceCoupang','priceAli'])$(id).disabled=jobRunning;}
async function refreshJob(){try{const j=await request('/api/gm/builder/price-audit/job/status'+(jobId?'?id='+encodeURIComponent(jobId):''));const v=j.job;if(!v){$('jobState').textContent='작업 기록 없음 (서버 재시작 시 진행 상태는 복원되지 않음)';jobRunning=false;setPriceButtons();return;}jobId=v.id;const total=Number(v.total||0),processed=Number(v.processed||0);$('jobState').textContent=['작업: '+(v.type==='price'?'전체 판매가격 교정':'전체 단위가격 갱신'),'쇼핑몰: '+v.mall,'상태: '+v.state,'대상: '+fmt(total)+'건','처리: '+fmt(processed)+'건','수정: '+fmt(v.updated)+'건','건너뜀: '+fmt(v.skipped)+'건','남음(추정): '+fmt(Math.max(0,total-processed))+'건','진행률: '+(total?Math.min(100,processed/total*100).toFixed(2)+'%':'집계 대기'),'단위가격 성공/실패: '+fmt(v.unit_ok)+' / '+fmt(v.unit_failed),v.error?'오류: '+v.error:'',v.notes?'참고: '+v.notes:'','※ 서버 재시작 후 자동 재개는 지원하지 않습니다.'].filter(Boolean).join('\n');$('jobStop').disabled=v.state!=='running';jobRunning=v.state==='running';$('unitAll').disabled=jobRunning;setPriceButtons();}catch(e){$('jobState').textContent='조회 실패: '+e.message;}}
async function beginJob(type,mallOverride){const isPrice=type==='price';if(isPrice&&!$('sourceAck').checked){alert('원가 후보의 정확성을 확인한 뒤 확인란을 체크해야 합니다.');return;}const prompt=isPrice?(mallOverride==='CPKR'?'쿠팡':'알리')+'의 모든 상품·옵션 가격 불일치를 서버에서 자동 교정하고 단위가격을 갱신합니다. 실제 원가를 검증했습니까?':'전체 상품·옵션의 단위가격을 기존 계산기로 다시 계산합니다. 계속하시겠습니까?';if(!confirm(prompt))return;const password=await window.GMBuilderAskAdminPassword();if(!password)return;try{const j=await request('/api/gm/builder/price-audit/job/start',{method:'POST',headers:{'Content-Type':'application/json','x-gm-builder-admin-password':password},body:JSON.stringify({type,mall:mallOverride||$('mall').value,confirm:isPrice?'REPAIR_ALL_PRICES':'RECALCULATE_ALL_UNITS',source_ack:$('sourceAck').checked})});jobId=j.job.id;await refreshJob();}catch(e){$('jobState').textContent='시작 실패 (서버에서 변경한 데이터 없음): '+e.message;if(/DUAL_PRICE_SCHEMA_MISSING/.test(e.message))$('jobState').textContent+='\nDB의 두 테이블에서 sell_price/normal_price/mall_sale_price 존재 여부를 확인하세요.';}}
$('unitAll').onclick=()=>beginJob('unit');$('priceCoupang').onclick=()=>beginJob('price','CPKR');$('priceAli').onclick=()=>beginJob('price','ALKR');$('jobRefresh').onclick=refreshJob;
$('jobStop').onclick=async()=>{if(!confirm('현재 작업 중단을 요청합니까?'))return;const password=await window.GMBuilderAskAdminPassword();if(!password)return;try{await request('/api/gm/builder/price-audit/job/stop',{method:'POST',headers:{'Content-Type':'application/json','x-gm-builder-admin-password':password},body:'{}'});await refreshJob();}catch(e){$('jobState').textContent='중단 실패: '+e.message;}};
setPriceButtons();refreshJob();setInterval(()=>{if(jobRunning)refreshJob();},3000);
})();