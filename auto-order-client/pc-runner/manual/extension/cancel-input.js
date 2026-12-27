'use strict';
function blockInput(){
 for(const kind of ['pointerdown','mousedown','touchstart','keydown','click','paste','drop','wheel']){
  window.addEventListener(kind,e=>{
   if(!e.isTrusted)return;
   e.preventDefault();e.stopImmediatePropagation();
   void window.glomartStop();
  },{capture:true,passive:false});
 }
}
if(typeof module!=='undefined')module.exports=blockInput;
