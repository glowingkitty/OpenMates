<!--
  Scene: the moving picture of the first screen. Drawing and colours are taken as they are from
  the approved file docs/design-concepts/timeline-2026-12/first-steps/index.html. `move()` places
  the balloon, the train, the clouds, the birds and the sun's light; only transforms, no layout.
-->
<script lang="ts">
	import { idleAt } from './times';

	let { dark }: { dark: boolean } = $props();
	let glow: SVGCircleElement | undefined = $state();
	let clouds: SVGGElement | undefined = $state();
	let train: SVGGElement | undefined = $state();
	let balloon: SVGGElement | undefined = $state();
	let birds: SVGGElement | undefined = $state();

	/** Draws the moment `t` (seconds) for a screen `w` by `h`; `e` is how far it is on its way into the card, `words` where the words end. */
	export function move(t: number, w: number, h: number, e: number, words?: number): void {
		const at = idleAt(t, w, h, e, words);
		const put = (el: SVGGElement | undefined, to: { x: number; y: number }) =>
			el?.setAttribute('transform', `translate(${to.x} ${to.y})`);
		put(train, at.train);
		balloon?.setAttribute('transform', `translate(${at.balloon.x} ${at.balloon.y}) scale(${at.balloon.size})`);
		put(clouds, at.clouds);
		put(birds, at.birds);
		glow?.setAttribute('transform', `translate(222 420) scale(${at.glow}) translate(-222 -420)`);
	}
</script>

<div class="drawing" class:dark>
	<svg viewBox="0 0 406 876" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><defs>
<linearGradient id="fs-sky" x1="0" y1="0" x2="0" y2="1"><stop class="s1" /><stop offset=".42" class="s2" /><stop offset=".78" class="s3" /><stop offset="1" class="s4" /></linearGradient>
<linearGradient id="fs-sea" x1="0" y1="0" x2="0" y2="1"><stop class="w1" /><stop offset=".134" class="w2" /><stop offset=".608" class="w3" /></linearGradient>
<linearGradient id="fs-far" x1="0" y1="0" x2="0" y2="1"><stop class="m1" /><stop offset="1" class="m2" /></linearGradient>
<linearGradient id="fs-near" x1="0" y1="0" x2="0" y2="1"><stop class="m3" /><stop offset="1" class="m4" /></linearGradient></defs>
<path d="M-640-200H1046V566H-640z" class="skyup" /><path d="M-640 0H1046V566H-640z" fill="url(#fs-sky)" />
<g class="stars"><circle cx="40" cy="70" r="1.500" /><circle cx="120" cy="40" r="1" /><circle cx="190" cy="250" r="1.400" /><circle cx="260" cy="60" r="1.200" /><circle cx="340" cy="230" r="1.600" /><circle cx="370" cy="90" r="1" /><circle cx="-90" cy="120" r="1.500" /><circle cx="-220" cy="60" r="1.200" /><circle cx="-330" cy="180" r="1.500" /><circle cx="-450" cy="90" r="1.200" /><circle cx="480" cy="110" r="1.500" /><circle cx="590" cy="190" r="1.200" /><circle cx="700" cy="70" r="1.500" /><circle cx="830" cy="160" r="1.200" /></g>
<circle class="glow" bind:this={glow} cx="222" cy="420" r="66" /><circle class="sun" cx="222" cy="420" r="46" />
<g class="clouds" bind:this={clouds}><path d="M18 300q4-15 20-13 8-15 25-8 16-4 18 11 12 1 11 10H18zM262 334q3-11 15-9 7-11 19-6 13-3 14 8 9 1 8 7h-56zM-190 262q4-15 20-13 8-15 25-8 16-4 18 11 12 1 11 10h-74zM-420 330q3-11 15-9 7-11 19-6 13-3 14 8 9 1 8 7h-56zM560 286q4-15 20-13 8-15 25-8 16-4 18 11 12 1 11 10h-74zM800 336q3-11 15-9 7-11 19-6 13-3 14 8 9 1 8 7h-56z" /></g>
<path d="M-640 444L-570 392-520 440-450 366-380 446-310 400-250 450-180 380-110 452-60 410 0 470 52 402 92 446 150 372 214 452 268 398 330 456 372 414 406 444 470 380 540 450 600 396 660 452 740 370 810 446 870 402 940 452 1046 392V566H-640z" fill="url(#fs-far)" /><path class="snow" d="M150 372l20 25-13 7-10-6-14 3zM-450 366l20 24-13 7-10-6-14 3zM740 370l20 24-13 7-10-6-14 3z" />
<path d="M-640 500q70-46 160-14t160-10 160 6 160 18q70-46 140-14t140-8 126 10q80-30 160-8t160-6 160 10 160-4v86H-640z" fill="url(#fs-near)" />
<g class="bridge"><path d="M-640 497H1046" stroke="#f6ead9" stroke-width="7" /><path d="M-640 502H1046" stroke="#c9a98f" stroke-width="3" /><path d="M-636 502v46M-636 520q20-20 40 0M-596 502v46M-596 520q20-20 40 0M-556 502v46M-556 520q20-20 40 0M-516 502v46M-516 520q20-20 40 0M-476 502v46M-476 520q20-20 40 0M-436 502v46M-436 520q20-20 40 0M-396 502v46M-396 520q20-20 40 0M-356 502v46M-356 520q20-20 40 0M-316 502v46M-316 520q20-20 40 0M-276 502v46M-276 520q20-20 40 0M-236 502v46M-236 520q20-20 40 0M-196 502v46M-196 520q20-20 40 0M-156 502v46M-156 520q20-20 40 0M-116 502v46M-116 520q20-20 40 0M-76 502v46M-76 520q20-20 40 0M-36 502v46M-36 520q20-20 40 0M4 502v46M4 520q20-20 40 0M44 502v46M44 520q20-20 40 0M84 502v46M84 520q20-20 40 0M124 502v46M124 520q20-20 40 0M164 502v46M164 520q20-20 40 0M204 502v46M204 520q20-20 40 0M244 502v46M244 520q20-20 40 0M284 502v46M284 520q20-20 40 0M324 502v46M324 520q20-20 40 0M364 502v46M364 520q20-20 40 0M404 502v46M404 520q20-20 40 0M444 502v46M444 520q20-20 40 0M484 502v46M484 520q20-20 40 0M524 502v46M524 520q20-20 40 0M564 502v46M564 520q20-20 40 0M604 502v46M604 520q20-20 40 0M644 502v46M644 520q20-20 40 0M684 502v46M684 520q20-20 40 0M724 502v46M724 520q20-20 40 0M764 502v46M764 520q20-20 40 0M804 502v46M804 520q20-20 40 0M844 502v46M844 520q20-20 40 0M884 502v46M884 520q20-20 40 0M924 502v46M924 520q20-20 40 0M964 502v46M964 520q20-20 40 0M1004 502v46M1004 520q20-20 40 0" stroke="#e6cfb8" stroke-width="6" fill="none" /></g>
<g class="train" bind:this={train}><path d="M0 20V6Q0 0 6 0h110q20 2 28 20z" fill="#fff" /><path d="M0 13h140l4 7H0z" fill="#3450b8" /><path class="twin" d="M8 4h11v7h-11zM25 4h11v7h-11zM42 4h11v7h-11zM59 4h11v7h-11zM76 4h11v7h-11zM93 4h11v7h-11zM114 4h6q10 1 15 8h-21z" /></g>
<path class="bank" d="M-640 552q160-22 320-6t320 2q100-26 200-8t206-6q160-18 320 4t320-4v44H-640z" /><ellipse cx="196" cy="534.0" rx="14.3" ry="22.0" fill="#4f7d62" /><path d="M194.3 545.0h3.3v13.2h-3.3z" fill="#5a4636" /><ellipse cx="218" cy="542.0" rx="10.4" ry="16.0" fill="#5d8c6d" /><path d="M216.8 550.0h2.4v9.6h-2.4z" fill="#5a4636" /><ellipse cx="240" cy="531.0" rx="16.2" ry="25.0" fill="#477257" /><path d="M238.1 543.5h3.8v15.0h-3.8z" fill="#5a4636" /><ellipse cx="-160" cy="532.0" rx="15.6" ry="24.0" fill="#477257" /><path d="M-161.8 544.0h3.6v14.4h-3.6z" fill="#5a4636" /><ellipse cx="-182" cy="542.0" rx="10.4" ry="16.0" fill="#5d8c6d" /><path d="M-183.2 550.0h2.4v9.6h-2.4z" fill="#5a4636" /><ellipse cx="-200" cy="535.0" rx="13.7" ry="21.0" fill="#4f7d62" /><path d="M-201.6 545.5h3.2v12.6h-3.2z" fill="#5a4636" /><ellipse cx="-372" cy="533.0" rx="14.9" ry="23.0" fill="#4f7d62" /><path d="M-373.7 544.5h3.4v13.8h-3.4z" fill="#5a4636" /><ellipse cx="-396" cy="541.0" rx="11.0" ry="17.0" fill="#5d8c6d" /><path d="M-397.3 549.5h2.5v10.2h-2.5z" fill="#5a4636" /><ellipse cx="-420" cy="532.0" rx="15.6" ry="24.0" fill="#477257" /><path d="M-421.8 544.0h3.6v14.4h-3.6z" fill="#5a4636" /><ellipse cx="-552" cy="534.0" rx="14.3" ry="22.0" fill="#4f7d62" /><path d="M-553.6 545.0h3.3v13.2h-3.3z" fill="#5a4636" /><ellipse cx="556" cy="532.0" rx="15.6" ry="24.0" fill="#477257" /><path d="M554.2 544.0h3.6v14.4h-3.6z" fill="#5a4636" /><ellipse cx="578" cy="542.0" rx="10.4" ry="16.0" fill="#5d8c6d" /><path d="M576.8 550.0h2.4v9.6h-2.4z" fill="#5a4636" /><ellipse cx="596" cy="536.0" rx="13.0" ry="20.0" fill="#4f7d62" /><path d="M594.5 546.0h3.0v12.0h-3.0z" fill="#5a4636" /><ellipse cx="768" cy="533.0" rx="14.9" ry="23.0" fill="#4f7d62" /><path d="M766.3 544.5h3.4v13.8h-3.4z" fill="#5a4636" /><ellipse cx="790" cy="542.0" rx="10.4" ry="16.0" fill="#5d8c6d" /><path d="M788.8 550.0h2.4v9.6h-2.4z" fill="#5a4636" /><ellipse cx="814" cy="532.0" rx="15.6" ry="24.0" fill="#477257" /><path d="M812.2 544.0h3.6v14.4h-3.6z" fill="#5a4636" /><ellipse cx="956" cy="534.0" rx="14.3" ry="22.0" fill="#477257" /><path d="M954.4 545.0h3.3v13.2h-3.3z" fill="#5a4636" /><ellipse cx="980" cy="540.0" rx="11.7" ry="18.0" fill="#5d8c6d" /><path d="M978.6 549.0h2.7v10.8h-2.7z" fill="#5a4636" /><g class="houses"><path d="M8 490h42v70h-42z" fill="#e9b04a" /><path d="M4 490L29 468.2L54 490z" fill="#a4452f" /><path d="M38.2 490h11.8v70h-11.8z" opacity=".08" /><rect class="lit" x="15.6" y="502" width="8.4" height="13" rx="2" /><rect class="win" x="15.6" y="526" width="8.4" height="13" rx="2" /><rect class="win" x="32.4" y="502" width="8.4" height="13" rx="2" /><rect class="lit" x="32.4" y="526" width="8.4" height="13" rx="2" /><path d="M52 468h38v92h-38z" fill="#c85a43" /><path d="M48 468L71 448.2L94 468z" fill="#5d4038" /><path d="M79.4 468h10.6v92h-10.6z" opacity=".08" /><rect class="lit" x="58.8" y="480" width="7.6" height="13" rx="2" /><rect class="lit" x="58.8" y="504" width="7.6" height="13" rx="2" /><rect class="lit" x="74.0" y="480" width="7.6" height="13" rx="2" /><rect class="win" x="74.0" y="504" width="7.6" height="13" rx="2" /><path d="M92 498h46v62h-46z" fill="#5f9baa" /><path d="M88 498L115 474.1L142 498z" fill="#a4452f" /><path d="M125.1 498h12.9v62h-12.9z" opacity=".08" /><rect class="lit" x="100.3" y="510" width="9.2" height="13" rx="2" /><rect class="win" x="100.3" y="534" width="9.2" height="13" rx="2" /><rect class="win" x="118.7" y="510" width="9.2" height="13" rx="2" /><rect class="lit" x="118.7" y="534" width="9.2" height="13" rx="2" /><path d="M140 476h40v84h-40z" fill="#efe3c6" /><path d="M136 476L160 455.2L184 476z" fill="#5d4038" /><path d="M168.8 476h11.2v84h-11.2z" opacity=".08" /><rect class="lit" x="147.2" y="488" width="8.0" height="13" rx="2" /><rect class="win" x="147.2" y="512" width="8.0" height="13" rx="2" /><rect class="win" x="163.2" y="488" width="8.0" height="13" rx="2" /><rect class="lit" x="163.2" y="512" width="8.0" height="13" rx="2" /><path d="M262 484h44v76h-44z" fill="#d8895f" /><path d="M258 484L284 461.1L310 484z" fill="#7e3a2b" /><path d="M293.7 484h12.3v76h-12.3z" opacity=".08" /><rect class="lit" x="269.9" y="496" width="8.8" height="13" rx="2" /><rect class="lit" x="269.9" y="520" width="8.8" height="13" rx="2" /><rect class="lit" x="287.5" y="496" width="8.8" height="13" rx="2" /><rect class="win" x="287.5" y="520" width="8.8" height="13" rx="2" /><path d="M308 464h38v96h-38z" fill="#e9b04a" /><path d="M304 464L327 444.2L350 464z" fill="#5d4038" /><path d="M335.4 464h10.6v96h-10.6z" opacity=".08" /><rect class="lit" x="314.8" y="476" width="7.6" height="13" rx="2" /><rect class="win" x="314.8" y="500" width="7.6" height="13" rx="2" /><rect class="win" x="330.0" y="476" width="7.6" height="13" rx="2" /><rect class="lit" x="330.0" y="500" width="7.6" height="13" rx="2" /><path d="M348 494h50v66h-50z" fill="#c85a43" /><path d="M344 494L373 468L402 494z" fill="#a4452f" /><path d="M384.0 494h14.0v66h-14.0z" opacity=".08" /><rect class="win" x="357.0" y="506" width="10.0" height="13" rx="2" /><rect class="lit" x="357.0" y="530" width="10.0" height="13" rx="2" /><rect class="lit" x="377.0" y="506" width="10.0" height="13" rx="2" /><rect class="lit" x="377.0" y="530" width="10.0" height="13" rx="2" /><path d="M-44 476h46v84h-46z" fill="#5f9baa" /><path d="M-48 476L-21 452.1L6 476z" fill="#5d4038" /><path d="M-10.9 476h12.9v84h-12.9z" opacity=".08" /><rect class="lit" x="-35.7" y="488" width="9.2" height="13" rx="2" /><rect class="lit" x="-35.7" y="512" width="9.2" height="13" rx="2" /><rect class="lit" x="-17.3" y="488" width="9.2" height="13" rx="2" /><rect class="win" x="-17.3" y="512" width="9.2" height="13" rx="2" /><path d="M-90 494h42v66h-42z" fill="#efe3c6" /><path d="M-94 494L-69 472.2L-44 494z" fill="#a4452f" /><path d="M-59.8 494h11.8v66h-11.8z" opacity=".08" /><rect class="win" x="-82.4" y="506" width="8.4" height="13" rx="2" /><rect class="lit" x="-82.4" y="530" width="8.4" height="13" rx="2" /><rect class="lit" x="-65.6" y="506" width="8.4" height="13" rx="2" /><rect class="lit" x="-65.6" y="530" width="8.4" height="13" rx="2" /><path d="M-134 462h40v98h-40z" fill="#d8895f" /><path d="M-138 462L-114 441.2L-90 462z" fill="#5d4038" /><path d="M-105.2 462h11.2v98h-11.2z" opacity=".08" /><rect class="lit" x="-126.8" y="474" width="8.0" height="13" rx="2" /><rect class="lit" x="-126.8" y="498" width="8.0" height="13" rx="2" /><rect class="lit" x="-110.8" y="474" width="8.0" height="13" rx="2" /><rect class="win" x="-110.8" y="498" width="8.0" height="13" rx="2" /><path d="M-250 488h46v72h-46z" fill="#c85a43" /><path d="M-254 488L-227 464.1L-200 488z" fill="#a4452f" /><path d="M-216.9 488h12.9v72h-12.9z" opacity=".08" /><rect class="lit" x="-241.7" y="500" width="9.2" height="13" rx="2" /><rect class="win" x="-241.7" y="524" width="9.2" height="13" rx="2" /><rect class="win" x="-223.3" y="500" width="9.2" height="13" rx="2" /><rect class="lit" x="-223.3" y="524" width="9.2" height="13" rx="2" /><path d="M-294 470h40v90h-40z" fill="#e9b04a" /><path d="M-298 470L-274 449.2L-250 470z" fill="#5d4038" /><path d="M-265.2 470h11.2v90h-11.2z" opacity=".08" /><rect class="win" x="-286.8" y="482" width="8.0" height="13" rx="2" /><rect class="lit" x="-286.8" y="506" width="8.0" height="13" rx="2" /><rect class="lit" x="-270.8" y="482" width="8.0" height="13" rx="2" /><rect class="lit" x="-270.8" y="506" width="8.0" height="13" rx="2" /><path d="M-338 496h42v64h-42z" fill="#5f9baa" /><path d="M-342 496L-317 474.2L-292 496z" fill="#7e3a2b" /><path d="M-307.8 496h11.8v64h-11.8z" opacity=".08" /><rect class="lit" x="-330.4" y="508" width="8.4" height="13" rx="2" /><rect class="lit" x="-330.4" y="532" width="8.4" height="13" rx="2" /><rect class="lit" x="-313.6" y="508" width="8.4" height="13" rx="2" /><rect class="win" x="-313.6" y="532" width="8.4" height="13" rx="2" /><path d="M-470 480h44v80h-44z" fill="#efe3c6" /><path d="M-474 480L-448 457.1L-422 480z" fill="#5d4038" /><path d="M-438.3 480h12.3v80h-12.3z" opacity=".08" /><rect class="lit" x="-462.1" y="492" width="8.8" height="13" rx="2" /><rect class="lit" x="-462.1" y="516" width="8.8" height="13" rx="2" /><rect class="lit" x="-444.5" y="492" width="8.8" height="13" rx="2" /><rect class="win" x="-444.5" y="516" width="8.8" height="13" rx="2" /><path d="M-516 498h42v62h-42z" fill="#d8895f" /><path d="M-520 498L-495 476.2L-470 498z" fill="#a4452f" /><path d="M-485.8 498h11.8v62h-11.8z" opacity=".08" /><rect class="win" x="-508.4" y="510" width="8.4" height="13" rx="2" /><rect class="lit" x="-508.4" y="534" width="8.4" height="13" rx="2" /><rect class="lit" x="-491.6" y="510" width="8.4" height="13" rx="2" /><rect class="lit" x="-491.6" y="534" width="8.4" height="13" rx="2" /><path d="M402 472h42v88h-42z" fill="#5f9baa" /><path d="M398 472L423 450.2L448 472z" fill="#5d4038" /><path d="M432.2 472h11.8v88h-11.8z" opacity=".08" /><rect class="win" x="409.6" y="484" width="8.4" height="13" rx="2" /><rect class="lit" x="409.6" y="508" width="8.4" height="13" rx="2" /><rect class="lit" x="426.4" y="484" width="8.4" height="13" rx="2" /><rect class="lit" x="426.4" y="508" width="8.4" height="13" rx="2" /><path d="M448 492h46v68h-46z" fill="#efe3c6" /><path d="M444 492L471 468.1L498 492z" fill="#a4452f" /><path d="M481.1 492h12.9v68h-12.9z" opacity=".08" /><rect class="lit" x="456.3" y="504" width="9.2" height="13" rx="2" /><rect class="lit" x="456.3" y="528" width="9.2" height="13" rx="2" /><rect class="lit" x="474.7" y="504" width="9.2" height="13" rx="2" /><rect class="win" x="474.7" y="528" width="9.2" height="13" rx="2" /><path d="M498 466h38v94h-38z" fill="#d8895f" /><path d="M494 466L517 446.2L540 466z" fill="#5d4038" /><path d="M525.4 466h10.6v94h-10.6z" opacity=".08" /><rect class="win" x="504.8" y="478" width="7.6" height="13" rx="2" /><rect class="lit" x="504.8" y="502" width="7.6" height="13" rx="2" /><rect class="lit" x="520.0" y="478" width="7.6" height="13" rx="2" /><rect class="lit" x="520.0" y="502" width="7.6" height="13" rx="2" /><path d="M610 490h44v70h-44z" fill="#e9b04a" /><path d="M606 490L632 467.1L658 490z" fill="#a4452f" /><path d="M641.7 490h12.3v70h-12.3z" opacity=".08" /><rect class="lit" x="617.9" y="502" width="8.8" height="13" rx="2" /><rect class="lit" x="617.9" y="526" width="8.8" height="13" rx="2" /><rect class="lit" x="635.5" y="502" width="8.8" height="13" rx="2" /><rect class="win" x="635.5" y="526" width="8.8" height="13" rx="2" /><path d="M656 468h40v92h-40z" fill="#c85a43" /><path d="M652 468L676 447.2L700 468z" fill="#5d4038" /><path d="M684.8 468h11.2v92h-11.2z" opacity=".08" /><rect class="lit" x="663.2" y="480" width="8.0" height="13" rx="2" /><rect class="win" x="663.2" y="504" width="8.0" height="13" rx="2" /><rect class="win" x="679.2" y="480" width="8.0" height="13" rx="2" /><rect class="lit" x="679.2" y="504" width="8.0" height="13" rx="2" /><path d="M700 496h46v64h-46z" fill="#5f9baa" /><path d="M696 496L723 472.1L750 496z" fill="#a4452f" /><path d="M733.1 496h12.9v64h-12.9z" opacity=".08" /><rect class="lit" x="708.3" y="508" width="9.2" height="13" rx="2" /><rect class="lit" x="708.3" y="532" width="9.2" height="13" rx="2" /><rect class="lit" x="726.7" y="508" width="9.2" height="13" rx="2" /><rect class="win" x="726.7" y="532" width="9.2" height="13" rx="2" /><path d="M840 478h42v82h-42z" fill="#d8895f" /><path d="M836 478L861 456.2L886 478z" fill="#5d4038" /><path d="M870.2 478h11.8v82h-11.8z" opacity=".08" /><rect class="win" x="847.6" y="490" width="8.4" height="13" rx="2" /><rect class="lit" x="847.6" y="514" width="8.4" height="13" rx="2" /><rect class="lit" x="864.4" y="490" width="8.4" height="13" rx="2" /><rect class="lit" x="864.4" y="514" width="8.4" height="13" rx="2" /><path d="M886 494h44v66h-44z" fill="#efe3c6" /><path d="M882 494L908 471.1L934 494z" fill="#7e3a2b" /><path d="M917.7 494h12.3v66h-12.3z" opacity=".08" /><rect class="lit" x="893.9" y="506" width="8.8" height="13" rx="2" /><rect class="lit" x="893.9" y="530" width="8.8" height="13" rx="2" /><rect class="lit" x="911.5" y="506" width="8.8" height="13" rx="2" /><rect class="win" x="911.5" y="530" width="8.8" height="13" rx="2" /></g>
<path d="M-640 560H1046V1080H-640z" fill="url(#fs-sea)" /><path d="M-640 558H1046v7H-640z" class="quay" /><g class="refl"><path d="M8 565h42v42.0h-42z" fill="#e9b04a" /><path d="M52 565h38v55.2h-38z" fill="#c85a43" /><path d="M92 565h46v37.2h-46z" fill="#5f9baa" /><path d="M140 565h40v50.4h-40z" fill="#efe3c6" /><path d="M262 565h44v45.6h-44z" fill="#d8895f" /><path d="M308 565h38v57.6h-38z" fill="#e9b04a" /><path d="M348 565h50v39.6h-50z" fill="#c85a43" /><path d="M-44 565h46v50.4h-46z" fill="#5f9baa" /><path d="M-90 565h42v39.6h-42z" fill="#efe3c6" /><path d="M-134 565h40v58.8h-40z" fill="#d8895f" /><path d="M-250 565h46v43.2h-46z" fill="#c85a43" /><path d="M-294 565h40v54.0h-40z" fill="#e9b04a" /><path d="M-338 565h42v38.4h-42z" fill="#5f9baa" /><path d="M-470 565h44v48.0h-44z" fill="#efe3c6" /><path d="M-516 565h42v37.2h-42z" fill="#d8895f" /><path d="M402 565h42v52.8h-42z" fill="#5f9baa" /><path d="M448 565h46v40.8h-46z" fill="#efe3c6" /><path d="M498 565h38v56.4h-38z" fill="#d8895f" /><path d="M610 565h44v42.0h-44z" fill="#e9b04a" /><path d="M656 565h40v55.2h-40z" fill="#c85a43" /><path d="M700 565h46v38.4h-46z" fill="#5f9baa" /><path d="M840 565h42v49.2h-42z" fill="#d8895f" /><path d="M886 565h44v39.6h-44z" fill="#efe3c6" /></g>
<g class="shine"><rect x="196" y="572" width="52" height="4" rx="2" /><rect x="206" y="584" width="34" height="4" rx="2" /><rect x="190" y="597" width="60" height="4" rx="2" /><rect x="212" y="611" width="22" height="4" rx="2" /></g>
<path class="waves" d="M20 600h34M330 592h44M60 742h50M300 768h60M30 822h28M352 842h30M-120 640h50M-260 720h60M-400 620h44M-520 760h56M-60 800h40M470 650h56M600 740h50M740 620h44M860 780h60M540 820h40" />
<g class="balloon" bind:this={balloon}><path d="M0 0c-34 0-46 24-40 46 6 20 24 32 32 44h16c8-12 26-24 32-44C46 24 34 0 0 0z" fill="#d2490c" /><path d="M0 0c-14 0-20 24-17 46 3 20 9 32 13 44h8c4-12 10-24 13-44C20 24 14 0 0 0z" fill="#ffd27a" /><path d="M0 0c34 0 46 24 40 46-6 20-24 32-32 44H4C20 66 26 20 0 0z" opacity=".1" /><path d="M-7 91l2 12M7 91l-2 12" stroke="#5d4038" stroke-width="1.500" /><rect x="-8" y="102" width="16" height="12" rx="3" fill="#8a5a3c" /></g>
<g class="birds" bind:this={birds}><path d="M300 262q6-7 11 0 5-7 11 0M330 280q5-6 9 0 4-6 9 0M282 286q4-5 8 0 4-5 8 0" /></g></svg>
</div>

<style>
	svg {
		position: absolute;
		inset: 0;
		width: 406px;
		height: 876px;
		overflow: visible;
	}
	.s1 {
		stop-color: #b9d3f7;
	}
	.s2 {
		stop-color: #f3d9e6;
	}
	.s3 {
		stop-color: #ffd3a6;
	}
	.s4 {
		stop-color: #ffc07e;
	}
	.skyup {
		fill: #b9d3f7;
	}
	.w1 {
		stop-color: #f1b48c;
	}
	.w2 {
		stop-color: #8fa6d6;
	}
	.w3 {
		stop-color: #33499c;
	}
	.m1 {
		stop-color: #a9a5d6;
	}
	.m2 {
		stop-color: #d9b6cf;
	}
	.m3 {
		stop-color: #7b86c4;
	}
	.m4 {
		stop-color: #a99acb;
	}
	.glow {
		fill: #fff0c9;
		opacity: .5;
	}
	.sun {
		fill: #ffe08f;
	}
	.clouds {
		fill: #fff;
		opacity: .85;
	}
	.snow {
		fill: #fff;
		opacity: .7;
	}
	.bank {
		fill: #6f9a7a;
	}
	.quay {
		fill: #e9d6bf;
	}
	.refl {
		opacity: .28;
	}
	.shine {
		fill: #ffe08f;
		opacity: .75;
	}
	.waves {
		stroke: #fff;
		opacity: .25;
		stroke-width: 3;
		stroke-linecap: round;
		fill: none;
	}
	.lit {
		fill: #ffe9a8;
	}
	.win {
		fill: #fff;
		opacity: .75;
	}
	.twin {
		fill: #33406e;
	}
	.birds {
		stroke: #4a5488;
		stroke-width: 2.2;
		fill: none;
		stroke-linecap: round;
	}
	.stars {
		fill: #fff;
		opacity: 0;
	}
	.dark .s1,
	.dark .skyup {
		stop-color: #0f1638;
		fill: #0f1638;
	}
	.dark .s2 {
		stop-color: #2a2b66;
	}
	.dark .s3 {
		stop-color: #5a4688;
	}
	.dark .s4 {
		stop-color: #8a5a8e;
	}
	.dark .w1 {
		stop-color: #5f4a83;
	}
	.dark .w2 {
		stop-color: #2b3673;
	}
	.dark .w3 {
		stop-color: #0f1638;
	}
	.dark .m1 {
		stop-color: #4a4a8a;
	}
	.dark .m2 {
		stop-color: #5e4d8a;
	}
	.dark .m3 {
		stop-color: #34396f;
	}
	.dark .m4 {
		stop-color: #443f78;
	}
	.dark .glow {
		fill: #dfe6ff;
		opacity: .16;
	}
	.dark .sun {
		fill: #f4f1e2;
	}
	.dark .clouds {
		opacity: .16;
	}
	.dark .snow {
		opacity: .35;
	}
	.dark .bank {
		fill: #2e4a4a;
	}
	.dark .quay {
		fill: #8c7a78;
	}
	.dark .houses {
		filter: brightness(.62) saturate(.9);
	}
	.dark .houses .lit {
		fill: #ffe08a;
		filter: brightness(1.6);
	}
	.dark .win {
		opacity: .12;
	}
	.dark .twin {
		fill: #ffe08a;
	}
	.dark .bridge {
		opacity: .5;
	}
	.dark .shine {
		fill: #f4f1e2;
		opacity: .5;
	}
	.dark .stars {
		opacity: .9;
	}
	.dark .birds {
		opacity: 0;
	}
</style>
