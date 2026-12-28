// Observe only the visible challenge label. Never read inputs or handle payment actions.
(()=>{
 if(window===top||location.origin!=='https://rocketpay.coupang.com'||location.pathname!=='/rocketpay/pay/authentication'||globalThis.gmPromptWatching)return;
 globalThis.gmPromptWatching=true;
 let pending=false,done=false;
 async function check(){
  if(done||pending||!document.body||!innerWidth||!innerHeight)return;
  if(!/결제\s*비밀번호\s*6자리|결제\s*비밀번호를?\s*입력|결제\s*인증번호를?\s*입력|생체\s*인증을?\s*진행/.test(document.body.innerText))return;
  pending=true;
  try{done=!!(await chrome.runtime.sendMessage({gmPaymentPrompt:true}))?.accepted}
  catch{}finally{pending=false}
  if(done){observer.disconnect();clearInterval(timer)}
 }
 const observer=new MutationObserver(check);
 observer.observe(document.documentElement,{childList:true,subtree:true,characterData:true});
 const timer=setInterval(check,5000);
 check();
 return 'listening';
})();
