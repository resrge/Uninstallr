'use strict';

(() => {
  const $ = id => document.getElementById(id);
  const sample = !window.uninstallr;
  const api = window.uninstallr || window.createUninstallrSampleBridge();
  const sourceNames = {win32:'Windows',store:'Store',winget:'WinGet'};
  const catalog = window.UninstallrCatalog;
  const scopeNames = {user:'Current user',machine:'All users',unknown:'Unknown'};
  const state = {
    info:null, inventory:null, history:[], unsavedResults:[], leftovers:null, page:'installed', source:'native',
    selected:new Set(), focused:null, query:'', scope:'all', sort:'name', group:'family', collapsed:new Set(), keepIds:new Set(), busy:false,
    planning:false, scanBusy:false, starting:false, running:false, stopping:false,
    plan:null, planIds:[], scanIds:[], latestCompleted:[], queueCount:0, queueFinished:0, toastTimer:null,
  };
  const busy = () => state.busy || state.planning || state.scanBusy || state.starting || state.running;
  const el = (tag, className, text) => { const node=document.createElement(tag); if(className)node.className=className; if(text!==undefined)node.textContent=text; return node; };
  const icon = name => { const svg=document.createElementNS('http://www.w3.org/2000/svg','svg'); const use=document.createElementNS('http://www.w3.org/2000/svg','use'); use.setAttribute('href',`#i-${name}`); svg.append(use); svg.setAttribute('aria-hidden','true'); return svg; };
  const text = value => value === undefined || value === null || value === '' ? 'Not reported' : String(value);
  const apps = () => state.inventory?.apps || [];
  const findApp = id => apps().find(app => app.id===id);
  const selectedApps = () => apps().filter(app=>state.selected.has(app.id));
  const canAct = () => Boolean(state.info?.helperReady) && !busy();
  const finiteSize = app => Number.isFinite(app.sizeBytes) && app.sizeBytes >= 0;
  const sumSizes = list => list.filter(finiteSize).reduce((n,a)=>n+a.sizeBytes,0);
  const formatBytes = bytes => {
    if (!Number.isFinite(bytes) || bytes < 0) return '—';
    const units=['B','KB','MB','GB','TB']; let size=bytes; let index=0;
    while(size>=1024 && index<units.length-1){size/=1024;index++;}
    return `${size.toLocaleString(undefined,{maximumFractionDigits:index>=3?1:0})} ${units[index]}`;
  };
  const formatDate = value => { if(!value)return 'Not reported'; const date=new Date(value); return Number.isNaN(date.getTime())?String(value):date.toLocaleDateString(undefined,{year:'numeric',month:'short',day:'numeric'}); };
  const formatTime = value => { const date=new Date(value); return Number.isNaN(date.getTime())?'':date.toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit'}); };
  const shortPublisher = value => text(value).replace(/ Corporation$/,'').replace(/ Inc\.$/,'');
  const avatar = app => {
    const palette=['blue','violet','orange','teal','rose','slate','green','red'];
    const hash=Array.from(app.name||'?').reduce((n,c)=>n+c.charCodeAt(0),0);
    const initial=String(app.name||'?').split(/[\s.-]+/).filter(Boolean).slice(0,2).map(p=>p[0]).join('').toUpperCase();
    const node=el('span',`app-avatar tone-${palette[hash%palette.length]}`,initial);node.setAttribute('aria-hidden','true');return node;
  };
  function error(message){$('error-banner').classList.remove('hidden');$('error-banner').querySelector('p').textContent=String(message||'Something went wrong.');}
  function clearError(){if(state.unsavedResults.length){error(`${state.unsavedResults[0].logError} The result remains visible in Activity for this session only.`);}else $('error-banner').classList.add('hidden');}
  function toast(message){clearTimeout(state.toastTimer);$('toast').querySelector('span').textContent=message;$('toast').classList.remove('hidden');state.toastTimer=setTimeout(()=>$('toast').classList.add('hidden'),5000);}
  function safeError(err){return err?.message || String(err);}
  function setBusy(value){state.busy=value;updateControls();}
  function showEmpty(container, heading, message, symbol='grid'){
    container.replaceChildren();const box=el('div','empty-state');const art=el('span','empty-icon');art.append(icon(symbol));box.append(art,el('h3',null,heading),el('p',null,message));container.append(box);
  }
  function describeMode(){
    const info=state.info;
    if(!info)return;
    $('about-version').textContent=info.version||'Unknown';
    const versionLabel=sample?'PREVIEW':info.version?`v${info.version}`:'DEVELOPMENT';
    $('sidebar-version').textContent=versionLabel;
    $('about-release').textContent=versionLabel;
    $('about-environment').textContent=sample?'Browser sample preview':`${text(info.platform)}${info.demo?' · Demo mode':''}`;
    $('about-helper').textContent=sample?'Sample bridge · no system access':info.helperReady?'Connected':text(info.helperError);
    $('sidebar-mode').textContent=sample?'Sample preview':info.demo?'Demo mode':info.helperReady?'Helper connected':'Helper unavailable';
    const banner=$('mode-banner');
    if(sample || info.demo){banner.classList.remove('hidden');banner.querySelector('p').textContent=sample?'Sample preview — example applications only. No machine scan or system changes occur in this browser.':'Demo mode — all applications and uninstall results are simulated. Your installed software will not be changed.';banner.querySelector('.notice-tag').textContent=sample?'SAMPLE DATA':'DEMO MODE';}
    else banner.classList.add('hidden');
    if(!info.helperReady)error(info.helperError||'The local helper is unavailable. Reinstall or rebuild Uninstallr, then restart it.');
    if(info.storageWarning)error(info.storageWarning);
    state.keepIds = new Set(info.settings?.keepAppIds || []);
    $('winget-toggle').checked=Boolean(info.settings?.includeWinget);
  }
  async function loadInfo(){
    try{state.info=await api.getInfo();describeMode();updateControls();}
    catch(err){state.info={helperReady:false,helperError:safeError(err),platform:'Unknown',settings:{includeWinget:false}};describeMode();updateControls();}
  }
  async function refreshInventory(options={}){
    if(busy() || !state.info?.helperReady)return;
    clearError();setBusy(true);$('apps-loading').classList.remove('hidden');$('apps-empty').classList.add('hidden');$('apps-body').replaceChildren();
    try{
      const inventory=await api.getInventory(options);
      if(!inventory || !Array.isArray(inventory.apps))throw new Error('The helper returned an invalid inventory.');
      state.inventory=inventory;
      state.selected=new Set([...state.selected].filter(id=>inventory.apps.some(a=>a.id===id && a.canUninstall)));
      if(!findApp(state.focused))state.focused=inventory.apps.find(a=>/visual studio code/i.test(a.name))?.id || inventory.apps[0]?.id || null;
      if(typeof options.includeWinget==='boolean'){state.info.settings={...state.info.settings,includeWinget:options.includeWinget};$('winget-toggle').checked=options.includeWinget;}
      renderInventory();
    }catch(err){error(safeError(err));$('apps-empty').classList.remove('hidden');$('apps-empty').querySelector('h3').textContent='Inventory unavailable';$('apps-empty').querySelector('p').textContent='Resolve the helper error, then refresh to try again.';}
    finally{$('apps-loading').classList.add('hidden');setBusy(false);if(state.inventory)renderInventory();}
  }
  function filteredApps(){
    const query=state.query.trim().toLocaleLowerCase();
    return apps().filter(app=>(state.source==='native'?app.source!=='winget':app.source===state.source))
      .filter(app=>state.scope==='all'||app.scope===state.scope)
      .filter(app=>!query||[app.name,app.publisher,app.version,app.identity].some(v=>String(v||'').toLocaleLowerCase().includes(query)))
      .sort((a,b)=>state.sort==='size'?(finiteSize(b)?b.sizeBytes:-1)-(finiteSize(a)?a.sizeBytes:-1)||a.name.localeCompare(b.name):state.sort==='date'?(Date.parse(b.installedAt)||0)-(Date.parse(a.installedAt)||0)||a.name.localeCompare(b.name):a.name.localeCompare(b.name));
  }
  function isCollapsed(app) { const label=catalog.groupLabel(app,state.group);return label!==null && state.collapsed.has(label); }
  function renderInventory(){
    const native=apps().filter(a=>a.source!=='winget');
    const known=native.filter(finiteSize);const selected=selectedApps();
    $('stat-apps').textContent=native.length.toLocaleString();$('nav-app-count').textContent=String(native.length);
    $('stat-apps-note').textContent=`${native.filter(a=>a.source==='win32').length} Windows · ${native.filter(a=>a.source==='store').length} Store`;
    $('stat-size').textContent=known.length?formatBytes(sumSizes(known)):'—';
    $('stat-size-note').textContent=known.length?`${known.length} of ${native.length} apps report a size`:'No storage estimates available';
    $('stat-selected').replaceChildren(document.createTextNode(String(selected.length)),el('span',null,selected.length===1?' app':' apps'));
    $('stat-selected-note').textContent=selected.length?'Review the exact commands before continuing':'You’re in control of every removal';
    for(const source of ['native','win32','store','winget'])$('count-'+source).textContent=String(source==='native'?native.length:apps().filter(a=>a.source===source).length);
    $('scan-time').textContent=state.inventory?`${sample?'Preview loaded':'Last refreshed'} ${formatTime(state.inventory.scannedAt)}`:'Not scanned yet';
    const filtered=filteredApps();$('apps-body').replaceChildren();
    let lastGroup = null;
    for(const app of (state.group==='none'?filtered:[...filtered].sort((a,b)=>catalog.groupLabel(a,state.group).localeCompare(catalog.groupLabel(b,state.group)) || a.name.localeCompare(b.name)))){
      const groupName = catalog.groupLabel(app,state.group);
      if (groupName && groupName !== lastGroup) {
        lastGroup = groupName;
        const heading=el('tr','group-heading');const cell=el('td');cell.colSpan=5;
        const toggle=el('button','group-toggle',`${state.collapsed.has(groupName)?'▸':'▾'}  ${groupName}`);
        const count=filtered.filter(item=>catalog.groupLabel(item,state.group)===groupName).length;
        toggle.append(el('span','group-count',`${count} ${count===1?'item':'items'}`));
        toggle.addEventListener('click',()=>{if(state.collapsed.has(groupName))state.collapsed.delete(groupName);else state.collapsed.add(groupName);renderInventory();});
        cell.append(toggle);heading.append(cell);$('apps-body').append(heading);
      }
      if (groupName && state.collapsed.has(groupName)) continue;
      const row=el('tr',`app-row${app.id===state.focused?' focused':''}${state.selected.has(app.id)?' selected':''}${!app.canUninstall?' protected':''}`);row.dataset.id=app.id;
      const checkCell=el('td','check-cell');const check=document.createElement('input');check.type='checkbox';check.checked=state.selected.has(app.id);check.disabled=!app.canUninstall||state.keepIds.has(app.id)||!canAct();check.setAttribute('aria-label',`Select ${app.name}`);if(!app.canUninstall)check.title=app.reason||'Not available for removal';check.addEventListener('change',()=>toggleSelection(app.id,check.checked));checkCell.append(check);
      const appCell=el('td');const group=el('div','app-cell');const appText=el('div','app-text');const name=el('div','app-name',app.name);name.title=app.name;if(state.keepIds.has(app.id))name.append(el('span','keep-inline','KEEP')); const meta=el('div','app-meta');meta.append(document.createTextNode(shortPublisher(app.publisher)),el('span','dot','·'),document.createTextNode(text(app.version)));appText.append(name,meta);group.append(avatar(app),appText);appCell.append(group);
      const size=el('td','app-size',formatBytes(app.sizeBytes));size.title=finiteSize(app)?'Size reported by the installer; not necessarily reclaimable storage.':'No size reported';
      const source=el('td');source.append(el('span',`source-pill ${app.source}`,sourceNames[app.source]||app.source));
      const arrow=el('td');const glyph=icon(app.canUninstall?'chevron':'lock');glyph.classList.add(app.canUninstall?'row-chevron':'row-lock');arrow.append(glyph);
      row.append(checkCell,appCell,size,source,arrow);row.tabIndex=0;row.setAttribute('aria-label',`${app.name}, ${text(app.version)}. View details`);
      row.addEventListener('click',event=>{if(event.target.closest('input'))return;state.focused=app.id;renderInventory();});
      row.addEventListener('keydown',event=>{if(event.target.closest('input'))return;if(event.key==='Enter'){event.preventDefault();state.focused=app.id;renderInventory();}if(event.key===' '&&app.canUninstall){event.preventDefault();toggleSelection(app.id,!state.selected.has(app.id));}});
      $('apps-body').append(row);
    }
    $('apps-empty').classList.toggle('hidden',filtered.length>0||state.busy);
    if(!filtered.length){$('apps-empty').querySelector('h3').textContent=state.query?'No matching applications':'No applications in this view';$('apps-empty').querySelector('p').textContent=state.source==='winget'&&!state.info?.settings?.includeWinget?'Enable WinGet in Settings to see its alternate inventory.':'Try a different search, scope, or application source.';}
    $('result-count').textContent=`Showing ${filtered.length} ${filtered.length===1?'application':'applications'}`;
    $('winget-note').classList.toggle('hidden',state.source!=='winget');
    const sources=(state.inventory?.sources||[]).filter(s=>s.status!=='ready' && s.status!=='skipped' && (state.source==='native'?s.id!=='winget':s.id===state.source));
    if(state.source==='winget'){const wg=(state.inventory?.sources||[]).find(s=>s.id==='winget'&&s.status==='skipped');if(wg)sources.push(wg);}
    $('source-notice').classList.toggle('hidden',sources.length===0);$('source-notice').querySelector('span').textContent=sources.map(s=>`${s.label||s.id}: ${s.message||s.status}`).join(' ');
    renderDetails();renderSelection();renderRecommendations();updateControls();
  }
  function renderDetails(){
    const app=findApp(state.focused);$('details-empty').classList.toggle('hidden',Boolean(app));$('details-content').classList.toggle('hidden',!app);if(!app)return;
    const target=$('details-content');target.replaceChildren();
    const header=el('div','detail-app-header');header.append(avatar(app),el('h2',null,app.name),el('p',null,text(app.publisher)),el('span',`source-pill ${app.source}`,sourceNames[app.source]||app.source));target.append(header,el('div','detail-divider'));
    const data=el('dl','detail-data');for(const [label,value]of [['Version',text(app.version)],['Reported size',finiteSize(app)?formatBytes(app.sizeBytes):'Unknown'],['Scope',scopeNames[app.scope]||text(app.scope)],['Install / service date',formatDate(app.installedAt)]])data.append(el('dt',null,label),el('dd',null,value));target.append(data);
    const location=el('div','detail-location');const label=el('div','detail-location-label');label.append(icon('folder'),document.createTextNode('INSTALL LOCATION'));location.append(label,el('code',null,app.installLocation||'No installation folder reported'));target.append(location);
    const note=el('div',`detail-notice${app.canUninstall?'':' protected-note'}`);note.append(icon(app.canUninstall?'shield':'lock'),document.createTextNode(app.canUninstall?'The registered uninstaller handles removal. Your selected apps run one at a time.':app.reason||'This application is protected or has no supported uninstall command.'));target.append(note);
    const info=catalog.classify(app), guidance=catalog.recommendation(app,state.keepIds.has(app.id));
    const explanation=el('div','classification-panel');explanation.append(el('span','class-label',info.category+' · '+info.evidence),el('h3',null,info.family),el('p',null,info.summary),el('strong',null,guidance.status),el('p',null,guidance.detail));target.append(explanation);
    const keepButton=el('button','button full secondary',state.keepIds.has(app.id)?'Remove Always keep':'Mark Always keep');
    keepButton.disabled=busy();keepButton.addEventListener('click',()=>setKeep(app,!state.keepIds.has(app.id)));target.append(keepButton);
    const select=el('button',`button full ${state.selected.has(app.id)?'secondary':'primary'}`,state.selected.has(app.id)?'Remove from selection':'Select for uninstall');select.disabled=!app.canUninstall||state.keepIds.has(app.id)||!canAct();select.addEventListener('click',()=>toggleSelection(app.id,!state.selected.has(app.id)));select.append(icon(state.selected.has(app.id)?'close':'arrow'));target.append(select);
    target.append(el('p','detail-inspection-note','Path inspection becomes available after a verified removal in this session.'));
    const identity=el('div','detail-identity');identity.append(el('strong',null,'SOURCE IDENTITY'),document.createTextNode(text(app.identity)));target.append(identity);
  }
  async function setKeep(app, keep) {
    if(busy())return;
    try {
      const result=await api.setKeepPreference({appId:app.id,keep});
      state.keepIds=new Set(result.keepAppIds);
      state.info.settings.keepAppIds=[...state.keepIds];
      if(keep)state.selected.delete(app.id);
      renderInventory();renderRecommendations();toast(keep?`${app.name} added to Always keep.`:`${app.name} removed from Always keep.`);
    } catch(err) { error(safeError(err)); }
  }
  function renderRecommendations() {
    const list=$('recommendations-list'), stats=$('recommendation-stats');
    if(!list)return;
    list.replaceChildren();stats.replaceChildren();
    const native=apps().filter(app=>app.source!=='winget');
    const states=new Map(native.map(app=>[app.id,catalog.recommendation(app,state.keepIds.has(app.id))]));
    for(const [label,count] of [['Always keep',native.filter(a=>state.keepIds.has(a.id)).length],['Recommended to keep',native.filter(a=>states.get(a.id).status==='Recommended to keep').length],['Protected / unavailable',native.filter(a=>!a.canUninstall).length],['Usage unknown',native.filter(a=>states.get(a.id).status==='Usage unknown').length]]) {
      const tile=el('div','recommendation-stat');tile.append(el('strong',null,String(count)),el('span',null,label));stats.append(tile);
    }
    if(!native.length){showEmpty(list,'No inventory yet','Refresh the installed-app list to see guidance.','grid');return;}
    for(const app of [...native].sort((a,b)=>a.name.localeCompare(b.name))){
      const rec=states.get(app.id),info=catalog.classify(app);
      const card=el('div','recommendation-item');const words=el('div','recommendation-copy');words.append(el('strong',null,app.name),el('span','class-label',info.category+' · '+info.family),el('p',null,`${rec.status}: ${rec.detail}`));
      const button=el('button','button small secondary',state.keepIds.has(app.id)?'Unmark keep':'Always keep');button.disabled=busy();button.addEventListener('click',()=>setKeep(app,!state.keepIds.has(app.id)));
      card.append(words,button);list.append(card);
    }
  }
  function toggleSelection(id,selected){
    if(!canAct())return;const app=findApp(id);if(!app||!app.canUninstall||state.keepIds.has(id))return;
    if(selected){
      if(state.selected.size>=50){toast('Review up to 50 applications per batch.');renderInventory();return;}
      const kinds=new Set(selectedApps().map(a=>a.source==='winget'?'winget':'native'));const kind=app.source==='winget'?'winget':'native';
      if(kinds.size&&!kinds.has(kind)){error('WinGet is an alternate view of installed apps. Clear the current selection before selecting records from a different view.');renderInventory();return;}
      state.selected.add(id);
    }else state.selected.delete(id);
    renderInventory();
  }
  function renderSelection(){
    const selected=selectedApps();const known=selected.filter(finiteSize);
    $('selection-bar').classList.toggle('hidden',!selected.length);$('selection-count').textContent=String(selected.length);$('selection-label').textContent=selected.length===1?'app selected':'apps selected';
    $('selection-size').textContent=known.length?`${formatBytes(sumSizes(known))} reported${known.length<selected.length?' + unknown sizes':''}`:'Size not reported';
    const targets=state.latestCompleted;
    $('leftover-selection-description').textContent=targets.length?`${targets.length} recent ${targets.length===1?'application':'applications'} ${state.info?.demo?'simulated as removed':'verified as removed'} during this session. This review keeps the 50 most recent removals.`:'No verified removals yet. Complete an uninstall to make its recorded paths available for inspection.';
  }
  function updateControls(){
    window.uninstallrUpdates?.setOperationBusy(busy());
    const active=canAct();const selected=selectedApps();const filtered=filteredApps().filter(a=>a.canUninstall&&!state.keepIds.has(a.id)&&!isCollapsed(a));
    $('refresh-button').disabled=!active;
    $('export-button').disabled=!active || (state.page==='installed'&&!state.inventory) || (state.page==='activity'&&!state.history.length) || (state.page==='leftovers'&&!state.leftovers);
    $('export-button').classList.toggle('hidden',state.page==='settings');
    $('winget-toggle').disabled=!active;
    $('review-button').disabled=!active||!selected.length;
    $('scan-leftovers-button').disabled=!active||!state.latestCompleted.length;
    $('clear-selection').disabled=busy();
    $('select-all').disabled=!active||!filtered.length;
    $('select-all').checked=Boolean(filtered.length)&&filtered.every(a=>state.selected.has(a.id));
    $('select-all').indeterminate=!$('select-all').checked&&filtered.some(a=>state.selected.has(a.id));
    $('stop-button').disabled=!state.running||state.stopping;
    $('stop-button').replaceChildren(icon('stop'),document.createTextNode(state.stopping?'Stopping after current':'Stop after current'));
    $('confirm-plan').disabled=state.planning||state.starting||!state.plan;
    $('silent-toggle').disabled=state.planning||state.starting;
    document.querySelectorAll('#apps-body input[type=checkbox]').forEach(input=>{const app=findApp(input.closest('tr').dataset.id);input.disabled=!active||!app?.canUninstall||state.keepIds.has(app.id);});
  }
  function setPage(page){
    const pages={installed:['Installed apps','See what’s installed. Choose what stays.'],recommendations:['Recommendations','Understand components and review what should stay.'],leftovers:['Leftovers','Inspect what an application may leave behind.'],activity:['Activity','A clear record of every uninstall attempt.'],settings:['Settings','A few thoughtful defaults. Everything in your control.']};
    if(!pages[page])return;state.page=page;
    document.querySelectorAll('.page').forEach(node=>node.classList.toggle('hidden',node.id!==`page-${page}`));
    document.querySelectorAll('.nav-item').forEach(node=>{const active=node.dataset.page===page;node.classList.toggle('active',active);if(active)node.setAttribute('aria-current','page');else node.removeAttribute('aria-current');});
    $('page-title').textContent=pages[page][0];$('page-description').textContent=pages[page][1];
    if(page==='recommendations')renderRecommendations();
    if(page==='activity'){$('activity-dot').classList.add('hidden');loadHistory();}
    if(page==='leftovers')renderSelection();updateControls();
  }
  async function createPlan(){
    state.planning=true;state.plan=null;updateControls();clearError();$('plan-items').replaceChildren(el('p','muted','Preparing exact uninstall commands…'));$('plan-warnings').replaceChildren();
    try{
      const plan=await api.createPlan({appIds:state.planIds,silent:$('silent-toggle').checked});
      if(!plan||!Array.isArray(plan.items)||!plan.items.length)throw new Error('The helper did not return a usable plan.');
      state.plan=plan;renderPlan();
    }catch(err){$('plan-items').replaceChildren(el('p','plan-global-warning',safeError(err)));}
    finally{state.planning=false;updateControls();}
  }
  function renderPlan(){
    const plan=state.plan;if(!plan)return;
    $('plan-title').textContent=`Review ${plan.items.length===1?'this application':`${plan.items.length} applications`}`;
    $('plan-description').textContent=sample?'Sample commands below demonstrate the review flow. Continuing only simulates a queue in this browser.':state.info.demo?'These commands belong to demo records. Continuing simulates the batch after desktop confirmation.':'Review each registered command. Continuing opens the final desktop confirmation before any uninstaller starts.';
    $('plan-warnings').replaceChildren();for(const warning of plan.warnings||[])$('plan-warnings').append(el('p','plan-global-warning',warning));
    $('plan-items').replaceChildren();for(const item of plan.items){const card=el('article','plan-item');card.append(el('h3',null,item.name),el('p','plan-source',`${sourceNames[item.source]||item.source} · ${scopeNames[item.scope]||item.scope}${item.requiresElevation?' · Administrator permission may be required':''}`),el('code',null,Array.isArray(item.commandPreview)?item.commandPreview.join(' '):text(item.commandPreview)));for(const warning of item.warnings||[])card.append(el('p','plan-warning',warning));$('plan-items').append(card);}
    $('confirm-plan').replaceChildren(document.createTextNode(sample?'Run sample queue':'Continue to confirmation'),icon('arrow'));
    $('plan-note').querySelector('span').textContent=sample?'No machine operation will occur. The sample queue exists only in memory.':'App data may be removed by the app’s own uninstaller. A successful process exit alone does not prove that removal completed.';
  }
  async function openPlan(){
    if(!canAct()||!state.selected.size)return;state.planIds=[...state.selected];$('silent-toggle').checked=false;$('plan-dialog').showModal();await createPlan();
  }
  async function confirmPlan(){
    if(!state.plan||state.planning||state.starting)return;state.starting=true;updateControls();
    try{
      const result=await api.runPlan({planId:state.plan.planId});
      if(result.started){$('plan-dialog').close();state.plan=null;}
      else if(result.cancelled){toast('Uninstall cancelled before the queue started.');$('plan-dialog').close();state.plan=null;}
      else throw new Error('The uninstall queue did not start.');
    }catch(err){error(safeError(err));$('plan-dialog').close();state.plan=null;}
    finally{state.starting=false;updateControls();}
  }
  async function startPathScan(ids){
    if(!canAct()||!ids.length)return;state.scanIds=ids.filter(id=>state.latestCompleted.includes(id)).slice(0,50);if(!state.scanIds.length)return;state.scanBusy=true;setPage('leftovers');updateControls();clearError();
    showEmpty($('leftovers-list'),'Inspecting known app paths','The helper is checking bounded application paths.','scan');
    try{state.leftovers=await api.scanLeftovers({appIds:state.scanIds});renderLeftovers();}
    catch(err){error(safeError(err));showEmpty($('leftovers-list'),'Inspection unavailable','No changes were made. Resolve the error and try again.','folder');}
    finally{state.scanBusy=false;updateControls();}
  }
  function renderLeftovers(){
    const report=state.leftovers;if(!report)return;
    const candidates=report.candidates||[];$('leftover-count').textContent=`${candidates.length} ${candidates.length===1?'candidate':'candidates'} · ${formatTime(report.scannedAt)}`;
    $('leftover-warnings').replaceChildren();for(const warning of report.warnings||[]){const note=el('div','notice warning');note.append(icon('info'),el('p',null,warning));$('leftover-warnings').append(note);}$('leftover-warnings').classList.toggle('hidden',!(report.warnings||[]).length);
    $('leftovers-list').replaceChildren();if(!candidates.length){showEmpty($('leftovers-list'),'No bounded candidates found','This does not prove that every trace of an app is gone. Paths without sufficient ownership information are skipped.','folder');return;}
    for(const item of candidates){const row=el('article','leftover-row');const data=el('div','leftover-data');data.append(el('h3',null,item.appName||'Application path'),el('code',null,item.path),el('p',null,item.reason||'Candidate path only. Review ownership and contents before taking any action.'));const tags=el('div','candidate-tags');tags.append(el('span',null,item.kind||'Path'),el('span',item.exists?'exists':'',item.exists?'Path exists':'Path not present'),el('span',null,`Confidence: ${item.confidence||'unverified'}`));data.append(tags);row.append(icon('folder'),data);$('leftovers-list').append(row);}
  }
  function resultKey(result){return [result.appId,result.startedAt,result.finishedAt,result.status].map(value=>String(value||'')).join('\u0000');}
  function rememberUnsaved(result){
    if(!result?.logError)return;
    const key=resultKey(result);
    if(!state.unsavedResults.some(item=>resultKey(item)===key))state.unsavedResults.unshift({...result,id:`unsaved-${key}`,unsaved:true});
    error(`${result.logError} The result remains visible in Activity for this session only.`);
  }
  async function loadHistory(){
    try{
      const returned=await api.getHistory();const saved=Array.isArray(returned)?returned:[];const savedKeys=new Set(saved.map(resultKey));
      state.unsavedResults=state.unsavedResults.filter(item=>!savedKeys.has(resultKey(item)));
      state.history=[...state.unsavedResults,...saved].sort((a,b)=>(Date.parse(b.finishedAt)||0)-(Date.parse(a.finishedAt)||0));
      renderHistory();
    }catch(err){
      const keys=new Set(state.unsavedResults.map(resultKey));state.history=[...state.unsavedResults,...state.history.filter(item=>!keys.has(resultKey(item)))];renderHistory();error(safeError(err));
    }updateControls();
  }
  function renderHistory(){
    $('history-count').textContent=`${state.history.length} ${state.history.length===1?'operation':'operations'}${state.unsavedResults.length?` · ${state.unsavedResults.length} unsaved`:''}`;
    if(!state.history.length){showEmpty($('activity-list'),'A clean slate','Your uninstall results will appear here, including cancellations, errors, and any restart requirements.','clock');return;}
    const statuses={removed:'Removal verified',completed:'Removal unverified',failed:'Failed',cancelled:'Cancelled',demo:'Simulated',skipped:'Skipped'};
    $('activity-list').replaceChildren();for(const item of state.history){const row=el('article','activity-row');const art=el('span',`activity-status-icon ${item.status}`);art.append(icon(item.status==='failed'?'warning':item.status==='completed'?'info':item.status==='cancelled'?'close':'check'));const data=el('div','activity-data');data.append(el('h3',null,item.name||item.appId),el('p',null,item.message||statuses[item.status]||item.status));if(item.rebootRequired)data.append(el('p','plan-warning','A restart is required to complete removal.'));if(item.logError)data.append(el('p','history-save-error',`${item.logError} This result is retained for the current session only and is not included in exported history.`));const time=el('div','activity-time');time.append(document.createTextNode(`${formatDate(item.finishedAt)} · ${formatTime(item.finishedAt)}`),el('br'),el('span',`activity-state ${item.status}`,`${item.demo&&item.status!=='demo'?'Demo · ':''}${statuses[item.status]||item.status}`));if(item.unsaved)time.append(el('br'),el('span','activity-state failed','Not saved'));row.append(art,data,time);$('activity-list').append(row);}
  }
  async function exportReport(){
    if(!canAct())return;const kind=state.page==='activity'?'history':state.page==='leftovers'?'leftovers':'inventory';
    try{const result=await api.exportReport({kind});if(result.saved)toast(kind==='history'&&state.unsavedResults.length?`Saved history exported. ${state.unsavedResults.length} unsaved ${state.unsavedResults.length===1?'result remains':'results remain'} visible only for this session.`:`Report saved${result.fileName?`: ${result.fileName}`:'.'}`);else if(result.sample)toast('Report export is available in the desktop app. This browser preview uses sample data only.');}
    catch(err){error(safeError(err));}
  }
  async function onQueueEvent(event){
    if(!event||typeof event.type!=='string')return;
    if(event.type==='started'){
      state.running=true;state.stopping=false;state.queueCount=event.total||0;state.queueFinished=0;
      $('queue-panel').classList.remove('hidden');$('queue-progress').max=state.queueCount||1;$('queue-progress').value=0;$('queue-title').textContent=state.info?.demo?'Running simulated queue':'Uninstall queue started';$('queue-summary').textContent=`0 of ${state.queueCount} complete`;
    }
    if(event.type==='item-started'){$('queue-title').textContent=`${state.info?.demo?'Simulating':'Running'} ${findApp(event.appId)?.name||'application uninstaller'}`;$('queue-summary').textContent=`${state.queueFinished} of ${event.total||state.queueCount} complete`;}
    if(event.type==='item-finished'){
      state.queueFinished++;$('queue-progress').value=state.queueFinished;
      $('queue-summary').textContent=`${state.queueFinished} of ${event.total||state.queueCount} complete`;
      if(['removed','demo'].includes(event.result?.status))state.latestCompleted=[event.result.appId,...state.latestCompleted.filter(id=>id!==event.result.appId)].slice(0,50);
      rememberUnsaved(event.result);
      $('activity-dot').classList.toggle('hidden',state.page==='activity');
    }
    if(event.type==='finished'){
      state.running=false;state.stopping=false;state.starting=false;state.plan=null;
      const results=event.results||[];results.forEach(rememberUnsaved);const uncertain=results.some(item=>!['removed','demo'].includes(item.status));
      $('queue-title').textContent=event.stopped?'Queue stopped':uncertain?'Queue finished with a result to review':'Queue finished';
      $('queue-summary').textContent=`${results.length} of ${state.queueCount} processed · See Activity`;
      state.selected.clear();await loadHistory();await refreshInventory();renderSelection();
      toast(event.stopped?'Queue stopped. Review the completed results in Activity.':uncertain?'Review the result in Activity before starting another batch.':state.info?.demo?'Simulation finished. No installed software was changed.':'Queue finished. Review results in Activity.');
    }
    updateControls();
  }

  document.querySelectorAll('.nav-item').forEach(node=>node.addEventListener('click',()=>setPage(node.dataset.page)));
  document.querySelector('.brand').addEventListener('click',event=>{event.preventDefault();setPage('installed');});
  document.querySelectorAll('.source-tab').forEach(node=>node.addEventListener('click',()=>{state.source=node.dataset.source;document.querySelectorAll('.source-tab').forEach(tab=>{const active=tab===node;tab.classList.toggle('active',active);tab.setAttribute('aria-selected',String(active));});renderInventory();}));
  $('search').addEventListener('input',()=>{state.query=$('search').value;renderInventory();});
  $('scope-filter').addEventListener('change',()=>{state.scope=$('scope-filter').value;renderInventory();});
  $('group-select').addEventListener('change',()=>{state.group=$('group-select').value;state.collapsed.clear();renderInventory();});
  $('sort-select').addEventListener('change',()=>{state.sort=$('sort-select').value;renderInventory();});
  $('select-all').addEventListener('change',()=>{
    if(!canAct())return;const checked=$('select-all').checked;const visible=filteredApps().filter(a=>a.canUninstall&&!state.keepIds.has(a.id)&&!isCollapsed(a));
    if(!checked){visible.forEach(a=>state.selected.delete(a.id));renderInventory();return;}
    const currentKind=selectedApps()[0]?.source==='winget'?'winget':'native';const desiredKind=state.source==='winget'?'winget':'native';
    if(state.selected.size&&currentKind!==desiredKind){error('Clear the current selection before choosing apps from an alternate WinGet/native view.');renderInventory();return;}
    for(const app of visible){if(state.selected.size>=50)break;state.selected.add(app.id);}if(visible.length>50)toast('The first 50 visible removable apps were selected. Review batches are limited to 50.');renderInventory();
  });
  $('clear-selection').addEventListener('click',()=>{if(busy())return;state.selected.clear();renderInventory();});
  $('dismiss-error').addEventListener('click',()=>$('error-banner').classList.add('hidden'));
  $('review-button').addEventListener('click',openPlan);
  $('cancel-plan').addEventListener('click',()=>$('plan-dialog').close());
  $('confirm-plan').addEventListener('click',confirmPlan);
  $('silent-toggle').addEventListener('change',createPlan);
  $('plan-dialog').addEventListener('close',()=>{if(!state.starting)state.plan=null;});
  $('scan-leftovers-button').addEventListener('click',()=>startPathScan(state.latestCompleted));
  $('choose-apps-button').addEventListener('click',()=>setPage('installed'));
  $('refresh-button').addEventListener('click',()=>{if(state.page==='activity')loadHistory();else if(state.page==='leftovers'&&state.scanIds.length)startPathScan(state.scanIds);else refreshInventory();});
  $('export-button').addEventListener('click',exportReport);
  $('winget-toggle').addEventListener('change',async()=>{const value=$('winget-toggle').checked;await refreshInventory({includeWinget:value});$('winget-toggle').checked=Boolean(state.info.settings?.includeWinget);});
  $('stop-button').addEventListener('click',async()=>{if(!state.running||state.stopping)return;try{const result=await api.stopQueue();state.stopping=Boolean(result.stopping);updateControls();}catch(err){error(safeError(err));}});
  api.onQueueEvent(event=>{onQueueEvent(event).catch(err=>error(safeError(err)));});
  (async()=>{await loadInfo();if(state.info?.helperReady){await refreshInventory();await loadHistory();}else{$('apps-loading').classList.add('hidden');$('apps-empty').classList.remove('hidden');$('apps-empty').querySelector('h3').textContent='Local helper unavailable';$('apps-empty').querySelector('p').textContent='Fix the helper setup and restart the desktop app to read installed applications.';}updateControls();})();
})();
