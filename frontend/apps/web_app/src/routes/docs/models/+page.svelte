<!-- /docs/models: how strong each AI model is, how many words it writes for 1 euro, and where the text goes. -->
<script lang="ts">
	import SettingsCapabilityScale from '@repo/ui/components/settings/elements/SettingsCapabilityScale.svelte';
	import { commit, models, repository } from '$lib/docs/data';
	import Icon from '$lib/docs/Icon.svelte';
	import InCode from '$lib/docs/InCode.svelte';
	import Seo from '$lib/docs/Seo.svelte';

	const STRENGTH = [['low', 'Light'], ['medium', 'Medium'], ['high', 'Strong'], ['max', 'Strongest']] as const;
	const strength = (level: string) => STRENGTH.find(([id]) => id === level)?.[1] ?? level;
	let all = $state(false);
	let onlyEu = $state(false);
	const groups = $derived(models.groups.map((group, index) => ({ ...group, rows: models.list.filter((model) => model.group === index && (onlyEu ? model.eu : all || model.current)) })).filter((group) => group.rows.length));
</script>

<Seo title="AI models" description="How many words each AI model writes for 1 €." path="/docs/models" />
<div class="top" data-testid="docs-picture">
	<b class="euro" aria-hidden="true">1 €</b>
	<p>How many words a model writes for 1 €</p>
	<div class="compare"><span><b>150</b> an email</span><span><b>90,000</b> a novel</span></div>
</div>
<h1><Icon name="ai" size={32} />AI models</h1>
<div class="legend" data-testid="docs-models-legend">
	{#each STRENGTH as [level, name] (level)}<span><SettingsCapabilityScale {level} label={name} compact />{name}</span>{/each}
</div>
<p>OpenMates picks one that fits, or you choose. Strong models usually cost more.</p>
<div class="eu"><b aria-hidden="true">🇪🇺</b><p><strong>The flag shows where your text is processed.</strong> Models from China never run on servers in China.</p></div>
<div class="filter" role="group" aria-label="Where the text is processed">
	<button type="button" aria-pressed={!onlyEu} onclick={() => (onlyEu = false)} data-testid="docs-models-anywhere">All</button>
	<button type="button" aria-pressed={onlyEu} onclick={() => (onlyEu = true)} data-testid="docs-models-eu">🇪🇺 Only in the EU</button>
</div>
{#if onlyEu}<p class="line" data-testid="docs-models-eu-note">These models answer only from servers in the EU. Small helper models in the USA can still read your message, for example to pick the right tool.</p>{/if}
{#each groups as group (group.title)}
	<section data-testid="docs-model-group">
		<div class="group"><SettingsCapabilityScale level={group.level} label={strength(group.level)} compact /><div><h2>{group.title}</h2><p class="line">{group.line}</p></div></div>
		{#each group.rows as model (model.id)}
			<details data-model={model.id} data-level={model.level}>
				<summary>
					<span class="logo"><i style:background-image="var(--icon-url-{model.logo})"></i><span class="strength"><SettingsCapabilityScale level={model.level} label={strength(model.level)} compact /></span></span>
					<span class="name">{model.name}<small>{model.flag} {model.country}</small></span>
					<span class="words"><b>{model.writes}</b><small>words</small></span>
					<span class="go"><Icon name="back" size={17} /></span>
				</summary>
				<p class="exact">Where your text goes</p>
				<div class="goes" data-testid="docs-model-goes"><Icon name="server" size={26} /><p>{model.flag} {model.country}<small>{model.goes}</small></p></div>
				{#if model.policy}<p class="policy"><a href={model.policy} target="_blank" rel="noopener" data-testid="docs-model-policy">Privacy policy of {model.host}</a></p>{/if}
				<p class="exact">The exact price: 1 credit pays for</p>
				<dl>
					<div><dt><Icon name="visible" size={18} />Reading</dt><dd><b>{model.tokens.read}</b>tokens</dd></div>
					<div><dt><Icon name="edit" size={18} />Writing</dt><dd><b>{model.tokens.write}</b>tokens</dd></div>
				</dl>
			</details>
		{/each}
	</section>
{/each}
{#if !onlyEu}<button class="more" type="button" onclick={() => (all = !all)} data-testid="docs-models-all">{all ? 'Show only the newest models' : 'Show all models'}</button>{/if}
<h2 id="counted"><Icon name="question" size={22} />How is that counted?</h2>
<p>1 € is 1,000 credits, when you buy 10,000 for 10 €. Models count in tokens, pieces of words. 1,000 tokens are about 750 English words.</p>
<p>The model also reads: your question, the chat so far and what it found. That is cheaper than writing, but it adds up in long chats. When a model thinks before it answers, that usually counts as writing.</p>
<p><a href="/docs/use/credits">See what five real chats cost</a></p>
<h2 id="media"><Icon name="image" size={22} />Pictures, music and voices</h2>
<p>Their models have their own prices, on the page of each app.</p>
<p class="policy"><a href="/legal/privacy#providers" data-testid="docs-models-providers">All providers, in our privacy policy</a></p>
<InCode links={[{ title: 'Prices and servers of the models', href: `${repository}/tree/${commit}/backend/providers`, path: 'backend/providers' }, { title: 'Which servers are allowed', href: `${repository}/blob/${commit}/backend/shared/python_utils/server_policy.py`, path: 'backend/shared/python_utils/server_policy.py' }]} />

<style>
	.top {
		display: grid;
		gap: 16px;
		padding: 26px 22px;
		border-radius: 26px;
		background: var(--p1);
	}
	.top p {
		font-weight: 600;
		font-size: 17px;
	}
	.euro {
		color: var(--bi);
		font-size: 46px;
		line-height: 1;
		letter-spacing: -1px;
	}
	.compare {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
		font-size: 14.5px;
	}
	.compare span {
		padding: 7px 13px;
		border-radius: 99px;
		background: var(--card);
	}
	.compare b {
		font-weight: 600;
	}
	h1 {
		display: flex;
		align-items: center;
		gap: 12px;
	}
	.legend,
	.group,
	.eu,
	.goes,
	.filter {
		display: flex;
		align-items: center;
		gap: 14px;
	}
	.legend {
		justify-content: space-between;
		padding: 16px 18px;
		border-radius: 20px;
		background: var(--card);
	}
	.legend > span {
		display: grid;
		justify-items: center;
		gap: 8px;
		font-weight: 600;
		font-size: 14.5px;
	}
	.eu {
		padding: 14px 18px;
		border-radius: 20px;
		background: var(--p3);
	}
	.eu b {
		flex: none;
		width: 34px;
		font-size: 25px;
		line-height: 1;
	}
	.eu p {
		font-size: 16px;
	}
	.filter {
		flex-wrap: wrap;
		gap: 8px;
	}
	.filter button {
		padding: 11px 18px;
		border-radius: 99px;
		background: var(--btn);
		color: var(--bi);
		font-weight: 600;
		font-size: 16px;
		cursor: pointer;
	}
	.filter button[aria-pressed='true'] {
		background: var(--bi);
		color: var(--card);
	}
	.group {
		padding-bottom: 6px;
	}
	.policy {
		margin: 9px 0 14px;
		font-size: 14.5px;
	}
	.policy a {
		color: var(--mut);
		text-decoration: underline;
		text-underline-offset: 3px;
	}
	.goes {
		padding: 13px 16px;
		border-radius: 18px;
		background: var(--btn);
		color: var(--bi);
	}
	.goes p {
		color: var(--ink);
		font-weight: 600;
		font-size: 16.5px;
		line-height: 1.35;
	}
	section h2 {
		margin: 0;
	}
	.line {
		margin: 2px 0;
		color: var(--mut);
		font-size: 15px;
	}
	details {
		border-bottom: 1px solid var(--line);
	}
	summary {
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 13px 0;
		cursor: pointer;
		list-style: none;
	}
	summary::-webkit-details-marker {
		display: none;
	}
	summary:focus-visible,
	button:focus-visible {
		outline: 3px solid #4867cd;
	}
	.logo {
		display: grid;
		place-items: center;
		flex: none;
		width: 44px;
		height: 44px;
		border-radius: 50%;
		background: #eef1f7;
	}
	.logo {
		position: relative;
	}
	.strength {
		position: absolute;
		right: -7px;
		bottom: -6px;
		line-height: 1;
	}
	.strength :global(.capability-scale) {
		line-height: 1;
	}
	.strength :global(.capability-scale.compact .bars) {
		width: 1.5rem;
		height: 1.5rem;
		padding: 0.3rem;
	}
	.strength :global(.bar) {
		width: 0.15rem;
	}
	.logo i {
		width: 24px;
		height: 24px;
		background: center / contain no-repeat;
	}
	.name {
		flex: 1;
		padding-left: 4px;
		font-weight: 600;
		font-size: 17px;
		line-height: 1.3;
	}
	small {
		display: block;
		color: var(--mut);
		font-weight: 400;
		font-size: 14.5px;
	}
	.words {
		white-space: nowrap;
		line-height: 1.15;
		text-align: right;
	}
	.words b {
		font-size: 20px;
	}
	.go {
		color: var(--mut);
		line-height: 0;
		transform: scaleX(-1);
	}
	[open] .go {
		transform: rotate(-90deg);
	}
	.exact {
		margin: 3px 0 10px;
		font-weight: 600;
		font-size: 16px;
	}
	dl {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 10px;
		margin: 0;
		padding-bottom: 18px;
	}
	dl div {
		display: grid;
		gap: 3px;
		padding: 14px 16px;
		border-radius: 18px;
		background: var(--btn);
	}
	dt {
		display: flex;
		align-items: center;
		gap: 8px;
		color: var(--bi);
		font-weight: 600;
		font-size: 15px;
	}
	dd {
		margin: 0;
		color: var(--mut);
		font-size: 14.5px;
	}
	dd b {
		display: block;
		color: var(--ink);
		font-size: 25px;
		line-height: 1.15;
	}
	button {
		all: unset;
		box-sizing: border-box;
	}
	.more {
		height: 54px;
		border-radius: 99px;
		background: var(--btn);
		color: var(--bi);
		font-weight: 600;
		font-size: 17px;
		text-align: center;
		cursor: pointer;
	}
</style>
