/* everyday questions: every answer leads with a picture */
const EV=[
['tip','Monday','12:40','Tip for lunch','How much is 15 % tip on 48 euros?','7.20 euros. Together that is 55.20, or simply 55.',''],
['cook','Monday','18:05','Pasta tonight','What can I cook with pasta, tomatoes and garlic?','Tomato garlic pasta. It takes 20 minutes and one pan.','Photo and recipe from the web'],
['tokyo','Yesterday','14:58','Call to Tokyo','It is 3 in Berlin. What time is it in Tokyo?','11 in the evening. In winter, Tokyo is 8 hours ahead.',''],
['affect','Yesterday','16:20','Affect or effect','What is the difference between affect and effect?','Affect is what something does. Effect is what comes out.',''],
['heat','Yesterday','19:12','Heat pump','How does a heat pump work?','It collects warmth from the air outside and moves it in. One part power gives about four parts heat.',''],
['eiffel','Yesterday','21:03','Eiffel Tower','How tall is the Eiffel Tower?','330 metres. Berlin’s TV tower is 38 metres taller.','toureiffel.paris'],
['eggs','Today','08:10','Boiled eggs','How long do I boil eggs?','6, 8 or 11 minutes, depending on how firm you like them.',''],
['rain','Today','08:45','Umbrella today','Do I need an umbrella today?','Yes. It rains from 3 to 7, most of all around 4.','Weather for Berlin'],
['grapes','Today','10:30','Dogs and grapes','Can my dog eat grapes?','No. Grapes and raisins can harm a dog’s kidneys. If it ate some, call a vet right away.','akc.org'],
['nihon','Today','11:15','Station in Japanese','How do I ask for the station in Japanese?','Eki wa doko desu ka. The u in desu is almost silent.',''],
['luna','Today','13:20','Size of the moon','How large is the moon?','3,474 kilometres across. That is about a quarter of Earth.','esa.int'],
['einstein','Today','14:02','Albert Einstein','When was Albert Einstein born?','On 14 March 1879, in Ulm.','nobelprize.org']];
const evI=EV.map(e=>({id:e[0],p:'',t:e[3],d:e[1],h:e[2],l:e[5].split('.')[0],qa:{q:e[4],a:e[5],s:e[6]}}));
const evOld=[...I];S.qq=0;S.asked=0;
function evSet(on){I.splice(0,I.length,...(on?[...evI,...evOld.filter(i=>i.id==='map'||i.id==='week')]:evOld));S.f='';S.ov=null;S.asked=0}
const evAsk=()=>{const e=evI.find(i=>i.id==='einstein');e.s='now';e.n=99;e.d='';e.im='asked';e.t='Your question';e.l='Looking it up';S.asked=1};
const evDone=()=>{const e=evI.find(i=>i.id==='einstein');e.im='';e.t='Albert Einstein';e.l='On 14 March 1879, in Ulm';e.dn=1};
const evBack=()=>{const e=evI.find(i=>i.id==='einstein');Object.assign(e,{s:'',n:0,d:'Today',im:'',t:'Albert Einstein',l:'On 14 March 1879',dn:0})};
let evT=[];const evPlay=()=>{evT.forEach(clearTimeout);evT=[];evSet(1);evAsk();evT.push(setTimeout(()=>{if(!S.qq)return;evDone();S.ov?0:go({keep:1})},3800))};
const qaTop=i=>i.qa?`<div class="qaq">${i.qa.q}</div>`:'',qaBot=i=>i.qa&&!(i.s==='now'&&!i.dn)?`<div class="qaa"><p>${i.qa.a}</p>${i.qa.s?`<button class="qas">${sv(G.gl||G.lk,16,2)}${i.qa.s}</button>`:''}</div>`:'';
/* call bar: always the last three lines, from both sides */
S.ln=[];const lnAdd=(t,ai)=>{if(!t||t==='Listening')return;const L=S.ln,l=L[L.length-1];if(l&&l.ai===!!ai&&(l.t===t||t.startsWith(l.t.slice(0,5))||ai))l.t=t;else L.push({t,ai:!!ai});if(L.length>6)L.shift()};
const ln3=()=>{lnAdd(S.line,S.ai);return S.ln.length?S.ln.slice(-3).map((l,j,A)=>`<p class="${l.ai?'om':'us'} ${j===A.length-1?'nw':''}">${l.ai?`<img src="${IMG.fav}" alt="OpenMates:">`:'<i class="av" role="img" aria-label="You:">S</i>'}<span>${l.t}</span></p>`).join(''):'<p class="nw ls"><span>Listening</span></p>'};
