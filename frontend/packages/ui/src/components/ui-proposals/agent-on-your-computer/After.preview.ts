/** Realistic fixture: a small website in a folder of a laptop, changed by an agent. */
const models = [
	{ group: 'Anthropic', name: 'Claude Haiku 5.5', price: '1 credit per 1000 tokens in · 200 out' },
	{ group: 'Anthropic', name: 'Claude Sonnet 5.6', price: '1 credit per 333 tokens in · 67 out' }
];

export default {
	models,
	agents: [
		{ name: 'Claude Code', place: 'garden-website on Studio laptop' },
		{ name: 'Codex', place: 'garden-website on Studio laptop' }
	],
	asked: 'Add an opening hours table to the contact page and run the tests',
	answer: 'The table is in contact.html, below the address. I would like to run the tests now.',
	command: 'npm test'
};

export const variants = { before: { agents: [] } };
