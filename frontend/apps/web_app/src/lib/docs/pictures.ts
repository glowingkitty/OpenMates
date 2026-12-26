/**
 * The picture of each page: on its card in the overview, and larger on top of the page itself.
 * Only data; Art.svelte draws it with the shapes of the app.
 */
export type Picture =
	| { kind: 'bubble'; words: string; mark?: string; after?: string }
	| { kind: 'talk'; mine: string; answer: string }
	| { kind: 'code'; lines: string[] }
	| { kind: 'list'; items: { icon: string; words: string }[] }
	| { kind: 'way'; icons: string[] }
	| { kind: 'call'; words: string }
	| { kind: 'answer'; template: 'recipe' | 'yesno' }
	| { kind: 'answers' }
	| { kind: 'dots'; apps: { app: string; icon: string }[] }
	| { kind: 'number'; icon: string; big: string; small: string }
	| { kind: 'secret'; lines: string[] };

export const PICTURES: Record<string, Picture> = {
	'use/start': { kind: 'bubble', words: 'What can I cook today?' },
	'use/answers': { kind: 'answers' },
	'use/apps': { kind: 'dots', apps: [{ app: 'weather', icon: 'weather' }, { app: 'maps', icon: 'maps' }, { app: 'code', icon: 'coding' }, { app: 'calendar', icon: 'calendar' }, { app: 'images', icon: 'image' }, { app: 'nutrition', icon: 'nutrition' }] },
	'use/credits': { kind: 'number', icon: 'coins', big: '55 credits', small: 'Write to a plumber' },
	'use/bills': { kind: 'list', items: [{ icon: 'billing', words: 'Invoice' }, { icon: 'usage', words: 'Usage' }] },
	'use/calling': { kind: 'call', words: 'Go before ten, then it gets hot' },
	'use/files': { kind: 'list', items: [{ icon: 'image', words: 'Photo' }, { icon: 'pdf', words: 'Lease.pdf' }] },
	'use/projects': { kind: 'list', items: [{ icon: 'project', words: 'Learning' }, { icon: 'task', words: '3 tasks' }] },
	'use/workflows': { kind: 'way', icons: ['time', 'weather', 'mail'] },
	'use/find': { kind: 'list', items: [{ icon: 'search', words: 'pasta' }] },
	'use/share': { kind: 'way', icons: ['chat', 'share', 'user'] },
	'use/private': { kind: 'list', items: [{ icon: 'anonym', words: 'Incognito' }, { icon: 'hidden', words: 'Hidden' }] },
	'use/memories': { kind: 'bubble', words: 'I do not like coriander.' },
	'use/yourdata': { kind: 'way', icons: ['user', 'download', 'files'] },
	'use/devices': { kind: 'way', icons: ['phone', 'laptop', 'desktop'] },
	'use/help': { kind: 'list', items: [{ icon: 'bug', words: 'Report an issue' }] },
	'how/message': { kind: 'bubble', words: 'Tell', mark: '[EMAIL_1_.de]' },
	'how/call': { kind: 'call', words: 'Go before ten, then it gets hot' },
	'how/pictures': { kind: 'answer', template: 'recipe' },
	'how/encryption': { kind: 'secret', lines: ['q7Vx0nK2', 'f9ZpL4sW'] },
	'how/privatedetails': { kind: 'list', items: [{ icon: 'phone', words: '0151 23…' }, { icon: 'mail', words: 'anna@…' }] },
	'how/sync': { kind: 'way', icons: ['phone', 'reload', 'laptop'] },
	'how/models': { kind: 'way', icons: ['chat', 'ai', 'check'] },
	'how/safety': { kind: 'way', icons: ['ai', 'safety', 'user'] },
	'how/servers': { kind: 'way', icons: ['phone', 'lock', 'server'] },
	'dev/first': { kind: 'code', lines: ['web.*search*()', 'maps.*search*()'] },
	'dev/skills': { kind: 'dots', apps: [{ app: 'web', icon: 'web' }, { app: 'news', icon: 'news' }, { app: 'events', icon: 'event' }, { app: 'math', icon: 'math' }, { app: 'videos', icon: 'videos' }, { app: 'design', icon: 'design' }] },
	'dev/js': { kind: 'code', lines: ['npm install', '*openmates*'] },
	'dev/python': { kind: 'code', lines: ['pip install', '*openmates*'] },
	'dev/rest': { kind: 'code', lines: ['*POST* /v1/apps', '*200* OK'] },
	'dev/terminal': { kind: 'code', lines: ['*$* openmates'] },
	'dev/keys': { kind: 'secret', lines: ['sk-api-••••', '••••••••'] },
	'dev/webhooks': { kind: 'way', icons: ['web', 'open', 'chat'] },
	'dev/build': { kind: 'way', icons: ['coding', 'check', 'server'] },
	'own/install': { kind: 'code', lines: ['*$* openmates', 'server install'] },
	'own/aikeys': { kind: 'way', icons: ['server', 'select', 'ai'] },
	'own/localai': { kind: 'way', icons: ['server', 'home', 'ai'] },
	'own/update': { kind: 'way', icons: ['cloud', 'download', 'server'] },
	'own/online': { kind: 'way', icons: ['server', 'web', 'phone'] },
	'own/harden': { kind: 'way', icons: ['lock', 'server', 'safety'] },
	'own/adddata': { kind: 'way', icons: ['provider', 'plus', 'server'] },
	'own/fix': { kind: 'code', lines: ['*$* openmates', 'server status'] }
};

/** The moving picture on top of a page: scenes of two seconds each, over and over. */
export type Scene = { over?: string } & (
	| { kind: 'show'; name: string }
	| { kind: 'mine'; words: string }
	| { kind: 'keep' }
	| { kind: 'answer'; words: string; used?: string }
	| { kind: 'call'; words: string; app?: string }
);
export type Loop = { words: string; scenes: Scene[] };

const CALL: Loop = {
	words: 'In a call somebody asks when to go running. The weather is looked up and the answer is spoken.',
	scenes: [
		{ kind: 'call', over: 'You', words: 'When should I go running?' },
		{ kind: 'call', over: 'OpenMates', words: 'Looking at the weather', app: 'weather' },
		{ kind: 'call', over: 'OpenMates', words: 'Go before ten, then it gets hot' }
	]
};

export const LOOPS: Record<string, Loop> = {
	'how/privatedetails': {
		words: 'An email address is found while you type, a placeholder is sent, and you see the address again.',
		scenes: [
			{ kind: 'show', name: 'input' },
			{ kind: 'show', over: 'OpenMates gets', name: 'placeholder' },
			{ kind: 'show', over: 'You see', name: 'mail' }
		]
	},
	'use/memories': {
		words: 'Somebody saves that they do not like coriander. A week later the recipe comes without it.',
		scenes: [
			{ kind: 'mine', words: 'I do not like coriander.' },
			{ kind: 'keep' },
			{ kind: 'mine', over: 'A week later', words: 'What can I cook?' },
			{ kind: 'answer', words: 'Thai salad with mint. No coriander.', used: 'Included memory' }
		]
	},
	'use/calling': CALL,
	'how/call': CALL
};
