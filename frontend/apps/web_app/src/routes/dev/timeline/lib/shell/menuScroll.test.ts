// contract-test-file: tooling
/** An open menu stays when the chat scrolls by itself, and closes when the person scrolls. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { watchMenuScroll, type MenuScroll } from './menuScroll';

let page: EventTarget;
let time: number;
let watch: MenuScroll;
const say = (name: string, more: object = {}): boolean => page.dispatchEvent(Object.assign(new Event(name), more));

beforeEach(() => {
	vi.useFakeTimers();
	page = new EventTarget();
	time = 5_000;
	watch = watchMenuScroll(page, () => time);
	watch.opened();
});
afterEach(() => {
	watch.stop();
	vi.useRealTimers();
});

it('knows a scroll of the chat itself, and only while it happens', () => {
	expect(watch.bySelf()).toBe(false);
	say('scroll');
	expect(watch.bySelf()).toBe(true);
	vi.runAllTimers();
	expect(watch.bySelf(), 'a later press beside the menu closes it').toBe(false);
});

it.each([['wheel', {}], ['touchmove', {}], ['keydown', { key: 'PageDown' }]])('counts %s as the person', (name, more) => {
	say(name, more);
	time += 300;
	say('scroll');
	expect(watch.bySelf()).toBe(false);
});

it('does not take another key or an old scroll for the person', () => {
	say('keydown', { key: 'Enter' });
	say('scroll');
	expect(watch.bySelf()).toBe(true);
	say('wheel');
	time += 1_500;
	say('scroll');
	expect(watch.bySelf()).toBe(true);
});

it('starts anew with each menu, and hears nothing after its end', () => {
	say('wheel');
	watch.opened();
	say('scroll');
	expect(watch.bySelf()).toBe(true);
	vi.runAllTimers();
	watch.stop();
	say('scroll');
	expect(watch.bySelf()).toBe(false);
});
