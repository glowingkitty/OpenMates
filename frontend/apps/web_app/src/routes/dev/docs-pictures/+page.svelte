<!-- figma-visual-proof: not-required. Not made from a Figma file; only the example sentence of the Figma skill names it. -->
<!--
  The larger pictures of README.md and of the start page, made of real parts of the app. Nobody visits
  this page: scripts/docs-pictures.mjs photographs every [data-picture] on it. ?lang=de for the start page.
-->
<script lang="ts">
	import { page } from '$app/state';
	import AppDot from '$lib/docs/AppDot.svelte';
	import Bubble from '$lib/docs/Bubble.svelte';
	import Icon from '$lib/docs/Icon.svelte';
	import '$lib/docs/docs.css';
	import InfoPicture from '../timeline/lib/pictures/info/InfoPicture.svelte';
	import type { InfoPicture as Drawn } from '../timeline/lib/pictures/info/types';
	import type { YesNoInfo } from '../timeline/lib/pictures/info/templates/yesno';
	import { normal as fact } from '../timeline/lib/pictures/info/templates/fact.examples';
	import { normal as recipe } from '../timeline/lib/pictures/info/templates/recipe.examples';
	import { normal as videos } from '../timeline/lib/pictures/info/templates/videos.examples';
	import { priceWords } from './prices';

	const words = $derived(priceWords(page.url.searchParams.get('lang') === 'de' ? 'de' : 'en'));
	const bike: YesNoInfo = {
		template: 'yesno',
		lang: 'en',
		answer: 'Yes',
		reason: 'Go before ten, then it gets hot',
		emoji: '🚲',
		hours: [17, 18, 20, 23, 26, 28, 30, 31, 32, 31, 29].map((v, index) => ({ at: String(index + 7), v, text: `${v}°`, good: index < 3 })),
		more: [
			{
				kind: 'tiles',
				title: 'At nine',
				items: [
					{ emoji: '🌡️', value: '20°', text: 'pleasant' },
					{ emoji: '🌬️', value: '9', text: 'km/h wind' },
					{ emoji: '💧', value: '0 %', text: 'rain' }
				]
			},
			{ kind: 'note', title: 'Take water with you', text: 'It gets 32 degrees at three', emoji: '☀️' }
		]
	};
	const moon = {
		...priceWords('en').moon,
		more: [
			{ kind: 'number', title: 'Its light needs', value: '1.3 seconds', text: 'To reach your eyes', emoji: '✨' },
			{ kind: 'note', title: 'It moves away from us', text: 'Almost four centimetres a year', emoji: '📏' }
		]
	} as Drawn;
	const shells = [
		{ icon: 'web', words: 'Web' },
		{ icon: 'phone', words: 'Apple' },
		{ icon: 'coding', words: 'Terminal' },
		{ icon: 'app', words: 'SDKs' }
	];
</script>

<div class="docs all">
	<div class="answers" data-picture="answers">
		{#each [{ asked: 'Bike tomorrow?', picture: bike }, { asked: 'What can I cook with tomatoes?', picture: recipe }, { asked: 'Show me how tides work', picture: videos }, { asked: 'What is the largest planet?', picture: fact }] as entry (entry.asked)}
			<div>
				<div class="card"><InfoPicture picture={entry.picture} size="card" /></div>
				<p>{entry.asked}</p>
			</div>
		{/each}
	</div>

	<div class="open" data-picture="open">
		{#each [bike, recipe, moon] as picture (picture.template)}<div class="sheet"><InfoPicture {picture} size="large" /></div>{/each}
	</div>

	<div class="four" data-picture="privacy">
		<div class="found"><div class="art"><b>Found</b><i class="say">1 private detail</i><span class="sign"><Icon name="anonym" size={78} /></span><div class="bub"><Bubble mine ground="#fff">Tell <mark>anna@example.org</mark> I am late</Bubble></div></div><strong>On your device</strong><small>Before anything is sent</small></div>
		<div class="hidden"><div class="art"><b>Hidden</b><i class="say">Only a placeholder leaves</i><span class="sign"><Icon name="server" size={66} /></span><div class="bub"><Bubble mine ground="#fff">Tell <mark>[EMAIL_1_org]</mark> I am late</Bubble></div></div><strong>What is sent</strong><small>The address stays with you</small></div>
		<div class="back"><div class="art"><b>Put back</b><i class="say">Your device fills it in again</i><div class="mail"><p><AppDot app="mail" icon="mail" size={38} />To <b>anna@example.org</b></p>Hi, I will be ten minutes late.</div></div><strong>What you get</strong><small>With the real address</small></div>
		<div class="locked"><div class="art"><b>Locked</b><i class="say">Encrypted on your device</i><span class="sign"><Icon name="lock" size={69} /></span><code>q7Vx0nK2f9ZpL4sWb8<br />1uRmEoT6yHc3JdA5gX<br /><span>iNqB4tYw7LsKe2PmZr</span></code></div><strong>What is stored</strong><small>Unreadable without your key</small></div>
	</div>

	<div class="arch" data-picture="architecture">
		<div class="line">{#each shells as shell (shell.words)}<div class="box"><Icon name={shell.icon} size={24} />{shell.words}</div>{/each}</div>
		<i class="down"></i>
		<div class="box wide core"><b>One core, in Rust</b><span>Encryption, sync, chats, search</span></div>
		<i class="down"></i>
		<div class="box wide server"><b>OpenMates server</b><span>Answers, plans, runs skills</span></div>
		<i class="down"></i>
		<div class="line">
			<div class="box"><span class="dots"><AppDot app="weather" icon="weather" size={26} /><AppDot app="maps" icon="maps" size={26} /></span>Skills</div>
			<div class="box"><Icon name="ai" size={24} />AI models</div>
			<div class="box"><Icon name="server" size={24} />Postgres</div>
			<div class="box"><Icon name="secret" size={24} />Vault</div>
		</div>
	</div>

	<div class="price pink" data-picture="price-plumber"><div class="letter"><i></i><i></i><i></i><i class="short"></i></div><p><b>{words.plumber[0]}</b>{words.plumber[1]}</p></div>
	<div class="price" data-picture="site-moon"><InfoPicture picture={words.moon} size="card" /></div>
	<div class="price bike" data-picture="price-bike"><InfoPicture picture={words.bike} size="card" /></div>
	<div class="price map" data-picture="price-places">
		<svg viewBox="0 0 400 250" aria-hidden="true"><path d="M-10 190C90 150 130 215 220 170S330 90 420 120" class="river" /><path d="M40-10L120 260M230-10L300 260M-10 70L410 30M-10 130L410 215" class="road" />{#each [[88, 66], [168, 112], [250, 60], [306, 142], [128, 196], [222, 206], [346, 78]] as [x, y], i (i)}<g transform="translate({x} {y})"><path d="M0 0C-15-17-16-25-16-31a16 16 0 0132 0c0 6-1 14-16 31z" class:chosen={i === 2} /><circle cy="-31" r="6" /></g>{/each}</svg>
		<b class="pill">{words.places}</b>
	</div>
	<div class="price" data-picture="price-recipes"><InfoPicture picture={words.recipes} size="card" /></div>
	<div class="price violet" data-picture="price-icons"><b>{words.icons}</b><div class="glyphs"><Icon name="home" size={58} /><Icon name="settings" size={58} /><Icon name="search" size={58} /></div></div>
	<div class="price blue" data-picture="price-page"><div class="turn"><Icon name="image" size={54} /><Icon name="back" size={28} /><span class="site"><i></i><b></b><b></b><em></em></span></div><b>{words.page}</b></div>
</div>

<style>
	.all {
		position: fixed;
		inset: 0;
		display: grid;
		gap: 60px;
		align-content: start;
		justify-items: start;
		padding: 40px;
		overflow: auto;
		background: transparent;
	}
	.answers,
	.open {
		display: grid;
		width: 900px;
		gap: 24px;
		padding: 10px;
	}
	.answers {
		grid-template-columns: 1fr 1fr;
	}
	/* Some symbols, the Moon for one, otherwise come from a font without colours. */
	.all :global(.emoji) {
		font-family: "Noto Color Emoji", "Apple Color Emoji", sans-serif;
	}
	.answers p {
		margin: 10px 4px 0;
		font-weight: 600;
		font-size: 21px;
	}
	.card {
		position: relative;
		aspect-ratio: 1.6;
		overflow: hidden;
		border-radius: 26px;
	}
	.open {
		grid-template-columns: repeat(3, 1fr);
		height: 640px;
	}
	.sheet {
		overflow: hidden;
		border-radius: 26px;
		height: 620px;
	}
	.four {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 30px;
		width: 900px;
	}
	.four strong,
	.four small {
		display: block;
		margin: 10px 4px 0;
		font-size: 21px;
	}
	.four small {
		margin-top: 0;
		color: var(--mut);
		font-size: 18px;
	}
	.art {
		position: relative;
		height: 260px;
		overflow: hidden;
		border-radius: 22px;
		background: var(--ground);
		color: #17191e;
	}
	.art > b,
	.say,
	.bub,
	.art code {
		position: absolute;
		left: 26px;
	}
	.art > b {
		top: 22px;
		color: var(--strong);
		font-size: 46px;
		line-height: 1.02;
		letter-spacing: -1px;
	}
	.say {
		top: 76px;
		color: var(--soft);
		font-weight: 600;
		font-size: 18px;
		font-style: normal;
	}
	.sign {
		position: absolute;
		top: 22px;
		right: 26px;
		color: var(--strong);
		line-height: 0;
	}
	.bub {
		bottom: 30px;
	}
	.bub :global(.bubble) {
		padding: 14px 19px;
		color: #17191e;
		font-size: 20px;
		white-space: nowrap;
	}
	mark {
		padding: 2px 8px;
		border-radius: 8px;
		background: #b04a00;
		color: #fff;
		-webkit-text-fill-color: currentColor;
		font-weight: 600;
	}
	.found {
		--ground: #ffd77a;
		--strong: #b04a00;
		--soft: #5b3300;
	}
	.hidden {
		--ground: linear-gradient(145deg, #3f5cc4, #6f95f5);
		--strong: #fff;
		--soft: #dfe7ff;
	}
	.hidden mark {
		background: #dce5ff;
		color: #3753b4;
		font-size: 18px;
		font-family: var(--mono);
	}
	.back {
		--ground: #d5efdc;
		--strong: #11672d;
		--soft: #1d4a2c;
	}
	.mail {
		position: absolute;
		right: -15px;
		bottom: -20px;
		left: 26px;
		padding: 18px 21px 40px;
		border-radius: 20px;
		background: #fff;
		box-shadow: 0 10px 26px rgb(20 60 30 / 0.2);
		font-size: 19px;
		transform: rotate(-2deg);
	}
	.mail p {
		display: flex;
		align-items: center;
		gap: 11px;
		margin: 0 0 9px;
		color: inherit;
		font-size: 19px;
	}
	.locked {
		--ground: #1b1f4d;
		--strong: #fff;
		--soft: #b9c4ff;
	}
	.locked .sign {
		color: #7adba9;
	}
	.art code {
		bottom: 22px;
		color: #8fa3ff;
		padding: 0;
		background: none;
		font: 600 25px/1.45 var(--mono);
		letter-spacing: 2px;
	}
	.art code span {
		opacity: 0.45;
	}
	.arch {
		display: grid;
		gap: 10px;
		justify-items: center;
		width: 900px;
		padding: 34px;
		border-radius: 26px;
		background: var(--p2);
		font-size: 21px;
	}
	.line {
		display: grid;
		grid-template-columns: repeat(4, 1fr);
		gap: 16px;
		width: 100%;
	}
	.box {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 11px;
		min-height: 74px;
		border-radius: 20px;
		background: var(--card);
		font-weight: 600;
	}
	.box :global(> i) {
		color: var(--bi);
	}
	.dots {
		display: flex;
		gap: 4px;
	}
	.wide {
		flex-direction: column;
		gap: 0;
		width: 100%;
		padding: 16px;
	}
	.wide span {
		font-weight: 400;
		font-size: 19px;
		opacity: 0.85;
	}
	.core {
		background: linear-gradient(150deg, #3f5cbd, #4b6fd0);
		color: #fff;
	}
	.down {
		width: 3px;
		height: 22px;
		border-radius: 3px;
		background: var(--bi);
		opacity: 0.5;
	}
	.price {
		position: relative;
		display: grid;
		place-items: center;
		align-content: center;
		width: 400px;
		height: 250px;
		overflow: hidden;
		color: #17191e;
		font-size: 25px;
		line-height: 1.25;
		text-align: center;
	}
	.price p b {
		display: block;
		font-size: 29px;
	}
	.bike :global(.emoji) {
		font-size: 78px !important;
	}
	.pink {
		display: flex;
		gap: 26px;
		justify-content: center;
		background: #ffd9cc;
		text-align: left;
	}
	.letter {
		display: grid;
		flex: none;
		align-content: center;
		gap: 11px;
		width: 104px;
		height: 138px;
		padding: 16px;
		border-radius: 12px;
		background: #fff;
		box-shadow: 0 10px 24px rgba(120, 50, 20, 0.18);
		transform: rotate(-5deg);
	}
	.letter i {
		height: 7px;
		border-radius: 4px;
		background: #f0b7a2;
	}
	.letter .short {
		width: 55%;
	}
	.map {
		background: #e4efe2;
	}
	.map svg {
		position: absolute;
		inset: 0;
	}
	.road {
		fill: none;
		stroke: #fff;
		stroke-width: 9;
	}
	.river {
		fill: none;
		stroke: #b5d6f2;
		stroke-width: 26;
	}
	.map g path {
		fill: #3f5cbd;
	}
	.map g path.chosen {
		fill: #c43d1c;
	}
	.map circle {
		fill: #fff;
	}
	.pill {
		position: absolute;
		bottom: 16px;
		left: 16px;
		padding: 8px 18px;
		border-radius: 99px;
		background: #fff;
		font-size: 23px;
		box-shadow: 0 6px 18px rgba(20, 40, 30, 0.2);
	}
	.violet {
		gap: 24px;
		background: #2f2a6b;
		color: #fff;
	}
	.violet b,
	.blue b {
		font-size: 27px;
	}
	.glyphs {
		display: flex;
		gap: 34px;
		color: #cfc6ff;
	}
	.blue {
		gap: 22px;
		background: #cfe3ff;
	}
	.turn {
		display: flex;
		align-items: center;
		gap: 20px;
		color: #3753b4;
	}
	.turn > :global(:nth-child(2)) {
		transform: scaleX(-1);
	}
	.site {
		display: grid;
		gap: 7px;
		width: 104px;
		padding: 11px;
		border-radius: 12px;
		background: #fff;
	}
	.site i {
		height: 26px;
		border-radius: 6px;
		background: #9dbcf5;
	}
	.site b {
		height: 6px;
		border-radius: 4px;
		background: #cddcf7;
	}
	.site em {
		width: 46px;
		height: 14px;
		border-radius: 7px;
		background: #3753b4;
	}
</style>
