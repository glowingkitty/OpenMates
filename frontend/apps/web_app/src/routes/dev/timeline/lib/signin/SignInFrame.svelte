<!--
  SignInFrame: sign-up and login in the new look (owner, 26 Dec). The moving town of the first screen
  fills the window, and one card on it holds the present step. The app's own Login does all the work,
  unchanged; signIn.css only dresses it. Somebody signed out first sees three ways: create an account,
  log in, or look around without one.
  Mounted by shell/Shell.svelte while nobody is signed in; no props.
-->
<script lang="ts">
	import { onMount } from 'svelte';
	import { prefersReducedMotion } from 'svelte/motion';
	import { Login, text } from '@repo/ui';
	import { isInSignupProcess } from '@openmates/ui/src/stores/signupState';
	import { accountSuspension } from '@openmates/ui/src/stores/accountSuspension';
	import { needsDeviceVerification } from '@openmates/ui/src/stores/authState';
	import { loginStayLoggedInRequested, sessionExpiredWarning } from '@openmates/ui/src/stores/uiStateStore';
	import { nav } from '../core/nav.svelte';
	import Scene from '../first/Scene.svelte';
	import { pictureAt } from '../first/times';

	import { loginSucceeded, lookAround, session, startSignup } from '../shell/session.svelte';
	import { dressFields } from './fields';
	import './signIn.css';

	/** After a pause (hidden tab) the picture goes on where it stood. */
	const LONGEST_STEP = 0.1;

	/** The person has chosen to log in; signing up is known to the app itself. */
	let chosen = $state(false);
	/** Something is already going on that the login has to say or ask. */
	const busy = $derived(
		$isInSignupProcess || !!session.error || !!$accountSuspension || $sessionExpiredWarning || $needsDeviceVerification || $loginStayLoggedInRequested
	);
	const welcome = $derived(!chosen && !busy);
	$effect(() => {
		if (busy) chosen = true;
	});

	let guests = $state(false);
	let world: HTMLDivElement | undefined = $state();
	let scene: ReturnType<typeof Scene> | undefined = $state();
	/** What the keyboard on the screen covers. */
	let covered = $state(0);

	onMount(() => {
		void import('../shell/mayVisit').then(({ mayVisit }) => mayVisit()).then((may) => (guests = may));
		/** The app's own way back out of the login. */
		const leave = (): void => {
			chosen = false;
		};
		window.addEventListener('closeLoginInterface', leave);
		const view = window.visualViewport;
		const fit = (): void => {
			if (view) covered = view.scale === 1 ? Math.max(0, Math.round(window.innerHeight - view.height - view.offsetTop)) : 0;
		};
		view?.addEventListener('resize', fit);
		view?.addEventListener('scroll', fit);
		return () => {
			window.removeEventListener('closeLoginInterface', leave);
			view?.removeEventListener('resize', fit);
			view?.removeEventListener('scroll', fit);
		};
	});

	$effect(() => {
		if (!world || !scene) return;
		const calm = prefersReducedMotion.current;
		let frame = 0;
		let t = 0;
		let last = performance.now();
		const draw = (now: number): void => {
			if (!calm) t += Math.min(LONGEST_STEP, (now - last) / 1000);
			last = now;
			const { innerWidth: w, innerHeight: h } = window;
			scene?.move(t, w, h, 0);
			if (world) world.style.transform = pictureAt(0, w, h, null).world;
			frame = requestAnimationFrame(draw);
		};
		frame = requestAnimationFrame(draw);
		return () => cancelAnimationFrame(frame);
	});
</script>

<div class="tl-login" class:dark={nav.dark} class:away={!welcome} data-theme={nav.dark ? 'dark' : undefined} style:--covered={`${covered}px`} data-testid="tl-signed-out">
	<div class="si-town" aria-hidden="true"><div class="world" bind:this={world}><Scene bind:this={scene} dark={nav.dark} /></div></div>
	<div class="si-name" translate="no">
		<img src="/icons/openmates.svg" alt="" width="34" height="34" />
		<span><b>Open</b>Mates</span>
	</div>
	<div class="si-sheet" data-testid="tl-sign-in-card" use:dressFields>
		{#if welcome}
			<div class="hello" data-testid="tl-welcome">
				<h1>{$text('timeline_first_screen.welcome')}</h1>
				<button type="button" class="main user" onclick={startSignup} data-testid="tl-welcome-signup">{$text('login.create_account')}</button>
				<button type="button" class="second key" onclick={() => (chosen = true)} data-testid="tl-welcome-login">{$text('settings.sessions.pair_login')}</button>
				{#if guests}
					<button type="button" class="second look" onclick={lookAround} data-testid="tl-welcome-look">{$text('timeline_first_screen.look_around')}</button>
				{/if}
			</div>
		{:else}
			{#if session.error}<p class="error" role="alert">{session.error}</p>{/if}
			<Login on:loginSuccess={(e: CustomEvent) => void loginSucceeded(e.detail)} />
		{/if}
	</div>
</div>
