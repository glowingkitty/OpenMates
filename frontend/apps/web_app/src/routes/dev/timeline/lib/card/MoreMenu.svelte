<!--
  MoreMenu: the three-dot menu of an opened card (prototype `.menu.mr`, pictures vmenu, cmenu).
  Only entries with an existing function that works on this page are shown:
  both:   Share, Report a problem (the current app's share section and report form, in a sheet);
  result: Download (runChatMenuAction 'download'), Delete;
  chat:   Rename (chatSyncService.sendUpdateTitle, encrypted by the existing sender), Move to a
          project (chatProjectService), Download, Delete.
  Edit, Earlier versions, Focus mode and Settings
  need screens of the current app that this page does not have, so they are left out.
-->
<script lang="ts">
	import { chatSyncService, type Chat } from '@repo/ui';
	import { runChatMenuAction } from '@openmates/ui/src/services/chatMenuActionService';
	import Glyph from '../core/Glyph.svelte';
	import { leaveCards } from '../core/nav.svelte';
	import { showToast } from '../input/inputState.svelte';
	import { deleteIncognito, downloadIncognito } from './incognitoActions';
	import { mayMove, mayShare, openReport, openSheet, type SheetKind } from './sheets.svelte';
	import { S } from './strings';

	let {
		chat,
		mode,
		title,
		onClose
	}: {
		chat: Chat;
		mode: 'result' | 'chat';
		title: string;
		onClose: () => void;
	} = $props();

	let renaming = $state(false);
	let name = $state('');
	let busy = $state(false);

	function show(kind: SheetKind): void {
		onClose();
		openSheet(kind, chat);
	}

	function report(): void {
		onClose();
		openReport(chat);
	}

	async function download(): Promise<void> {
		onClose();
		if (!chat.is_incognito) return void (await runChatMenuAction('download', chat));
		try {
			await downloadIncognito(chat);
		} catch (error) {
			console.error('[timeline/card] download failed', error);
			showToast(S.actionFailed, true);
		}
	}

	async function remove(): Promise<void> {
		if (!confirm(S.deleteConfirm)) return;
		busy = true;
		if (chat.is_incognito) {
			try {
				await deleteIncognito(chat);
				leaveCards([chat.chat_id]);
			} catch (error) {
				console.error('[timeline/card] deleting failed', error);
				showToast(S.actionFailed, true);
			} finally {
				busy = false;
				onClose();
			}
			return;
		}
		const r = await runChatMenuAction('delete', chat);
		busy = false;
		onClose();
		if (r.removedChatIds?.includes(chat.chat_id)) leaveCards(r.removedChatIds);
		else showToast(S.actionFailed, true);
	}

	function startRename(): void {
		name = title;
		renaming = true;
	}

	async function saveRename(e: SubmitEvent): Promise<void> {
		e.preventDefault();
		const t = name.trim();
		if (!t || busy) return;
		busy = true;
		try {
			await chatSyncService.sendUpdateTitle(chat.chat_id, t);
			onClose();
		} catch (error) {
			console.error('[timeline/card] rename failed', error);
			showToast(S.renameFailed, true);
		} finally {
			busy = false;
		}
	}
</script>

<button class="cveil" aria-label={S.closeMenu} data-testid="tl-menu-veil" onclick={onClose}></button>
<div class="cmenu" role="menu" data-testid="tl-card-menu" data-mode={mode}>
	{#if renaming}
		<form onsubmit={saveRename}>
			<!-- svelte-ignore a11y_autofocus -->
			<input bind:value={name} autofocus aria-label={S.rename} data-testid="tl-rename-field" />
			<button class="save" disabled={busy || !name.trim()} data-testid="tl-rename-save"
				><Glyph name="ck" size={22} />{S.renameSave}</button
			>
		</form>
	{:else}
		{#if mayShare(chat)}
			<button role="menuitem" data-testid="tl-menu-share" onclick={() => show('share')}><Glyph name="up2" size={22} />{S.share}</button>
		{/if}
		{#if mode === 'chat'}
			<!-- A new name is saved with the chat, and an Incognito chat is never saved. -->
			{#if !chat.is_incognito}
				<button role="menuitem" data-testid="tl-menu-rename" onclick={startRename}><Glyph name="sk" size={22} />{S.rename}</button>
			{/if}
			{#if mayMove(chat)}
				<button role="menuitem" data-testid="tl-menu-move" onclick={() => show('move')}><Glyph name="al" size={22} />{S.move}</button>
			{/if}
		{/if}
		<button role="menuitem" data-testid="tl-menu-download" onclick={download}><Glyph name="dn" size={22} />{S.download}</button>
		<button role="menuitem" data-testid="tl-menu-report" onclick={report}><Glyph name="bu" size={22} />{S.report}</button>
		<button role="menuitem" class="del" data-testid="tl-menu-delete" disabled={busy} onclick={remove}
			><Glyph name="tr" size={22} />{S.delete}</button
		>
	{/if}
</div>

<style>
	/* Not named "menu"/"veil": the shell styles those classes globally, on the left. */
	.cveil {
		position: absolute;
		inset: 0;
		z-index: 29;
		background: transparent;
	}
	.cmenu {
		position: absolute;
		top: 66px;
		right: 14px;
		width: 236px;
		z-index: 30;
		background: var(--card);
		border-radius: 24px;
		box-shadow: 0 18px 50px rgba(20, 28, 60, 0.32);
		padding: 8px;
	}
	:global(.lap) .cmenu {
		right: 26px;
	}
	.cmenu > button {
		display: flex;
		align-items: center;
		gap: 14px;
		width: 100%;
		height: 52px;
		padding: 0 14px;
		border-radius: 17px;
		font-weight: 500;
		font-size: 17px;
		color: var(--ink);
	}
	.cmenu > button:hover {
		background: var(--btn);
	}
	.cmenu > .del {
		color: var(--del);
	}
	form {
		display: grid;
		gap: 8px;
		padding: 6px;
	}
	input {
		height: 44px;
		border-radius: 14px;
		padding: 0 12px;
		background: var(--btn);
		color: var(--ink);
		border: 0;
		font: inherit;
	}
	.save {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 10px;
		height: 44px;
		border-radius: 22px;
		background: var(--ink);
		color: var(--bg);
		font-weight: 600;
	}
</style>
