import{Dt as e,Et as t,K as n,M as r,O as i,T as a,V as o,W as s,gt as c,i as l,mt as u,pt as ee,tt as d,w as f,z as p,zt as m}from"./Bd5wEeE2.js";import{A as te,H as ne,I as h,P as g,R as _,S as re,U as v,W as ie,i as y,j as b,p as x,r as ae,s as oe,y as se}from"./s9jnNQus.js";import"./BrQyzTJx.js";import{t as ce}from"./zHh3unYf.js";import{t as S}from"./M35LIjM1.js";import{n as C}from"./BdlC1-Jg.js";import{it as w}from"./CFhPfptN.js";import{i as le}from"./CFfVF1IN.js";import{n as ue}from"./Bcv6_uZn.js";import{i as T}from"./vXeYP8ao.js";import{_t as de,gt as fe,ht as pe,mt as me,vt as he,yt as E}from"./DZBz6kU_.js";import{t as ge}from"./CbG89GUQ.js";import"./CsoJ1IAj.js";import{t as _e}from"./C665ent2.js";import{t as D}from"./YH3wTO5x.js";var O=`/* Trusted opaque-frame editor runtime. This raw asset bypasses Vite function-name helpers. */
function editorRuntime(token, mapBounds) {
  const channel = "openmates-diagram-editor-v1";
  const svg = () => document.querySelector("svg[data-om-diagram]");
  const style = document.createElement("style");
  style.dataset.omRuntime = "true";
  style.textContent = '[data-om-component][data-om-editable="true"]{cursor:move}[data-om-text][data-om-editable="text"]{cursor:text}[data-om-editor-input]{position:fixed;z-index:2147483647;box-sizing:border-box;background:#fff;color:#222;border:2px solid #6256b6;border-radius:4px;padding:3px 5px;font:16px sans-serif;min-width:100px;box-shadow:0 4px 16px #0005}';
  document.head.append(style);
  const history = [];
  let drag = null;
  let input = null;
  let editedText = null;
  function send(kind, extra = {}) {
    parent.postMessage({ channel, token, kind, ...extra }, "*");
  }
  function source() {
    const clone = document.documentElement.cloneNode(true);
    clone.querySelectorAll('[data-om-runtime], [data-om-editor-input], meta[http-equiv="Content-Security-Policy"]').forEach((element) => element.remove());
    return "<!DOCTYPE html>\\n" + clone.outerHTML;
  }
  function changed() {
    send("changed", { html_source: source(), can_undo: history.length > 0 });
  }
  function pushHistory(previous) {
    history.push(previous);
    if (history.length > 40) history.shift();
    changed();
  }
  function localPoint(event, element) {
    const matrix = element.getScreenCTM();
    if (!matrix) return new DOMPoint(event.clientX, event.clientY);
    return new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
  }
  function anchor(element, side, path) {
    const box = mapBounds(element.getBBox(), element.getScreenCTM(), path.getScreenCTM());
    if (!box) return null;
    if (side === "left") return { x: box.left, y: box.top + box.height / 2 };
    if (side === "top") return { x: box.left + box.width / 2, y: box.top };
    if (side === "bottom") return { x: box.left + box.width / 2, y: box.bottom };
    return { x: box.right, y: box.top + box.height / 2 };
  }
  function componentById(root, id) {
    return Array.from(root.querySelectorAll('[data-om-component]')).find((node) => node.dataset.omComponent === id);
  }
  function pointIn(point, sourceElement, targetElement) {
    const box = mapBounds({ x: point.x, y: point.y, width: 0, height: 0 }, sourceElement.getScreenCTM(), targetElement.getScreenCTM());
    return box && { x: box.left, y: box.top };
  }
  function capturePorts(componentId) {
    const root = svg();
    const ports = new Map();
    if (!root) return ports;
    root.querySelectorAll('[data-om-edge]').forEach((edge) => {
      if (edge.dataset.omFrom !== componentId && edge.dataset.omTo !== componentId) return;
      const from = componentById(root, edge.dataset.omFrom);
      const to = componentById(root, edge.dataset.omTo);
      const path = edge.querySelector('path[data-om-path]');
      if (!from || !to || !path) return;
      const originalStart = path.getPointAtLength(0);
      const originalEnd = path.getPointAtLength(path.getTotalLength());
      const start = pointIn(originalStart, path, from);
      const end = pointIn(originalEnd, path, to);
      if (start && end) ports.set(edge, { from: start, to: end, originalStart, originalEnd, originalD: path.getAttribute('d') || '' });
    });
    return ports;
  }
  function sequenceColumns(element) {
    const root = svg();
    if (!root || root.dataset.omDiagram !== 'sequence') return [];
    const actor = mapBounds(element.getBBox(), element.getScreenCTM(), root.getScreenCTM());
    if (!actor) return [];
    const center = (actor.left + actor.right) / 2;
    const componentId = element.dataset.omComponent;
    const explicit = Array.from(root.querySelectorAll('[data-om-owner]')).filter((node) =>
      node.dataset.omOwner === componentId && !node.closest('[data-om-component], [data-om-edge]') &&
      !node.parentElement?.closest('[data-om-owner]'));
    const fallback = Array.from(root.querySelectorAll('line, rect')).filter((node) => {
      if (node.hasAttribute('data-om-owner') || node.closest('[data-om-owner], [data-om-component], [data-om-edge]')) return false;
      const box = mapBounds(node.getBBox(), node.getScreenCTM(), root.getScreenCTM());
      if (!box || Math.abs((box.left + box.right) / 2 - center) > 8 || box.top < actor.bottom - 4) return false;
      return node.localName === 'line' ? box.width <= 2 && box.height >= 40 : box.width <= 20 && box.height >= 20;
    });
    return [...explicit, ...fallback].map((node) => ({ node, transform: node.getAttribute('transform') || '' }));
  }
  function moveAlongColumn(column, actorParent, dx) {
    for (const item of column) {
      const targetParent = item.node.parentElement;
      const origin = pointIn({ x: 0, y: 0 }, actorParent, targetParent);
      const shifted = pointIn({ x: dx, y: 0 }, actorParent, targetParent);
      if (!origin || !shifted) continue;
      const localDx = shifted.x - origin.x;
      if (Math.abs(localDx) < 1e-6) {
        if (item.transform) item.node.setAttribute('transform', item.transform);
        else item.node.removeAttribute('transform');
      } else item.node.setAttribute('transform', \`translate(\${localDx} 0) \${item.transform}\`.trim());
    }
  }
  function moveWithPath(element, path, oldPoint, newPoint) {
    const before = pointIn(oldPoint, path, element);
    const after = pointIn(newPoint, path, element);
    if (!before || !after) return;
    for (const coordinate of ['x', 'y']) {
      const original = element.getAttribute(coordinate);
      if (original === null) continue;
      const current = Number(original);
      if (Number.isFinite(current)) element.setAttribute(coordinate, String(current + after[coordinate] - before[coordinate]));
    }
  }
  function routePreservingShape(captured, start, end, horizontal) {
    const square = () => horizontal
      ? \`M \${start.x},\${start.y} H \${(start.x + end.x) / 2} V \${end.y} H \${end.x}\`
      : \`M \${start.x},\${start.y} V \${(start.y + end.y) / 2} H \${end.x} V \${end.y}\`;
    if (!captured || !captured.originalD || ![start.x, start.y, end.x, end.y].every(Number.isFinite)) return null;
    const original = captured.originalD;
    const oldStart = captured.originalStart;
    const oldEnd = captured.originalEnd;
    const same = (a, b) => Math.abs(a - b) < 1e-5;
    if (same(start.x, oldStart.x) && same(start.y, oldStart.y) && same(end.x, oldEnd.x) && same(end.y, oldEnd.y)) return original;
    const number = '[+-]?(?:\\\\d*\\\\.\\\\d+|\\\\d+\\\\.?\\\\d*)(?:[eE][+-]?\\\\d+)?';
    const move = new RegExp(\`^\\\\s*M\\\\s*(\${number})[\\\\s,]+(\${number})\`).exec(original);
    if (!move || /[Zz]\\s*$/.test(original)) return square();
    let route = original;
    if (!same(start.x, oldStart.x) || !same(start.y, oldStart.y)) {
      const next = original.slice(move[0].length).trimStart();
      const stretchesFirst = (same(start.y, oldStart.y) && next.startsWith('H')) ||
        (same(start.x, oldStart.x) && next.startsWith('V'));
      const head = stretchesFirst
        ? \`M \${start.x},\${start.y}\`
        : \`M \${start.x},\${start.y} H \${oldStart.x} V \${oldStart.y}\`;
      route = head + original.slice(move[0].length);
    }
    if (!same(end.x, oldEnd.x) || !same(end.y, oldEnd.y)) {
      const lastH = new RegExp(\`H\\\\s*(\${number})\\\\s*$\`).exec(route);
      const lastV = new RegExp(\`V\\\\s*(\${number})\\\\s*$\`).exec(route);
      if (same(end.y, oldEnd.y) && lastH) route = route.slice(0, lastH.index) + \`H \${end.x}\`;
      else if (same(end.x, oldEnd.x) && lastV) route = route.slice(0, lastV.index) + \`V \${end.y}\`;
      else route += \` H \${end.x} V \${end.y}\`;
    }
    return route;
  }
  function rerouteEdges(componentId, ports) {
    const root = svg();
    if (!root) return;
    root.querySelectorAll("[data-om-edge]").forEach((edge) => {
      if (edge.dataset.omFrom !== componentId && edge.dataset.omTo !== componentId) return;
      const from = componentById(root, edge.dataset.omFrom);
      const to = componentById(root, edge.dataset.omTo);
      const path = edge.querySelector("path[data-om-path]");
      if (!from || !to || !path) return;
      const captured = ports.get(edge);
      const start = captured ? pointIn(captured.from, from, path) : anchor(from, edge.dataset.omFromSide || "right", path);
      const end = captured ? pointIn(captured.to, to, path) : anchor(to, edge.dataset.omToSide || "left", path);
      if (!start || !end) return;
      const oldMidpoint = path.getPointAtLength(path.getTotalLength() / 2);
      const horizontal = ["left", "right"].includes(edge.dataset.omFromSide || "right");
      const pathData = routePreservingShape(captured, start, end, horizontal);
      if (!pathData) return;
      path.setAttribute("d", pathData);
      const label = edge.querySelector("text[data-om-text]");
      const mask = edge.querySelector("rect[data-om-label-mask]");
      if (label) {
        const newMidpoint = path.getPointAtLength(path.getTotalLength() / 2);
        moveWithPath(label, path, oldMidpoint, newMidpoint);
        if (mask) moveWithPath(mask, path, oldMidpoint, newMidpoint);
      }
    });
  }
  function fitMaskToText(mask, label) {
    const box = mapBounds(label.getBBox(), label.getScreenCTM(), mask.getScreenCTM());
    if (!box) return;
    mask.setAttribute("x", String(box.left - 3));
    mask.setAttribute("y", String(box.top - 2));
    mask.setAttribute("width", String(box.width + 6));
    mask.setAttribute("height", String(box.height + 4));
  }
  function endText(save) {
    if (!input || !editedText) return;
    const before = source();
    if (save && input.value !== editedText.textContent) {
      editedText.textContent = input.value;
      const mask = editedText.previousElementSibling;
      if (mask?.hasAttribute("data-om-label-mask")) {
        fitMaskToText(mask, editedText);
      }
      pushHistory(before);
    }
    input.remove();
    input = null;
    editedText = null;
  }
  document.addEventListener("click", (event) => {
    const text = event.target.closest?.('text[data-om-text][data-om-editable="text"]');
    if (!text) return;
    endText(true);
    event.stopPropagation();
    const rect = text.getBoundingClientRect();
    editedText = text;
    input = document.createElement("input");
    input.dataset.omEditorInput = "true";
    input.dataset.testid = "diagram-html-text-editor";
    input.value = text.textContent || "";
    input.setAttribute("aria-label", "Edit diagram text");
    input.style.left = \`\${Math.max(0, rect.left)}px\`;
    input.style.top = \`\${Math.max(0, rect.top - 6)}px\`;
    input.style.width = \`\${Math.max(120, rect.width + 28)}px\`;
    document.body.append(input);
    input.focus();
    input.select();
    input.addEventListener("keydown", (key) => {
      if (key.key === "Enter" && !key.shiftKey) endText(true);
      if (key.key === "Escape") endText(false);
    });
    input.addEventListener("blur", () => endText(true), { once: true });
  });
  document.addEventListener("pointerdown", (event) => {
    if (event.target.closest?.('text[data-om-text][data-om-editable="text"]')) return;
    const element = event.target.closest?.('g[data-om-component][data-om-editable="true"]');
    if (!element) return;
    endText(true);
    const parent2 = element.parentElement;
    drag = { element, start: localPoint(event, parent2), transform: element.getAttribute("transform") || "", initial: source(),
      ports: capturePorts(element.dataset.omComponent || ''), sequence: svg()?.dataset.omDiagram === 'sequence', column: sequenceColumns(element) };
    element.setPointerCapture(event.pointerId);
    event.preventDefault();
  });
  document.addEventListener("pointermove", (event) => {
    if (!drag) return;
    const parent2 = drag.element.parentElement;
    const point = localPoint(event, parent2);
    const dx = point.x - drag.start.x, dy = drag.sequence ? 0 : point.y - drag.start.y;
    if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) {
      if (drag.transform) drag.element.setAttribute("transform", drag.transform);
      else drag.element.removeAttribute("transform");
    } else drag.element.setAttribute("transform", \`translate(\${dx} \${dy}) \${drag.transform}\`.trim());
    if (drag.sequence) moveAlongColumn(drag.column, parent2, dx);
    rerouteEdges(drag.element.dataset.omComponent || "", drag.ports);
  });
  document.addEventListener("pointerup", () => {
    if (!drag) return;
    if (source() !== drag.initial) pushHistory(drag.initial);
    drag = null;
  });
  document.addEventListener("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
      event.preventDefault();
      undo();
    }
  });
  function undo() {
    endText(false);
    const previous = history.pop();
    if (!previous) return;
    const parsed = new DOMParser().parseFromString(previous, "text/html");
    const oldSvg = parsed.querySelector("svg[data-om-diagram]");
    const current = svg();
    if (oldSvg && current) current.replaceWith(document.importNode(oldSvg, true));
    changed();
  }
  window.addEventListener("message", (event) => {
    if (event.source !== parent || !event.data || event.data.channel !== channel || event.data.token !== token) return;
    if (event.data.kind === "undo") undo();
    if (event.data.kind === "source") {
      endText(true);
      send("source", { html_source: source(), can_undo: history.length > 0 });
    }
    if (event.data.kind === "cancel") {
      endText(false);
      send("cancelled");
    }
  });
  send("ready");
}
// eslint-disable-next-line no-undef -- placeholders are replaced before iframe injection
editorRuntime(__OM_DIAGRAM_TOKEN__, __OM_DIAGRAM_BOUNDS__);
`;function ve(e,t,n){if(!t||!n)return null;let{a:r,b:i,c:a,d:o,e:s,f:c}=n,l=r*o-i*a;if(!Number.isFinite(l)||Math.abs(l)<1e-12)return null;let u={a:o/l,b:-i/l,c:-a/l,d:r/l,e:(a*c-o*s)/l,f:(i*s-r*c)/l},ee=[[e.x,e.y],[e.x+e.width,e.y],[e.x,e.y+e.height],[e.x+e.width,e.y+e.height]].map(([e,n])=>{let r=t.a*e+t.c*n+t.e,i=t.b*e+t.d*n+t.f;return{x:u.a*r+u.c*i+u.e,y:u.b*r+u.d*i+u.f}}),d=ee.map(e=>e.x),f=ee.map(e=>e.y),p=Math.min(...d),m=Math.max(...d),te=Math.min(...f),ne=Math.max(...f);return{left:p,right:m,top:te,bottom:ne,width:m-p,height:ne-te}}function ye(e){let t=O.lastIndexOf(`editorRuntime(__OM_DIAGRAM_TOKEN__, __OM_DIAGRAM_BOUNDS__);`);if(t<0||t!==13732)throw Error(`Invalid trusted diagram editor asset`);return O.slice(0,t)+`editorRuntime(${JSON.stringify(e)}, ${ve.toString()});`+O.slice(t+59)}async function be(e){return E(e.editedSource),D({...e,sourceField:`html_source`,noun:`diagram`,expectedHash:`source`})}function xe(e,t){return e?`defer`:t?`conflict`:`refresh`}function Se(e,t,n){return!n||n.version===e?{source:t,historical:!1,canEdit:!0,pending:!1,unavailable:!1}:{source:n.source??t,historical:!0,canEdit:!1,pending:n.source===null&&n.failed!==!0,unavailable:n.failed===!0}}var Ce=_(`<div class="state svelte-szjs56" data-testid="diagram-html-loading"> </div>`),we=_(`<div class="state error svelte-szjs56" data-testid="diagram-html-error"> </div>`),Te=_(`<div class="measure-shell svelte-szjs56" aria-hidden="true"><iframe class="measure-frame svelte-szjs56" data-testid="diagram-html-measure-frame" tabindex="-1" title="Diagram layout measurement" sandbox="allow-scripts"></iframe></div>`),Ee=_(`<iframe data-testid="diagram-html-frame" class="svelte-szjs56"></iframe>`),De=_(`<!> <div class="artboard svelte-szjs56"><!></div>`,1),Oe=_(`<p class="save-error svelte-szjs56" role="alert" data-testid="diagram-html-save-error"> </p>`),ke=_(`<button type="button" data-testid="diagram-html-undo" class="svelte-szjs56"> </button> <button type="button" data-testid="diagram-html-cancel" class="svelte-szjs56"> </button>`,1),Ae=_(`<p class="history-note svelte-szjs56" data-testid="diagram-html-history-indicator"> </p>`),je=_(`<p class="save-error svelte-szjs56" role="alert" data-testid="diagram-html-history-error"> </p>`),Me=_(`<div class="diagram-fullscreen svelte-szjs56" data-testid="diagram-html-fullscreen"><div class="canvas svelte-szjs56" role="group" data-testid="diagram-html-canvas"><!></div> <!> <div class="controls svelte-szjs56" data-testid="diagram-html-controls"><button type="button" data-testid="diagram-html-zoom-out" class="svelte-szjs56">−</button> <button type="button" data-testid="diagram-html-zoom-fit" class="svelte-szjs56"> </button> <button type="button" data-testid="diagram-html-zoom-in" class="svelte-szjs56">+</button> <button type="button" data-testid="diagram-html-export" class="svelte-szjs56"> </button> <!></div> <!> <!> <!></div>`);function Ne(ne,_){e(_,!0);let D=()=>u(ce,`$text`,O),[O,ve]=ee(),Ne=y(_,`data`,19,()=>({decodedContent:{}})),Pe=y(_,`hasPreviousEmbed`,3,!1),Fe=y(_,`hasNextEmbed`,3,!1),Ie=y(_,`showChatButton`,3,!1),Le=y(_,`fixtureEditable`,3,!1),Re=n(null),k=n(!1),A=n(!1),j=n(!1),M=n(!1),N=n(``),ze=n(``),P=n(``),Be=n(!1),F=n(null),I=n(null),Ve=n(null),L=n(o(crypto.randomUUID())),He=n(null),Ue=n(0),We=n(!1),Ge=n(!1),R=n(o({width:900,height:620})),z=n(1),B=n(0),V=n(0),H=new Set,U=null,W=n(``),G=n(null),K=null,q=d(()=>l(Re)??Ne().decodedContent??Ne().attrs??{}),J=d(()=>he(l(q))),Y=d(()=>Se(l(J).versionNumber,l(J).htmlSource,l(G))),X=d(()=>_.chatId||c(S)||``),Ke=n(void 0),qe=d(()=>l(k)&&l(N)!==l(J).htmlSource),Je=d(()=>l(k)?l(ze):l(Y).source),Ye=d(()=>l(k)?l(N):l(Y).source),Z=d(()=>Math.max(l(J).renderHeight,l(He)??0)),Xe=d(()=>Math.min(l(R).width/l(J).renderWidth,l(R).height/l(Z))),Q=d(()=>Math.min(5,Math.max(.05,l(Xe)*l(z)))),Ze=d(()=>(l(R).width-l(J).renderWidth*l(Q))/2+l(B)),Qe=d(()=>(l(R).height-l(Z)*l(Q))/2+l(V)),$=d(()=>{try{return{...de(l(Je),l(k)?ye(l(P)):void 0),error:``}}catch(e){return{srcdoc:``,backgroundColor:``,error:e instanceof Error?e.message:`Unable to render diagram`}}}),$e=d(()=>{try{return de(l(Ye),me(l(L)))}catch{return null}});a(()=>{l(Ye),l(k),l(P),l(G)?.version,l(J).renderWidth,l(J).renderHeight,s(L,crypto.randomUUID(),!0),s(He,null),s(Ue,0),s(We,!1),s(Ge,!1)}),a(()=>{let e=l(L);if(l(J).status!==`finished`||l($).error)return;let t=setTimeout(()=>{l(L)===e&&!l(We)&&s(Ge,!0)},1e4);return()=>clearTimeout(t)}),ae(()=>{s(Ke,_.chatId||c(S)||void 0,!0),Le()&&s(j,!0);let e=new ResizeObserver(()=>{l(F)&&s(R,{width:l(F).clientWidth,height:l(F).clientHeight},!0)});return l(F)&&e.observe(l(F)),window.addEventListener(`message`,nt),window.addEventListener(`message`,rt),ue.on(`embed_revision_committed`,tt),!Le()&&_.embedId&&l(X)&&l(J).status===`finished`&&T(_.embedId,{chatId:l(X)}).then(e=>{s(j,!e.readonly)}).catch(()=>{s(j,!1)}),()=>{e.disconnect(),window.removeEventListener(`message`,nt),window.removeEventListener(`message`,rt),ue.off(`embed_revision_committed`,tt)}});function et(e){l(k)&&l(N)!==l(J).htmlSource?s(W,D()(`diagrams.conflict`),!0):Number(e.decodedContent.version_number)<l(J).versionNumber||(Number(e.decodedContent.version_number)>l(J).versionNumber&&s(G,null),s(Re,e.decodedContent,!0))}function tt(e){if(!_.embedId||!e||typeof e!=`object`||e.embed_id!==_.embedId)return;let t=xe(l(M),l(k));t!==`defer`&&(t===`conflict`?s(W,D()(`diagrams.conflict`),!0):le(_.embedId,`diagram revision committed`))}function nt(e){if(!l(k)||e.source!==l(I)?.contentWindow||e.origin!==`null`)return;let t=e.data;if(t&&t.channel===`openmates-diagram-editor-v1`&&t.token===l(P)){if(t.kind===`ready`)s(A,!0);else if(l(A)&&(t.kind===`changed`||t.kind===`source`)){if(typeof t.html_source!=`string`)return;try{E(t.html_source)}catch{s(W,D()(`diagrams.invalid_source`),!0);return}if(s(N,t.html_source,!0),s(Be,t.can_undo===!0),t.kind===`source`&&K){let e=K;K=null,e(l(N))}}}}function rt(e){if(e.source!==l(Ve)?.contentWindow||e.origin!==`null`)return;let t=fe(e.data,l(L),l(J).renderWidth,l(Z));if(t===null)return;let n=pe(l(J).renderHeight,l(Z),t,l(Ue));n.error?s(Ge,!0):n.height>l(Z)?(s(He,n.height,!0),s(Ue,l(Ue)+1)):s(We,n.ready,!0)}function it(e){l(I)?.contentWindow?.postMessage({channel:`openmates-diagram-editor-v1`,token:l(P),kind:e},`*`)}function at(){l(j)&&l(Y).canEdit&&!l(k)&&!l($).error&&(s(P,crypto.randomUUID(),!0),s(ze,l(J).htmlSource,!0),s(N,l(J).htmlSource,!0),s(Be,!1),s(A,!1),s(W,``),s(k,!0))}function ot(){it(`cancel`),s(k,!1),s(A,!1),s(N,``),s(Be,!1),s(W,``)}function st(){return!l(A)||!l(I)?.contentWindow?Promise.reject(Error(`Diagram editor is unavailable`)):new Promise((e,t)=>{K=e,it(`source`),setTimeout(()=>{K===e&&(K=null,t(Error(`Diagram editor did not respond`)))},5e3)})}async function ct(){if(_.embedId&&l(X)&&!l(M)&&l(k)&&!Le()){s(M,!0),s(W,``);try{let e=await st();if(e===l(J).htmlSource){ot();return}let t=await be({embedId:_.embedId,chatId:l(X),current:l(q),originalSource:l(J).htmlSource,editedSource:e});s(Re,{...l(q),html_source:e,version_number:t.version},!0),s(G,null),s(k,!1),s(A,!1),s(N,``),s(W,``),t.cacheSynchronized?C.success(D()(`diagrams.saved`)):(s(j,!1),s(W,D()(`diagrams.saved_refresh`),!0),le(_.embedId,`diagram local cache reconciliation`))}catch(e){s(W,ut(e),!0)}finally{s(M,!1)}}}function lt(){l(k)?!l(qe)||Le()?ot():ct():at()}function ut(e){return e instanceof Error?e.message:D()(`diagrams.save_failed`)}async function dt(){try{let e=l(k)?await st():l(Y).source;E(e);let t=new Blob([e],{type:`text/html;charset=utf-8`}),n=URL.createObjectURL(t),r=document.createElement(`a`);r.href=n,r.download=`${l(J).title.toLowerCase().replace(/[^a-z0-9]+/g,`-`)||`diagram`}.html`,document.body.append(r),r.click(),r.remove(),setTimeout(()=>URL.revokeObjectURL(n),1e3)}catch(e){s(W,e instanceof Error?e.message:D()(`diagrams.invalid_source`),!0)}}function ft(e,t){s(G,e>=l(J).versionNumber?null:{version:e,source:t},!0),s(W,``)}function pt(e){l(G)?.version===e&&s(G,{version:e,source:null,failed:!0},!0)}async function mt(e,t){if(!_.embedId||!l(X)||!l(j)||l(M)||l(k)||l(G)?.version!==t)throw Error(D()(`diagrams.conflict`));s(M,!0),s(W,``);try{E(e);let t=await be({embedId:_.embedId,chatId:l(X),current:l(q),originalSource:l(J).htmlSource,editedSource:e});return s(Re,{...l(q),html_source:e,version_number:t.version},!0),s(G,null),t.cacheSynchronized?C.success(D()(`diagrams.saved`)):(s(j,!1),s(W,D()(`diagrams.saved_refresh`),!0),le(_.embedId,`diagram restore local cache reconciliation`)),{version:t.version,content:e}}catch(e){throw s(W,ut(e),!0),e}finally{s(M,!1)}}function ht(){s(z,1),s(B,0),s(V,0)}function gt(){s(z,Math.min(5,Number((l(z)*1.25).toFixed(3))),!0)}function _t(){s(z,Math.max(.25,Number((l(z)/1.25).toFixed(3))),!0)}function vt(e,t,n){let r=Math.min(5,Math.max(.25,l(z)*n)),i=Math.min(5,Math.max(.05,l(Xe)*r)),a=i/l(Q);s(B,t.x-(e.x-l(Ze))*a-(l(R).width-l(J).renderWidth*i)/2),s(V,t.y-(e.y-l(Qe))*a-(l(R).height-l(Z)*i)/2),s(z,r,!0)}function yt(e){l(z)>1?ht():vt(e,e,2)}function bt(e){l(k)||e.button!==0||(H.add(e.pointerId),U=H.size===1?{id:e.pointerId,x:e.clientX,y:e.clientY}:null,e.currentTarget.setPointerCapture(e.pointerId))}function xt(e){H.size===1&&H.has(e.pointerId)&&(U?.id===e.pointerId&&(s(B,l(B)+(e.clientX-U.x)),s(V,l(V)+(e.clientY-U.y))),U={id:e.pointerId,x:e.clientX,y:e.clientY})}function St(e){if(!H.delete(e.pointerId))return;U=null;let t=e.currentTarget;t.hasPointerCapture(e.pointerId)&&t.releasePointerCapture(e.pointerId)}{let e=e=>{var t=Me();let n;var a=i(t);let o;var c=i(a),u=e=>{var t=Ce(),n=i(t,!0);m(t),f(e=>g(n,e),[()=>D()(`diagrams.loading`)]),h(e,t)},ee=e=>{var t=we(),n=i(t,!0);m(t),f(()=>g(n,l($).error)),h(e,t)},ne=e=>{var t=we(),n=i(t,!0);m(t),f(e=>g(n,e),[()=>D()(`diagrams.invalid_source`)]),h(e,t)},y=e=>{var t=De(),n=r(t),a=e=>{var t=Te(),n=i(t);oe(n,e=>s(Ve,e),()=>l(Ve)),m(t),f(()=>{x(n,`srcdoc`,l($e).srcdoc),x(n,`width`,l(J).renderWidth),x(n,`height`,l(Z))}),h(e,t)};b(n,e=>{l($e)&&e(a)});var o=p(n,2);let c;var u=i(o);te(u,()=>l(k)?l(P):`readonly`,e=>{var t=Ee();oe(t,e=>s(I,e),()=>l(I)),f(()=>{x(t,`title`,`${l(J).title} diagram`),x(t,`sandbox`,l(k)?`allow-scripts`:``),x(t,`srcdoc`,l($).srcdoc),x(t,`width`,l(J).renderWidth),x(t,`height`,l(Z))}),h(e,t)}),m(o),f(()=>c=se(o,``,c,{width:`${l(J).renderWidth}px`,height:`${l(Z)}px`,transform:`translate(${l(Ze)}px, ${l(Qe)}px) scale(${l(Q)})`})),h(e,t)};b(c,e=>{l(J).status===`processing`?e(u):l($).error?e(ee,1):l(Ge)?e(ne,2):e(y,-1)}),m(a),oe(a,e=>s(F,e),()=>l(F)),re(a,(e,t)=>_e?.(e,t),()=>l(k)?null:{toggle:yt,pinch:vt});var ae=p(a,2),ce=e=>{var t=Oe(),n=i(t,!0);m(t),f(()=>g(n,l(W))),h(e,t)};b(ae,e=>{l(W)&&e(ce)});var S=p(ae,2),C=i(S),w=p(C,2),le=i(w);m(w);var ue=p(w,2),T=p(ue,2),de=i(T,!0);m(T);var fe=p(T,2),pe=e=>{var t=ke(),n=r(t),a=i(n,!0);m(n);var o=p(n,2),s=i(o,!0);m(o),f((e,t)=>{n.disabled=!l(A)||!l(Be),g(a,e),o.disabled=l(M),g(s,t)},[()=>D()(`diagrams.undo`),()=>D()(`diagrams.cancel`)]),v(`click`,n,()=>it(`undo`)),v(`click`,o,ot),h(e,t)};b(fe,e=>{l(k)&&e(pe)}),m(S);var me=p(S,2),he=e=>{var t=Ae(),n=i(t);m(t),f(e=>g(n,`${e??``} ${l(G)?.version??``}`),[()=>D()(`diagrams.history_version`)]),h(e,t)};b(me,e=>{l(Y).historical&&e(he)});var E=p(me,2),O=e=>{var t=je(),n=i(t,!0);m(t),f(e=>g(n,e),[()=>D()(`diagrams.history_unavailable`)]),h(e,t)};b(E,e=>{l(Y).unavailable&&e(O)});var ve=p(E,2),ye=e=>{{let t=d(()=>l(j)?mt:void 0);ge(e,{get embedId(){return _.embedId},get chatId(){return l(X)},get currentVersion(){return l(J).versionNumber},get currentContent(){return l(J).htmlSource},onVersionPending:e=>ft(e,null),onVersionSelect:ft,onVersionError:pt,get onRestoreVersion(){return l(t)}})}};b(ve,e=>{_.embedId&&l(X)&&l(J).versionNumber>1&&!l(k)&&e(ye)}),m(t),f((e,r,i,s,c)=>{n=se(t,``,n,{"background-color":l($).backgroundColor||void 0}),x(a,`aria-label`,`${l(J).title} diagram`),x(a,`data-editing`,l(k)),x(a,`data-editor-ready`,l(A)),x(a,`data-layout-ready`,l(We)),x(a,`data-historical`,l(Y).historical),o=se(a,``,o,{"--diagram-scale":l(Q),"--diagram-pan-x":`${l(B)}px`,"--diagram-pan-y":`${l(V)}px`,"background-color":l($).backgroundColor||void 0}),x(C,`aria-label`,e),x(w,`aria-label`,r),g(le,`${i??``}%`),x(ue,`aria-label`,s),T.disabled=l(Y).pending||l(Y).unavailable||l(k)&&!l(A),g(de,c)},[()=>D()(`diagrams.zoom_out`),()=>D()(`diagrams.fit`),()=>Math.round(l(Q)*100),()=>D()(`diagrams.zoom_in`),()=>D()(`diagrams.export`)]),v(`pointerdown`,a,bt),v(`pointermove`,a,xt),v(`pointerup`,a,St),ie(`pointercancel`,a,St),v(`click`,C,_t),v(`click`,w,ht),v(`click`,ue,gt),v(`click`,T,()=>void dt()),h(e,t)},t=d(()=>l($).backgroundColor||void 0),n=d(()=>l(j)&&l(Y).canEdit&&l(J).status===`finished`?lt:void 0),a=d(()=>l(M)||l(k)&&!l(A));w(ne,{appId:`diagrams`,skillId:`html`,skillIconName:`diagram`,appIconName:`diagram`,get onClose(){return _.onClose},get owningChatId(){return l(Ke)},get contentBackgroundColor(){return l(t)},get embedHeaderTitle(){return l(J).title},get embedHeaderSubtitle(){return l(J).diagramKind},get onEdit(){return l(n)},get editActive(){return l(k)},get editBusy(){return l(a)},get currentEmbedId(){return _.embedId},get hasPreviousEmbed(){return Pe()},get hasNextEmbed(){return Fe()},get onNavigatePrevious(){return _.onNavigatePrevious},get onNavigateNext(){return _.onNavigateNext},get navigateDirection(){return _.navigateDirection},get showChatButton(){return Ie()},get onShowChat(){return _.onShowChat},onEmbedDataUpdated:et,content:e,$$slots:{content:!0}})}t(),ve()}ne([`pointerdown`,`pointermove`,`pointerup`,`click`]);export{Ne as default};