/* project icons: rounded square, own gradient, own picture */
const PI={
bakery:['#e39a4a','#a2541a','<path d="M5 16c0-10 14-10 14 0z" fill="#fff"/><path d="M9.5 10l1.2 3.4M13.5 9.6l1.2 3.4" stroke="#b9682a" stroke-width="1.6" stroke-linecap="round"/>'],
app:['#4867cd','#7ea3ff','<path d="M5 6h14v9h-8l-4 4v-4H5z" fill="#fff" stroke="#fff" stroke-width="1.5" stroke-linejoin="round"/>'],
flat:['#1f8a5b','#5cc592','<path d="M4 12l8-7 8 7v7h-5v-5H9v5H4z" fill="#fff"/>'],
es:['#c93a4b','#f2795f','<text x="12" y="18" text-anchor="middle" font-size="19" font-weight="700" font-family="Lex" fill="#fff">ñ</text>'],
trip:['#0f7c8c','#44bccb','<rect x="6" y="4" width="12" height="13" rx="3" fill="#fff"/><path d="M8.5 8h7" stroke="#0f7c8c" stroke-width="3"/><path d="M8 20l2-3M16 20l-2-3" stroke="#fff" stroke-width="2" stroke-linecap="round"/>'],
mum:['#c23b78','#f48bb0','<path d="M12 19C2 12 6 5 12 9c6-4 10 3 0 10z" fill="#fff"/>'],
tax:['#6b5b12','#c4a72f','<path d="M6 4h12v16l-3-2-3 2-3-2-3 2z" fill="#fff"/><path d="M9 9h6M9 13h6" stroke="#8a7618" stroke-width="1.8" stroke-linecap="round"/>'],
food:['#d9542b','#ff9f5a','<path d="M4 12h16c0 9-16 9-16 0z" fill="#fff"/><path d="M9 8c0-2 2-2 2-4M14 8c0-2 2-2 2-4" stroke="#fff" stroke-width="1.8" fill="none" stroke-linecap="round"/>'],
math:['#5a45d6','#9a86ff','<path d="M6 8h5M8.500 5.500v5M14 8h5M6 16h5M14 14.500h5M14 18h5" stroke="#fff" stroke-width="2.200" stroke-linecap="round"/>'],
geo:['#b2401c','#f58a4b','<path d="M3 19l6-11h5l7 11z" fill="#fff"/><path d="M10 5.500h3" stroke="#fff" stroke-width="2.500" stroke-linecap="round"/>'],
work:['#123c73','#3f82d6','<path d="M5 19V12h3.500v7zM10.300 19V8h3.500v11zM15.600 19V5H19v14z" fill="#fff"/>'],
desk:['#37424f','#7d8c9d','<path d="M4 8h16v10H4z" fill="#fff"/><path d="M4 8l8 6 8-6" stroke="#4a5766" stroke-width="1.800" fill="none"/>'],
money:['#13754a','#55b98a','<circle cx="12" cy="12" r="7.500" fill="#fff"/><path d="M15 9.200a4 4 0 100 5.600M7.800 11h4.500M7.800 13.200h4.500" stroke="#13754a" stroke-width="1.700" fill="none" stroke-linecap="round"/>'],
plant:['#3c7a2c','#8cc65f','<path d="M12 20v-8M12 13C5 13 5 7 5 6c6 0 7 4 7 7zM12 11c0-5 3-7 7-7 0 5-3 7-7 7z" fill="#fff" stroke="#fff" stroke-width="1.500"/>']};
let gi=0;const icon=(k,s=22)=>{const p=PI[k];if(!p)return'';const id='g'+gi++;return `<svg class="pi" width="${s}" height="${s}" viewBox="0 0 24 24"><defs><linearGradient id="${id}" x1="0" y1="0" x2="1" y2="1"><stop stop-color="${p[0]}"/><stop offset="1" stop-color="${p[1]}"/></linearGradient></defs><rect width="24" height="24" rx="7" fill="url(#${id})"/><g transform="translate(2.400 2.400) scale(.8)" fill="none">${p[2]}</g></svg>`};
