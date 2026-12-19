<!--
    Proposal (owner request 19 Dec): iOS Share sheet that matches the web message input.
    Top: destination picker (New chat + recent chats, one selected). Below: the message
    field with the shared items attached inside it and the web send button.
    Reuses the real website and image embed previews and CompactSendButton; the field copies the
    .message-field rules of MessageInput.styles.css. Never imported by product code.
-->
<script lang="ts">
    import { text } from '@repo/ui';
    import WebsiteEmbedPreview from '../../embeds/web/WebsiteEmbedPreview.svelte';
    import ImageEmbedPreview from '../../embeds/images/ImageEmbedPreview.svelte';
    import CompactSendButton from '../../enter_message/CompactSendButton.svelte';

    interface Chat { id: string; title: string }
    let {
        recentChats = [] as Chat[],
        selectedId: initialSelectedId = 'new',
        link,
        photo,
    }: {
        recentChats?: Chat[];
        selectedId?: string;
        link: { url: string; title: string; description: string; image: string };
        photo: { filename: string; src: string };
    } = $props();

    let chosenId = $state<string | null>(null);
    let selectedId = $derived(chosenId ?? initialSelectedId);
    let destinations = $derived([{ id: 'new', title: $text('chat.new_chat') }, ...recentChats.slice(0, 5)]);
</script>

<div class="share-sheet" data-testid="share-sheet-proposal">
    <div class="picker" role="radiogroup" aria-label={$text('chat.recent')} data-testid="share-destination-picker">
        {#each destinations as destination (destination.id)}
            <button
                type="button"
                role="radio"
                aria-checked={selectedId === destination.id}
                class="destination"
                class:selected={selectedId === destination.id}
                data-testid="share-destination"
                onclick={() => (chosenId = destination.id)}
            >{destination.title}</button>
        {/each}
    </div>

    <div class="message-field" data-testid="share-message-field">
        <div class="attachments" data-testid="share-attachments">
            <WebsiteEmbedPreview
                id="share-link"
                url={link.url}
                title={link.title}
                description={link.description}
                image={link.image}
                status="finished"
                isMobile={true}
                onFullscreen={() => {}}
            />
            <ImageEmbedPreview
                id="share-photo"
                filename={photo.filename}
                src={photo.src}
                localOnly={true}
                status="finished"
                isMobile={true}
                onFullscreen={() => {}}
            />
        </div>
        <p class="placeholder">{$text('enter_message.enter_your_message')}</p>
        <div class="send" data-testid="share-sheet-send"><CompactSendButton onclick={() => {}} /></div>
    </div>
</div>

<style>
    .share-sheet {
        box-sizing: border-box;
        width: 100%;
        min-height: 100%;
        padding: 16px 0;
        display: flex;
        flex-direction: column;
        gap: 14px;
        background: var(--color-grey-0);
        color: var(--color-font-primary);
    }
    /* One row of chat chips (New chat first), scrolls sideways like the web's chip rows. */
    .picker {
        display: flex;
        gap: 8px;
        overflow-x: auto;
        padding: 2px 16px 6px;
        scrollbar-width: none;
    }
    .destination {
        flex: 0 0 auto;
        padding: 8px 14px;
        border-radius: 999px;
        border: 1px solid var(--color-grey-30);
        background: var(--color-grey-10);
        color: var(--color-font-primary);
        font: inherit;
        font-size: var(--font-size-small);
        white-space: nowrap;
        cursor: pointer;
    }
    .destination.selected {
        border-color: var(--color-button-primary);
        background: var(--color-grey-blue);
        font-weight: 600;
    }
    .message-field {
        margin: 0 16px;
        min-height: 100px;
        background-color: var(--composer-background, var(--color-grey-blue));
        border-radius: var(--composer-radius, 24px);
        padding: 12px 12px 64px;
        box-sizing: border-box;
        position: relative;
        box-shadow: var(--composer-shadow, 0 4px 12px rgba(0, 0, 0, 0.08));
        display: flex;
        flex-direction: column;
        gap: 10px;
    }
    /* Shared items side by side, as attached embeds sit in the web composer. */
    .attachments {
        display: flex;
        gap: 10px;
        overflow-x: auto;
        scrollbar-width: none;
    }
    .attachments > :global(*) { flex: 0 0 auto; }
    .placeholder { margin: 4px 6px; color: var(--color-font-field-placeholder, var(--color-grey-60)); font-size: 16px; }
    .send { position: absolute; right: 12px; bottom: 12px; }
</style>
