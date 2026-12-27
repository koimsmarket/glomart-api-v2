'use strict';
const home='https://www.coupang.com/',orders='https://mc.coupang.com/ssr/desktop/order/list',
 historyPage='https://mc.coupang.com/ssr/desktop/cancel-return-exchange/list';
const $=s=>document.getElementById(s);
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
function inspect(){
 const links=Array.from(document.links).filter(a=>a.getClientRects().length);
 const auth=type=>links.some(a=>a.origin==='https://login.coupang.com'&&a.pathname==='/login/'+type+'.pang'&&a.innerText.trim()===(type==='login'?'로그인':'로그아웃'));
 const text=document.body.innerText;
 return {signed:auth('logout')&&!auth('login'),out:auth('login')&&!auth('logout'),
  orders:text.includes('주문목록'),cancel:[...document.querySelectorAll('button')].some(b=>b.innerText.trim()==='주문취소'&&!b.disabled&&b.getClientRects().length),
  history:text.includes('취소/반품/교환 신청한 내역'),pay:links.some(a=>a.href==='https://payment.coupang.com/rocketpay/mypage')};
}
async function check(id,url){
 await chrome.tabs.update(id,{url});
 for(let i=0;i<40;i++){
  await sleep(300);
  const tab=await chrome.tabs.get(id);
  if(tab.status!=='complete'||tab.pendingUrl||!tab.url||tab.url.split(/[?#]/)[0]!==url)continue;
  const [{result}]=await chrome.scripting.executeScript({target:{tabId:id},func:inspect});
  if(url===home?(result.signed||result.out):url===orders?result.orders:result.history)return result;
 }
 throw Error('unknown');
}
$('run').onclick=async()=>{
 $('arm').disabled=$('run').disabled=true;
 let id;
 try{
  $('result').textContent='로그인 및 취소 화면 확인 중…';
  id=(await chrome.tabs.create({url:'about:blank',active:false})).id;
  if(!(await check(id,home)).signed)throw Error();
  const list=await check(id,orders);
  const hist=await check(id,historyPage);
  $('result').textContent=['쿠팡 로그인 확인',list.cancel?'주문취소 버튼 확인 · 실행 안 함':'주문취소 버튼 미확인',
   hist.history?'취소 내역 화면 확인':'취소 내역 미확인',list.pay?'쿠페이 관리 링크 확인':'쿠페이 관리 링크 미확인','원터치 해제 미확인 · 위임 실행 차단'].join('\n');
  $('arm').disabled=false;
 }catch{$('result').textContent='로그인 또는 화면 미확인 · 위임 실행 차단';}
 finally{if(id)await chrome.tabs.remove(id).catch(()=>{});$('run').disabled=false;}
};
function armInput(){
 if(location.origin!=='https://www.coupang.com')return false;
 const logout=[...document.links].find(a=>a.origin==='https://login.coupang.com'&&a.pathname==='/login/logout.pang'&&a.innerText.trim()==='로그아웃'&&a.getClientRects().length);
 if(!logout)return false;
 const modal=document.createElement('dialog');
 modal.style.cssText='padding:50px;border:3px solid #056478;border-radius:18px;font:20px system-ui;line-height:2;color:#17334a';
 modal.innerText='글로마트 · 취소 위임 진단\n이 영역을 클릭하거나 키를 누르면 즉시 쿠팡 로그아웃을 시도합니다.';
 let stopped=false;
 window.glomartStop=()=>{
  if(stopped)return;
  stopped=true;
  modal.innerText='수동 입력 차단 · 로그아웃 중';
  chrome.runtime.sendMessage({signedOut:true}).catch(()=>{});
  chrome.runtime.sendMessage({intervention:true,at:Date.now()}).catch(()=>{});
  location.replace('https://login.coupang.com/login/logout.pang?rtnUrl='+encodeURIComponent('https://www.coupang.com/'));
 };
 document.body.append(modal);modal.showModal();blockInput();
 return true;
}
$('arm').onclick=async()=>{
 $('arm').disabled=$('run').disabled=true;
 let id,at=0;
 const event=(m,s)=>{if(id&&s.tab?.id===id&&s.frameId===0&&s.origin==='https://www.coupang.com'&&m.intervention&&!at)at=m.at;};
 chrome.runtime.onMessage.addListener(event);
 try{
  $('status').textContent='차단 시험 준비 중';
  id=(await chrome.tabs.create({url:'about:blank',active:false})).id;
  if(!(await check(id,home)).signed)throw Error();
  await chrome.scripting.executeScript({target:{tabId:id},files:['cancel-input.js']});
  if(!(await chrome.scripting.executeScript({target:{tabId:id},func:armInput}))[0].result)throw Error();
  await chrome.tabs.update(id,{active:true});
  for(let i=0;i<300&&!at;i++)await sleep(200);
  if(!at){$('status').textContent='시험 시간 만료 · 로그아웃 미확인';return;}
  $('status').textContent='수동 입력 감지 · 세션 종료 확인 중';
  for(let i=0;i<40;i++){
   await sleep(250);
   const tab=await chrome.tabs.get(id);
   if(tab.status==='complete'&&tab.url?.startsWith(home)&&
    (await chrome.scripting.executeScript({target:{tabId:id},func:inspect}))[0]?.result.out){
    const ms=Date.now()-at;
    if(!(await check(id,home)).out)throw Error();
    $('status').textContent='수동 입력 차단 · '+ms+'ms 후 로그아웃 표시 · 재조회에서도 비로그인 확인';
    return;
   }
  }
  throw Error();
 }catch{$('status').textContent='로그아웃 미확인 · 세션을 직접 확인하세요.';}
 finally{
  chrome.runtime.onMessage.removeListener(event);
  if(id)await chrome.tabs.remove(id).catch(()=>{});
  $('run').disabled=false;
 }
};
