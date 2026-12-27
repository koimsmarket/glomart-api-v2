'use strict';
// Only visible session indicators, never credentials or cookies.
function coupangSession(login){
 if(location.origin!=='https://www.coupang.com'||!login)return 'unknown';
 const visible=e=>e.getClientRects().length&&getComputedStyle(e).visibility!=='hidden';
 const links=Array.from(document.querySelectorAll('a[href]')).filter(visible);
 const auth=type=>links.filter(e=>{
  const u=new URL(e.href,location.href);
  return u.origin==='https://login.coupang.com'&&u.pathname==='/login/'+type+'.pang'&&
   e.innerText.trim()===(type==='login'?'로그인':'로그아웃');
 });
 const ids=Array.from(document.querySelectorAll('[data-login-id],[data-testid="account-email"],.user-email')).filter(visible);
 if(ids.length===1)return (ids[0].dataset.loginId||ids[0].innerText).trim().toLowerCase()===login.toLowerCase()?'matched':'mismatch';
 if(ids.length)return 'unknown';
 if(auth('logout').length&&!auth('login').length)return 'signed';
 if(auth('login').length&&!auth('logout').length)return 'expired';
 return 'unknown';
}
const sessionText={matched:'쿠팡 등록 계정 확인 완료',signed:'쿠팡 로그인 유지 · 구매 계정 ID 확인 필요',mismatch:'다른 쿠팡 계정입니다. 발주 중지',unknown:'쿠팡 로그인 상태 확인 필요',expired:'쿠팡 로그인 필요 · Chrome 자동 로그인 또는 직접 인증'};
const proofKey='cp-confirmed-v1';
function profileKey(p){
 if(!p?.login||!p.id||p.mall!=='CPKR')throw Error('쿠팡 프로필 확인 필요');
 return JSON.stringify([p.id,p.mall,p.pc,p.profile,p.login.trim().toLowerCase()]);
}
async function remembered(p){
 const proof=(await chrome.storage.session.get(proofKey))[proofKey];
 return proof===profileKey(p);
}
async function accountState(p,state,confirm=false){
 if(p.mall!=='CPKR')return state;
 if(state==='matched'||(state==='signed'&&confirm)){
  await chrome.storage.session.set({[proofKey]:profileKey(p)});
  return 'matched';
 }
 if(state==='signed'&&await remembered(p))return 'matched';
 await chrome.storage.session.remove(proofKey);
 return state;
}
async function recoverLogin(tabId,login){
 const inspect=async()=>inject(tabId,coupangSession,login);
 let state=await inspect();
 if(state!=='expired')return state;
 await chrome.storage.session.remove(proofKey);
 const home='https://www.coupang.com/';
 const target='https://login.coupang.com/login/login.pang?rtnUrl='+encodeURIComponent(home);
 await chrome.tabs.update(tabId,{active:true,url:target});
 for(let i=0;i<45;i++){
  await delay(1000);
  const t=await chrome.tabs.get(tabId);
  if(t.status==='complete'&&t.url?.startsWith(home)){
   state=await inspect();
   break;
  }
 }
 return state;
}

function slotKey(p){return 'dispatch-address:'+profileKey(p);}
async function phoneTag(phone){
 const digits=String(phone||'').replace(/[^0-9]/g,'').replace(/^82/,'').replace(/^0/,'');
 if(!/^10[0-9]{8}$/.test(digits))throw Error('휴대폰 번호 확인 필요');
 return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(digits))),v=>v.toString(16).padStart(2,'0')).join('');
}
async function deliverySlot(p){
 const key=slotKey(p);
 return (await chrome.storage.local.get(key))[key];
}

async function startupSession(p){
 const home='https://www.coupang.com/';
 const tabs=await chrome.tabs.query({url:home+'*'});
 const usable=tabs.filter(t=>!t.discarded&&!t.pendingUrl&&t.status==='complete'&&t.url?.startsWith(home));
 const existing=usable.find(t=>t.url===home);
 const product=usable.find(t=>t.url.startsWith(home+'vp/products/'));
 if(!existing&&product&&await remembered(p)){
  const state=await inject(product.id,coupangSession,p.login);
  if(['matched','signed','mismatch'].includes(state))return accountState(p,state);
  if(state==='expired')await chrome.storage.session.remove(proofKey);
 }
 const tab=existing||await chrome.tabs.create({active:false,url:home});
 if(!existing)await loaded(tab.id);
 return accountState(p,await recoverLogin(tab.id,p.login));
}
