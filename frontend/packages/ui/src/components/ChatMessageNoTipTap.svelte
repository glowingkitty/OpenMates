<script lang="ts">
    import type { SvelteComponent } from 'svelte';
    import DOMPurify from 'dompurify';
    
    // Define types for message content parts
    type AppCardData = {
      component: new (...args: unknown[]) => SvelteComponent;
      props: Record<string, unknown>;
    };
    
    // Use a discriminated union so that "text" parts only have a string and "app-cards" parts only have AppCardData[]
    type TextMessagePart = {
      type: 'text';
      content: string;
    };
  
    type AppCardsMessagePart = {
      type: 'app-cards';
      content: AppCardData[];
    };
  
    type MessagePart = TextMessagePart | AppCardsMessagePart;
  
    // Props using Svelte 5 runes
    let { 
        role = 'user',
        messageParts = [],
        showScrollableContainer = false,
        appCards = undefined,
        defaultHidden = false,
        animated = false,
        children
    }: {
        role?: 'user' | string;
        messageParts?: MessagePart[];
        showScrollableContainer?: boolean;
        appCards?: AppCardData[] | undefined;
        defaultHidden?: boolean;
        animated?: boolean;
        children: import('svelte').Snippet;
    } = $props();
  
    // If appCards is provided, add it to messageParts using Svelte 5 runes
    $effect(() => {
        if (appCards && (!messageParts || messageParts.length === 0)) {
            messageParts = [
                { type: 'text', content: '' },
                { type: 'app-cards', content: appCards }
            ];
        }
    });
  
    // Capitalize first letter of mate name using Svelte 5 runes
    let displayName = $derived(role === 'user' ? '' : role.charAt(0).toUpperCase() + role.slice(1));
  
    /**
     * Converts a message object into its final markdown representation.
     * The generated markdown is logged to the console.
     *
     * @param messageParts - The message parts to convert.
     * @returns The markdown string.
     */
    function _createMarkdown(messageParts: MessagePart[]): string {
      let markdown = "";
      // Iterate over each part of the message.
      if (Array.isArray(messageParts)) {
        messageParts.forEach((part) => {
          if (part.type === "text") {
            markdown += part.content;
          } else if (part.type === "app-cards") {
            // For app cards, output a placeholder string.
            if (Array.isArray(part.content)) {
              part.content.forEach(() => {
                markdown += "[app-card]";
              });
            }
          }
        });
      } else {
        console.warn("messageParts is not an array:", messageParts); // Log a warning if messageParts is not an array.
      }
  
      // Log the final markdown.
      console.debug("Final markdown, characters:", markdown.trim().length);
      return markdown.trim();
    }
  
    // afterUpdate(() => {
    //   createMarkdown(messageParts);
    // });
  </script>
  
  <div class="chat-message">
    {#if role !== 'user'}
      <div class="mate-profile {role}"></div>
    {/if}
  
    <div class="message-align-{role === 'user' ? 'right' : 'left'}">
      <div class="{role === 'user' ? 'user' : 'mate'}-message-content {animated ? 'message-animated' : ''} " style="opacity: {defaultHidden ? '0' : '1'};">
        {#if role !== 'user'}
          <div class="chat-mate-name" data-testid="chat-mate-name">{displayName}</div>
        {/if}
  
        <div class="chat-message-text">
          {#if messageParts && messageParts.length > 0}
            {#each messageParts as part}
              {#if part.type === 'text'}
                <!-- SECURITY: Sanitize with DOMPurify before rendering as HTML to prevent XSS -->
                <!-- eslint-disable-next-line svelte/no-at-html-tags -->
                <div class="text-content">{@html DOMPurify.sanitize(part.content)}</div>
              {:else if part.type === 'app-cards'}
                <div
                  class="chat-app-cards-container"
                  class:scrollable={showScrollableContainer}
                  data-testid="chat-app-cards-container"
                >
                  {#each part.content as card}
                    {@const Component = card.component}
                    <Component {...card.props} />
                  {/each}
                </div>
              {/if}
            {/each}
          {:else}
            <div class="text-content">
              {@render children()}
            </div>
  
            {#if appCards && appCards.length > 0}
              <div
                class="chat-app-cards-container"
                class:scrollable={showScrollableContainer}
                data-testid="chat-app-cards-container"
              >
                {#each appCards as card}
                  {@const Component = card.component}
                  <Component {...card.props} />
                {/each}
              </div>
            {/if}
          {/if}
        </div>
      </div>
    </div>
  </div>
  
  <style>
    .chat-app-cards-container {
      display: flex;
      gap: var(--spacing-10);
      margin-top: 15px;
    }
  
    .chat-app-cards-container.scrollable {
      overflow-x: auto;
      padding-bottom: 15px;
      /* Enable smooth scrolling */
      scroll-behavior: smooth;
      /* Hide scrollbar but keep functionality */
      scrollbar-width: none;
      -ms-overflow-style: none;
    }
  
    .chat-app-cards-container.scrollable::-webkit-scrollbar {
      display: none;
    }
  
    .text-content {
      margin-bottom: 15px;
      white-space: pre-line;
    }
  
    /* Remove margin from last text content */
    .text-content:last-child {
      margin-bottom: 0;
    }
  
    /* Adjust line breaks to have a more natural spacing */
    :global(.text-content br) {
      display: block;
      content: "";
      margin-top: 0.25em;
    }
  </style>
