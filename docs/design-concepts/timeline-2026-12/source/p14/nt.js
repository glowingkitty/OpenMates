/* notifications: small line for confirmations, card with the chat's picture for chats, card with one action for everything else */
S.nt='';Object.assign(G,{of:'<path d="M3 3l18 18M8.500 6.300A6 6 0 0118 10a4.200 4.200 0 012.500 7M6.800 8.200A6 6 0 006.500 9 4.600 4.600 0 007 18h9.500"/>',re2:'<path d="M9 8L4 12.500 9 17M4.500 12.500H14a5.500 5.500 0 015.500 5.500v1"/>'});
const nCard=(k,pic,tt,l,act='',n='')=>`<div class="ntf ${k}" role="status">${pic}<button class="nx3"><b>${tt}</b><span>${l}</span></button>${act}${n?`<em class="ncnt">${n}</em>`:''}</div>`;
const nIc=(g,c)=>`<i class="nic ${c}">${sv(G[g],23,2.1)}</i>`,nBt=(g,t)=>`<button class="nbt">${sv(G[g],18,2.2)}${t}</button>`;
const nPic=id=>`<span class="pic npc" style="background-image:url(${im(find(id))})"></span>`;
const NT={
ask:n=>nCard('q',nPic('bakery'),`${ic('bakery')}Bakery website`,'Which direction should I continue with?',`<button class="nrd" aria-label="Answer">${sv(G.re2,21,2.1)}</button>`,n),
done:n=>nCard('',nPic('app'),`${ic('app')}App start`,'Done. It opens again after updates.',`<button class="nrd" aria-label="Reply">${sv(G.re2,21,2.1)}</button>`,n),
ok:()=>`<div class="ntf ln" role="status">${nIc('ck','ok')}<b>Saved</b></div>`,
off:()=>`<div class="ntf ln" role="status">${nIc('of','')}<b>No connection. I keep trying.</b><span class="dots"><i></i><i></i><i></i></span></div>`,
err:n=>nCard('',nIc('bg','wn'),'Not sent','Your message is still here.',nBt('rf','Try again'),n),
upd:n=>nCard('',nIc('dw',''),'New version','Takes a few seconds.',nBt('rf','Update'),n),
key:n=>nCard('',nIc('lb',''),'Save your recovery key','So you never lose your chats.',nBt('ri','Save'),n),
out:n=>nCard('',nIc('ou',''),'You will be logged out','In one minute, to protect your chats.',nBt('ck','Stay'),n)};
const NX=`<button class="nxx" data-nx aria-label="Dismiss">${sv(G.x,15,2.8)}</button>`;
const notif=()=>{const L=S.nt.split(','),v=L.slice(0,3);return`<div class="nst" data-n="${v.length}">${v.map((k,d)=>`<div class="ndk" style="--d:${d}" ${d?'aria-hidden="true" inert':''}>${NT[k](d||L.length<2?'':L.length)}${d?'':NX}</div>`).join('')}</div>`};
let nOnce=0;dv.addEventListener('click',e=>{if(e.target.closest('[data-nx]')){S.nt=S.nt.split(',').slice(1).join(',');return go({keep:1})}const n=e.target.closest('.ntf');if(n&&!sup){const b=n.classList.contains('q');S.nt=S.nt.split(',').slice(1).join(',');if(b){S.view='timeline';S.ov='bakery';S.mode='vis';S.sp=''}return go({keep:1})}if(e.target.closest('[data-do=sett]')&&!nOnce&&find('bakery')?.s==='ask'){nOnce=1;setTimeout(()=>{if(S.view==='settings'&&!S.nt){S.nt='ask,done,upd';go({keep:1})}},3200)}});
/* the front card follows the finger; far or fast enough upwards it leaves, otherwise it springs back */
let ND=null;dv.addEventListener('pointerdown',e=>{const k=e.target.closest('.ndk:not([aria-hidden])');if(k&&!e.target.closest('[data-nx]'))ND={k,y:e.clientY,t:performance.now(),d:0}},true);
addEventListener('pointermove',e=>{if(!ND)return;const z=dv.getBoundingClientRect().height/dv.offsetHeight||1;let d=(e.clientY-ND.y)/z;if(!ND.on&&Math.abs(d)<6)return;ND.on=1;sup=1;ND.d=d=d>0?d*.18:d;ND.k.classList.add('drg');ND.k.style.transform=`translateY(${d}px)`;ND.k.style.opacity=Math.max(.25,Math.min(1,1+(d+48)/70))});
const nEnd=()=>{if(!ND)return;const{k,d,t,on}=ND;ND=null;if(!on)return;setTimeout(()=>sup=0,60);if(d<-46||(d<-14&&-d/(performance.now()-t)>.35)){const a=k.animate([{transform:`translateY(${d}px)`,opacity:k.style.opacity},{transform:'translateY(-150%)',opacity:0}],{duration:220,easing:'ease-out',fill:'forwards'});a.onfinish=()=>{S.nt=S.nt.split(',').slice(1).join(',');S.nt?go({keep:1}):draw({keep:1})}}else{k.classList.remove('drg');k.style.transform='';k.style.opacity=''}};
addEventListener('pointerup',nEnd);addEventListener('pointercancel',nEnd);
