'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const dir=path.join(__dirname,'..');
const file=name=>fs.readFileSync(path.join(dir,name),'utf8');
test('Alpha 4 UI loads classification before its controller and exposes navigation',()=>{
  const html=file('src/renderer/index.html');
  assert.ok(html.indexOf('src="catalog.js"')<html.indexOf('src="app.js"'));
  assert.match(html,/data-page="recommendations"/);
  assert.match(html,/id="group-select"/);
  assert.match(html,/id="recommendations-list"/);
});
test('preload exposes one narrow, validated preference action',()=>{
  assert.match(file('src/main/preload.cjs'),/setKeepPreference: options => ipcRenderer\.invoke\('uninstallr:keep-preference', options\)/);
  const main=file('src/main/main.cjs');
  assert.match(main,/bind\('keep-preference'/);
  assert.match(main,/params\.appId/);
  assert.match(main,/state\.settings\.keepAppIds \|\| \[\]/);
  assert.match(main,/An application is marked Always keep/);
  assert.match(main,/The selection now contains an Always keep application/);
});
test('Alpha 4 does not auto-select hidden or Always keep applications',()=>{
  const ui=file('src/renderer/app.js');
  assert.match(ui,/state\.keepIds\.has\(a\.id\)\&\&!isCollapsed\(a\)/);
  assert.match(ui,/state\.keepIds\.has\(id\)\)return/);
});
