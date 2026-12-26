<!--
  FirstScreen: what an account without any chat sees. A moving picture fills the screen behind the
  top bar and the buttons; asking (tap, voice or typing) sends the question the normal way, and as
  soon as its chat is saved on this device the picture shrinks into the picture of its card. If
  sending fails the picture stays and the words are in the field. Look, times and curves:
  docs/design-concepts/timeline-2026-12/first-steps/index.html (times.ts, Scene.svelte), with the
  owner's corrections of 25 Dec: everything centred, the software's name top left, the balloon beside
  the cards on a laptop, and the terms below the buttons for people without an account.
  Always mounted by the shell, no props; draws nothing once the account has a chat.
-->
<script lang="ts">
	import { fade } from 'svelte/transition';
	import { prefersReducedMotion } from 'svelte/motion';
	import { text } from '@repo/ui';
	import { nav } from '../core/nav.svelte';
	import { timeline } from '../data/cards.svelte';
	import { messageOf, pictureOf } from '../data/cardPictures.svelte';
	import { summaryOf } from '../timeline/parts';
	import { input } from '../input/inputState.svelte';
	import { isStranger } from '../shell/stranger';
	import { sharedLink } from '../shell/sharedLink.svelte';
	import { visitor } from '../shell/visitor.svelte';
	import Scene from './Scene.svelte';
	import Terms from './Terms.svelte';
	import { NO_CARD, askStarter } from './starters.svelte';
	import { F } from './strings';
	import { TIME, answerAt, ease, ideaAt, mix, pictureAt, span, wordsAt, type Box } from './times';

	/** After a pause (hidden tab) the picture goes on where it stood. */
	const LONGEST_STEP = 0.1;
	/** An answer without a picture of its own shows the card as it is, this long after it is done. */
	const NO_PICTURE_AFTER = 3;

	const isNew = $derived(!sharedLink.result && timeline.ready && timeline.all.length === 0 && timeline.total === 0 && timeline.error === null);
	let on = $state(false);
	let over = $state(false);
	/** Until their chats are read the page looks as in the first drawing (shell/Frame.svelte). */
	const stranger = isStranger();
	const soon = $derived(!sharedLink.result && stranger && visitor.here && !on && !over && timeline.error === null);
	/** The question's chat has its card; the picture is on its way there. */
	let leaving = $state(false);
	let chosen = $state(-1);
	let notSent = false;
	const card = $derived(on ? timeline.sections.now : null);
	/** Below the buttons; with the field open there are none. */
	const terms = $derived(visitor.here && !leaving && !nav.typing);
	const asking = $derived(input.onTheWay.includes(NO_CARD) || !!card);

	let screen: HTMLDivElement | undefined = $state();
	let picture: HTMLDivElement | undefined = $state();
	let world: HTMLDivElement | undefined = $state();
	let hello: HTMLDivElement | undefined = $state();
	let name: HTMLDivElement | undefined = $state();
	let small: HTMLParagraphElement | undefined = $state();
	let choices: HTMLDivElement | undefined = $state();
	let bubble: HTMLDivElement | undefined = $state();
	let scene: ReturnType<typeof Scene> | undefined = $state();

	$effect(() => {
		if (over) return;
		if (!on) {
			if (isNew) {
				// An address can name a summary; without any chat there is nothing in it.
				if (nav.open?.kind === 'summary') nav.open = null;
				on = true;
			}
			else if (timeline.all.length > 0) over = true;
		} else if (nav.open || nav.view !== 'timeline' || (timeline.all.length > 0 && !timeline.sections.now)) end();
	});

	function end(): void {
		over = true;
		on = false;
		leaving = false;
	}

	async function ask(at: number): Promise<void> {
		if (asking) return;
		chosen = at;
		notSent = false;
		// It did not go out: the words wait in the field, and the picture stays.
		notSent = !(await askStarter(F.questions[at].words));
	}

	$effect(() => {
		if (!on || !screen) return;
		const root = screen.closest<HTMLElement>('.tl-root');
		if (!root) return;
		const calm = prefersReducedMotion.current;
		let frame = 0;
		let last = performance.now();
		let t = 0;
		let s = 0;
		/** The texts leave completely while the question is on its way; the tapped one stays readable. */
		let texts = 0;
		let tapped = 0;
		let ready = Infinity;
		let doneAt = Infinity;
		let ideas: HTMLElement[] = [];

		function draw(now: number): void {
			const step = Math.min(LONGEST_STEP, (now - last) / 1000);
			last = now;
			if (!calm) t += step;
			const area = root!.getBoundingClientRect();
			const slot = card ? slotIn(root!, area) : null;
			if (slot && calm) return end();
			// In the morning and evening the summary takes the place of the large card once an answer is finished.
			if (!slot && (leaving || (card && summaryOf(nav.dayPart)))) return end();
			// Until the chat is saved the picture waits full; after a failed try the words come back.
			if (slot) s += step;
			else s = asking ? Math.min(s + step, TIME.shrink[0]) : Math.max(0, s - step);
			texts = asking ? texts + step : Math.max(0, Math.min(texts, TIME.texts[1]) - step);
			tapped = slot ? tapped + step : asking ? Math.min(tapped + step, TIME.chosen[0]) : Math.max(0, tapped - step);
			if (slot && !leaving) leaving = true;
			if (card && s < ready && pictureOf(card)) ready = s;
			if (card && card.state !== 'running') doneAt = Math.min(doneAt, s);
			const answer = answerAt(s, Math.min(ready, doneAt + NO_PICTURE_AFTER));

			scene?.move(t, area.width, area.height, slot ? ease(span(s, TIME.shrink)) : 0, hello && hello.offsetTop + hello.offsetHeight);
			const at = pictureAt(s, area.width, area.height, slot);
			if (picture && world) {
				picture.style.clipPath = at.clip;
				picture.style.opacity = String(1 - answer);
				world.style.transform = at.world;
			}
			// Only once everything is back, so the tapped question does not blink.
			if (notSent && texts === 0 && tapped === 0) {
				notSent = false;
				chosen = -1;
			}
			drawWords(texts, tapped);
			root!.style.setProperty('--first-controls', String(span(s, TIME.controls)));
			if (bubble && slot) {
				const b = span(s, TIME.bubble);
				bubble.style.right = `${area.width - slot.x - slot.w + 26}px`;
				bubble.style.maxWidth = `${(slot.w - 42) * 0.92}px`;
				bubble.style.top = `${slot.y + slot.h / 2 - bubble.offsetHeight / 2}px`;
				bubble.style.opacity = String(b * (1 - answer));
				bubble.style.transform = `translateY(${mix(14, 0, b)}px)`;
			}
			if (slot) {
				ideas = [...root!.querySelectorAll<HTMLElement>('.tlv .fy > *')];
				ideas.forEach((el, place) => {
					const idea = ideaAt(s, place);
					el.style.opacity = String(idea.opacity);
					el.style.transform = `translateY(${idea.y}px)`;
				});
				const lastIdea = TIME.ideas + ideas.length * TIME.ideaStep + TIME.ideaLen;
				if (answer >= 1 && s > lastIdea) return end();
			}
			// A still picture is drawn again only when something about it changes.
			frame = requestAnimationFrame(draw);
		}
		frame = requestAnimationFrame(draw);
		return () => {
			cancelAnimationFrame(frame);
			root.style.removeProperty('--first-controls');
			for (const el of ideas) {
				el.style.removeProperty('opacity');
				el.style.removeProperty('transform');
			}
		};
	});

	/** Where the picture of the first card is at this moment, seen from the root. */
	function slotIn(root: HTMLElement, area: DOMRect): Box | null {
		const el = root.querySelector('[data-hero="true"] [data-testid="tl-card-pic"]');
		if (!el) return null;
		const r = el.getBoundingClientRect();
		return { x: r.left - area.left, y: r.top - area.top, w: r.width, h: r.height };
	}

	function drawWords(texts: number, tapped: number): void {
		const at = wordsAt(texts);
		const picked = wordsAt(tapped).chosen;
		if (hello) {
			hello.style.opacity = String(at.hello.opacity);
			hello.style.transform = `translateY(${at.hello.y}px)`;
		}
		if (name) name.style.opacity = String(at.hello.opacity);
		if (small) small.style.opacity = String(at.hello.opacity);
		[...(choices?.children ?? [])].forEach((el, i) => {
			const style = (el as HTMLElement).style;
			style.opacity = String(i === chosen ? picked.opacity : at.other.opacity);
			style.transform = i === chosen ? `scale(${picked.scale})` : `translateY(${at.other.y}px)`;
		});
	}
</script>

{#if soon}<i class="soon" hidden></i>{/if}
{#if on}
	<div class="first" class:hello={!leaving} class:guest={visitor.here} class:terms class:dark={nav.dark} bind:this={screen} data-testid="tl-first" out:fade={{ duration: prefersReducedMotion.current ? 300 : 0 }}>
		<div class="picture" bind:this={picture} aria-hidden="true">
			<div class="world" bind:this={world}><Scene bind:this={scene} dark={nav.dark} /></div>
		</div>
		{#if leaving && card}
			<div class="bubble" bind:this={bubble} aria-hidden="true"><span>{messageOf(card) ?? ''}</span></div>
		{/if}
		<div class="name" bind:this={name} translate="no" data-testid="tl-first-name">
			<img src="/icons/openmates.svg" alt="" width="34" height="34" />
			<span><b>Open</b>Mates</span>
		</div>
		<div class="words" bind:this={hello}>
			<h1>{$text(F.title)}</h1>
			<p data-testid="tl-first-line">{$text(visitor.here ? F.lineVisitor : F.line)}</p>
		</div>
		{#if !leaving || chosen >= 0}
			<div class="choices" class:off={asking} bind:this={choices}>
				{#each F.questions as question, i (question.words)}
					<button type="button" onclick={() => void ask(i)} data-testid="tl-first-question"><b aria-hidden="true">{question.sign}</b>{$text(question.words)}</button>
				{/each}
			</div>
		{/if}
		{#if terms}
			<p class="small" class:off={asking} bind:this={small} data-testid="tl-first-terms"><Terms /></p>
		{/if}
	</div>
{/if}

<style>
	.first {
		--first-title: #1d2145;
		/* Room for the line below the buttons. */
		--first-room: 0px;
		position: absolute;
		inset: 0;
		z-index: 4;
		overflow: hidden;
		pointer-events: none;
	}
	.first.dark {
		--first-title: #fff;
	}
	.first.guest {
		--first-room: 40px;
	}
	/* In one line with the profile button. */
	.name {
		position: absolute;
		left: 20px;
		top: max(16px, env(safe-area-inset-top));
		height: 44px;
		display: flex;
		align-items: center;
		gap: 9px;
		color: var(--first-title);
		font-size: 22px;
		font-weight: 700;
		letter-spacing: -0.2px;
	}
	.name img {
		border-radius: 9px;
	}
	.name b {
		font-weight: inherit;
		color: #4867cd;
	}
	.small {
		position: absolute;
		left: 20px;
		right: 20px;
		bottom: calc(14px + env(safe-area-inset-bottom));
		text-align: center;
		font-size: 13px;
		line-height: 19px;
		font-weight: 500;
		color: rgba(255, 255, 255, 0.86);
		pointer-events: auto;
	}
	.small.off {
		pointer-events: none;
	}
	.picture {
		position: absolute;
		inset: 0;
		overflow: hidden;
		will-change: clip-path;
	}
	.world {
		position: absolute;
		left: 0;
		top: 0;
		width: 406px;
		height: 876px;
		transform-origin: 0 0;
		will-change: transform;
	}
	.words {
		position: absolute;
		left: 28px;
		right: 28px;
		top: 104px;
		text-align: center;
		color: var(--first-title);
	}
	.words h1 {
		font-size: 43px;
		line-height: 1.08;
		font-weight: 700;
		letter-spacing: -0.5px;
		max-width: 334px;
		margin-inline: auto;
	}
	.words p {
		font-size: 18px;
		line-height: 1.4;
		font-weight: 500;
		margin-top: 12px;
		text-wrap: balance;
	}
	.choices {
		position: absolute;
		left: 20px;
		right: 20px;
		bottom: calc(184px + var(--first-room));
		display: flex;
		gap: 10px;
		justify-content: center;
		pointer-events: auto;
	}
	.choices.off {
		pointer-events: none;
	}
	.choices button {
		flex: 0 1 176px;
		height: 113px;
		text-align: left;
		font-weight: 500;
		font-size: 16px;
		line-height: 1.35;
		background: #fff;
		color: #17191e;
		border-radius: 22px;
		padding: 14px 15px;
		box-shadow: 0 8px 22px rgba(14, 24, 64, 0.22);
		display: block;
		transition: none;
	}
	.choices b {
		display: block;
		font-size: 32px;
		line-height: 1;
		margin-bottom: 9px;
		font-weight: 400;
	}
	.bubble {
		position: absolute;
		opacity: 0;
		background: #d9e2fc;
		color: #17191e;
		border-radius: 22px;
		padding: 13px 17px;
		font-size: 16.5px;
		line-height: 1.5;
	}
	.bubble span {
		display: -webkit-box;
		-webkit-line-clamp: 3;
		line-clamp: 3;
		-webkit-box-orient: vertical;
		overflow: hidden;
		overflow-wrap: anywhere;
	}
	.bubble::after {
		content: '';
		position: absolute;
		right: -8px;
		bottom: 0;
		width: 26px;
		height: 22px;
		background: #d9e2fc;
		clip-path: path('M0 0h18c0 10 2 17 8 21.500q-2 .5-5 .5H0z');
	}
	.dark .bubble {
		background: #2b3a6b;
		color: #eef0f6;
	}
	.dark .bubble::after {
		background: #2b3a6b;
	}
	@media (min-width: 700px) {
		.first.guest {
			--first-room: 20px;
		}
		.name {
			left: 26px;
			top: 18px;
		}
		.words {
			top: 15%;
		}
		.words h1 {
			font-size: 60px;
			max-width: none;
		}
		.words p {
			font-size: 21px;
		}
		.choices button {
			flex-basis: 220px;
		}
	}
	/* The buttons stand above the line for as long as it is there: at once when it comes, gliding when it goes. */
	:global(.tl-root:has(> .first.terms) > .bottom) {
		margin-bottom: 40px;
	}
	:global(.tl-root:has(> .soon) > .bottom) {
		margin-bottom: 40px;
	}
	:global(.tl-root:has(> .soon) > .top > :not(.pr)),
	:global(.tl-root:has(> .soon) > .stage) {
		visibility: hidden;
	}
	/* The empty edge of the buttons' bar reaches over the line; a tap there belongs to the links. */
	:global(.tl-root:has(> .first.terms) > .bottom) {
		pointer-events: none;
	}
	:global(.tl-root:has(> .first.terms) > .bottom :is(button, a, input, label)) {
		pointer-events: auto;
	}
	@media (min-width: 700px) {
		:global(.tl-root:has(> :is(.first.terms, .soon)) > .bottom) {
			margin-bottom: 20px;
		}
	}
	@media (prefers-reduced-motion: no-preference) {
		:global(.tl-root:has(> .first:not(.terms)) > .bottom) {
			transition: margin-bottom 0.3s;
		}
	}
	/* The picture runs on behind the top bar and the buttons; only the profile button stands there. */
	:global(.tl-root:has(> .first) > .top) {
		background: none;
	}
	:global(.tl-root:has(> .first) > .top > :not(.pr)),
	:global(.tl-root:has(> .first) > .bottom > .pull),
	:global(.tl-root:has(> .first) .stage .rail) {
		opacity: var(--first-controls, 0);
	}
	/* While the picture makes room the list has nothing to jump to yet. */
	:global(.tl-root:has(> .first) .stage .pill2),
	:global(.tl-root:has(> .first) .stage [data-testid='tl-date-pill']),
	:global(.tl-root:has(> .first.hello) > .top > :not(.pr)),
	:global(.tl-root:has(> .first.hello) > .bottom > .pull),
	:global(.tl-root:has(> .first.hello) > .stage) {
		visibility: hidden;
	}
	/* It goes at once: a slow fade would show the button over the picture just opened. */
	:global(.tl-root:has(> .first) .stage .pill2) {
		transition: none;
	}
	/* The strips at the window edges (shell.css) continue the picture while it fills the screen. */
	:global(html body:has(.tl-root > .first:not(.hello)) .safari-browser-tint-sampler) {
		transition: background-color 0.25s;
	}
	:global(html body:has(.tl-root > .first.hello) .safari-browser-tint-sampler) {
		--tl-edge-top: #b9d3f7;
		--tl-edge-bottom: #33499c;
	}
	:global(html body:has(.tl-root > .first.hello.dark) .safari-browser-tint-sampler) {
		--tl-edge-top: #0f1638;
		--tl-edge-bottom: #0f1638;
	}
</style>
