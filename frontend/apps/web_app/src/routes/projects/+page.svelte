<!-- figma-visual-proof: not-required. Quick create uses existing Projects and authentication controls. -->
<!--
  Projects route for the authenticated web app.
  Renders the shared UI package ProjectsPage so project behavior stays reusable
  across route shells while preserving normal OpenMates header/navigation.
-->

<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import type { QuickCreateKind } from '$lib/projectQuickCreateRoute';
	import GuestWorkspaceComposer from '@repo/ui/components/workspace/GuestWorkspaceComposer.svelte';
	import {
		Header,
		ProjectsPage,
		Settings,
		NotificationStack,
		authStore,
		initialize,
		panelState,
		featureAvailabilityStore,
		initializeFeatureAvailability,
		createPlanForProjectTarget,
		prepareProjectChatNavigation,
		prepareProjectWorkflowNavigation,
		notificationStore,
		text,
		type ProjectCreationTarget
	} from '@repo/ui';

	let { quickCreate = null }: {
		quickCreate?: { kind: QuickCreateKind; ready: boolean; onClose: (projectId?: string) => void } | null;
	} = $props();

	let featureAvailabilityLoaded = $derived($featureAvailabilityStore.initialized);
	let projectsEnabled = $derived(
		$featureAvailabilityStore.disabledById?.['platform:projects'] !== true &&
			$featureAvailabilityStore.disabledById !== null
	);

	async function startProjectChat(target: ProjectCreationTarget): Promise<void> {
		prepareProjectChatNavigation(target);
		await goto('/');
	}

	async function startProjectWorkflow(target: ProjectCreationTarget): Promise<void> {
		prepareProjectWorkflowNavigation(target);
		await goto('/#workflows');
	}

	async function startProjectPlan(target: ProjectCreationTarget): Promise<void> {
		try {
			const plan = await createPlanForProjectTarget(target);
			await goto(`/#plan-id=${encodeURIComponent(plan.plan_id)}`);
		} catch (error) {
			console.error('[ProjectsRoute] Failed to create project plan:', error);
			notificationStore.error('Could not create the project plan');
		}
	}

	onMount(() => {
		if (window.location.pathname !== '/') {
			const projectId = new URLSearchParams(window.location.hash.replace(/^#\/?/, '')).get(
				'project-id'
			);
			void goto(projectId ? `/#project-id=${encodeURIComponent(projectId)}` : '/#projects', {
				replaceState: true
			});
			return;
		}

		initialize().catch((error) => {
			console.error('[ProjectsRoute] Failed to initialize auth:', error);
		});

		initializeFeatureAvailability().catch((error: unknown) => {
			console.warn('[ProjectsRoute] Failed to load feature availability:', error);
		});
	});
</script>

{#if !$authStore.isInitialized || !featureAvailabilityLoaded}
	<main class="projects-route-state" data-testid="projects-auth-loading">Loading projects...</main>
{:else if !projectsEnabled}
	<Header context="webapp" isLoggedIn={$authStore.isAuthenticated} />
	<main class="projects-route-state" data-testid="projects-feature-disabled">
		<h1>Projects unavailable</h1>
		<p>Projects are disabled on this server.</p>
	</main>
{:else if $authStore.isAuthenticated}
	<div class="sidebar" class:closed={!$panelState.isActivityHistoryOpen}>
		{#if $panelState.isActivityHistoryOpen}
			<div class="sidebar-content">
				<ProjectsPage
					variant="sidebar"
					onNewChat={startProjectChat}
					onNewPlan={startProjectPlan}
					onNewWorkflow={startProjectWorkflow}
				/>
			</div>
		{/if}
	</div>
	<div class="main-content" class:menu-closed={!$panelState.isActivityHistoryOpen}>
		<Header context="webapp" isLoggedIn={$authStore.isAuthenticated} />
		<div class="projects-container" class:menu-open={$panelState.isSettingsOpen}>
			<div class="projects-wrapper" id="main-projects" tabindex="-1">
				<ProjectsPage onNewChat={startProjectChat} onNewPlan={startProjectPlan} onNewWorkflow={startProjectWorkflow}
					quickCreate={quickCreate?.ready
						? { kind: quickCreate.kind === 'choose' ? null : quickCreate.kind, onClose: quickCreate.onClose }
						: null} />
			</div>
			<div class="settings-wrapper">
				<Settings isLoggedIn={$authStore.isAuthenticated} />
			</div>
		</div>
	</div>
{:else}
	<div class="main-content" class:menu-closed={!$panelState.isActivityHistoryOpen}>
		<Header context="webapp" isLoggedIn={false} />
		<div class="projects-container" class:menu-open={$panelState.isSettingsOpen}>
			<main class="projects-wrapper" data-testid="projects-auth-required">
				{#if quickCreate}
					<section class="projects-route-state" data-testid="quick-create-auth">
						<h1>{$text('projects.quick_create_title')}</h1>
						<p>{$text('projects.quick_create_auth')}</p>
						<button type="button" class="primary"
							data-testid="quick-create-sign-in" onclick={() => window.dispatchEvent(new Event('openLoginInterface'))}>{$text('header.login')}</button>
						<button type="button" class="btn-secondary"
							data-testid="quick-create-sign-up" onclick={() => window.dispatchEvent(new Event('openSignupInterface'))}>{$text('projects.quick_create_signup')}</button>
					</section>
				{:else}
					<GuestWorkspaceComposer surface="projects" heading="Projects" prompt="Name a new project" />
				{/if}
			</main>
			<div class="settings-wrapper"><Settings isLoggedIn={false} /></div>
		</div>
	</div>
{/if}
<NotificationStack />

<style>
	.projects-route-state {
		min-height: calc(100vh - 90px);
		display: grid;
		place-content: center;
		gap: var(--spacing-8, 16px);
		padding: var(--spacing-20, 40px);
		text-align: center;
		color: var(--color-font-primary);
	}

	.sidebar {
		position: fixed;
		inset-inline-start: 0;
		top: 0;
		bottom: 0;
		width: var(--sidebar-width, 325px);
		background-color: var(--color-grey-20);
		z-index: 10;
		overflow: hidden;
		box-shadow: inset -6px 0 12px -4px rgba(0, 0, 0, 0.25);
		transition:
			transform 0.3s ease,
			opacity 0.3s ease,
			visibility 0.3s ease;
		transform: translateX(0);
		opacity: 1;
		visibility: visible;
	}

	.sidebar.closed {
		transform: translateX(-100%);
		opacity: 0;
		visibility: hidden;
	}

	:global([dir='rtl']) .sidebar.closed {
		transform: translateX(100%);
	}

	:global([dir='rtl']) .sidebar {
		box-shadow: inset 6px 0 12px -4px rgba(0, 0, 0, 0.25);
	}

	.sidebar-content {
		height: 100%;
		width: 100%;
		overflow: hidden;
	}

	.main-content {
		container: main-content / inline-size;
		/* Same column as Chats: header, then a panel inset 10/20/20/10 so the panel,
		   input and report-issue button sit where they do on every workspace (Marco, 21 Nov). */
		display: flex;
		flex-direction: column;
		min-height: 0;
		position: fixed;
		inset-inline-start: calc(var(--sidebar-width, 325px) + var(--sidebar-margin, 10px));
		inset-inline-end: 0;
		top: 0;
		bottom: 0;
		background: var(--color-grey-0);
		z-index: 10;
		transition:
			inset-inline-start 0.3s ease,
			transform 0.3s ease;
	}

	.main-content.menu-closed {
		inset-inline-start: var(--sidebar-margin, 10px);
	}

	.main-content > :global(header.webapp) {
		flex: none;
	}
	.projects-container {
		display: flex;
		flex-direction: row;
		flex: 1 1 auto;
		min-height: 0;
		box-sizing: border-box;
		gap: 0;
		padding: 10px 20px 20px 10px;
	}

	@media (min-width: 1100px) {
		.projects-container.menu-open {
			gap: 20px;
		}
	}

	.projects-wrapper {
		flex: 1;
		display: flex;
		min-width: 0;
		min-height: 0;
	}

	.settings-wrapper {
		display: flex;
		align-items: flex-start;
		min-width: fit-content;
	}

	@media (max-width: 600px) {
		.sidebar {
			width: 100%;
		}

		.main-content {
			inset-inline-start: 0;
			inset-inline-end: 0;
			z-index: 20;
			transform: translateX(0);
		}

		.main-content.menu-closed {
			inset-inline-start: 0;
		}

		.main-content:not(.menu-closed) {
			transform: translateX(100%);
		}

		:global([dir='rtl']) .main-content:not(.menu-closed) {
			transform: translateX(-100%);
		}

		.projects-container {
			padding-inline-end: 10px;
			padding-bottom: 10px;
		}
	}

	.projects-route-state h1 {
		margin: 0;
		font-size: 2rem;
	}

	.projects-route-state p {
		margin: 0;
		color: var(--color-font-secondary);
	}
</style>
