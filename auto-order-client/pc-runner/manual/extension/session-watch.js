'use strict';
// Invalidate only. No session can be granted by a web page.
function dropConfirmation(){
 chrome.runtime.sendMessage({signedOut:true}).catch(()=>{});
}
document.addEventListener('click',e=>{
 const a=e.target.closest?.('a[href]');
 if(a&&/^https:\/\/login\.coupang\.com\/login\/(login|logout)\.pang(?:[?#]|$)/.test(a.href))dropConfirmation();
},true);
function checkLoginLink(){
 if(Array.from(document.links).some(a=>a.getClientRects().length&&a.innerText.trim()==='로그인'&&a.href.startsWith('https://login.coupang.com/login/login.pang')))dropConfirmation();
}
window.addEventListener('pageshow',checkLoginLink);
checkLoginLink();
