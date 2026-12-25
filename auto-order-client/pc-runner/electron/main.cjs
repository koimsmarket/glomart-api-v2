const {app,BrowserWindow,session,ipcMain}=require('electron');
const {prepare}=require('../manual/extension/prepare');
const checkoutStep=require('../manual/extension/checkout');
const rules=require('../manual/extension/offer_rules');
const {scanPacks}=require('../manual/extension/offer_scan');
const {spec,delivery,checkout,fixture}=require('./demo.cjs');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
let win,busy=false;
const prefs={sandbox:true,contextIsolation:true,nodeIntegration:false,webSecurity:true};
function ensure(pass,message){if(!pass)throw Error(message||'검증 불일치');}
async function run(mode){
 if(busy||!['demo','live'].includes(mode))return;
 busy=true;
 const mock=mode==='demo',children=new Set();
 const log=(message,done=false,start=false)=>{if(!win.isDestroyed())win.webContents.send('progress',{mode,message,done,start})};
 log('01　원본 상품·옵션 번호 대조 완료 · 1묶음',false,true);
 try{
  const ses=session.fromPartition('dispatch-'+mode);
  if(mock){
   if(ses.mockReady!==true){
    ses.protocol.handle('https',req=>new Response('<meta charset="utf-8">'+fixture(req.url),{headers:{'Content-Type':'text/html; charset=utf-8'}}));
    ses.mockReady=true;
   }
  }
  ses.setPermissionRequestHandler((_w,_p,cb)=>cb(false));
  ses.setPermissionCheckHandler(()=>false);
  ses.webRequest.onBeforeRequest((d,cb)=>{
   const u=new URL(d.url);
   const valid=u.origin==='https://www.coupang.com'&&u.pathname==='/vp/products/'+spec.product;
   const allowed=mock?(valid||d.url===checkout):d.resourceType==='mainFrame'?valid:u.protocol==='https:'&&!['webSocket'].includes(d.resourceType)&&!/(^|\.)(order|pay|cart)\.coupang\.com$/.test(u.hostname);
   cb({cancel:!allowed||d.method!=='GET'});
  });
  const open=async url=>{
   const child=new BrowserWindow({show:!mock&&children.size===0,width:1400,height:960,parent:win,webPreferences:{...prefs,session:ses,backgroundThrottling:false}});
   children.add(child);
   child.webContents.setWindowOpenHandler(()=>({action:'deny'}));
   child.webContents.on('will-download',e=>e.preventDefault());
   let code=0;
   child.webContents.on('did-navigate',(_e,_url,c)=>{code=c});
   let timer;
   try{await Promise.race([child.loadURL(url),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('상품 페이지 로딩 시간 초과')),30000)})])}
   finally{clearTimeout(timer)}
   ensure(code<400,'쿠팡 HTTP '+code+' · 상품 확인 중지');
   return child;
  };
  const execute=(w,fn,...args)=>w.webContents.executeJavaScriptInIsolatedWorld(1005,[{code:'('+fn.toString()+')(...'+JSON.stringify(args)+')'}]);
  const original=await open(spec.url);
  const action=(fn,...args)=>execute(original,fn,...args);
  if(!mock){
   await wait(4500);
   const info=await action(()=>{
    const body=document.body?.innerText||'';
    if(/사람인지 확인|로봇이 아닙니다|captcha|로봇이 아님/i.test(body))return '사용자 확인 필요';
    if(/사용권한이 없|Access Denied|접근이 제한/i.test(body))return '쿠팡 접근 제한';
    if(/상품을 찾을 수 없/.test(body))return '상품을 찾을 수 없음';
    if(!body.trim())return '본문 없음 · 프레임 '+document.querySelectorAll('iframe').length+'개';
    const inputs=[...document.querySelectorAll('input')].filter(e=>e.getClientRects().length).map(e=>e.type+' '+e.name+' '+e.className.slice(0,50));
    return (document.title||body.trim().slice(0,75)).slice(0,65)+' · '+(body.includes('30개')?'30개 표시':'옵션 미표시')+' · '+inputs.slice(0,5).join(', ');
   });
   log('쿠팡 응답 · '+info);
   ensure(info.includes('30개 표시'),'상품을 확인하지 못해 자동 진행하지 않습니다.');
  }
  const result=await action(prepare,spec);
  ensure(result.ok,result.message);
  const base=rules.parse(await action(rules.readCoupangOffers));
  ensure(base?.units===30&&base.unit==='120g'&&base.name==='신라면 120g','30개 규격이나 가격 확인 불가');
  log('02　상품·수량 확인 · '+base.price.toLocaleString('ko-KR')+'원');
  const guard=async()=>ensure(JSON.stringify(rules.parse(await action(rules.readCoupangOffers)))===JSON.stringify(base),'가격 또는 옵션 변경');
  const tabs={get:async w=>({url:w.webContents.getURL(),active:w===original,status:w.webContents.isLoading()?'loading':'complete'}),
   create:async({url})=>({id:await open(url)}),reload:async w=>w.reload(),remove:async w=>w.destroy()};
  const comparison=await scanPacks(original,spec,guard,{tabs,execute,rules,read:rules.readCoupangOffers});
  log('03　'+comparison);
  if(!mock)return log('실시간 확인 종료 · 주문서 이동 없음',true);
  ensure(comparison.includes('2,660원'),'증량 비교 검증 실패');
  await guard();
  const step=name=>action(checkoutStep,spec,name,'demo',true);
  ensure((await step('open')).ok,'모의 주문서 이동 실패');
  for(let i=0;i<30&&original.webContents.getURL()!==checkout;i++)await wait(100);
  ensure(original.webContents.getURL()===checkout&&original.webContents.session===ses);
  ensure((await step('quote')).cost===base.price,'모의 주문서 금액 불일치');
  ensure((await step('form')).ok,'새 양식 확인 실패');
  const filled=await action(prepare,{mall:'CPKR',delivery});
  ensure(filled.ok,filled.message);
  log('04　가상 배송지 5개 항목 입력·대조 완료 · '+delivery.receiver_address1);
  log('모의 시험 완료 · 30개 유지 · 주소 저장 및 결제 없음',true);
 }catch(err){log('중지 · '+err.message.slice(0,170),true);}
 finally{for(const w of children)if(!w.isDestroyed())w.destroy();busy=false;}
}
if(!app.requestSingleInstanceLock())app.quit();
else app.whenReady().then(async()=>{
 win=new BrowserWindow({width:945,height:850,autoHideMenuBar:true,webPreferences:{...prefs,preload:require('path').join(__dirname,'preload.cjs')}});
 win.on('closed',()=>app.quit());
 win.webContents.on('will-navigate',e=>e.preventDefault());
 win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
 ipcMain.on('run',(e,mode)=>{if(e.sender===win.webContents&&e.senderFrame===win.webContents.mainFrame)run(mode)});
 await win.loadFile('index.html');
 await run('demo');
});
