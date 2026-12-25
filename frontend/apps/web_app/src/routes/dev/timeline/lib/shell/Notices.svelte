<!--
  Notices: the app's own notice stack (unchanged), below the header (shell.css). While a sheet lies
  over an opened card (report, move, share), the conversation is pulled up or the list of the line
  on the left is open, notices wait: they are hidden, their time stands still and they show for
  their full time afterwards. An answer raises no notice while its card is visible or its chat is
  open (answerNotices.ts). Notices of a call are never held back: its first question and its microphone errors answer what the person just did.
-->
<script lang="ts">
	import { onMount } from 'svelte';
	import { NotificationStack, notificationStore } from '@repo/ui';
	import { sheet } from '../card/sheets.svelte';
	import { nav } from '../core/nav.svelte';
	import { lineList } from '../timeline/lineList.svelte';
	import { watchAnswerNotices } from './answerNotices';

	const CALL_KEY = 'voice-call';
	/** The app's notice about its sounds: the timeline does not show the app's older notices. */
	const SOUND_KEY = 'event-sound-notice';

	const ofCall = $derived(
		$notificationStore.notifications.some(
			(n) => !n.isExiting && n.dedupeKeys?.some((key) => key.startsWith(CALL_KEY))
		)
	);
	const held = $derived((sheet.open !== null || nav.drawer || lineList.open) && !ofCall);

	const any = $derived($notificationStore.notifications.some((n) => !n.dedupeKeys?.includes(SOUND_KEY)));
	$effect.pre(() => {
		const there = $notificationStore.notifications.some((n) => n.dedupeKeys?.includes(SOUND_KEY));
		if (there) notificationStore.removeNotificationsByDedupeKey(SOUND_KEY);
	});

	/** Notices whose own timer was stopped while they waited. */
	const waiting = new Set<string>();
	/** The timers that take them away after they were shown again. */
	const timers = new Map<string, ReturnType<typeof setTimeout>>();

	function stop(id: string): void {
		clearTimeout(timers.get(id));
		timers.delete(id);
	}

	$effect(() => {
		for (const { id, duration, isExiting } of $notificationStore.notifications) {
			if (!duration || isExiting) continue;
			if (held) {
				stop(id);
				notificationStore.cancelAutoDismiss(id);
				waiting.add(id);
			} else if (waiting.delete(id)) {
				timers.set(
					id,
					setTimeout(() => {
						timers.delete(id);
						notificationStore.removeNotification(id);
					}, duration)
				);
			}
		}
	});

	onMount(() => watchAnswerNotices());

	let box: HTMLDivElement;
	// As in the app, a notice someone is using (writing a reply in it) stays until it is closed.
	onMount(() => {
		const use = (): void => [...timers.keys()].forEach(stop);
		box.addEventListener('pointerdown', use);
		box.addEventListener('focusin', use);
		return () => {
			box.removeEventListener('pointerdown', use);
			box.removeEventListener('focusin', use);
		};
	});
</script>

<div class="tl-notices" class:held class:none={!any} data-testid="tl-notices" bind:this={box}><NotificationStack /></div>
