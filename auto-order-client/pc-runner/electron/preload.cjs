const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('runner',{run:mode=>ipcRenderer.send('run',mode),
 watch:fn=>ipcRenderer.on('progress',(_,v)=>fn(v))});
