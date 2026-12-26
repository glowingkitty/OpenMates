<!--
  MessageBubble: a message as the picture of a card that has no other: the person's own, with its tip
  at the lower right, or the beginning of an answer of OpenMates, with its tip at the lower left and
  the colours it has in the chat (chat/ChatThread.svelte). Design additions to version 13, points 1.1
  to 1.3 and 1.6: sizes and colours are as drawn, on every device; a long message ends after three
  lines, after a whole word. A small card of the list has the smaller bubble drawn for it, and the
  rail beside an opened chat only the sign of a message.
-->
<script lang="ts">
	/** `labelled`: a label lies over the lower left (the time of a card under Next), so a bubble on that side ends above it. */
	let { words, from, labelled = false }: { words: string; from: 'me' | 'openmates'; labelled?: boolean } = $props();

	/** Sets as many whole words as the lines have room for. */
	function wholeWords(node: HTMLElement, text: string): { update(text: string): void; destroy(): void } {
		let said = text;
		const fits = (): boolean => node.scrollHeight <= node.clientHeight + 1;
		const set = (): void => {
			node.textContent = said;
			if (!node.clientHeight || fits()) return;
			const all = said.split(/\s+/);
			let least = 1;
			let most = all.length - 1;
			while (least < most) {
				const middle = Math.ceil((least + most) / 2);
				node.textContent = `${all.slice(0, middle).join(' ')}…`;
				if (fits()) least = middle;
				else most = middle - 1;
			}
			// One long word alone ends where the lines end.
			node.textContent = least > 1 ? `${all.slice(0, least).join(' ').replace(/[\s,;:–-]+$/, '')}…` : said;
		};
		let width = -1;
		const sized = new ResizeObserver(() => {
			if (node.clientWidth === width) return;
			set();
			width = node.clientWidth;
		});
		set();
		sized.observe(node);
		return {
			update(next) {
				said = next;
				set();
			},
			destroy: () => sized.disconnect()
		};
	}
</script>

<span class="sized">
	<span class="bubble-stage" class:openmates={from === 'openmates'} class:labelled data-testid="tl-card-bubble" data-from={from}>
		<span class="bubble-me"><span class="clamp" use:wholeWords={words}></span></span>
		<svg class="sign" width="19" height="19" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16v11h-9l-4 4v-4H4z" fill="currentColor" /></svg>
	</span>
</span>

<style>
	.sized {
		position: absolute;
		inset: 0;
		border-radius: inherit;
		container-type: size;
	}
	.bubble-stage {
		position: absolute;
		inset: 0;
		display: flex;
		align-items: center;
		justify-content: flex-end;
		padding: 16px 26px 16px 16px;
		background: #eef2fd;
		border-radius: inherit;
	}
	.bubble-me {
		position: relative;
		background: #d9e2fc;
		color: #17191e;
		border-radius: 22px;
		padding: 13px 17px;
		max-width: 92%;
		font-size: 16.5px;
		line-height: 1.5;
		text-align: left;
		font-weight: 400;
	}
	.clamp {
		display: -webkit-box;
		-webkit-line-clamp: 3;
		line-clamp: 3;
		-webkit-box-orient: vertical;
		overflow: hidden;
		overflow-wrap: anywhere;
	}
	.bubble-me::after {
		content: '';
		position: absolute;
		right: -8px;
		bottom: 0;
		width: 26px;
		height: 22px;
		background: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 26 22'%3E%3Cpath d='M0 0h18c0 10 2 17 8 21.500q-2 .5-5 .5H0z' fill='%23d9e2fc'/%3E%3C/svg%3E") no-repeat;
	}
	/* Dark: the bubble as drawn; the drawing names no colour for the area behind it, so it is the card's. */
	:global(.tl-root.dark) .bubble-stage {
		background: var(--card);
	}
	:global(.tl-root.dark) .bubble-me {
		background: #2b3a6b;
		color: var(--ink);
	}
	:global(.tl-root.dark) .bubble-me::after {
		background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 26 22'%3E%3Cpath d='M0 0h18c0 10 2 17 8 21.500q-2 .5-5 .5H0z' fill='%232b3a6b'/%3E%3C/svg%3E");
	}
	/* A message of OpenMates: the other side, and the bubble of the chat. */
	.openmates {
		justify-content: flex-start;
		padding: 16px 16px 16px 26px;
	}
	.openmates .bubble-me {
		background: var(--card);
		box-shadow: var(--bub-sh);
	}
	.openmates .bubble-me::after {
		right: auto;
		left: -8px;
		transform: scaleX(-1);
		background: var(--card);
		mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 26 22'%3E%3Cpath d='M0 0h18c0 10 2 17 8 21.500q-2 .5-5 .5H0z'/%3E%3C/svg%3E") no-repeat;
	}
	/* The bubble has the colour of a card, so the area behind it is that of the page. */
	:global(.tl-root.dark) .openmates {
		background: var(--bg);
	}
	:global(.tl-root.dark) .openmates .bubble-me {
		background: var(--card);
	}
	:global(.tl-root.dark) .openmates .bubble-me::after {
		background: var(--card);
	}
	/* 8 px below the label, its 28 px and a gap of 4 px */
	.openmates.labelled {
		padding-bottom: 40px;
	}
	.sign {
		display: none;
		color: #5a7be0;
	}
	.openmates .sign {
		transform: scaleX(-1);
	}
	:global(.tl-root.dark) .sign {
		color: #9fb3ff;
	}
	/* A small card of the list, about 165 px wide. */
	@container (max-width: 259px) {
		.bubble-stage {
			padding: 9px 16px 9px 9px;
			border-radius: 18px;
		}
		.bubble-me {
			max-width: 100%;
			padding: 8px 11px;
			border-radius: 15px;
			font-size: 13.5px;
			line-height: 1.35;
		}
		.bubble-me::after {
			right: -5px;
			transform: scale(0.62);
			transform-origin: 100% 100%;
		}
		.openmates {
			padding: 9px 9px 9px 16px;
		}
		.openmates .bubble-me::after {
			left: -5px;
			/* Mirrored about the point that leaves its left edge where it is. */
			transform: scale(-0.62, 0.62);
			transform-origin: 9.95px 100%;
		}
	}
	/* The rail, 50 px wide: no words. */
	@container (max-width: 99px) {
		.bubble-stage {
			justify-content: center;
			padding: 0;
			border-radius: inherit;
		}
		:global(.tl-root.dark) .bubble-stage {
			background: #262d47;
		}
		.bubble-me {
			display: none;
		}
		.sign {
			display: block;
		}
	}
</style>
