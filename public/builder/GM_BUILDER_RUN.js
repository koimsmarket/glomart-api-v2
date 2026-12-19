// A run secret stays in the active tab only. Never store an administrator password.
async function beginBuilderRun(scope){
  const headers={'Content-Type':'application/json'};
  if(!['dynamic','dictionary','category'].includes(scope.type)){
    const password=await window.GMBuilderAskAdminPassword();
    if(!password)return null;
    headers['x-gm-builder-admin-password']=password;
  }
  const res=await fetch('/api/gm/builder/runs/start',{method:'POST',headers,credentials:'same-origin',
    body:JSON.stringify(scope),signal:AbortSignal.timeout(30000)});
  const data=await res.json();
  if(scope.type==='product-group'&&res.ok&&data.ok&&
     scope.langs.every(l=>/^[a-f0-9]{64}$/.test(data.tickets?.[l])))return data.tickets;
  if(!res.ok||!data.ok||!data.token||scope.type==='product-group')throw Object.assign(Error(data.error||'작업 승인 실패'),{status:res.status});
  return data.token;
}
function workRequest(token,action,body,signal){
  if(!token)throw Error('작업 승인 필요');
  return fetch('/api/gm/work-run/'+action,{method:'POST',credentials:'omit',redirect:'error',
    headers:{'Content-Type':'application/json','x-gm-run':token},body:JSON.stringify(body),signal});
}
function finishBuilderRun(run){
  if(!run?.token)return;
  void workRequest(run.token,'finish',{},AbortSignal.timeout(10000)).catch(()=>{});
  run.token=null;
}
