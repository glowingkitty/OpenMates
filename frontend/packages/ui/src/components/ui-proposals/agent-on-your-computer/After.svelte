<!--
    Proposal: agents on the person's own computer in the timeline interface. Left the model
    list with the new first group, right the opened chat: waiting for a permission, and below it
    the two notices. Sizes and colours are copies of the timeline's own. Never imported by product code.
-->
<script lang="ts">
    interface Model { group: string; name: string; price: string }
    interface Agent { name: string; place: string }
    let { models = [], agents = [], asked = '', answer = '', command = '' }: {
        models?: Model[]; agents?: Agent[]; asked?: string; answer?: string; command?: string;
    } = $props();
    let chosen = $state<string | null>(null);
    const groups = $derived([...new Set(models.map((m) => m.group))]);
</script>

<div class="both" data-testid="agent-on-your-computer-proposal">
    <section class="mm">
        <b class="hd">Choose a model</b>
        {#if agents.length}
            <h4>On your computer</h4>
            {#each agents as agent (agent.name)}
                <button data-testid="proposal-control" type="button" aria-pressed={chosen === agent.name} onclick={() => (chosen = agent.name)}>
                    <span><b>{agent.name}</b><small>{agent.place} · with your own login</small></span>
                </button>
            {/each}
        {/if}
        {#each groups as group (group)}
            <h4>{group}</h4>
            {#each models.filter((m) => m.group === group) as model (model.name)}
                <button data-testid="proposal-control" type="button" aria-pressed={chosen === model.name} onclick={() => (chosen = model.name)}>
                    <span><b>{model.name}</b><small>{model.price}</small></span>
                </button>
            {/each}
        {/each}
    </section>

    <section class="chat">
        <p class="me">{asked}</p>
        <div class="it"><p class="quiet">Wrote a file · contact.html</p><p>{answer}</p></div>
        {#if agents.length}
            <div class="ask" role="group" aria-label="Permission">
                <p>May this command run on your computer?</p>
                <pre>{command}</pre>
                <div class="actions"><button data-testid="proposal-control" type="button" class="primary">Allow once</button><button type="button">Do not allow</button></div>
            </div>
            <p class="quiet">Working on it</p>
            <button data-testid="proposal-control" type="button" class="stop">Stop</button>
            <h4>Instead, when it cannot go on:</h4>
            <p class="notice">The limit of your subscription is reached until Mon 10:00.</p>
            <p class="notice">Your computer cannot be reached. This chat goes on when it is back.</p>
        {:else}
            <p class="quiet">Working on it</p>
        {/if}
    </section>
</div>

<style>
    .both {
        --card: light-dark(#fff, #1f232c);
        --ink: light-dark(#17191e, #f3f4f7);
        --mut: light-dark(#5a5f6a, #a9afbc);
        --btn: light-dark(#e6ebfb, #272f47);
        --bi: light-dark(#3753b4, #b1c3ff);
        --me: light-dark(#d9e2fc, #33406e);
        --askt: light-dark(#8f3a05, #ffbd8d);
        display: flex;
        flex-wrap: wrap;
        gap: 24px;
        align-items: flex-start;
        color: var(--ink);
    }
    section { width: 390px; }
    p { margin: 0; line-height: 1.4; }
    .mm { padding: 8px; border-radius: 26px; background: var(--card); box-shadow: 0 12px 34px rgba(38, 52, 110, 0.17); }
    .hd { display: block; padding: 12px 14px; font-size: 1.03125rem; }
    h4 { margin: 0; padding: 12px 14px 4px; font-size: 0.84375rem; font-weight: 500; color: var(--mut); }
    .mm button { all: unset; box-sizing: border-box; display: block; width: 100%; padding: 10px 14px; border-radius: 18px; font-size: 1.03125rem; cursor: pointer; }
    .mm button b { display: block; font-weight: 600; }
    .mm button[aria-pressed='true'] { background: var(--btn); color: var(--bi); }
    small { font-size: 0.875rem; color: var(--mut); }
    .chat { display: flex; flex-direction: column; gap: 14px; font-size: 1.03125rem; }
    .me { align-self: flex-end; max-width: 300px; padding: 12px 16px; border-radius: 22px; background: var(--me); }
    .it { display: flex; flex-direction: column; gap: 8px; padding: 14px 16px; border-radius: 22px; background: var(--card); box-shadow: 0 4px 18px rgba(38, 52, 110, 0.09); }
    .quiet { font-size: 0.90625rem; color: var(--mut); }
    .ask { display: flex; flex-direction: column; gap: var(--spacing-6); padding: var(--spacing-8); border-radius: var(--radius-5); background: var(--color-grey-10); color: var(--color-font-primary); font-size: var(--font-size-small); }
    pre { margin: 0; padding: var(--spacing-4); border-radius: var(--radius-2); background: var(--color-grey-20); font-family: monospace; white-space: pre-wrap; }
    .actions { display: flex; gap: var(--spacing-4); }
    .actions button { all: unset; flex: 1; box-sizing: border-box; min-height: 44px; border-radius: 50px; text-align: center; font-weight: 600; background: var(--color-grey-20); cursor: pointer; }
    .actions .primary { background: var(--color-button-primary, #ff553b); color: white; }
    .notice { font-size: 0.90625rem; font-weight: 600; color: var(--askt); }
    .stop { all: unset; min-height: 44px; font-size: 0.90625rem; font-weight: 600; color: var(--bi); cursor: pointer; }
</style>
