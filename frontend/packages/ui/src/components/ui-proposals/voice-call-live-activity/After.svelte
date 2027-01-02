<!--
  Proposal "after": call Live Activity on Lock Screen and Dynamic Island, also in web mode.
  Shows which chat the call belongs to, the call duration, and mute and hang-up buttons.
  Native Swift counterparts: apple/OpenMatesWidget/NativeVoiceCallLiveActivityWidget.swift
  Reuses the call strip look (frontend/packages/ui/src/components/voicecall/VoiceCallBar.svelte).
-->
<script lang="ts">
	import { onDestroy } from 'svelte';
	import { getCategoryGradientColors, getFallbackIconForCategory, getLucideIcon } from '../../../utils/categoryUtils';

	interface Props {
		initialMuted: boolean;
	}

	let { initialMuted }: Props = $props();

	const chat = { title: 'Kitchen renovation', category: 'maker_prototyping' };
	let muted = $state(false);
	let ended = $state(false);
	let seconds = $state(252);
	let feedback = $state('');
	const ticker = setInterval(() => { if (!ended) seconds += 1; }, 1000);
	onDestroy(() => clearInterval(ticker));
	$effect.pre(() => { muted = initialMuted; });

	let duration = $derived(`${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`);
	let colors = $derived(getCategoryGradientColors(chat.category));
	let CategoryIcon = $derived(getLucideIcon(getFallbackIconForCategory(chat.category)));

	function toggleMute() {
		muted = !muted;
		feedback = muted ? 'Preview: the call stops sending your microphone. The call strip in the app shows muted too.' : 'Preview: your microphone is live again.';
	}
	function hangUp() {
		ended = true;
		feedback = 'Preview: the call ends at once; the activity disappears from the Lock Screen and Island.';
	}
	function openChat() {
		feedback = `Preview: opens ${chat.title} with the call strip.`;
	}
	function restart() {
		ended = false;
		seconds = 252;
		feedback = '';
	}
</script>

{#snippet controls(size: 'large' | 'small')}
	<button type="button" class="round microphone {size}" class:muted aria-pressed={muted}
		aria-label={muted ? 'Unmute' : 'Mute'} data-testid={`call-activity-${size}-mute`} onclick={toggleMute}>
		<span class="glyph mic" aria-hidden="true"></span>
		{#if muted}<span class="slash" aria-hidden="true"></span>{/if}
	</button>
	<button type="button" class="round hangup {size}" aria-label="Hang up" data-testid={`call-activity-${size}-hangup`} onclick={hangUp}>
		<span class="glyph call" aria-hidden="true"></span>
	</button>
{/snippet}

{#snippet chatIdentity()}
	<span class="category-circle" style:background={`linear-gradient(135deg, ${colors.start}, ${colors.end})`} aria-hidden="true"><CategoryIcon size={16} /></span>
	<span class="copy">
		<span class="chat-title">{chat.title}</span>
		<span class="status">{muted ? 'Muted' : 'Call'} · <time>{duration}</time></span>
	</span>
{/snippet}

<section class="review" aria-label="Call Live Activity design preview" data-testid="call-activity-after">
	<h2>During a call</h2>
	{#if ended}
		<p class="ended" data-testid="call-activity-ended">Call ended. <button type="button" class="link" onclick={restart}>Show again</button></p>
	{:else}
		<section class="surface" aria-label="Lock Screen">
			<h3>Lock Screen</h3>
			<div class="strip lock" data-testid="call-activity-lock">
				<button type="button" class="identity" data-testid="call-activity-lock-open-chat" onclick={openChat} aria-label={`Open ${chat.title}`}>{@render chatIdentity()}</button>
				<span class="buttons">{@render controls('large')}</span>
			</div>
		</section>

		<div class="pair">
			<section class="surface" aria-label="Compact Dynamic Island">
				<h3>Compact Island</h3>
				<button type="button" class="island compact" onclick={openChat} aria-label={`${chat.title}, call ${duration}`} data-testid="call-activity-compact">
					<span class="side"><span class="glyph call small-glyph" aria-hidden="true"></span>{#if muted}<span class="mic-off-wrap" aria-hidden="true"><span class="glyph mic small-glyph"></span><span class="slash tiny"></span></span>{/if}</span>
					<span class="sensor" aria-hidden="true"></span>
					<span class="side"><time>{duration}</time></span>
				</button>
			</section>
			<section class="surface" aria-label="Minimal Dynamic Island">
				<h3>Minimal Island</h3>
				<button type="button" class="island minimal" onclick={openChat} aria-label={`${chat.title}, call ${duration}`} data-testid="call-activity-minimal">
					<span class="glyph call small-glyph" aria-hidden="true"></span>
				</button>
			</section>
		</div>

		<section class="surface" aria-label="Expanded Dynamic Island">
			<h3>Expanded Island</h3>
			<div class="island expanded" data-testid="call-activity-expanded">
				<span class="sensor top" aria-hidden="true"></span>
				<div class="expanded-row">
					<button type="button" class="identity" data-testid="call-activity-island-open-chat" onclick={openChat} aria-label={`Open ${chat.title}`}>{@render chatIdentity()}</button>
					<span class="buttons">{@render controls('small')}</span>
				</div>
			</div>
		</section>
	{/if}

	{#if feedback}<p class="feedback" role="status">{feedback}</p>{/if}

	<details open>
		<summary>Design decisions</summary>
		<p><strong>Same look as the call strip.</strong> The Lock Screen banner uses the call strip's gradient and its round mute and hang-up buttons, so it reads as the same call. The hang-up button keeps the strip's turned phone icon.</p>
		<p><strong>Which chat.</strong> The chat's category icon and title come from the sidebar entry. The title stays on the phone: it is set by the app when the call starts and never goes through a push. Tapping the title opens the chat.</p>
		<p><strong>Duration without updates.</strong> The timer counts from the call start on the device, so the activity needs no update every second. "Muted" replaces "Call" while the microphone is off, and the compact Island adds a crossed microphone.</p>
		<p><strong>Works in web mode.</strong> The web call tells the app when a call starts, goes live, is muted and ends. Mute and hang-up in the activity act on that same call. The activity ends the moment the call ends.</p>
	</details>
</section>

<style>
	.review {
		--island-background: #09090a; /* Fixed iOS system surface */
		--island-text: #f5f5f7; /* Fixed system foreground on the Island */
		--island-muted: #c7c7cc; /* Fixed system secondary label on the Island */
		--island-hangup: #ff3b30; /* Fixed iOS system red: the Island is black in both themes */
		box-sizing: border-box; width: 100%; min-width: 0; max-width: 420px; margin-inline: auto; padding: 14px 12px 20px;
		color: var(--color-font-primary); font-family: var(--font-primary, system-ui, sans-serif);
	}
	h2 { margin: 0 0 6px; font-size: 1.25rem; }
	h3 { margin: 0 0 5px; font-size: 0.75rem; font-weight: 600; color: var(--color-font-tertiary); }
	button { min-width: 0; height: auto; margin: 0; padding: 0; border: 0; filter: none; font: inherit; color: inherit; background: none; cursor: pointer; }
	button:focus-visible, summary:focus-visible { outline: 2px solid var(--color-primary); outline-offset: 3px; }
	.surface { margin-top: 14px; }
	.strip { box-sizing: border-box; width: min(100%, 371px); display: flex; align-items: center; gap: var(--spacing-4); padding: var(--spacing-6); border-radius: 23px; background: var(--gradient-primary); color: var(--color-font-button); }
	.identity { flex: 1; min-width: 0; display: flex; align-items: center; gap: 10px; text-align: start; }
	.category-circle { box-sizing: border-box; display: grid; place-items: center; flex: 0 0 32px; width: 32px; height: 32px; border-radius: 50%; border: 2px solid color-mix(in srgb, var(--color-font-button) 70%, transparent); color: var(--island-text); }
	.island .category-circle { border-color: var(--island-background); }
	.copy { min-width: 0; display: grid; gap: 2px; }
	.chat-title { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-size: var(--font-size-p); font-weight: 600; }
	.status { font-size: var(--font-size-small); opacity: .9; }
	.island .status { color: var(--island-muted); opacity: 1; }
	time { font-variant-numeric: tabular-nums; }
	.buttons { display: flex; gap: var(--spacing-4); flex: none; }
	.round { position: relative; display: flex; align-items: center; justify-content: center; border-radius: var(--radius-full); background: color-mix(in srgb, var(--color-font-button) 20%, transparent); box-shadow: var(--shadow-md); }
	.round.large { width: 2.75rem; height: 2.75rem; }
	.round.small { width: 2.25rem; height: 2.25rem; }
	.island .round { background: color-mix(in srgb, var(--island-text) 16%, var(--island-background)); box-shadow: none; }
	.round.microphone.muted { background: var(--color-font-button); color: var(--color-button-primary); }
	.island .round.hangup { background: var(--island-hangup); }
	.glyph { display: block; width: 1.5rem; height: 1.5rem; background: currentColor; }
	.small .glyph { width: 1.25rem; height: 1.25rem; }
	.mic { mask: url('@openmates/ui/static/icons/recordaudio.svg') center / contain no-repeat; }
	.mic-off-wrap { position: relative; display: grid; place-items: center; }
	.slash.tiny { width: 17px; height: 2px; }
	.call { mask: url('@openmates/ui/static/icons/audiocall.svg') center / contain no-repeat; }
	.hangup .call { transform: rotate(135deg); }
	.lock .hangup .call { background: var(--color-button-primary); }
	.island .hangup .call { background: var(--island-text); }
	.slash { position: absolute; width: 1.4rem; height: .19rem; border-radius: var(--radius-full); background: currentColor; transform: rotate(-45deg); }
	.island { background: var(--island-background); color: var(--island-text); }
	.pair { display: flex; flex-wrap: wrap; gap: 20px; }
	.compact, .minimal { height: 36.67px; display: flex; align-items: center; justify-content: center; border-radius: 999px; }
	.compact { padding-inline: 4px; }
	.side { width: 52.33px; display: flex; align-items: center; justify-content: center; gap: 4px; font-size: 0.8125rem; font-weight: 700; }
	.side .call { color: var(--color-button-primary); }
	.minimal { width: 36.67px; }
	.minimal .call { color: var(--color-button-primary); }
	.small-glyph { width: 15px; height: 15px; }
	.sensor { width: 72px; height: 18px; border-radius: 999px; background: color-mix(in srgb, var(--island-text) 6%, var(--island-background)); }
	.expanded { box-sizing: border-box; width: min(100%, 371px); display: grid; justify-items: center; gap: 8px; padding: 8px 14px 14px; border-radius: 29px; }
	.expanded-row { width: 100%; display: flex; align-items: center; gap: var(--spacing-4); }
	.feedback, .ended { margin: 10px 0 0; font-size: 0.75rem; line-height: 1.42; }
	.link { text-decoration: underline; }
	details { margin-top: 13px; border-top: 1px solid var(--color-grey-30); padding-top: 8px; }
	summary { font-size: 0.875rem; font-weight: 650; cursor: pointer; }
	details p { margin: 6px 0 0; font-size: 0.75rem; line-height: 1.45; color: var(--color-font-tertiary); }
</style>
