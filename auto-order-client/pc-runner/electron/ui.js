const out=document.querySelector('div');
for(const b of document.querySelectorAll('button'))b.onclick=()=>window.runner.run(b.id);
window.runner.watch(({mode,message,done,start})=>{
 if(start){out.replaceChildren();document.querySelector('#mode').textContent=mode==='live'?'실시간 쿠팡 · 조회 전용':'모의 자동발주 · 외부 전송 없음';}
 const row=document.createElement('article');row.textContent=message;out.append(row);
 for(const b of document.querySelectorAll('button'))b.disabled=!done;
});
