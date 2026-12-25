'use strict';
document.documentElement.setAttribute('data-dispatch-168','1');
window.addEventListener('gm-prepare',async e=>{
 const id=e.detail;
 if(typeof id!=='string'||!/^\d+$/.test(id))return;
 try{await chrome.runtime.sendMessage({job:id});}
 finally{window.dispatchEvent(new CustomEvent('gm-prepared',{detail:id}));}
});
