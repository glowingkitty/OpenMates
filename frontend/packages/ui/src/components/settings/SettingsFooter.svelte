<script lang="ts">
    import { text } from '@repo/ui';
    import { locale } from 'svelte-i18n';
    import { externalLinks, getPublicLegalUrl } from '../../config/links';
    import { getApiUrl } from '../../config/api';
    // Props using Svelte 5 runes
    // isSelfHosted: When true, hides the legal section (imprint, privacy, terms)
    // because the self-hosted edition is for personal/internal team use only.
    // For such use cases, legal documents (imprint, privacy policy, terms) are not required:
    // - No imprint: only required for commercial/public-facing websites
    // - No privacy policy: GDPR "household exemption" applies to personal/private use
    // - No terms of service: no third-party service relationship exists
    let { isSelfHosted = false }: { isSelfHosted?: boolean } = $props();
    
    /**
     * Get the API documentation URL.
     * Returns the API domain with /docs path appended.
     */
    function getApiDocsUrl(): string {
        return `${getApiUrl()}/docs`;
    }
    
    function getLegalUrl(slug: 'imprint' | 'privacy' | 'terms'): string {
        return getPublicLegalUrl(`/legal/${slug}?lang=${encodeURIComponent($locale || 'en')}`);
    }
</script>

<div class="submenu-section" data-testid="settings-footer">
    <!-- TODO Show again once docs are implemented -->
    <!-- <div class="submenu-group">
        <h3>{@html $text('common.docs')}</h3>
        <a 
            href={getWebsiteUrl('/docs/user-guide')} 
            class="submenu-link" 
            target="_blank" 
            rel="noopener noreferrer"
        >{@html $text('settings.user_guide')}</a>
        <a 
            href={getWebsiteUrl('/docs/api-docs')} 
            class="submenu-link" 
            target="_blank" 
            rel="noopener noreferrer"
        >{@html $text('settings.api_docs')}</a>
    </div> -->

    <!-- Events -->
    <div class="submenu-group">
        <h3>{$text('footer.sections.events')}</h3>
        <a
            href={externalLinks.luma}
            class="submenu-link"
            data-testid="settings-event-luma"
            target="_blank"
            rel="noopener noreferrer"
        >{$text('settings.luma')}</a>
        <a
            href={externalLinks.eventbrite}
            class="submenu-link"
            data-testid="settings-event-eventbrite"
            target="_blank"
            rel="noopener noreferrer"
        >{$text('settings.eventbrite')}</a>
        <a
            href={externalLinks.meetup}
            class="submenu-link"
            data-testid="settings-event-meetup"
            target="_blank"
            rel="noopener noreferrer"
        >{$text('settings.meetup')}</a>
    </div>

    <!-- For everyone -->
    <div class="submenu-group">
        <h3>{$text('footer.sections.for_everyone')}</h3>
        <a
            href={externalLinks.instagram}
            class="submenu-link"
            target="_blank"
            rel="noopener noreferrer"
        >{$text('settings.instagram')}</a>
        <a
            href={externalLinks.discord}
            class="submenu-link"
            target="_blank"
            rel="noopener noreferrer"
        >{$text('common.discord')}</a>
        <a
            href={externalLinks.bluesky}
            class="submenu-link"
            target="_blank"
            rel="noopener noreferrer"
        >{$text('settings.bluesky')}</a>
        <a
            href={externalLinks.mastodon}
            class="submenu-link"
            target="_blank"
            rel="noopener noreferrer"
        >{$text('settings.mastodon')}</a>
        <a
            href={externalLinks.pixelfed}
            class="submenu-link"
            target="_blank"
            rel="noopener noreferrer"
        >{$text('settings.pixelfed')}</a>
    </div>

    <!-- For developers -->
    <div class="submenu-group">
        <h3>{$text('footer.sections.for_developers')}</h3>
        <a
            href={getApiDocsUrl()}
            class="submenu-link"
            target="_blank"
            rel="noopener noreferrer"
        >{$text('settings.api_docs')}</a>
        <a
            href={externalLinks.github}
            class="submenu-link"
            target="_blank"
            rel="noopener noreferrer"
        >{$text('common.github')}</a>
        <a
            href={externalLinks.npmPackage}
            class="submenu-link"
            target="_blank"
            rel="noopener noreferrer"
        >{$text('settings.npm_package')}</a>
        <a
            href={externalLinks.pypiPackage}
            class="submenu-link"
            target="_blank"
            rel="noopener noreferrer"
        >{$text('settings.pypi_package')}</a>
        <a
            href={externalLinks.signal}
            class="submenu-link"
            target="_blank"
            rel="noopener noreferrer"
        >{$text('settings.signal')}</a>
    </div>

    <!-- Contact email -->
    <div class="submenu-group">
        <h3>{$text('common.contact')}</h3>
        <a
            href={externalLinks.email}
            class="submenu-link"
        >{$text('common.email')}</a>
    </div>

    <!-- Legal section: Only show for non-self-hosted instances -->
    <!-- Self-hosted edition is for personal/internal team use only, so legal docs aren't needed: -->
    <!-- - No imprint: only required for commercial/public-facing websites -->
    <!-- - No privacy policy: GDPR "household exemption" applies to personal/private use -->
    <!-- - No terms of service: no third-party service relationship exists -->
    {#if !isSelfHosted}
        <div class="submenu-group">
            <h3>{$text('common.legal')}</h3>
            <a 
                href={getLegalUrl('imprint')}
                class="submenu-link" 
                data-testid="settings-legal-imprint"
                target="_blank"
                rel="noopener noreferrer"
            >{$text('common.imprint')}</a>
            <a 
                href={getLegalUrl('privacy')}
                class="submenu-link" 
                data-testid="settings-legal-privacy"
                target="_blank"
                rel="noopener noreferrer"
            >{$text('common.privacy')}</a>
            <a 
                href={getLegalUrl('terms')}
                class="submenu-link" 
                data-testid="settings-legal-terms"
                target="_blank"
                rel="noopener noreferrer"
            >{$text('common.terms_and_conditions')}</a>
        </div>
    {/if}

    <div class="settings-test-message" data-testid="settings-test-message">
        Test message
    </div>
</div>

<style>
    .submenu-section {
        padding: 0 16px 16px;
        margin-top: 50px; /* Consistent 50px spacing from content above */
        position: relative; /* Ensure proper positioning in flex layout */
    }

    .submenu-group {
        margin-bottom: var(--spacing-8);
    }

    .submenu-group h3 {
        color: var(--color-grey-60);
        font-size: var(--font-size-small);
        font-weight: 600;
        margin: 6px 0;
    }

    .submenu-link {
        display: block;
        color: var(--color-grey-50);
        text-decoration: none;
        padding: 6px 0;
        font-size: var(--font-size-small);
        transition: color var(--duration-normal) var(--easing-default);
    }

    .submenu-link:hover {
        color: var(--color-primary);
    }

    .settings-test-message {
        font-size: var(--font-size-small);
        color: var(--color-grey-50);
        padding: 8px 0;
    }
</style>
