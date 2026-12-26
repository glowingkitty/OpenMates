<!--
    Proposal (TASK-2753): the password page of a shared link on a phone.
    The styles are those of routes/share/chat/[chatId]/+page.svelte (the page of a
    single shared answer has the same ones). look='current' is today's page: the
    box and the field are wider than the screen and the button has no colour until
    it is touched, because --color-primary is a gradient, which background-color
    drops. look='proposed' keeps both inside the screen and shows the gradient.
    Never imported by product code.
-->
<script lang="ts">
    let { look = 'proposed' as 'current' | 'proposed' }: { look?: 'current' | 'proposed' } = $props();
</script>

<div class="phone" data-testid="share-password-page-phone">
<div class="share-chat-page" class:proposed={look === 'proposed'} data-testid="share-password-page-proposal">
    <div class="password-container">
        <div class="password-icon">🔒</div>
        <h1>Password Required</h1>
        <p>This shared chat is protected with a password.</p>
        <form data-testid="share-password-proposal-form" onsubmit={(event) => event.preventDefault()}>
            <input data-testid="share-password-proposal-input" type="password" placeholder="Enter password" maxlength="10" />
            <button data-testid="share-password-proposal-submit" type="submit">Access Chat</button>
        </form>
    </div>
</div>
</div>

<style>
    /* The compare frame is wider than a phone, so the phone is drawn here. */
    .phone {
        width: 360px;
        margin: 0 auto;
        overflow: hidden;
        outline: 1px solid var(--color-grey-30, #d0d0d0);
    }

    .share-chat-page {
        min-height: 640px;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        padding: 20px;
        background-color: var(--color-grey-5, #f5f5f5);
    }

    .password-container {
        max-width: 500px;
        width: 100%;
        text-align: center;
        padding: 40px;
        background: white;
        border-radius: 12px;
        box-shadow: 0 2px 8px rgba(0, 0, 0, 0.1);
    }

    .password-icon {
        font-size: 4rem;
        margin-bottom: 20px;
    }

    h1 {
        font-size: 1.5rem;
        margin: 0 0 12px;
        color: var(--color-grey-100, #1a1a1a);
    }

    p {
        font-size: 1rem;
        font-family: var(--font-primary, 'Lexend Deca', sans-serif);
        text-align: center;
        color: var(--color-grey-70, #666);
        margin: 0 0 18px;
    }

    form {
        display: flex;
        flex-direction: column;
        gap: 12px;
        margin-top: 24px;
    }

    input[type='password'] {
        padding: 12px;
        border: 2px solid var(--color-grey-30, #d0d0d0);
        border-radius: 8px;
        font-size: 1rem;
    }

    button {
        padding: 12px 24px;
        background-color: var(--color-primary, #6b46c1);
        color: white;
        border: none;
        border-radius: 8px;
        font-size: 1rem;
        font-weight: 500;
        cursor: pointer;
        transition: background-color 0.2s ease;
    }

    button:hover {
        background-color: var(--color-primary-dark, #5a36b2);
    }

    .proposed .password-container {
        box-sizing: border-box;
        max-width: 580px;
    }

    .proposed input[type='password'] {
        box-sizing: border-box;
    }

    .proposed button {
        background: var(--color-primary, #6b46c1);
    }
</style>
