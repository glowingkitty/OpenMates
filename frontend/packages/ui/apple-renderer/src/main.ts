// Apple card renderer entry: the web app's own message cards, rendered inside
// the native app's shared WKWebView.
//
// The native app decrypts messages and embeds with its own keys, then calls
// `OMCards.layout()` with the decrypted message markdown and embed records.
// The web parser lays the reply out into cards exactly as the web chat does;
// `OMCards.render()` mounts one card through ReadOnlyMessage, waits until it
// has painted and returns its size plus a short accessibility text. The native
// side snapshots that rect and shows the image inside its own message bubble,
// so scrolling never runs web content. Fullscreen views are mounted live by
// `OMCards.openFullscreen()`.
//
// No keys, tokens or account network: the page is served from the app bundle
// by a custom URL scheme under a CSP that only allows that scheme and the
// image proxy cards already use.
//
// Design: docs/architecture/apple/web-card-renderer.md
// Native counterpart: apple/OpenMates/Sources/Features/Embeds/WebCards/

import '@fontsource-variable/lexend-deca';
import '../../src/styles/buttons.css';
import '../../src/styles/fields.css';
import '../../src/styles/cards.css';
import '../../src/styles/chat.css';
import '../../src/styles/mates.css';
import '../../src/styles/theme.css';
import '../../src/styles/fonts.css';
import '../../src/styles/icons.css';
import '../../src/styles/icon-urls.generated.css';
import '../../src/styles/markdown.css';
import '../../src/styles/animations.css';
import './renderer.css';

import { mount } from 'svelte';
import { waitLocale } from 'svelte-i18n';
import WebEmbedStyles from './WebEmbedStyles.svelte';
import { setRendererLanguage } from './i18nSetup';
import { postBridgeEvent } from './bridge';
import { layoutMessage, renderSlot, forgetMessage } from './message';
import { forwardWebEvents, tap } from './interaction';
import type { FullscreenRequest, FullscreenResult } from './fullscreen';

export interface ConfigureRequest {
  theme: 'light' | 'dark';
  locale: string;
}

let configured: ConfigureRequest | null = null;

async function configure(request: ConfigureRequest): Promise<void> {
  document.documentElement.setAttribute('data-theme', request.theme);
  document.documentElement.style.colorScheme = request.theme;
  if (!configured || configured.locale !== request.locale) {
    await setRendererLanguage(request.locale);
  }
  configured = request;
}

function requireConfigured<T extends unknown[], R>(fn: (...args: T) => R): (...args: T) => R {
  return (...args: T) => {
    if (!configured) throw new Error('OMCards.configure() must run first');
    return fn(...args);
  };
}

// Fullscreen code (2+ MB: docs editor, diagrams, PDF export) loads on first open.
async function openFullscreen(request: FullscreenRequest): Promise<FullscreenResult> {
  return (await import('./fullscreen')).openFullscreen(request);
}

async function closeFullscreen(): Promise<void> {
  return (await import('./fullscreen')).closeFullscreen();
}

forwardWebEvents();

mount(WebEmbedStyles, { target: document.head });

const api = {
  configure,
  layout: requireConfigured(layoutMessage),
  render: requireConfigured(renderSlot),
  tap: requireConfigured(tap),
  forget: forgetMessage,
  openFullscreen,
  closeFullscreen,
};
(window as unknown as { OMCards: typeof api }).OMCards = api;

void waitLocale('en').then(() => postBridgeEvent({ type: 'ready' }));
