<!--
  ShareSheet: "Share" of a card or an answer, as the owner approved it on 26 Dec 2026: the answer
  as a picture with its link ("Embed"), or the whole chat. Opening the sheet, changing an option
  and saving an image share nothing; sending, copying and changing a shared link do. It says
  "shared" or "stopped" only after the server confirmed that (lib/share/links.ts).
-->
<script lang="ts">
	import { onDestroy, untrack } from 'svelte';
	import { locale } from 'svelte-i18n';
	import { chatDB, type Chat } from '@repo/ui';
	import { downloadChatAsYaml } from '@openmates/ui/src/services/chatExportService';
	import { onlyWords } from '../chat/onlyWords';
	import { pictureOfAnswer, type MadePicture } from '../chat/answerPicture';
	import { thread } from '../chat/thread.svelte';
	import { writtenEmbeds } from '../chat/words';
	import { namesFrom } from '../data/hiddenNames';
	import ChatPreview from '../share/ChatPreview.svelte';
	import CodeScreen from '../share/CodeScreen.svelte';
	import { copyLink } from '../share/copyLink';
	import { hidePrivate } from '../share/hide';
	import { isOwn, MayBeOpen, NO_TERMS, share, sharedNow, stopSharing, type ShareTarget, type ShareTerms } from '../share/links';
	import { pictureFile, save } from '../share/pictureFile';
	import SharedView from '../share/SharedView.svelte';
	import ShareFrame from '../share/ShareFrame.svelte';
	import ShareIcon from '../share/ShareIcon.svelte';
	import ShareImage from '../share/ShareImage.svelte';
	import ShareOptions, { type OptionPage } from '../share/ShareOptions.svelte';
	import { embedOf } from '../share/target';
	import { shareWords } from '../share/words';
	import { closeSheet } from './sheets.svelte';

	let {
		chat,
		title,
		tint,
		answerId
	}: {
		chat: Chat;
		title: string;
		tint: string;
		/** The answer whose button was tapped; undefined: the newest finished one. */
		answerId: string | undefined;
	} = $props();

	type Side = 'embed' | 'chat';
	interface State {
		terms: ShareTerms;
		/** The open link. */
		link?: string;
		/** Something of it is open, with or without a link on this device. */
		open: boolean;
		/** Shows the link instead of the choices. */
		done: boolean;
		copied: boolean;
	}
	const fresh = (): State => ({ terms: { ...NO_TERMS }, open: false, done: false, copied: false });

	const words = $derived(shareWords($locale));
	const own = $derived(isOwn(chat));
	const answers = $derived(thread.messages.filter((m) => m.role === 'assistant' && !m.streaming));
	const answer = $derived(answers.find((m) => m.id === answerId) ?? answers.at(-1));
	const total = $derived(thread.hasOlder ? undefined : thread.messages.filter((m) => m.role !== 'system').length);

	let side = $state<Side>('chat');
	const sides = $state<Record<Side, State>>({ embed: fresh(), chat: fresh() });
	const now = $derived(sides[side]);
	let option = $state<OptionPage | undefined>();
	let detailed = $state(false);
	let busy = $state<'send' | 'copy' | 'stop' | 'save' | undefined>();
	/** The copy button shows a check mark for a moment. */
	let ticked = $state(false);
	let filled = $state(false);
	let problem = $state('');
	let note = $state('');

	/* The picture and the embed behind it, looked for once; the switch is there only when both exist. */
	let made = $state.raw<MadePicture | undefined>();
	let embedId = $state<string | undefined>();
	let looked = $state(false);
	const looking = new AbortController();
	async function look(): Promise<void> {
		const said = answer;
		if (said) {
			// Named, so that a page or an image that also stands in the words is found as the picture.
			const pictured = writtenEmbeds(said.content).at(-1);
			const found = await pictureOfAnswer(said, { chatId: chat.chat_id, tint, title, pictured, names: hidePrivate }, looking.signal);
			if (looking.signal.aborted || !found || onlyWords(found.picture)) found?.release();
			else {
				made = found;
				if (own) embedId = await embedOf(found, pictured, said, chat.chat_id);
			}
		}
		if (looking.signal.aborted) return;
		if (embedId) {
			side = 'embed';
			sides.embed.open = (await sharedNow({ kind: 'embed', embedId, chat })).shared;
		}
	}
	async function lookAtChat(): Promise<void> {
		const { shared, link } = await sharedNow({ kind: 'chat', chat });
		sides.chat = { ...sides.chat, open: shared, link, done: !!link };
	}
	const failedToLook = (error: unknown): void => console.error('[timeline/share] what is shared could not be read', error);
	untrack(() => {
		void look().catch(failedToLook).finally(() => (looked = true));
		void lookAtChat().catch(failedToLook);
	});
	let tickTimer: ReturnType<typeof setTimeout> | undefined;
	onDestroy(() => {
		looking.abort();
		clearTimeout(tickTimer);
		made?.release();
	});

	const target = (which: Side): ShareTarget => (which === 'embed' && embedId ? { kind: 'embed', embedId, chat } : { kind: 'chat', chat });
	/** The tall picture is offered when there is more to see than in the flat one. */
	const tall = $derived(!!made && (!!made.picture.url || !!made.picture.drawn?.info));

	let image = $state<HTMLElement>();
	/** The picture as a file, kept for "Send again", when the picture itself is no longer on the page. */
	let file: { of: string; blob: Blob } | undefined;
	const fileKey = (): string => `${detailed}`;
	async function imageFile(): Promise<Blob | undefined> {
		if (file?.of === fileKey()) return file.blob;
		if (!image) return undefined;
		const of = fileKey();
		const blob = await pictureFile(image);
		file = { of, blob };
		return blob;
	}

	/** The open link, or a new one with the chosen terms. Only called by sending and copying. */
	async function linkOf(which: Side): Promise<string> {
		const state = sides[which];
		if (state.done && state.link) return state.link;
		const link = await share(target(which), { ...state.terms }, state.link);
		sides[which] = { ...sides[which], link, open: own };
		return link;
	}

	function failed(which: Side, error: unknown): void {
		console.error('[timeline/share] sharing failed', error);
		const unclear = error instanceof MayBeOpen;
		if (unclear) sides[which].open = true;
		problem = unclear ? words.failedUnclear : words.failed;
	}

	/** A picture that cannot be made on this device does not hold up the link. */
	const imageOrNone = (): Promise<Blob | undefined> =>
		imageFile().catch((error: unknown) => {
			console.warn('[timeline/share] the picture could not be made', error);
			return undefined;
		});

	async function copy(): Promise<void> {
		if (busy) return;
		busy = 'copy';
		problem = note = '';
		const which = side;
		// Not awaited before the clipboard is asked: see copyLink.
		const coming = linkOf(which);
		try {
			const copied = await copyLink(coming);
			ticked = copied;
			if (!copied) problem = words.copyFailed;
			if (which === 'embed') await imageOrNone();
			// The check mark is seen before the sheet goes on to the code.
			await new Promise((next) => (tickTimer = setTimeout(next, copied && !sides[which].done ? 1400 : 0)));
			sides[which] = { ...sides[which], done: true, copied };
			tickTimer = setTimeout(() => (ticked = false), 600);
		} catch (error) {
			failed(which, error);
		} finally {
			busy = undefined;
		}
	}

	async function send(): Promise<void> {
		if (busy) return;
		if (typeof navigator.share !== 'function') return copy();
		busy = 'send';
		problem = note = '';
		const which = side;
		try {
			const [url, blob] = await Promise.all([linkOf(which), which === 'embed' ? imageOrNone() : undefined]);
			const files = blob ? [new File([blob], 'openmates.png', { type: 'image/png' })] : [];
			const both = { files, url };
			try {
				await navigator.share(files.length && navigator.canShare?.(both) ? both : { url });
			} catch (error) {
				// Closed without sending, or the browser no longer counts the tap: the link is there, and "Send again" sends it.
				if (!(error instanceof DOMException && ['AbortError', 'NotAllowedError'].includes(error.name))) throw error;
			}
			sides[which] = { ...sides[which], done: true };
		} catch (error) {
			if (sides[which].link) {
				console.warn('[timeline/share] the device did not take the link', error);
				sides[which].done = true;
			} else failed(which, error);
		} finally {
			busy = undefined;
		}
	}

	async function saveIt(): Promise<void> {
		if (busy) return;
		busy = 'save';
		problem = note = '';
		const which = side;
		try {
			if (which === 'chat') await downloadChatAsYaml(chat, await chatDB.getMessagesForChat(chat.chat_id));
			else {
				const blob = await imageFile();
				if (!blob) throw new Error('There is no picture');
				save(blob, 'openmates.png');
			}
		} catch (error) {
			console.error('[timeline/share] saving failed', error);
			problem = which === 'chat' ? words.fileFailed : words.imageFailed;
		} finally {
			busy = undefined;
		}
	}

	async function stop(): Promise<void> {
		if (busy) return;
		busy = 'stop';
		problem = note = '';
		const which = side;
		try {
			await stopSharing(target(which), sides[which].link);
			sides[which] = fresh();
			note = words.stopped;
		} catch (error) {
			console.error('[timeline/share] stopping was not confirmed', error);
			problem = words.stopFailed;
		} finally {
			busy = undefined;
		}
	}

	function onKey(e: KeyboardEvent): void {
		if (e.key !== 'Escape' || !(filled || option)) return;
		// One press goes one step back; the card would close the whole sheet.
		e.preventDefault();
		e.stopImmediatePropagation();
		if (filled) filled = false;
		else option = undefined;
	}

	const heading = $derived(
		option === 'duration' ? words.validFor : option === 'password' ? words.passwordRow : option === 'private' ? words.privateDetails : now.done ? words.shared : words.share
	);
	const seen = $derived(sides.chat.terms.showPrivate ? namesFrom(thread.messages) : hidePrivate);
</script>

<svelte:window onkeydowncapture={onKey} />

{#snippet switcher()}
	<div class="seg" role="tablist">
		{#each ['embed', 'chat'] as const as which (which)}
			<button
				role="tab"
				aria-selected={side === which}
				disabled={!!busy}
				data-testid="tl-share-side-{which}" onclick={() => ((side = which), (problem = note = ''))}><ShareIcon name={which} size={20} />{words[which]}</button
			>
		{/each}
	</div>
{/snippet}

{#snippet buttons()}
	{#if option}
		<button class="main" data-testid="tl-share-option-done" onclick={() => (option = undefined)}>{words.done}</button>
	{:else}
		<div class="shbuttons">
			{#if !now.done}<button
				class="side"
				aria-label={ticked ? words.linkCopied : words.copyLink}
				title={ticked ? words.linkCopied : words.copyLink}
				disabled={!!busy || !looked}
				data-testid="tl-share-copy" onclick={copy}><ShareIcon name={ticked ? 'check' : 'copy'} size={25} /></button
			>{/if}
			<button class="main" disabled={!!busy || !looked} data-testid="tl-share-send" onclick={send}>
				<ShareIcon name="share" size={23} />{busy === 'send' ? words.making : now.done ? words.sendAgain : words.send}
			</button>
			{#if !now.done}
				<button
					class="side"
					data-testid="tl-share-save" onclick={saveIt}
					aria-label={side === 'chat' ? words.saveFile : words.saveImage}
					title={side === 'chat' ? words.saveFile : words.saveImage}
					disabled={!!busy || !looked}><ShareIcon name="download" size={25} /></button
				>
			{/if}
		</div>
	{/if}
{/snippet}

{#snippet small()}
	{#if made}<ShareImage {made} chatId={chat.chat_id} detailed={false} bare {words} />{/if}
{/snippet}

<ShareFrame title={heading} {words} back={option ? () => (option = undefined) : undefined} onClose={closeSheet} top={embedId && !option ? switcher : undefined} bottom={buttons}>
	<div class="body">
		{#if problem}<p class="problem" role="alert" data-testid="tl-share-problem">{problem}</p>{/if}
		{#if note}<p class="note" role="status" data-testid="tl-share-note">{note}</p>{/if}
		{#if option}
			<ShareOptions bind:terms={sides[side].terms} bind:page={option} withPrivate={side === 'chat'} language={$locale} {words} />
		{:else if now.done && now.link}
			<SharedView
				{title}
				link={now.link}
				copied={now.copied}
				{own}
				stopping={busy === 'stop'}
				{words}
				picture={side === 'embed' ? small : undefined}
				onFill={() => (filled = true)}
				onChange={() => ((sides[side].done = false), (problem = note = ''))}
				onStop={stop}
			/>
		{:else}
			{#if !looked}
				<div class="wait" aria-hidden="true"></div>
			{:else if side === 'embed' && made}
				<div class="frame">
					<ShareImage {made} chatId={chat.chat_id} {detailed} {words} bind:el={image} />
				</div>
				{#if tall}
					<div class="sizes" role="radiogroup" aria-label={words.embed}>
						{#each [false, true] as big (big)}
							<button role="radio" aria-checked={detailed === big} disabled={!!busy} data-testid="tl-share-{big ? 'detailed' : 'short'}" onclick={() => (detailed = big)}>
								<ShareIcon name={big ? 'tall' : 'flat'} size={26} />{big ? words.detailed : words.short}
							</button>
						{/each}
					</div>
				{/if}
			{:else}
				<ChatPreview messages={thread.messages} {answer} {made} chatId={chat.chat_id} {total} {seen} {words} />
				<p class="note">{total === undefined || total < 2 ? words.readAllUnknown : words.readAll.replace('{n}', String(total))}</p>
			{/if}
			{#if own && looked}
				<ShareOptions bind:terms={sides[side].terms} bind:page={option} withPrivate={side === 'chat'} language={$locale} {words} />
				{#if now.link}<p class="note" data-testid="tl-share-replaces">{words.replaces}</p>{/if}
				{#if now.open}
					<button class="stop" disabled={!!busy} data-testid="tl-share-stop" onclick={stop}>{busy === 'stop' ? words.stopping : words.stop}</button>
				{/if}
			{/if}
		{/if}
	</div>
</ShareFrame>
{#if filled && now.link}<CodeScreen link={now.link} {words} onClose={() => (filled = false)} />{/if}

<style>
	.body {
		display: grid;
		gap: 14px;
	}
	.body > :global(*) {
		min-width: 0;
	}
	.seg {
		display: grid;
		grid-template-columns: 1fr 1fr;
		margin-top: 14px;
		padding: 4px;
		border-radius: 99px;
		background: var(--btn);
	}
	.seg button {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 9px;
		min-height: 44px;
		padding: 11px 0;
		border-radius: 99px;
		font-size: 16.5px;
		font-weight: 600;
		color: var(--mut);
	}
	.seg [aria-selected='true'] {
		background: var(--card);
		color: var(--ink);
		box-shadow: 0 2px 8px rgba(38, 52, 110, 0.16);
	}
	.frame,
	.wait {
		border: 1px solid var(--line);
		border-radius: 20px;
		overflow: hidden;
		box-shadow: var(--sh);
	}
	.wait {
		aspect-ratio: 1.4;
		background: var(--btn);
		box-shadow: none;
	}
	.sizes {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 10px;
	}
	.sizes button {
		display: flex;
		align-items: center;
		gap: 11px;
		padding: 11px 15px;
		border-radius: 18px;
		box-shadow: inset 0 0 0 1.5px var(--line);
		font-size: 16px;
		font-weight: 600;
	}
	.sizes button > :global(svg) {
		color: var(--mut);
	}
	.sizes [aria-checked='true'] {
		background: var(--btn);
		box-shadow: inset 0 0 0 2.5px var(--main-a);
	}
	.sizes [aria-checked='true'] > :global(svg) {
		color: var(--bi);
	}
	p {
		margin: 0;
		font-size: 15px;
		line-height: 1.45;
		text-align: center;
	}
	.note {
		color: var(--mut);
	}
	.problem {
		color: var(--del);
	}
	.stop {
		justify-self: center;
		min-height: 44px;
		padding: 9px 18px;
		color: var(--del);
		font-size: 16.5px;
		font-weight: 600;
	}
	.shbuttons {
		display: flex;
		gap: 12px;
	}
	.side {
		flex: none;
		width: 62px;
		height: 62px;
		border-radius: 50%;
		display: grid;
		place-items: center;
		background: var(--btn);
		color: var(--bi);
	}
	.main {
		flex: 1;
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 11px;
		width: 100%;
		height: 62px;
		border-radius: 31px;
		background: linear-gradient(150deg, var(--main-a), var(--main-b));
		color: var(--on-pic);
		font-size: 19px;
		font-weight: 600;
	}
</style>
