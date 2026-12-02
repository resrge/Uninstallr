'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const catalog=require('../src/renderer/catalog.js');
const app=(name,publisher='Microsoft Corporation',other={})=>({name,publisher,canUninstall:true,...other});
test('VC++ generations and architectures stay identifiable while sharing a family',()=>{
  const x86=app('Microsoft Visual C++ 2015-2022 Redistributable (x86)');
  const x64=app('Microsoft Visual C++ 2015-2022 Redistributable (x64)');
  assert.equal(catalog.groupLabel(x86,'family'),catalog.groupLabel(x64,'family'));
  assert.equal(catalog.classify(x86).category,'Shared runtime');
  assert.match(catalog.recommendation(x64,false).detail,/Shared runtimes/);
});
test('Microsoft .NET is a shared runtime, Canon hardware utility is not a verified driver',()=>{
  assert.equal(catalog.classify(app('Microsoft .NET Runtime 8.0.15')).category,'Shared runtime');
  assert.equal(catalog.classify(app('Canon IJ Scan Utility','Canon Inc.')).category,'Hardware utility');
  assert.equal(catalog.recommendation(app('Canon IJ Scan Utility','Canon Inc.'),false).status,'Usage unknown');
});
test('unclassified products never receive fabricated inactivity claims',()=>{
  const unknown=app('My App','Unknown Vendor');
  assert.equal(catalog.recommendation(unknown,false).status,'Usage unknown');
  assert.equal(catalog.recommendation(unknown,true).status,'Always keep');
  assert.equal(catalog.recommendation({...unknown,canUninstall:false,reason:'Protected'},false).status,'Protected / unavailable');
});
test('grouping is informational and does not override per-app identity',()=>{
  const a=app('Canon Utility','Canon Inc.',{id:'first'}), b=app('Canon Tool','Canon Inc.',{id:'second'});
  assert.equal(catalog.groupLabel(a,'family'),catalog.groupLabel(b,'family'));
  assert.notEqual(a.id,b.id);
  assert.equal(catalog.groupLabel(a,'none'),null);
});
