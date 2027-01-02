<!--
  LearningSwitch: shows whether Learning is on and opens its page. As in the current app it is only
  switched there, because that needs the age group and the passcode.
-->
<script lang="ts">
	import { authStore } from '@openmates/ui/src/stores/authStore';
	import { isLearningModeAuthError, learningMode } from '@openmates/ui/src/stores/learningModeStore';
	import Glyph from '../core/Glyph.svelte';
	import { openPage } from './place.svelte';
	import { S } from './strings';

	/** Asked once for each kind of session: a failed answer is not asked for again and again. */
	let asked: 'account' | 'guest' | undefined;

	$effect(() => {
		const kind = $authStore.isAuthenticated ? 'account' : 'guest';
		if (asked === kind) return;
		asked = kind;
		if (kind === 'guest') {
			learningMode.loadGuest();
			return;
		}
		learningMode.load().catch((error) => {
			if (!isLearningModeAuthError(error)) console.error('[timeline/settings] The state of Learning could not be read:', error);
		});
	});
</script>

<button aria-pressed={$learningMode.enabled} data-testid="tl-set-learning" onclick={() => openPage('learning-mode/setup')}>
	<Glyph name="le" size={24} width={1.9} />{S.learning}
</button>
