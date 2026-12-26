// figma-visual-proof: not-required. Not made from a Figma file; only the example sentence of the Figma skill names it.
/** The words on the pictures of the six real chats on the start page, taken from the answers of those chats. */
import type { InfoPicture } from '../timeline/lib/pictures/info/types';

interface PriceWords {
	plumber: [string, string];
	bike: InfoPicture;
	moon: InfoPicture;
	places: string;
	recipes: InfoPicture;
	icons: string;
	page: string;
}

const yesno = (lang: string, answer: string, reason: string) => ({ template: 'yesno', lang, answer, reason, emoji: '🚲' }) as InfoPicture;
const moon = (lang: string, about: string, answer: string, text: string) => ({ template: 'fact', lang, about, answer, text, emoji: '🌕' }) as InfoPicture;
const recipe = (lang: string, title: string, text: string, unit: string) => ({ template: 'recipe', lang, title, text, emoji: '🥗', time: { value: '20', unit, minutes: 20 }, parts: [] }) as InfoPicture;

const WORDS: Record<'en' | 'de', PriceWords> = {
	en: { plumber: ['Friendly email', 'Ready to send'], bike: yesno('en', 'Yes', 'Dry but windy, dress warm'), moon: moon('en', 'How far away the Moon is', '384,400 km', 'All planets would fit in between, one beside the other'), places: '20 places nearby', recipes: recipe('en', 'Thai chopped salad', 'With what is in the fridge', 'minutes'), icons: 'Icons for a sidebar', page: 'Picture in, web page out' },
	de: { plumber: ['Freundliche Mail', 'Fertig zum Senden'], bike: yesno('de', 'Ja', 'Trocken, aber windig: warm anziehen'), moon: moon('de', 'So weit weg ist der Mond', '384.400 km', 'Alle Planeten passen nebeneinander dazwischen'), places: '20 Orte in der Nähe', recipes: recipe('de', 'Thailändischer Salat', 'Mit dem, was im Kühlschrank ist', 'Minuten'), icons: 'Icons für eine Seitenleiste', page: 'Bild rein, Website raus' }
};
export const priceWords = (lang: 'en' | 'de'): PriceWords => WORDS[lang];
