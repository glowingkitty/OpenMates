/**
 * Texts of the website design in both website languages.
 * English is the approved wording of the drawing; newsletter and Apple beta texts keep their
 * canonical public sources (newsletterLocale, landingLocale).
 */
import type { IconName } from './icons';

export type SiteLanguage = 'en' | 'de';

export interface DayMoment {
  film: 'morn' | 'ask' | 'draw' | 'flow' | 'eve';
  icon: IconName;
  time: string;
  title: string;
  text: string;
  label: string;
  say?: string;
  points?: ReadonlyArray<{ icon: IconName; text: string }>;
}

const en = {
  open: 'Open the app', openMates: 'Open OpenMates', how: 'How it works', privacy: 'Privacy', news: 'News', home: 'OpenMates home',
  docs: 'Documentation', press: 'Press', terms: 'Terms', imprint: 'Imprint', footer: 'Footer', main: 'Main navigation', channels: 'OpenMates channels',
  language: 'Language', automatic: 'Automatic (browser)', openWebApp: 'Open web app', getApp: 'Get the app',
  hero: {
    title: 'AI that shows you its work', soonShort: 'Coming',
    text: 'Say what you need, all at once. OpenMates works on everything side by side, and each result appears as a picture on your timeline.',
    day: 'See a day with it', note: 'Private by design. Open source.', pay: 'Pay per use, no subscription',
    label: 'A call with three topics. Three cards appear on the timeline.',
  },
  morning: {
    film: 'morn', icon: 'cup', time: '7:30', title: 'Wake up to finished work',
    text: 'Your morning starts with the chats you worked on during the night. Later, the one question that is waiting for you will be there too.',
    label: 'The morning summary opens and is read aloud',
    points: [
      { icon: 'check', text: 'Results come first, in pictures' },
      { icon: 'check', text: 'It needs your permission before it changes your calendar or drafts a mail' },
    ],
  } as DayMoment,
  ask: {
    film: 'ask', icon: 'question', time: '10:00', title: 'It will ask when it needs you. Otherwise it keeps going.',
    text: 'A small sign on the card will tell you. Open it, and you will see what is missing, why it matters, and how to solve it with one tap.',
    label: 'A question about a missing receipt, answered with a photo',
    say: '“I can’t find one receipt. Without it, you would lose about 25 € of your refund.”',
  } as DayMoment,
  draw: {
    film: 'draw', icon: 'pen', time: '14:00', title: 'Point at it, instead of describing it',
    text: 'Draw on any result and say what should change. Your drawing goes along with your words.',
    label: 'A red circle is drawn on a result, sent, and fades away', say: '“Make this one a photo of the sea.”',
  } as DayMoment,
  gallery: {
    title: 'Everything becomes something you can see',
    text: 'Websites, letters, slides, lessons. You recognise your work at a glance, without reading through chats.',
    items: { bakery: 'A website for a bakery', lease: 'A lease, checked', moon: 'A question, answered', words: 'Fifteen new words', slide: 'Slides for a talk', chart: 'Numbers, explained', pasta: 'Dinner for Friday', logos: 'Ideas for a logo' },
  },
  flow: {
    film: 'flow', icon: 'flow', time: '16:00', title: 'Let the regular things run on their own',
    text: 'You will build a workflow by saying what should happen. Fixed steps stay exact, and AI only helps where something has to be judged.',
    label: 'A workflow is changed by voice',
    points: [
      { icon: 'cal', text: 'Start at a time, or when something happens' },
      { icon: 'flow', text: 'Decide what happens next, with simple checks' },
      { icon: 'chat', text: 'Get the result as a chat, where you can ask further' },
    ],
  } as DayMoment,
  evening: {
    film: 'eve', icon: 'moon', time: '21:00', title: 'Then close the day',
    text: 'See what you got done. From 22:30, quiet hours will begin: the work goes on, but nothing will call for you until morning.',
    label: 'The day is summed up, then quiet hours begin and the moon rises',
  } as DayMoment,
  facts: {
    title: 'Your life stays yours',
    items: [
      { icon: 'lock', title: 'Encrypted before it is stored', text: 'Your chats are encrypted on your device first. To answer you, our server reads your message in memory. It keeps your last 3 chats for up to 72 hours in a form it can open.' },
      { icon: 'code', title: 'Open source', text: 'Everyone can read the code and check what it does. You can also run OpenMates on your own server.' },
      { icon: 'flow', title: 'Not tied to one AI company', text: 'OpenMates picks a suitable model for each task. You can choose one yourself at any time.' },
    ] as ReadonlyArray<{ icon: IconName; title: string; text: string }>,
  },
  devices: {
    title: 'The same timeline on every device',
    text: 'In your browser today. Apps for iPhone, iPad and Mac are being tested. For developers, there is a command line and a JavaScript and Python kit.',
    laptop: 'OpenMates on a laptop', phone: 'OpenMates on a phone',
  },
  prices: {
    title: 'Pay per use', text: 'No subscription. This is what real chats cost.',
    questions: { plumber: 'Write to a plumber', bike: 'Bike tomorrow?', places: 'Where can I work tonight?', recipes: 'Cook what is in my fridge', icons: 'Find icons for my app', page: 'Turn a picture into a web page' },
    cents: 'cents', note: (credits: string, euro: number, small: string, smallEuro: number) => `Tap one to open the real chat. In cents with ${credits} credits for ${euro} €, in the EU. Smallest pack: ${small} credits for ${smallEuro} €.`,
    all: 'See all apps and prices',
  },
  events: 'Meet us at the next events',
  end: 'What should be done by tomorrow morning?',
  list: {
    title: 'What is new', forPress: 'For the press', show: 'Show',
    kinds: { all: 'Everything', release: 'Releases', blog: 'Blog', social: 'Social media', press: 'In the press' },
    kind: { release: 'Release', blog: 'Blog', social: 'Social media', press: 'In the press' },
    to: 'to',
  },
  newsletter: { title: 'Get news by email', text: 'One mail when something new is worth your time.' },
  article: {
    toc: 'In this text', next: 'Read next', more: 'More releases', founder: 'Marco, creator of OpenMates', marco: 'Marco', role: 'Creator of OpenMates',
    newsroom: 'OpenMates newsroom, Berlin, Germany', pressText: 'Pictures, logos and facts, or a direct answer to your question.', kit: 'Press kit', byMail: 'Get news by email',
    profile: 'Open Marco’s LinkedIn profile', moreNews: 'More news',
  },
};

export type SiteCopy = typeof en;

const de: SiteCopy = {
  open: 'App öffnen', openMates: 'OpenMates öffnen', how: 'So funktioniert es', privacy: 'Datenschutz', news: 'News', home: 'OpenMates Startseite',
  docs: 'Dokumentation', press: 'Presse', terms: 'AGB', imprint: 'Impressum', footer: 'Fußzeile', main: 'Hauptnavigation', channels: 'OpenMates-Kanäle',
  language: 'Sprache', automatic: 'Automatisch (Browser)', openWebApp: 'Web-App öffnen', getApp: 'App holen',
  hero: {
    title: 'KI, die dir ihre Arbeit zeigt', soonShort: 'Kommt bald',
    text: 'Sag alles auf einmal, was du brauchst. OpenMates arbeitet an allem nebeneinander, und jedes Ergebnis erscheint als Bild auf deiner Zeitleiste.',
    day: 'Einen Tag damit ansehen', note: 'Privat von Grund auf. Open Source.', pay: 'Zahle pro Nutzung, ohne Abo',
    label: 'Ein Gespräch mit drei Themen. Drei Karten erscheinen auf der Zeitleiste.',
  },
  morning: {
    film: 'morn', icon: 'cup', time: '7:30', title: 'Aufwachen, und die Arbeit ist fertig',
    text: 'Dein Morgen beginnt mit den Chats, an denen du nachts gearbeitet hast. Später kommt auch die eine Frage dazu, die auf dich wartet.',
    label: 'Die Zusammenfassung am Morgen öffnet sich und wird vorgelesen',
    points: [
      { icon: 'check', text: 'Ergebnisse zuerst, in Bildern' },
      { icon: 'check', text: 'Es braucht deine Erlaubnis, bevor es deinen Kalender ändert oder eine Mail entwirft' },
    ],
  },
  ask: {
    film: 'ask', icon: 'question', time: '10:00', title: 'Es fragt, wenn es dich braucht. Sonst macht es weiter.',
    text: 'Ein kleines Zeichen auf der Karte wird es dir sagen. Öffne sie, und du siehst, was fehlt, warum es wichtig ist und wie du es mit einem Tippen löst.',
    label: 'Eine Frage zu einem fehlenden Beleg, mit einem Foto beantwortet',
    say: '„Ich finde einen Beleg nicht. Ohne ihn würdest du etwa 25 € deiner Erstattung verlieren.“',
  },
  draw: {
    film: 'draw', icon: 'pen', time: '14:00', title: 'Zeig darauf, statt es zu beschreiben',
    text: 'Zeichne auf ein Ergebnis und sag, was anders werden soll. Deine Zeichnung geht mit deinen Worten mit.',
    label: 'Ein roter Kreis wird auf ein Ergebnis gezeichnet, gesendet und verblasst', say: '„Nimm hier ein Foto vom Meer.“',
  },
  gallery: {
    title: 'Alles wird zu etwas, das du sehen kannst',
    text: 'Websites, Briefe, Folien, Lektionen. Du erkennst deine Arbeit auf einen Blick, ohne Chats durchzulesen.',
    items: { bakery: 'Eine Website für eine Bäckerei', lease: 'Ein Mietvertrag, geprüft', moon: 'Eine Frage, beantwortet', words: 'Fünfzehn neue Wörter', slide: 'Folien für einen Vortrag', chart: 'Zahlen, erklärt', pasta: 'Abendessen für Freitag', logos: 'Ideen für ein Logo' },
  },
  flow: {
    film: 'flow', icon: 'flow', time: '16:00', title: 'Lass Regelmäßiges von selbst laufen',
    text: 'Du wirst einen Workflow bauen, indem du sagst, was passieren soll. Feste Schritte bleiben exakt, und KI hilft nur dort, wo etwas beurteilt werden muss.',
    label: 'Ein Workflow wird mit der Stimme geändert',
    points: [
      { icon: 'cal', text: 'Startet zu einer Uhrzeit oder wenn etwas passiert' },
      { icon: 'flow', text: 'Entscheide mit einfachen Prüfungen, was als Nächstes passiert' },
      { icon: 'chat', text: 'Du bekommst das Ergebnis als Chat und kannst weiterfragen' },
    ],
  },
  evening: {
    film: 'eve', icon: 'moon', time: '21:00', title: 'Dann schließ den Tag ab',
    text: 'Sieh, was du geschafft hast. Ab 22:30 Uhr wird die Ruhezeit beginnen: Die Arbeit geht weiter, aber bis zum Morgen wird sich nichts bei dir melden.',
    label: 'Der Tag wird zusammengefasst, dann beginnt die Ruhezeit und der Mond geht auf',
  },
  facts: {
    title: 'Dein Leben bleibt deins',
    items: [
      { icon: 'lock', title: 'Verschlüsselt, bevor es gespeichert wird', text: 'Deine Chats werden zuerst auf deinem Gerät verschlüsselt. Um dir zu antworten, liest unser Server deine Nachricht im Arbeitsspeicher. Deine letzten 3 Chats behält er bis zu 72 Stunden in einer Form, die er öffnen kann.' },
      { icon: 'code', title: 'Open Source', text: 'Jeder Mensch kann den Code lesen und prüfen, was er tut. Du kannst OpenMates auch auf deinem eigenen Server betreiben.' },
      { icon: 'flow', title: 'Nicht an eine KI-Firma gebunden', text: 'OpenMates wählt für jede Aufgabe ein passendes Modell. Du kannst jederzeit selbst eines wählen.' },
    ],
  },
  devices: {
    title: 'Dieselbe Zeitleiste auf jedem Gerät',
    text: 'Heute in deinem Browser. Apps für iPhone, iPad und Mac werden getestet. Zum Entwickeln gibt es eine Kommandozeile und ein Kit für JavaScript und Python.',
    laptop: 'OpenMates auf einem Laptop', phone: 'OpenMates auf einem Telefon',
  },
  prices: {
    title: 'Zahle pro Nutzung', text: 'Kein Abo. So viel kosten echte Chats.',
    questions: { plumber: 'Schreib einem Klempner', bike: 'Morgen mit dem Rad?', places: 'Wo kann ich heute Abend arbeiten?', recipes: 'Koch, was im Kühlschrank ist', icons: 'Finde Icons für meine App', page: 'Mach aus einem Bild eine Website' },
    cents: 'Cent', note: (credits, euro, small, smallEuro) => `Tippe auf eines, um den echten Chat zu öffnen. In Cent bei ${credits} Credits für ${euro} €, in der EU. Kleinstes Paket: ${small} Credits für ${smallEuro} €.`,
    all: 'Alle Apps und Preise ansehen',
  },
  events: 'Triff uns bei den nächsten Veranstaltungen',
  end: 'Was soll bis morgen früh fertig sein?',
  list: {
    title: 'Was ist neu', forPress: 'Für die Presse', show: 'Anzeigen',
    kinds: { all: 'Alles', release: 'Releases', blog: 'Blog', social: 'Social Media', press: 'In der Presse' },
    kind: { release: 'Release', blog: 'Blog', social: 'Social Media', press: 'In der Presse' },
    to: 'bis',
  },
  newsletter: { title: 'News per E-Mail', text: 'Eine Mail, wenn etwas Neues deine Zeit wert ist.' },
  article: {
    toc: 'In diesem Text', next: 'Weiterlesen', more: 'Weitere Releases', founder: 'Marco, Gründer von OpenMates', marco: 'Marco', role: 'Gründer von OpenMates',
    newsroom: 'OpenMates Newsroom, Berlin', pressText: 'Bilder, Logos und Fakten, oder eine direkte Antwort auf deine Frage.', kit: 'Pressemappe', byMail: 'News per E-Mail',
    profile: 'Marcos LinkedIn-Profil öffnen', moreNews: 'Weitere News',
  },
};

export const siteCopy: Record<SiteLanguage, SiteCopy> = { en, de };
