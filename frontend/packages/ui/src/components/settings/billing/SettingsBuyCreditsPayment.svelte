<!--
Buy Credits Payment - Payment form wrapper that determines which tier to show
Supports both saved payment methods and new payment form
-->

<script lang="ts" module>
    import { writable, type Writable } from 'svelte/store';
    import { browser } from '$app/environment';
    
    // Store to track selected tier (shared across navigation)
    // SSR-safe initialization - only create store on the client
    export const selectedTierStore: Writable<number> = browser ? writable(0) : {
        subscribe: () => () => {},
        set: () => {},
        update: () => {}
    } as Writable<number>;

    // Store to pass purchased credits amount to the confirmation screen.
    // Set by WebSocket handler when payment_completed arrives, read by SettingsBuyCreditsConfirmation.
    export const purchasedCreditsStore: Writable<number> = browser ? writable(0) : {
        subscribe: () => () => {},
        set: () => {},
        update: () => {}
    } as Writable<number>;
</script>

<script lang="ts">
    import { createEventDispatcher, onMount, onDestroy } from 'svelte';
    import { text } from '@repo/ui';
    import { pricingTiers } from '../../../config/pricing';
    import Payment from '../../Payment.svelte';
    import BankTransferPayment from '../../payment/BankTransferPayment.svelte';
    import Toggle from '../../Toggle.svelte';
    import { getApiEndpoint, apiEndpoints } from '../../../config/api';
    import * as cryptoService from '../../../services/cryptoService';
    import { loadStripe } from '@stripe/stripe-js/pure';
    import PaymentAuth from './PaymentAuth.svelte';
    import { webSocketService } from '../../../services/websocketService';
    import { pendingInvoiceStore } from '../../../stores/pendingInvoiceStore';
    import { userProfile, updateProfile } from '../../../stores/userProfile';
    import { billingPath, loadBillingAddress, personalBillingContext, type BillingAddress, type BillingContext } from '../../../services/billingContext';

    let { context = personalBillingContext, routePrefix = 'billing' }: { context?: BillingContext; routePrefix?: string } = $props();
    let buyerAddress: BillingAddress | null | undefined = $state(undefined);
    let contextError = $state(false);
    let activeOrderId = $state<string | null>(null);
    let disposed = false;
    let teamStatusTimer: ReturnType<typeof setTimeout> | null = null;
    let teamStatusAttempts = 0;

    function stopTeamStatusPoll() {
        if (teamStatusTimer) clearTimeout(teamStatusTimer);
        teamStatusTimer = null;
    }

    function startTeamStatusPoll(orderId: string) {
        if (context.kind !== 'team' || !orderId) return;
        activeOrderId = orderId;
        stopTeamStatusPoll();
        teamStatusAttempts = 0;
        void pollTeamStatus(orderId);
    }

    async function pollTeamStatus(orderId: string) {
        if (disposed || context.kind !== 'team' || activeOrderId !== orderId || hasNavigatedToConfirmation) return;
        try {
            const response = await fetch(`${billingPath(context, 'cardOrder')}/${encodeURIComponent(orderId)}`, { credentials: 'include' });
            if (response.ok) {
                const status = await response.json();
                if (disposed || activeOrderId !== orderId) return;
                if (status.state === 'COMPLETED') {
                    handlePaymentCompleted({ order_id: orderId, credits_purchased: selectedCreditsAmount,
                        current_credits: status.current_credits, billing_context: 'team' });
                    return;
                }
                if (status.state === 'FAILED') { contextError = true; return; }
            }
        } catch { /* Retry a bounded Team-only status lookup. */ }
        if (++teamStatusAttempts >= 24) { contextError = true; return; }
        teamStatusTimer = setTimeout(() => { void pollTeamStatus(orderId); }, 5000);
    }

    const dispatch = createEventDispatcher();
    
    let tierIndex = $state(0);
    
    // Subscribe to tier changes
    selectedTierStore.subscribe(value => {
        tierIndex = value;
    });

    let selectedCurrency = $state('EUR');
    
    // Get the tier based on index
    let tier = $derived(pricingTiers[tierIndex] || pricingTiers[0]);
    
    let selectedCreditsAmount = $derived(tier.credits);
    let selectedPrice = $derived(() => {
        const currencyKey = selectedCurrency.toLowerCase() as 'eur' | 'usd';
        const amount = tier.price[currencyKey] ?? 0;
        // Convert to cents (EUR and USD both use 2 decimal places)
        return amount * 100;
    });
    // SEPA-only tier auto-routes to bank transfer (cards can't process this tier)
    let isSepaOnlyTier = $derived(!!tier.bank_transfer_only);

    // EU27 VAT country codes — must match backend geo_utils.EU_VAT_COUNTRY_CODES.
    // Non-EU cards (incl. CH, NO, GB, US…) require Checkout Sessions (Managed Payments).
    const EU_VAT_COUNTRIES = new Set([
        "AT","BE","BG","CY","CZ","DE","DK","EE","ES","FI",
        "FR","GR","HR","HU","IE","IT","LT","LU","LV","MT",
        "NL","PL","PT","RO","SE","SI","SK",
    ]);

    function isEuCard(country: string | null | undefined): boolean {
        return !!country && EU_VAT_COUNTRIES.has(country.toUpperCase());
    }

    // Payment method state
    let hasSavedPaymentMethods = $state(false);
    let paymentMethods: Array<{
        id: string;
        type: string;
        card: {
            brand: string;
            last4: string;
            exp_month: number;
            exp_year: number;
            country: string | null;
        };
        created: number;
    }> = $state([]);
    let selectedPaymentMethodId: string | null = $state(null);
    // Set to true when Buy Now was clicked for a non-EU card, so handleAuthSuccess
    // knows to open Checkout Session instead of calling processPayment().
    let pendingManagedPayment = $state(false);
    // Start as true so the {:else} branch (Payment.svelte) does not mount and call
    // createOrder() before onMount has had a chance to check for saved methods.
    // This prevents a premature mount that creates a stale PaymentIntent causing
    // the real payment to fail with payment_intent.payment_failed from Stripe.
    let isLoadingPaymentMethods = $state(true);
    let showPaymentForm = $state(false);
    let showAuthModal = $state(false);
    let authMethods: { has_passkey: boolean; has_2fa: boolean } | null = $state(null);
    let authMethodsError = $state<string | null>(null);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let stripe: any = $state(null);
    let isProcessingPayment = $state(false);

    // providerOverride: if the user explicitly switches mode from the saved-method view
    let savedMethodProviderOverride: 'stripe' | 'managed' | null = $state(null);

    // Bank transfer state
    let showBankTransfer = $state(false);
    let bankTransferAvailable = $state(false);

    // First purchase must collect the limited refund / withdrawal waiver consent.
    // Once accepted, the backend persists it after payment and the local profile skips repeat prompts.
    let hasAcceptedRefundPolicy = $state(false);
    userProfile.subscribe(profile => {
        hasAcceptedRefundPolicy = !!profile.has_accepted_refund_policy;
    });

    // Check if bank transfer is available (from /config response)
    async function checkBankTransferAvailability() {
        try {
            const response = await fetch(getApiEndpoint(apiEndpoints.payments.config), { credentials: 'include' });
            if (response.ok) {
                const config = await response.json();
                bankTransferAvailable = config.bank_transfer_available || false;
            }
        } catch {
            bankTransferAvailable = false;
        }
    }

    // Format card brand name
    function formatCardBrand(brand: string): string {
        const brandMap: Record<string, string> = {
            'visa': 'Visa',
            'mastercard': 'Mastercard',
            'amex': 'American Express',
            'discover': 'Discover',
            'jcb': 'JCB',
            'diners': 'Diners Club',
            'unionpay': 'UnionPay'
        };
        return brandMap[brand.toLowerCase()] || brand.charAt(0).toUpperCase() + brand.slice(1);
    }

    // Format expiration date
    function formatExpDate(expMonth: number, expYear: number): string {
        return `${expMonth.toString().padStart(2, '0')}/${expYear.toString().slice(-2)}`;
    }

    // Track whether we already navigated to confirmation (prevents double-navigation)
    let hasNavigatedToConfirmation = $state(false);

    /**
     * WebSocket handler: fires when the backend confirms payment_completed.
     * Immediately navigates to the confirmation screen with the purchased credits amount,
     * bypassing the 30-second timeout fallback in Payment.svelte.
     */
    function handlePaymentCompleted(payload: { order_id: string; credits_purchased: number; current_credits: number; billing_context?: string }) {

        if (disposed || hasNavigatedToConfirmation) return; // Prevent duplicate navigation
        if (context.kind === 'team' && payload.billing_context !== 'team') return;
        if (context.kind === 'personal' && payload.billing_context === 'team') return;
        if (context.kind === 'team' && (!activeOrderId || payload.order_id !== activeOrderId)) return;
        stopTeamStatusPoll();
        hasNavigatedToConfirmation = true;

        // Store the purchased credits so the confirmation screen can display them
        if (context.kind === 'personal') purchasedCreditsStore.set(payload.credits_purchased);

        // Keep the settings header and confirmation balance in sync immediately.
        if (context.kind === 'personal' && typeof payload.current_credits === 'number') {
            updateProfile({ credits: payload.current_credits });
        }

        dispatch('openSettings', {
            settingsPath: `${routePrefix}/buy-credits/confirmation`,
            direction: 'forward',
            icon: 'check',
            title: $text('settings.billing.purchase_successful')
        });
    }

    // Load the buyer address for every purchase; SEPA-only tiers never need card methods.
    onMount(async () => {
        if (context.kind === 'team' && (new URLSearchParams(window.location.search).has('session_id') ||
            new URLSearchParams(window.location.search).has('payment_intent'))) {
            showPaymentForm = true;
        }
        // Listen for payment_completed WebSocket events so we can navigate instantly
        // instead of waiting for the 30-second timeout in Payment.svelte
        webSocketService.on('payment_completed', handlePaymentCompleted);
        const addressRequest = loadBillingAddress(context)
            .then(value => { if (!disposed) buyerAddress = value; })
            .catch(() => { if (!disposed) contextError = true; });
        if (isSepaOnlyTier) {
            await addressRequest;
            if (!disposed) isLoadingPaymentMethods = false;
        } else {
            await Promise.all([addressRequest, detectProviderAndLoadMethods(), checkBankTransferAvailability()]);
        }
    });

    // Cleanup WebSocket listener when component is destroyed
    onDestroy(() => {
        disposed = true;
        stopTeamStatusPoll();
        webSocketService.off('payment_completed', handlePaymentCompleted);
    });

    /**
     * Load saved payment methods before showing a new payment form.
     * Managed payments remain the default for new purchases, but existing saved
     * cards must still be offered so repeat purchases can reuse them.
     */
    async function detectProviderAndLoadMethods() {
        isLoadingPaymentMethods = true;
        try {
            await checkPaymentMethods();
        } catch (error) {
            console.error('Error loading payment methods:', error);
            if (context.kind === 'team') contextError = true;
            else showPaymentForm = true;
        } finally {
            isLoadingPaymentMethods = false;
        }
    }

    async function checkPaymentMethods() {
        try {
            const response = await fetch(billingPath(context, 'methods'), {
                credentials: 'include'
            });

            if (response.ok) {
                const data = await response.json();
                if (disposed) return;
                // Show all saved cards. Routing (EU PaymentIntent vs non-EU Checkout Session)
                // happens in handleBuyNow() based on the selected card's country.
                paymentMethods = data.payment_methods || [];
                hasSavedPaymentMethods = paymentMethods.length > 0;

                if (!hasSavedPaymentMethods) {
                    showPaymentForm = true;
                }
            } else {
                // If endpoint fails, fall back to payment form
                if (context.kind === 'team') { contextError = true; return; }
                hasSavedPaymentMethods = false;
                showPaymentForm = true;
            }
        } catch (error) {
            console.error('Error checking payment methods:', error);
            // Fall back to payment form on error
            if (context.kind === 'team') { contextError = true; return; }
            hasSavedPaymentMethods = false;
            showPaymentForm = true;
        }
    }

    // Handle payment method selection
    function handlePaymentMethodToggle(paymentMethodId: string, checked: boolean) {
        if (checked) {
            // Only one payment method can be selected
            selectedPaymentMethodId = paymentMethodId;
        } else {
            selectedPaymentMethodId = null;
        }
    }

    // Handle "Add payment method" button
    function handleAddPaymentMethod() {
        showPaymentForm = true;
    }

    // Handle "Buy now" button
    async function handleBuyNow() {
        if (!selectedPaymentMethodId) {
            return;
        }

        // Determine routing BEFORE auth so handleAuthSuccess knows what to do.
        // Non-EU cards use Checkout Sessions; EU cards use PaymentIntent.
        const selectedMethod = paymentMethods.find(pm => pm.id === selectedPaymentMethodId);
        const cardCountry = selectedMethod?.card?.country;
        pendingManagedPayment = !!(cardCountry && !isEuCard(cardCountry));

        // Auth check applies to both EU and non-EU flows
        authMethodsError = null;
        try {
            const response = await fetch(getApiEndpoint(apiEndpoints.auth.methods), {
                credentials: 'include'
            });

            if (response.ok) {
                authMethods = await response.json();
                if (authMethods?.has_passkey || authMethods?.has_2fa) {
                    showAuthModal = true;
                } else {
                    await handleAuthSuccess();
                }
            } else {
                throw new Error('Failed to load authentication methods');
            }
        } catch (error) {
            console.error('Error getting auth methods:', error);
            authMethodsError = error instanceof Error ? error.message : 'Failed to load authentication methods';
        }
    }

    // Handle authentication success
    async function handleAuthSuccess() {
        showAuthModal = false;
        if (pendingManagedPayment) {
            pendingManagedPayment = false;
            savedMethodProviderOverride = 'managed';
            showPaymentForm = true;
        } else {
            await processPayment();
        }
    }

    // Process payment with saved method
    async function processPayment() {
        if (!selectedPaymentMethodId) {
            return;
        }

        isProcessingPayment = true;
        try {
            // Get email encryption key
            const emailEncryptionKey = cryptoService.getEmailEncryptionKeyForApi();
            
            // Create payment order with saved method
            if (context.kind === 'team' && buyerAddress === undefined) throw new Error('Team billing address unavailable');
            const response = await fetch(billingPath(context, 'savedCardOrder'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify({
                    payment_method_id: selectedPaymentMethodId,
                    credits_amount: selectedCreditsAmount,
                    currency: selectedCurrency,
                    email_encryption_key: emailEncryptionKey,
                    ...(buyerAddress ? { buyer_address: buyerAddress } : {}),
                })
            });

            if (!response.ok) {
                const errorData = await response.json().catch(() => ({}));
                throw new Error(errorData.detail || 'Failed to process payment');
            }

            const data = await response.json();
            if (disposed) return;
            activeOrderId = data.order_id ?? null;
            
            if (!data.success || !data.client_secret) {
                throw new Error(data.message || 'Payment processing failed');
            }

            // Initialize Stripe if not already done
            if (!stripe) {
                const configResponse = await fetch(getApiEndpoint(apiEndpoints.payments.config), {
                    credentials: 'include'
                });
                if (!configResponse.ok) {
                    throw new Error('Failed to load payment configuration');
                }
                const config = await configResponse.json();
                stripe = await loadStripe(config.public_key);
            }

            // Confirm payment with Stripe
            const { error, paymentIntent } = await stripe.confirmCardPayment(data.client_secret);

            if (error) {
                throw new Error(error.message || 'Payment confirmation failed');
            }

            if (paymentIntent && paymentIntent.status === 'succeeded') {
                // Payment successful — store purchased credits for confirmation screen
                if (context.kind === 'team') {
                    if (data.order_id) startTeamStatusPoll(data.order_id);
                    else contextError = true;
                    return;
                }
                if (hasNavigatedToConfirmation) return; // WebSocket may have already handled this
                hasNavigatedToConfirmation = true;
                // Store pending invoice so SettingsInvoices shows an optimistic row
                // while the Celery task generates the real invoice PDF.
                if (context.kind === 'personal') pendingInvoiceStore.set({
                    orderId: data.order_id,
                    creditsAmount: selectedCreditsAmount,
                    amountSmallestUnit: selectedPrice(),
                    currency: selectedCurrency,
                });
                if (context.kind === 'personal') purchasedCreditsStore.set(selectedCreditsAmount);
                dispatch('openSettings', {
                    settingsPath: `${routePrefix}/buy-credits/confirmation`,
                    direction: 'forward',
                    icon: 'check',
                    title: $text('settings.billing.purchase_successful')
                });
            } else {
                throw new Error('Payment was not successful');
            }
        } catch (error) {
            console.error('Error processing payment:', error);
            if (error instanceof Error && error.message === 'non_eu_card_use_checkout') {
                savedMethodProviderOverride = 'managed';
                showPaymentForm = true;
                return;
            }
            // Never show raw Stripe/server error messages to users — use a generic translated message.
            // Technical details are logged to console above for debugging.
            alert($text('signup.payment_failed'));
        } finally {
            isProcessingPayment = false;
        }
    }

    // Handle payment completion from Payment component (for new payment form).
    // This fires when Payment.svelte's timeout fallback eventually triggers paymentStateChange.
    // If WebSocket already navigated us, hasNavigatedToConfirmation prevents double-navigation.
    async function handlePaymentComplete(event: CustomEvent<{ state: string, provider?: string, payment_intent_id?: string, isDelayed?: boolean }>) {
        const paymentState = event.detail?.state;
        if (context.kind === 'team' && paymentState === 'processing' && event.detail?.provider !== 'bank_transfer') {
            if (activeOrderId) startTeamStatusPoll(activeOrderId);
            else contextError = true;
            return;
        }
        
        if (paymentState === 'success') {
            if (hasNavigatedToConfirmation) return; // WebSocket already handled this
            if (context.kind === 'team' && event.detail?.provider !== 'bank_transfer') {
                if (activeOrderId) startTeamStatusPoll(activeOrderId);
                else contextError = true;
                return;
            }
            hasNavigatedToConfirmation = true;

            // Refresh payment methods after successful payment
            // The payment method should now be saved and available for future purchases
            if (context.kind === 'personal') await checkPaymentMethods();
            if (disposed) return;

            // Store the selected credits amount for the confirmation screen
            // (WebSocket handler sets this from payload; here we use the locally selected tier)
            if (context.kind === 'personal') purchasedCreditsStore.set(selectedCreditsAmount);
            
            dispatch('openSettings', {
                settingsPath: `${routePrefix}/buy-credits/confirmation`,
                direction: 'forward',
                icon: 'check',
                title: $text('settings.billing.purchase_successful')
            });
        }
    }
</script>

{#if contextError}
    <div role="alert" data-testid="team-billing-context-error">{$text('settings.billing.team_billing_unavailable')}</div>
{:else if isLoadingPaymentMethods || (context.kind === 'team' && buyerAddress === undefined)}
    <div class="loading-container"><p>{$text('settings.billing.loading_payment_methods')}</p></div>
{:else if showBankTransfer || isSepaOnlyTier}
    <!-- Bank transfer payment flow -->
    <div class="bank-transfer-container">
        {#if !isSepaOnlyTier}
            <button class="back-btn" onclick={() => { showBankTransfer = false; }} data-testid="bank-transfer-back">
                &larr; {$text('common.back')}
            </button>
        {/if}
        <BankTransferPayment
            credits_amount={selectedCreditsAmount}
            price={selectedPrice()}
            currency="EUR"
            emailEncryptionKey={cryptoService.getEmailEncryptionKeyForApi()}
            billingContext={context}
            {buyerAddress}
            on:orderCreated={(event) => { activeOrderId = event.detail.orderId; }}
            on:paymentStateChange={handlePaymentComplete}
        />
    </div>
{:else if hasSavedPaymentMethods && !showPaymentForm}
    <!-- Show saved payment methods (Stripe-only feature) -->
    <div class="payment-methods-container">
        <h3>{$text('settings.billing.select_payment_method')}</h3>
        
        <div class="payment-methods-list">
            {#each paymentMethods as paymentMethod (paymentMethod.id)}
                <div class="payment-method-item" data-testid="payment-method-item">
                    <div class="payment-method-info">
                        <div class="card-brand">{formatCardBrand(paymentMethod.card.brand)}</div>
                        <div class="card-details">
                            <span class="card-number">•••• •••• •••• {paymentMethod.card.last4}</span>
                            <span class="card-expiry">{formatExpDate(paymentMethod.card.exp_month, paymentMethod.card.exp_year)}</span>
                        </div>
                    </div>
                    <Toggle
                        checked={selectedPaymentMethodId === paymentMethod.id}
                        on:change={(e) => handlePaymentMethodToggle(paymentMethod.id, e.detail.checked)}
                        ariaLabel={$text('settings.billing.select_payment_method')}
                    />
                </div>
            {/each}
        </div>

        <button
            class="add-payment-method-btn"
            data-testid="add-payment-method"
            onclick={handleAddPaymentMethod}
        >
            {$text('settings.billing.add_payment_method')}
        </button>

        <button
            class="buy-now-btn"
            class:disabled={!selectedPaymentMethodId || isProcessingPayment}
            onclick={handleBuyNow}
            disabled={!selectedPaymentMethodId || isProcessingPayment}
        >
            {isProcessingPayment ? $text('common.processing') : $text('settings.billing.buy_now')}
        </button>

        {#if authMethodsError}
            <div data-testid="billing-auth-methods-error" role="alert">{authMethodsError}</div>
            <button data-testid="billing-auth-methods-retry" onclick={handleBuyNow}>
                {$text('common.retry')}
            </button>
        {/if}

        <div class="provider-switch-container">
            <button class="provider-switch-btn" data-testid="switch-to-non-eu"
                onclick={() => { savedMethodProviderOverride = 'managed'; showPaymentForm = true; }}>
                {$text('signup.switch_to_non_eu_card')}
            </button>
            {#if bankTransferAvailable}
                <button class="provider-switch-btn" onclick={() => { showBankTransfer = true; }} data-testid="switch-to-bank-transfer">
                    {$text('settings.billing.bank_transfer')}
                </button>
            {/if}
        </div>
    </div>

    {#if showAuthModal && authMethods}
        <PaymentAuth
            hasPasskey={authMethods.has_passkey}
            has2FA={authMethods.has_2fa}
            on:authSuccess={handleAuthSuccess}
            on:authCancel={() => showAuthModal = false}
        />
    {/if}
{:else}
    <!-- Show payment form for new payment method.
         Pass savedMethodProviderOverride as initialProviderOverride so the Payment component
         immediately requests the correct mode (e.g. 'managed' when user clicked non-EU card),
         instead of re-detecting from geo. -->
    <div class="payment-container">
        <Payment
            purchasePrice={selectedPrice()}
            currency={selectedCurrency}
            credits_amount={selectedCreditsAmount}
            requireConsent={!hasAcceptedRefundPolicy}
            compact={false}
            disableWebSocketHandlers={true}
            initialProviderOverride={savedMethodProviderOverride}
            billingContext={context}
            {buyerAddress}
            on:orderCreated={(event) => { activeOrderId = event.detail.orderId; }}
            on:paymentStateChange={handlePaymentComplete}
            on:consentGiven={(event) => {
                if (!event.detail?.consented) return;
                hasAcceptedRefundPolicy = true;
                updateProfile({ has_accepted_refund_policy: true });
            }}
        />
    </div>
{/if}

<style>
    .loading-container {
        padding: var(--spacing-10);
        text-align: center;
    }

    .bank-transfer-container {
        display: flex;
        flex-direction: column;
        gap: 8px;
    }

    .back-btn {
        align-self: flex-start;
        background: none;
        border: none;
        color: var(--ds-color-text-accent);
        cursor: pointer;
        padding: 4px 0;
        font-size: var(--ds-font-size-s);
    }

    .payment-methods-container {
        width: 90%;
        padding: 0 10px;
    }

    .payment-methods-container h3 {
        margin-bottom: var(--spacing-8);
        font-size: var(--font-size-p);
        font-weight: 600;
    }

    .payment-methods-list {
        display: flex;
        flex-direction: column;
        gap: var(--spacing-6);
        margin-bottom: var(--spacing-8);
    }

    .payment-method-item {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: var(--spacing-8);
        background: var(--color-grey-10);
        border-radius: var(--radius-3);
        border: 2px solid transparent;
        transition: border-color var(--duration-normal);
    }

    .payment-method-item:hover {
        border-color: var(--color-grey-30);
    }

    .payment-method-info {
        display: flex;
        flex-direction: column;
        gap: var(--spacing-2);
        flex: 1;
    }

    .card-brand {
        font-weight: 600;
        font-size: var(--font-size-small);
        color: var(--color-grey-80);
    }

    .card-details {
        display: flex;
        gap: var(--spacing-6);
        font-size: var(--font-size-xs);
        color: var(--color-grey-60);
    }

    .card-number {
        font-family: monospace;
    }

    .add-payment-method-btn,
    .buy-now-btn {
        width: 100%;
        padding: var(--spacing-6) var(--spacing-12);
        margin-top: var(--spacing-8);
        border: none;
        border-radius: var(--radius-3);
        font-size: var(--font-size-small);
        font-weight: 600;
        cursor: pointer;
        transition: all var(--duration-normal);
    }

    .add-payment-method-btn {
        background: var(--color-grey-20);
        color: var(--color-grey-80);
    }

    .add-payment-method-btn:hover {
        background: var(--color-grey-30);
    }

    .buy-now-btn {
        background: var(--color-primary);
        color: white;
    }

    .buy-now-btn:hover:not(.disabled) {
        background: var(--color-primary-dark);
    }

    .buy-now-btn.disabled {
        opacity: 0.5;
        cursor: not-allowed;
    }

    .payment-container {
        /* Full width — the Payment component handles its own internal layout. */
        width: 100%;
        padding: 0;
    }

    @media (max-width: 480px) {
        .payment-methods-container {
            padding: 0 5px;
        }
    }

    /* Provider switch button — shown below saved-method list */
    .provider-switch-container {
        display: flex;
        justify-content: center;
        margin-top: var(--spacing-6);
    }

    .provider-switch-btn {
        background: none;
        border: none;
        padding: 0;
        font-size: var(--font-size-xs);
        color: var(--color-grey-60);
        cursor: pointer;
        text-decoration: underline;
        transition: color var(--duration-fast);
    }

    .provider-switch-btn:hover {
        color: var(--color-grey-80);
    }
</style>
