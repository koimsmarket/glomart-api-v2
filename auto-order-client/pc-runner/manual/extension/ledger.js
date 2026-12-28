'use strict';
// Read only the transaction tabs, never payment controls, account numbers or descriptions.
async function readTransactions(){
 if(location.origin!=='https://rocketpay.coupang.com'||location.pathname!=='/rocketpay/mypage')return {error:'쿠페이 관리 화면 확인'};
 const doc=[...document.querySelectorAll('iframe')].map(x=>x.contentDocument).find(d=>d?.location.pathname==='/rocketpay/balance/history/historyList');
 if(!doc)return {error:'쿠페이 잔액을 눌러 사용내역을 열어 주세요.'};
 const parse=s=>Number(s.replace(/[^\d]/g,''));
 const balance=()=>{
  const nodes=[...document.querySelectorAll('a')].filter(n=>n.getClientRects().length&&/^[\d,]+\s*원$/.test(n.innerText.trim()));
  const m=document.body.innerText.replace(/\s/g,'').match(/쿠페이머니([\d,]+)원(?:자동충전|인출|충전|사용내역)/);
  if(m)return parse(m[1]);
  const sums=[...new Set([...document.querySelectorAll('a,[role=link],strong,span,div')].filter(n=>n.getClientRects().length&&/^[\d,]+원$/.test(n.innerText.replace(/\s/g,''))&&n.parentElement?.innerText.replace(/\s/g,'').includes('쿠페이머니')).map(n=>parse(n.innerText)))];
  return nodes.length===1?parse(nodes[0].innerText):sums.length===1?sums[0]:null;
 };
 const before=balance();
 if(before==null)return {error:'상단 머니 잔액 확인 필요'};
 const rows=[],wait=ms=>new Promise(r=>setTimeout(r,ms));
 for(const [tab,method] of [['계좌','TRANSFER'],['카드','CARD'],['머니','MONEY']]){
  const buttons=[...doc.querySelectorAll('li')].filter(n=>n.innerText.trim()===tab&&n.getClientRects().length&&!n.closest('form'));
  if(buttons.length!==1)return {error:tab+' 조회 탭 확인'};
  buttons[0].click();await wait(1100);
  const list=()=>[...doc.querySelectorAll('li')].map(n=>n.innerText.replace(/\s/g,'')).filter(t=>/^20\d\d\.\d\d\.\d\d/.test(t));
  for(let i=0;i<12&&!list().length&&!doc.body.innerText.includes('사용내역이 없습니다');i++)await wait(250);
  if(!list().length&&!doc.body.innerText.includes('사용내역이 없습니다'))return {error:tab+' 내역 로딩 확인'};
  for(const text of list()){
   const stamp=text.match(/^(20\d\d)\.(\d\d)\.(\d\d)\(.+?\)(\d\d:\d\d)\|?(결제취소|취소|환불|결제|충전|인출)/);
   const money=text.match(/쿠페이머니([+\-−]?[\d,]+)원([\d,]+)원\(잔액\)$/);
   const other=text.match(/([+\-−]?[\d,]+)원$/);
   if(!stamp||(method==='MONEY'?!money:!other||money||method==='TRANSFER'&&!text.includes('계좌')||method==='CARD'&&!text.includes('카드')))return {error:tab+' 내역 형식 확인 필요'};
   const kind=({결제:'PAY',충전:'TOPUP',인출:'WITHDRAW',환불:'REFUND',취소:'CANCEL',결제취소:'CANCEL'})[stamp[5]];
   const vendor=text.match(/,([1-9]\d{8,24})(?=쿠페이)/)?.[1]||null;
   rows.push({time:stamp[1]+'-'+stamp[2]+'-'+stamp[3]+' '+stamp[4],method,kind,vendor,amount:parse((money||other)[1]),balance:money?parse(money[2]):null});
  }
 }
 if(before!==balance())return {error:'잔액 변경 · 새로고침 후 다시 확인하세요.'};
 return {rows,balance:before};
}
async function ledgerSync(center){
 const api=(action,body={})=>inject(center,request,action,body);
 const p=(await api('view')).profile;
 if(p?.mall!=='CPKR')return '쿠팡 전용 프로필 연결 필요';
 const tabs=await chrome.tabs.query({url:'https://rocketpay.coupang.com/rocketpay/mypage*'});
 if(tabs.length!==1)return '쿠페이 관리 화면 한 개에서 잔액을 눌러 사용내역을 열어 주세요.';
 const data=await inject(tabs[0].id,readTransactions);
 if(data.error)return data.error;
 const {vendors}=await api('cardJobs');
 if(!data.rows.some(x=>x.kind==='PAY'&&x.vendor&&vendors.includes(x.vendor))&&!await remembered(p))return '등록된 계정의 기존 발주 내역 확인 필요';
 if(profileKey((await api('view')).profile)!==profileKey(p))return '프로필이 변경됐습니다.';
 const result=await api('ledgerSync',{...data,profile:p.id,login:p.login});
 return result.count+'건 대조 완료';
}
chrome.runtime.onMessage.addListener((msg,sender,reply)=>{
 if(!msg?.syncLedger||sender.id!==chrome.runtime.id||sender.origin!==site||sender.frameId!==0||!sender.tab||new URL(sender.url).pathname!=='/dispatch/')return false;
 serial(()=>ledgerSync(sender.tab.id)).then(reply,()=>reply('연결 또는 계정 확인 필요'));return true;
});
