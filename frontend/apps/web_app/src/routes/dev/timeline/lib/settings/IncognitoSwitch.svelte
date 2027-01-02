<!--
  IncognitoSwitch: turns Incognito on and off for this browser tab, as the switch of the current app
  does. The first time its explaining page opens instead, and that page turns it on. Turning it off
  deletes the Incognito chats of the tab.
-->
<script lang="ts">
	import { incognitoMode } from '@openmates/ui/src/stores/incognitoModeStore';
	import { userProfile } from '@openmates/ui/src/stores/userProfile';
	import Glyph from '../core/Glyph.svelte';
	import { openPage } from './place.svelte';
	import { S } from './strings';

	function turn(): void {
		if (!$incognitoMode && !$userProfile.incognito_explainer_seen) openPage('incognito/info');
		else void incognitoMode.set(!$incognitoMode);
	}
</script>

<button aria-pressed={$incognitoMode} data-testid="tl-set-incognito" onclick={turn}>
	<Glyph name="nc" size={24} width={1.9} />{S.incognito}
</button>
