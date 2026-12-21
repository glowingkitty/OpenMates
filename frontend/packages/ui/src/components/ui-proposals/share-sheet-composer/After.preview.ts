/** Realistic fixture for the iOS Share sheet proposal (a link and a photo shared from Safari and Photos). */
export default {
	recentChats: [
		{ id: 'c1', title: 'Kitchen renovation budget' },
		{ id: 'c2', title: 'Trip to Lisbon in March' },
		{ id: 'c3', title: 'Spanish lessons' },
		{ id: 'c4', title: 'Tax return 2026' },
		{ id: 'c5', title: 'Birthday gift ideas for Anna' }
	],
	selectedId: 'new',
	link: {
		url: 'https://www.timeout.com/lisbon/restaurants/best-food-markets-in-lisbon',
		title: 'The best food markets in Lisbon',
		description: 'From Mercado da Ribeira to Campo de Ourique: where to eat and shop like a local.',
		image: '/store-examples/events-1.webp'
	},
	photo: { filename: 'IMG_4821.jpg', src: '/images/examples/group1.jpg' }
};
