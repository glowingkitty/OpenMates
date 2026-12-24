<!--
  "On its own" on the start page of Settings (area E, design version 13): opens the
  page and carries the same name as the page. It names no number: the account's answer about code in the cloud cannot be read here
  (./permissions.svelte.ts), and a number without it could be wrong.
-->
<script lang="ts">
	import SettingGroup from '../settings/SettingGroup.svelte';
	import SettingRow from '../settings/SettingRow.svelte';
	import { openPage } from '../settings/place.svelte';
	import { S } from '../settings/strings';
</script>

<SettingGroup>
	<SettingRow glyph="bolt" title={S.topBar.own} testId="tl-set-own" onOpen={() => openPage('own')} />
</SettingGroup>
