<script lang="ts">
    /**
     * API Documentation Page
     * 
     * Displays interactive OpenAPI documentation using Swagger UI.
     * - Reads the OpenAPI description from the API server
     * - "Authorize" takes an API key; only the part before the dot is ever sent
     * - Swagger UI is served by this app, no other server is asked for it
     * 
     * This page replaces the need for api.openmates.org/docs
     */
    import { onMount } from 'svelte';
    import { browser } from '$app/environment';
    import { getApiUrl } from '@openmates/ui/src/config/api';
    import swaggerScript from 'swagger-ui-dist/swagger-ui-bundle.js?url';
    import swaggerStyles from 'swagger-ui-dist/swagger-ui.css?url';
    
    // State
    let swaggerContainer: HTMLDivElement | null = $state(null);
    let isLoading = $state(true);
    let error = $state<string | null>(null);
    
    // Get API base URL
    const apiBaseUrl = getApiUrl();
    
    /** A key is "bearer.secret": the part after the dot opens saved chats and never leaves the device. */
    function withoutSecret(value: string): string {
        return value.split('.')[0];
    }

    /**
     * Initialize Swagger UI
     */
    async function initSwaggerUI() {
        if (!browser || !swaggerContainer) return;
        
        isLoading = true;
        error = null;
        
        // Set a timeout to prevent infinite loading
        const loadTimeout = setTimeout(() => {
            if (isLoading) {
                console.warn('[API Docs] Swagger UI load timeout - showing error');
                error = 'API documentation is taking too long to load. The API server may be unavailable.';
                isLoading = false;
            }
        }, 15000); // 15 second timeout
        
        try {
            // First, verify the OpenAPI spec is accessible
            console.log('[API Docs] Fetching OpenAPI spec from:', `${apiBaseUrl}/openapi.json`);
            const specResponse = await fetch(`${apiBaseUrl}/openapi.json`, {
                method: 'GET',
                headers: { 'Accept': 'application/json' }
            }).catch(err => {
                console.error('[API Docs] Failed to fetch OpenAPI spec:', err);
                return null;
            });
            
            if (!specResponse || !specResponse.ok) {
                clearTimeout(loadTimeout);
                error = `Cannot connect to API server at ${apiBaseUrl}. Make sure the backend is running.`;
                isLoading = false;
                return;
            }
            
            // Load Swagger UI only when this page is open
            const SwaggerUIBundle = await loadSwaggerUIBundle();
            
            // Clear previous instance
            swaggerContainer.innerHTML = '';
            
            // Initialize Swagger UI
            SwaggerUIBundle({
                url: `${apiBaseUrl}/openapi.json`,
                dom_id: '#swagger-container',
                deepLinking: true,
                presets: [
                    SwaggerUIBundle.presets.apis,
                    SwaggerUIBundle.SwaggerUIStandalonePreset
                ],
                plugins: [
                    SwaggerUIBundle.plugins.DownloadUrl
                ],
                layout: 'BaseLayout',
                onComplete: () => {
                    clearTimeout(loadTimeout);
                    console.log('[API Docs] Swagger UI loaded successfully');
                    isLoading = false;
                },
                requestInterceptor: (req: RequestWithHeaders) => {
                    const given = req.headers['Authorization'];
                    if (given) req.headers['Authorization'] = withoutSecret(given);
                    return req;
                }
            });
        } catch (err) {
            clearTimeout(loadTimeout);
            console.error('[API Docs] Failed to load Swagger UI:', err);
            error = 'Failed to load API documentation. Please try again.';
            isLoading = false;
        }
    }
    
    /**
     * Load the Swagger UI bundle that is shipped with this app
     */
    async function loadSwaggerUIBundle(): Promise<SwaggerUIBundleType> {
        // Check if already loaded
        if ((window as WindowWithSwagger).SwaggerUIBundle) {
            return (window as WindowWithSwagger).SwaggerUIBundle!;
        }
        
        // Load CSS
        const cssLink = document.createElement('link');
        cssLink.rel = 'stylesheet';
        cssLink.href = swaggerStyles;
        document.head.appendChild(cssLink);
        
        // Load JS
        return new Promise((resolve, reject) => {
            const script = document.createElement('script');
            script.src = swaggerScript;
            script.onload = () => {
                const bundle = (window as WindowWithSwagger).SwaggerUIBundle;
                if (bundle) {
                    resolve(bundle);
                } else {
                    reject(new Error('SwaggerUIBundle not found after loading script'));
                }
            };
            script.onerror = () => reject(new Error('Failed to load Swagger UI script'));
            document.head.appendChild(script);
        });
    }
    
    // Initialize on mount
    onMount(() => {
        initSwaggerUI();
    });
    
    // Type definitions
    interface SwaggerUIBundleType {
        (config: Record<string, unknown>): void;
        presets: {
            apis: unknown;
        };
        SwaggerUIStandalonePreset: unknown;
        plugins: {
            DownloadUrl: unknown;
        };
    }
    
    interface WindowWithSwagger extends Window {
        SwaggerUIBundle?: SwaggerUIBundleType;
    }
    
    interface RequestWithHeaders {
        headers: Record<string, string>;
    }
</script>

<svelte:head>
    <title>API Reference | OpenMates Docs</title>
    <meta name="description" content="OpenMates REST API documentation - interactive endpoint reference with try-it-out functionality" />
    <meta name="robots" content="index, follow" />
    <link rel="canonical" href="https://openmates.org/docs/api" />

    <!-- Open Graph -->
    <meta property="og:type" content="article" />
    <meta property="og:url" content="https://openmates.org/docs/api" />
    <meta property="og:title" content="API Reference | OpenMates Docs" />
    <meta property="og:description" content="OpenMates REST API documentation - interactive endpoint reference with try-it-out functionality" />
    <meta property="og:image" content="https://openmates.org/images/og-image.jpg" />
    <meta property="og:site_name" content="OpenMates" />

    <!-- Twitter Card -->
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:url" content="https://openmates.org/docs/api" />
    <meta name="twitter:title" content="API Reference | OpenMates Docs" />
    <meta name="twitter:description" content="OpenMates REST API documentation - interactive endpoint reference with try-it-out functionality" />
    <meta name="twitter:image" content="https://openmates.org/images/og-image.jpg" />
</svelte:head>

<div class="api-docs">
    <header class="api-header">
        <h1>API Reference</h1>
        <p class="api-description">
            Interactive documentation for the OpenMates REST API.
            <span class="auth-status">
                To send a request, choose Authorize and paste your API key up to the dot, not the part after it.
            </span>
        </p>
    </header>
    
    {#if error}
        <div class="error-message">
            <p>{error}</p>
            <button onclick={() => initSwaggerUI()}>Retry</button>
        </div>
    {/if}
    
    {#if isLoading}
        <div class="loading">
            <div class="spinner"></div>
            <p>Loading API documentation...</p>
        </div>
    {/if}
    
    <div 
        id="swagger-container" 
        class="swagger-container"
        bind:this={swaggerContainer}
        class:hidden={isLoading || !!error}
    ></div>
</div>

<style>
    .api-docs {
        max-width: 100%;
        min-height: calc(100vh - 200px);
        padding: 1.5rem;
        min-width: 0;
        overflow-x: hidden;
    }
    
    .api-header {
        padding: 1.5rem 0;
        margin-bottom: 1rem;
        border-bottom: 1px solid var(--color-grey-200, #e5e5e5);
    }
    
    .api-header h1 {
        font-size: 2rem;
        font-weight: 700;
        color: var(--color-grey-900, #111827);
        margin-bottom: 0.5rem;
    }
    
    .api-description {
        color: var(--color-grey-600, #4b5563);
        font-size: 1rem;
    }
    
    .auth-status {
        display: inline-block;
        margin-top: 0.5rem;
        padding: 0.25rem 0.75rem;
        background-color: var(--color-grey-100, #f3f4f6);
        border-radius: 9999px;
        font-size: 0.875rem;
    }
    
    .loading {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        padding: 4rem 2rem;
        color: var(--color-grey-500, #6b7280);
    }
    
    .spinner {
        width: 40px;
        height: 40px;
        border: 3px solid var(--color-grey-200, #e5e5e5);
        border-top-color: var(--color-primary, #3b82f6);
        border-radius: 50%;
        animation: spin 1s linear infinite;
        margin-bottom: 1rem;
    }
    
    @keyframes spin {
        to { transform: rotate(360deg); }
    }
    
    .error-message {
        text-align: center;
        padding: 2rem;
        background-color: var(--color-error-50, #fef2f2);
        border-radius: 0.5rem;
        margin-bottom: 1rem;
    }
    
    .error-message p {
        color: var(--color-error-700, #b91c1c);
        margin-bottom: 1rem;
    }
    
    .error-message button {
        padding: 0.5rem 1rem;
        background-color: var(--color-primary, #3b82f6);
        color: white;
        border: none;
        border-radius: 0.375rem;
        cursor: pointer;
    }
    
    .error-message button:hover {
        background-color: var(--color-primary-dark, #2563eb);
    }
    
    .swagger-container {
        /* Override Swagger UI default styles to match our theme */
    }
    
    .swagger-container.hidden {
        display: none;
    }
    
    /* Swagger UI theme overrides */
    :global(.swagger-ui) {
        font-family: inherit;
    }
    
    :global(.swagger-ui .topbar) {
        display: none;
    }
    
    :global(.swagger-ui .info) {
        margin-bottom: 2rem;
    }
    
    :global(.swagger-ui .info .title) {
        font-size: 1.5rem;
        color: var(--color-grey-900, #111827);
    }
    
    :global(.swagger-ui .opblock-tag) {
        font-size: 1.25rem;
        border-bottom: 1px solid var(--color-grey-200, #e5e5e5);
    }
    
    :global(.swagger-ui .opblock) {
        border-radius: 0.5rem;
        margin-bottom: 0.5rem;
    }
    
    :global(.swagger-ui .opblock .opblock-summary) {
        border-radius: 0.5rem;
    }
    
    :global(.swagger-ui .btn) {
        border-radius: 0.375rem;
    }
    
    :global(.swagger-ui .btn.execute) {
        background-color: var(--color-primary, #3b82f6);
        border-color: var(--color-primary, #3b82f6);
    }
    
    :global(.swagger-ui .btn.execute:hover) {
        background-color: var(--color-primary-dark, #2563eb);
    }
</style>
