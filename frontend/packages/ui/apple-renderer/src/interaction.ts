// Taps and outgoing events for the Apple card renderer.
//
// The native transcript shows snapshots of the cards. A tap on a snapshot is
// replayed here at the same point on the live card, so carousel arrows, copy
// buttons, folder rows and "open fullscreen" run the web's own handlers. The
// web's fullscreen, copy and navigation side effects are forwarded to native.

import { postBridgeEvent } from './bridge';
import { ensureSlot, remeasure, settleStage, type RenderResult, type RenderSlotRequest } from './message';

export interface TapRequest extends RenderSlotRequest {
  x: number;
  y: number;
}

export interface TapResult {
  /** False when no element sits at the point (a tap on the card's margin). */
  hit: boolean;
  /** True when the tap changed the card, so native must take a new snapshot. */
  changed: boolean;
  result: RenderResult;
}

/** The web's fullscreen request events; each carries the embed in `detail`. */
const FULLSCREEN_EVENTS = [
  'embedfullscreen', 'imagefullscreen', 'pdffullscreen', 'pdfreadfullscreen',
  'pdfsearchfullscreen', 'recordingfullscreen', 'wikifullscreen',
] as const;

function stringField(source: Record<string, unknown> | undefined, key: string): string | null {
  const value = source?.[key];
  return typeof value === 'string' && value ? value : null;
}

export function forwardWebEvents(): void {
  for (const name of FULLSCREEN_EVENTS) {
    document.addEventListener(name, (event) => {
      const detail = ((event as CustomEvent).detail ?? {}) as Record<string, unknown>;
      const attrs = detail.attrs as Record<string, unknown> | undefined;
      postBridgeEvent({
        type: 'openFullscreen',
        event: name,
        embedId: stringField(detail, 'embedId') ?? stringField(attrs, 'id'),
        embedType: stringField(detail, 'embedType') ?? stringField(attrs, 'type'),
        focusChildEmbedId: stringField(detail, 'focusChildEmbedId'),
      });
    });
  }
  // The Projects folder tile opens its Project through the location hash on web;
  // native opens the Project, so forward it and restore the hash.
  window.addEventListener('hashchange', () => {
    const match = /^#project-id=([^&]+)/.exec(window.location.hash);
    if (!match) return;
    history.replaceState(null, '', window.location.pathname + window.location.search);
    postBridgeEvent({ type: 'openProject', projectId: decodeURIComponent(match[1]) });
  });
  // Clipboard writes go to the native pasteboard; the page has no clipboard access.
  const clipboard = {
    writeText: async (text: string) => postBridgeEvent({ type: 'copy', text }),
    write: async () => { throw new Error('rich clipboard writes are native in the Apple app'); },
    readText: async () => { throw new Error('clipboard reads are not available in the card renderer'); },
  };
  Object.defineProperty(navigator, 'clipboard', { value: clipboard, configurable: true });
}

function dispatchTap(target: Element, x: number, y: number): void {
  const init = { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, button: 0 };
  target.dispatchEvent(new PointerEvent('pointerdown', { ...init, pointerType: 'touch', isPrimary: true }));
  target.dispatchEvent(new MouseEvent('mousedown', init));
  target.dispatchEvent(new PointerEvent('pointerup', { ...init, pointerType: 'touch', isPrimary: true }));
  target.dispatchEvent(new MouseEvent('mouseup', init));
  if (target instanceof HTMLElement) target.click();
  else target.dispatchEvent(new MouseEvent('click', init));
}

export async function tap(request: TapRequest): Promise<TapResult> {
  await ensureSlot(request);
  const stage = document.getElementById('card-stage')!;
  // Snapshots show rows unclipped; lay the stage out the same way before hit testing.
  const before = await remeasure(request);
  const target = document.elementFromPoint(request.x, request.y);
  if (!target || !stage.contains(target) || target === stage) {
    return { hit: false, changed: false, result: before };
  }
  let mutations = 0;
  const observer = new MutationObserver((records) => { mutations += records.length; });
  observer.observe(stage, { subtree: true, childList: true, attributes: true, characterData: true });
  dispatchTap(target, request.x, request.y);
  await settleStage();
  observer.disconnect();
  const result = mutations ? await remeasure(request) : before;
  return { hit: true, changed: mutations > 0, result };
}
