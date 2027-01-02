<!--
  Proposal "after": notifications of the Apple apps with the picture of the answer.
  The screenshots show the real content extension in the simulator, not a web copy of it.
  Native Swift counterparts: apple/OpenMatesNotificationContent/NotificationContentViewController.swift
-->
<script lang="ts">
	import squareYes from './square-yesno.png';
	import squareNumber from './square-number.png';
	import squareChoices from './square-choices.png';
	import opened from './opened.jpg';
	import choices from './choices.jpg';
	import yesNo from './yes-no.jpg';
	import ownReply from './own-reply.jpg';
	import smallest from './smallest-dark.jpg';
	import noPicture from './no-picture.jpg';

	const list = [
		{ title: 'Freezing rice', text: 'Yes, you can freeze cooked rice. Cool it quickly and put it in the freezer within an hour.', square: squareYes },
		{ title: 'Flug nach Lissabon', text: 'Der günstigste Flug kostet 636 € für zwei Personen, hin und zurück ab Berlin, mit Gepäck.', square: squareNumber },
		{ title: 'Flight to Lisbon', text: 'Three seats are left. Which seat should I look for?', square: squareChoices }
	];
	const shots = [
		{ image: opened, text: 'Held down: whole picture, short answer, reply field' },
		{ image: choices, text: 'A question with choices: one button each, plus Reply' },
		{ image: yesNo, text: 'Yes or no' },
		{ image: ownReply, text: 'After Reply: own text instead of a choice' },
		{ image: smallest, text: 'Smallest iPhone, dark: everything fits above the keyboard' },
		{ image: noPicture, text: 'An answer without a picture: text only' }
	];
</script>

<main data-testid="apple-notification-pictures-proposal">
	<h2>In the list (drawing)</h2>
	<p>The simulator does not draw the small square in notifications, so this part is a drawing. It is checked on a real iPhone through TestFlight.</p>
	<div class="list">
		{#each list as item (item.title)}
			<article>
				<div><strong>{item.title}</strong><span>{item.text}</span></div>
				<img src={item.square} alt="" />
			</article>
		{/each}
	</div>
	<h2>Opened (iPhone simulator)</h2>
	<div class="shots">
		{#each shots as shot (shot.text)}
			<figure>
				<img src={shot.image} alt={shot.text} />
				<figcaption>{shot.text}</figcaption>
			</figure>
		{/each}
	</div>
</main>

<style>
	main { padding: 24px; color: var(--color-font-primary); }
	h2 { margin: 24px 0 8px; font-size: var(--font-size-h3); }
	p, figcaption { font-size: var(--font-size-small); line-height: 1.4; }
	.list { display: grid; gap: 8px; max-width: 390px; }
	article { display: flex; gap: 12px; align-items: center; padding: 12px; border-radius: 20px; background: var(--color-grey-20); font-size: var(--font-size-small); }
	article div { flex: 1; min-width: 0; }
	article strong { display: block; }
	article span { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow: hidden; }
	article img { width: 44px; height: 44px; border-radius: var(--radius-3); }
	.shots { display: grid; grid-template-columns: repeat(auto-fill, minmax(270px, 1fr)); gap: 20px; }
	figure { margin: 0; }
	figure img { width: 100%; border-radius: 24px; }
	figcaption { margin-top: 8px; }
</style>
