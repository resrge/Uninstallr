'use strict';
// Explainable, conservative display-only classification. Never authorizes deletion.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.UninstallrCatalog = api;
})(typeof window === 'undefined' ? null : window, function () {
  function normalized(value) { return String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(); }
  function classify(app) {
    const name = normalized(app.name);
    const publisher = normalized(app.publisher);
    const microsoft = /\bmicrosoft\b/.test(publisher) || /^microsoft\b/.test(name);
    const nvidia = /\bnvidia\b/.test(publisher) || /^nvidia\b/.test(name);
    const canon = /\bcanon\b/.test(publisher) || /^canon\b/.test(name);
    const adobe = /\badobe\b/.test(publisher) || /^adobe\b/.test(name);
    const result = {category:'Application',family:String(app.name || 'Unknown application'),summary:'An installed application. Usage and dependencies have not been measured.',advice:'Unknown',reason:'No observed usage history is available.',evidence:'Name and publisher only'};
    if (microsoft && /visual c\+\+|vc\+\+|redistributable/.test(String(app.name).toLowerCase())) {
      return {category:'Shared runtime',family:'Microsoft Visual C++ Redistributables',summary:'Shared Visual C++ libraries used by some desktop software. Different generations and architectures may be required simultaneously.',advice:'Keep',reason:'Shared runtimes can support other applications; similarity is not proof of duplication.',evidence:'Recognized product-name pattern'};
    }
    if (microsoft && /(?:^|\s)(?:\.net|net runtime|asp net|windows desktop runtime|net framework)(?:\s|$)/i.test(String(app.name))) {
      return {category:'Shared runtime',family:'Microsoft .NET runtimes and frameworks',summary:'Runtime components that may be required by desktop or server applications.',advice:'Keep',reason:'No dependency audit is available; older versions can still be necessary.',evidence:'Recognized product-name pattern'};
    }
    if (microsoft && /^(?:microsoft )?(?:edge webview2|webview2 runtime)/.test(name)) {
      return {category:'Shared runtime',family:'Microsoft Edge WebView2',summary:'Embedded web rendering runtime used by other applications.',advice:'Keep',reason:'Other applications may require this runtime.',evidence:'Recognized product-name pattern'};
    }
    if (/(?:driver|graphics driver|audio driver|chipset driver|bluetooth driver|wireless driver)/.test(name) && (microsoft || nvidia || canon || /\b(intel|amd|realtek|broadcom)\b/.test(publisher))) {
      return {category:'Driver / hardware',family:nvidia?'NVIDIA drivers and utilities':canon?'Canon hardware software':microsoft?'Microsoft hardware software':`${app.publisher || 'Hardware'} drivers`,summary:'A hardware-related installation that may provide device capabilities. This classification does not verify which device uses it.',advice:'Keep',reason:'Driver removal may affect connected hardware.',evidence:'Publisher and driver-name pattern'};
    }
    if (nvidia) return {category:'Hardware utility',family:'NVIDIA software',summary:'NVIDIA software may provide graphics, control, or companion functionality; individual roles differ.',advice:'Unknown',reason:'Hardware association is possible but not verified for this entry.',evidence:'Publisher/name pattern'};
    if (canon) return {category:'Hardware utility',family:'Canon printing and scanning',summary:'Canon software may provide printing, scanning, or device-management features.',advice:'Unknown',reason:'Check the features you use before removing this component.',evidence:'Publisher/name pattern'};
    if (adobe) return {...result,family:'Adobe applications',evidence:'Publisher/name pattern'};
    if (microsoft && /\b(?:visual studio|windows sdk|developer kit|build tools)\b/.test(name)) return {category:'Development tool',family:'Microsoft development tools',summary:'Development tools used to build or debug software.',advice:'Unknown',reason:'Your development workloads are not known.',evidence:'Recognized product-name pattern'};
    if (/\b(?:sdk|build tools|developer kit)\b/.test(name)) return {...result,category:'Development tool',summary:'A developer-oriented package; usage and dependencies are unknown.',evidence:'Product-name pattern'};
    if (microsoft) return {...result,family:'Microsoft applications',evidence:'Publisher/name pattern'};
    if (publisher) return {...result,family:String(app.publisher).trim(),evidence:'Reported publisher'};
    return result;
  }
  function groupLabel(app, kind) {
    const info = classify(app);
    if (kind === 'family') return info.family;
    if (kind === 'category') return info.category;
    if (kind === 'publisher') return String(app.publisher || 'Publisher not reported').trim();
    return null;
  }
  function recommendation(app, keep) {
    if (keep) return {status:'Always keep',detail:'You marked this installation to keep. Automatic review never selects it.'};
    if (!app.canUninstall) return {status:'Protected / unavailable',detail:app.reason || 'The helper does not offer a supported uninstall action.'};
    const info=classify(app);
    if (info.advice==='Keep') return {status:'Recommended to keep',detail:info.reason};
    return {status:'Usage unknown',detail:'Uninstallr is not monitoring app usage in this release. No inactivity recommendation is available.'};
  }
  return Object.freeze({classify,groupLabel,recommendation});
});
