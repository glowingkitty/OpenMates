import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

vi.mock('@repo/ui', async () => {
  const { readable } = await import('svelte/store');
  return { text: readable((key: string) => key) };
});
import SettingsAutoDeletion from '../SettingsAutoDeletion.svelte';

let mounted: ReturnType<typeof mount> | undefined;
afterEach(async () => {
  if (mounted) await unmount(mounted);
  mounted = undefined;
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const option = (name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('.period-option')].find((button) => button.textContent?.includes(name)) as HTMLButtonElement;

function open() {
  const openSettings = vi.fn();
  mounted = mount(SettingsAutoDeletion, {
    target: document.body,
    props: { activeSettingsView: 'privacy/auto-deletion/chats' },
    events: { openSettings },
  });
  flushSync();
  return openSettings;
}

describe('Auto deletion of chats', () => {
  // contract-test: supporting surface=gui.web assertions=settings-ui.timeline.honest-saving
  it('names every period by a text that exists', () => {
    open();
    const names = [...document.querySelectorAll('.period-label')].map((label) => label.textContent?.trim());
    expect(names).toHaveLength(8);
    for (const name of names) expect(name).toMatch(/^settings\.privacy\.auto_deletion\.period\.[a-z0-9_]+$/);
  });

  // contract-test: supporting surface=gui.web assertions=settings-ui.timeline.honest-saving
  it('says so and keeps the saved period when the save is refused', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status: 500 })));
    const openSettings = open();
    option('30_days').click();
    await vi.waitFor(() => expect(document.querySelector('[role="alert"]')).not.toBeNull());
    expect(option('period.never').classList.contains('selected')).toBe(true);
    expect(option('30_days').classList.contains('selected')).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(openSettings).not.toHaveBeenCalled();
  });

  // contract-test: supporting surface=gui.web assertions=settings-ui.timeline.honest-saving
  it('goes back to Privacy after a save', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status: 200 })));
    const openSettings = open();
    option('30_days').click();
    await vi.waitFor(() => expect(openSettings).toHaveBeenCalledOnce());
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(option('30_days').classList.contains('selected')).toBe(true);
  });
});
