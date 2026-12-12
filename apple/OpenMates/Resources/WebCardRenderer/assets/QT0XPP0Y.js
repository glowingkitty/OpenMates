import{n as e}from"./wFn5lnQI.js";var t=`allow-scripts`,n=[`default-src 'none'`,`script-src 'unsafe-inline'`,`style-src 'unsafe-inline'`,`img-src data: blob:`,`media-src data: blob:`,`font-src data:`,`connect-src 'none'`,`frame-src 'none'`,`child-src 'none'`,`worker-src 'none'`,`object-src 'none'`,`manifest-src 'none'`,`base-uri 'none'`,`form-action 'none'`].join(`; `),r=new Set([`html`,`htm`,`xhtml`]),i=new Set([`.html`,`.htm`]),a=/<meta\b[^>]*http-equiv\s*=\s*["']?\s*refresh[^>]*>/gi,o=`(function () {
  window.addEventListener('click', function (event) {
    var target = event.target;
    var link = target && target.closest ? target.closest('a[href],area[href]') : null;
    if (!link) return;
    var href = link.getAttribute('href') || '';
    if (href.charAt(0) !== '#') event.preventDefault();
  }, true);
  ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel', 'RTCIceCandidate'].forEach(function (name) {
    if (name in window) {
      Object.defineProperty(window, name, { value: undefined, writable: false, configurable: false });
    }
  });
})();`,s=`html, body { margin: 0; min-height: 100%; }
body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; }
img, svg, canvas, video { max-width: 100%; }`;function c(e){if(!e)return``;let t=e.lastIndexOf(`.`);return t>=0?e.slice(t).toLowerCase():``}function l(e){let t=(e||``).trim().toLowerCase();return t===`diff`||t===`patch`}function u(e,t){return l(e)?!1:r.has((e||``).trim().toLowerCase())?!0:i.has(c(t))}function d(e){return e.replace(/&/g,`&amp;`).replace(/"/g,`&quot;`)}function f(e){let t=e.replace(a,``);return[`<!doctype html>`,`<meta http-equiv="Content-Security-Policy" content="${n}">`,`<meta http-equiv="x-dns-prefetch-control" content="off">`,`<meta name="referrer" content="no-referrer">`,`<meta charset="utf-8">`,`<meta name="viewport" content="width=device-width, initial-scale=1">`,`<script>${o}<\/script>`,`<style data-openmates-interactive-base>${s}</style>`,t].join(`
`)}function p(e){return[`<!doctype html>`,`<meta http-equiv="Content-Security-Policy" content="${n}">`,`<meta name="referrer" content="no-referrer">`,`<style>html, body { margin: 0; height: 100%; overflow: hidden; } iframe { display: block; width: 100%; height: 100%; border: 0; }</style>`,`<iframe sandbox="${t}" allow="" referrerpolicy="no-referrer" title="visual" srcdoc="${d(f(e))}"></iframe>`].join(`
`)}var m=new Set([`markdown`,`md`]),h=new Set([`.md`,`.markdown`]);function g(t,n,r){if(l(t))return null;let i=(t||``).trim().toLowerCase(),a=c(n);return i===`svg`||a===`.svg`||i===`xml`&&e(r)?`svg`:m.has(i)||h.has(a)?`markdown`:u(i,n)?`interactive-html`:i===`xml`?`html`:null}export{g as a,u as i,t as n,p as r,n as t};