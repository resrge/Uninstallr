'use strict';

// Browser-only UI preview. This bridge never reads the host or runs a process.
// The Electron preload always takes precedence, including when its helper fails.
window.createUninstallrSampleBridge = function createUninstallrSampleBridge() {
  const gib = 1024 ** 3;
  const mib = 1024 ** 2;
  const seed = [
    ['7-Zip', '24.09', 'Igor Pavlov', 'win32', 'machine', 6 * mib, '2026-05-19'],
    ['Audacity', '3.7.3', 'Audacity Team', 'win32', 'machine', 159 * mib, '2026-06-02'],
    ['Bitwarden', '2026.6.0', 'Bitwarden Inc.', 'win32', 'user', 374 * mib, '2026-06-11'],
    ['Discord', '1.0.9218', 'Discord Inc.', 'win32', 'user', null, '2026-05-24'],
    ['Git', '2.49.0', 'The Git Development Community', 'win32', 'machine', 317 * mib, '2026-06-03'],
    ['Microsoft .NET Runtime', '8.0.15', 'Microsoft Corporation', 'win32', 'machine', 92 * mib, '2026-05-17'],
    ['Microsoft Photos', '2026.11030', 'Microsoft Corporation', 'store', 'user', null, null],
    ['Mozilla Firefox', '138.0', 'Mozilla', 'win32', 'machine', 274 * mib, '2026-06-10'],
    ['OBS Studio', '31.0.3', 'OBS Project', 'win32', 'machine', 618 * mib, '2026-06-08'],
    ['Steam', '2.10.91', 'Valve Corporation', 'win32', 'machine', 3.14 * gib, '2026-04-11'],
    ['Visual Studio Code', '1.99.3', 'Microsoft Corporation', 'win32', 'user', 445 * mib, '2026-06-12'],
    ['VLC media player', '3.0.21', 'VideoLAN', 'win32', 'machine', 188 * mib, '2026-05-22'],
    ['Windows Calculator', '11.2502.2', 'Microsoft Corporation', 'store', 'user', null, null],
  ];
  let apps = seed.map((a, index) => ({
    id: `sample-${index}`, name: a[0], version: a[1], publisher: a[2], source: a[3], scope: a[4],
    sizeBytes: a[5], installedAt: a[6], installLocation: a[3] === 'store' ? null : `${a[4] === 'user' ? 'C:\\Users\\Example\\AppData\\Local\\Programs' : 'C:\\Program Files'}\\${a[0]}`,
    canUninstall: index !== 5,
    reason: index === 5 ? 'This sample entry represents a shared runtime. Review dependent applications before removing a runtime outside this preview.' : null,
    tags: index === 5 ? ['Shared runtime', 'Review required'] : [], identity: `${a[3]}:sample:${index}`,
  }));
  let winget = [
    ['7zip.7zip', '7-Zip', '24.09'], ['Git.Git', 'Git', '2.49.0'],
    ['Microsoft.VisualStudioCode', 'Visual Studio Code', '1.99.3'], ['VideoLAN.VLC', 'VLC media player', '3.0.21'],
  ].map((a, i) => ({ id: `sample-winget-${i}`, name: a[1], version: a[2], publisher: 'WinGet sample record', source: 'winget', scope: 'unknown', sizeBytes: null, installedAt: null, installLocation: null, canUninstall: true, reason: null, tags: ['Alternate record'], identity: a[0] }));
  const snapshots = new Map([...apps,...winget].map(app=>[app.id,{...app}]));
  const removedThisSession = new Set();
  let includeWinget = false;
  let keepAppIds = [];
  let running = false;
  let stopping = false;
  let plan = null;
  let history = [];
  let latestLeftovers = null;
  const listeners = new Set();
  const clone = value => JSON.parse(JSON.stringify(value));
  const fire = event => listeners.forEach(fn => fn(clone(event)));
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  const all = () => [...apps, ...winget];

  return Object.freeze({
    sample: true,
    async getInfo() { return {version: 'Sample preview', platform: 'browser preview', demo: true, helperReady: true, helperError: null, settings: {includeWinget,keepAppIds}}; },
    async getInventory(options = {}) {
      if (running) throw new Error('Wait for the sample queue to finish.');
      if (typeof options.includeWinget === 'boolean') includeWinget = options.includeWinget;
      await pause(250);
      const visible = includeWinget ? all() : apps;
      return clone({platform: 'browser preview', demo: true, scannedAt: new Date().toISOString(), apps: visible,
        sources: [{id:'win32',label:'Windows programs',status:'ready',message:'Example data only.',count:apps.filter(a=>a.source==='win32').length},
          {id:'store',label:'Microsoft Store',status:'ready',message:'Example data only.',count:apps.filter(a=>a.source==='store').length},
          {id:'winget',label:'WinGet',status:includeWinget?'ready':'skipped',message:includeWinget?'Alternate sample records.':'Enable WinGet in Settings to add its alternate view.',count:includeWinget?winget.length:0}]});
    },
    async createPlan({appIds, silent = false}) {
      if (running) throw new Error('Wait for the sample queue to finish.');
      const selected = appIds.map(id => all().find(a => a.id === id));
      if (!selected.length || selected.some(a=>!a || !a.canUninstall)) throw new Error('Choose available, removable sample applications.');
      if(selected.some(a=>keepAppIds.includes(a.id))) throw new Error('Unmark Always keep before uninstall review.');
      if (selected.some(a=>a.source==='winget') && selected.some(a=>a.source!=='winget')) throw new Error('WinGet and native entries need separate review batches.');
      plan = {planId:`sample-plan-${Date.now()}`,createdAt:new Date().toISOString(),expiresAt:new Date(Date.now()+600000).toISOString(),
        warnings:['This is a UI simulation. No applications or files on your computer will be changed.'],
        items:selected.map(a=>({appId:a.id,name:a.name,source:a.source,scope:a.scope,requiresElevation:false,
          commandPreview:a.source==='winget'?`winget uninstall --id ${a.identity} --exact --source winget${silent?' --silent':''}`:a.source==='store'?`Remove-AppxPackage -Package '<sample package identity>'`:`"${a.installLocation}\\uninstall.exe"${silent?' /quiet':''}`,
          warnings:['Preview command only. No process will be started.']}))};
      return clone(plan);
    },
    async runPlan({planId}) {
      if (!plan || plan.planId!==planId || running) throw new Error('Create a new sample plan first.');
      const items = clone(plan.items); plan = null; running = true; stopping = false;
      setTimeout(async()=>{
        fire({type:'started',total:items.length}); const results=[];
        for(let i=0;i<items.length;i++) {
          if(stopping) break;
          const item = items[i];
          fire({type:'item-started',appId:item.appId,index:i,total:items.length});
          const startedAt = new Date().toISOString(); await pause(550);
          const result={appId:item.appId,name:item.name,status:'demo',exitCode:0,message:'Simulated result only. No installed app or file was changed.',rebootRequired:false,startedAt,finishedAt:new Date().toISOString()};
          history.unshift({...result,id:`sample-history-${Date.now()}-${i}`,demo:true}); results.push(result);
          removedThisSession.add(item.appId);
          apps=apps.filter(a=>a.id!==item.appId);
          winget=winget.filter(a=>a.id!==item.appId);
          fire({type:'item-finished',result,index:i,total:items.length});
        }
        running=false; fire({type:'finished',stopped:stopping,results});
      },25);
      return {started:true};
    },
    async setKeepPreference({appId,keep}) { if(running)throw new Error('Queue is running.');if(!all().some(a=>a.id===appId))throw new Error('Unknown application.');keepAppIds=keep?[...new Set([...keepAppIds,appId])]:keepAppIds.filter(id=>id!==appId);plan=null;return {keepAppIds:clone(keepAppIds)}; },
    async stopQueue() { stopping=true; return {stopping:running}; },
    async getHistory() { return clone(history); },
    async scanLeftovers({appIds}) {
      if (running) throw new Error('Wait for the sample queue to finish.');
      await pause(150);
      if(appIds.some(id=>!removedThisSession.has(id)))throw new Error('Path inspection requires a simulated removal during the current preview session.');
      latestLeftovers={candidates:appIds.map(id=>snapshots.get(id)).filter(a=>a?.installLocation).map(a=>({appId:a.id,appName:a.name,path:a.installLocation,kind:'installation directory',confidence:'candidate',reason:'Example path from the sample install record. Its contents and ownership have not been checked.',exists:true})),warnings:['Sample paths only. No filesystem inspection occurred. A real inspection does not delete anything.'],scannedAt:new Date().toISOString()};
      return clone(latestLeftovers);
    },
    async exportReport() { return {saved:false,cancelled:false,sample:true}; },
    onQueueEvent(callback) { listeners.add(callback); return ()=>listeners.delete(callback); },
  });
};
