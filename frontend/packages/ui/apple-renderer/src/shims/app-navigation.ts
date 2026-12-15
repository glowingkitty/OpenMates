// Stand-in for SvelteKit's $app/navigation inside the Apple card renderer.
// Cards never navigate the web view; a navigation request becomes a bridge
// event that the native app handles (or ignores).
import { postBridgeEvent } from '../bridge';

export async function goto(url: string | URL): Promise<void> {
  postBridgeEvent({ type: 'navigate', url: String(url) });
}
export function replaceState(): void {}
export function pushState(): void {}
export async function invalidate(): Promise<void> {}
export async function invalidateAll(): Promise<void> {}
export async function preloadData(): Promise<void> {}
export async function preloadCode(): Promise<void> {}
export function beforeNavigate(): void {}
export function afterNavigate(): void {}
export function onNavigate(): void {}
export function disableScrollHandling(): void {}
