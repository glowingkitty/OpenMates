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
    title: 'AI team mates that show you their work',
    text: 'Say what you need, all at once. OpenMates works on everything side by side, and each result appears as a picture on your timeline.',
    day: 'See a day with it', note: 'Private by design. Open source. Pay for what you use.',
    label: 'A call with three topics. Three cards appear on the timeline.',
  },
  morning: {
    film: 'morn', icon: 'cup', time: '7:30', title: 'Wake up to finished work',
    text: 'Your morning starts with what got done overnight, and the one question that is waiting for you.',
    label: 'The morning summary opens and is read aloud',
    points: [
      { icon: 'check', text: 'Results come first, in pictures' },
      { icon: 'check', text: '“Done” means it was checked' },
      { icon: 'check', text: 'Nothing is sent, bought or deleted without your yes' },
    ],
  } as DayMoment,
  ask: {
    film: 'ask', icon: 'question', time: '10:00', title: 'It asks when it needs you. Otherwise it keeps going.',
    text: 'A small sign on the card tells you. Open it, and you see what is missing, why it matters, and how to solve it with one tap.',
    label: 'A question about a missing receipt, answered with a photo',
    say: '“I can’t find one train receipt. Without it, you would lose about 25 € of your refund.”',
  } as DayMoment,
  draw: {
    film: 'draw', icon: 'pen', time: '14:00', title: 'Point at it, instead of describing it',
    text: 'Draw on any result and say what should change. Your drawing goes along with your words.',
    label: 'A red circle is drawn on a result, sent, and fades away', say: '“Make this one a photo of the sea.”',
  } as DayMoment,
  gallery: {
    title: 'Everything becomes something you can see',
    text: 'Websites, letters, trips, lessons. You recognise your work at a glance, without reading through chats.',
    items: { bakery: 'A website for a bakery', lease: 'A lease, checked', sights: 'A trip, planned', words: 'Fifteen new words', slide: 'Slides for a talk', chart: 'Numbers, explained', pasta: 'Dinner for Friday', logos: 'Ideas for a logo' },
  },
  flow: {
    film: 'flow', icon: 'flow', time: '16:00', title: 'Let the regular things run on their own',
    text: 'Build a workflow by saying what should happen. Fixed steps stay exact, and AI only helps where something has to be judged.',
    label: 'A workflow is changed by voice',
    points: [
      { icon: 'cal', text: 'Start at a time, or when something happens' },
      { icon: 'flow', text: 'Decide what happens next, with simple checks' },
      { icon: 'chat', text: 'Get the result as a chat, where you can ask further' },
    ],
  } as DayMoment,
  evening: {
    film: 'eve', icon: 'moon', time: '21:00', title: 'Then close the day',
    text: 'See what you got done. At 22:30, quiet hours begin: the work goes on, but nothing calls for you until morning.',
    label: 'The day is summed up, then quiet hours begin and the moon rises',
  } as DayMoment,
  facts: {
    title: 'Your life stays yours',
    items: [
      { icon: 'lock', title: 'Encrypted before it is stored', text: 'Your chats are encrypted on your device first. To answer you, our server reads only what it needs, in memory, and does not write it to disk.' },
      { icon: 'code', title: 'Open source', text: 'Everyone can read the code and check what it does. You can also run OpenMates on your own server.' },
      { icon: 'flow', title: 'Not tied to one AI company', text: 'OpenMates picks a suitable model for each task. You can choose one yourself at any time.' },
      { icon: 'euro', title: 'Pay for what you use', text: 'You use credits. No monthly plan is required.' },
    ] as ReadonlyArray<{ icon: IconName; title: string; text: string }>,
  },
  devices: {
    title: 'The same timeline on every device',
    text: 'In your browser today. Apps for iPhone, iPad and Mac are being tested. For developers, there is a command line and a JavaScript and Python kit.',
    laptop: 'OpenMates on a laptop', phone: 'OpenMates on a phone',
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
    title: 'KI im Team, die dir ihre Arbeit zeigt',
    text: 'Sag alles auf einmal, was du brauchst. OpenMates arbeitet an allem nebeneinander, und jedes Ergebnis erscheint als Bild auf deiner Zeitleiste.',
    day: 'Einen Tag damit ansehen', note: 'Privat von Grund auf. Open Source. Du zahlst, was du nutzt.',
    label: 'Ein Gespräch mit drei Themen. Drei Karten erscheinen auf der Zeitleiste.',
  },
  morning: {
    film: 'morn', icon: 'cup', time: '7:30', title: 'Aufwachen, und die Arbeit ist fertig',
    text: 'Dein Morgen beginnt mit dem, was über Nacht fertig wurde, und der einen Frage, die auf dich wartet.',
    label: 'Die Zusammenfassung am Morgen öffnet sich und wird vorgelesen',
    points: [
      { icon: 'check', text: 'Ergebnisse zuerst, in Bildern' },
      { icon: 'check', text: '„Fertig“ heißt: Es wurde geprüft' },
      { icon: 'check', text: 'Ohne dein Ja wird nichts gesendet, gekauft oder gelöscht' },
    ],
  },
  ask: {
    film: 'ask', icon: 'question', time: '10:00', title: 'Es fragt, wenn es dich braucht. Sonst macht es weiter.',
    text: 'Ein kleines Zeichen auf der Karte sagt es dir. Öffne sie, und du siehst, was fehlt, warum es wichtig ist und wie du es mit einem Tippen löst.',
    label: 'Eine Frage zu einem fehlenden Beleg, mit einem Foto beantwortet',
    say: '„Ich finde einen Zugbeleg nicht. Ohne ihn würdest du etwa 25 € deiner Erstattung verlieren.“',
  },
  draw: {
    film: 'draw', icon: 'pen', time: '14:00', title: 'Zeig darauf, statt es zu beschreiben',
    text: 'Zeichne auf ein Ergebnis und sag, was anders werden soll. Deine Zeichnung geht mit deinen Worten mit.',
    label: 'Ein roter Kreis wird auf ein Ergebnis gezeichnet, gesendet und verblasst', say: '„Nimm hier ein Foto vom Meer.“',
  },
  gallery: {
    title: 'Alles wird zu etwas, das du sehen kannst',
    text: 'Websites, Briefe, Reisen, Lektionen. Du erkennst deine Arbeit auf einen Blick, ohne Chats durchzulesen.',
    items: { bakery: 'Eine Website für eine Bäckerei', lease: 'Ein Mietvertrag, geprüft', sights: 'Eine Reise, geplant', words: 'Fünfzehn neue Wörter', slide: 'Folien für einen Vortrag', chart: 'Zahlen, erklärt', pasta: 'Abendessen für Freitag', logos: 'Ideen für ein Logo' },
  },
  flow: {
    film: 'flow', icon: 'flow', time: '16:00', title: 'Lass Regelmäßiges von selbst laufen',
    text: 'Baue einen Workflow, indem du sagst, was passieren soll. Feste Schritte bleiben exakt, und KI hilft nur dort, wo etwas beurteilt werden muss.',
    label: 'Ein Workflow wird mit der Stimme geändert',
    points: [
      { icon: 'cal', text: 'Startet zu einer Uhrzeit oder wenn etwas passiert' },
      { icon: 'flow', text: 'Entscheide mit einfachen Prüfungen, was als Nächstes passiert' },
      { icon: 'chat', text: 'Du bekommst das Ergebnis als Chat und kannst weiterfragen' },
    ],
  },
  evening: {
    film: 'eve', icon: 'moon', time: '21:00', title: 'Dann schließ den Tag ab',
    text: 'Sieh, was du geschafft hast. Um 22:30 Uhr beginnt die Ruhezeit: Die Arbeit geht weiter, aber bis zum Morgen meldet sich nichts bei dir.',
    label: 'Der Tag wird zusammengefasst, dann beginnt die Ruhezeit und der Mond geht auf',
  },
  facts: {
    title: 'Dein Leben bleibt deins',
    items: [
      { icon: 'lock', title: 'Verschlüsselt, bevor es gespeichert wird', text: 'Deine Chats werden zuerst auf deinem Gerät verschlüsselt. Um dir zu antworten, liest unser Server nur, was er braucht, im Arbeitsspeicher, und schreibt es nicht auf die Festplatte.' },
      { icon: 'code', title: 'Open Source', text: 'Jeder Mensch kann den Code lesen und prüfen, was er tut. Du kannst OpenMates auch auf deinem eigenen Server betreiben.' },
      { icon: 'flow', title: 'Nicht an eine KI-Firma gebunden', text: 'OpenMates wählt für jede Aufgabe ein passendes Modell. Du kannst jederzeit selbst eines wählen.' },
      { icon: 'euro', title: 'Zahle, was du nutzt', text: 'Du nutzt Credits. Ein Monatsabo ist nicht nötig.' },
    ],
  },
  devices: {
    title: 'Dieselbe Zeitleiste auf jedem Gerät',
    text: 'Heute in deinem Browser. Apps für iPhone, iPad und Mac werden getestet. Zum Entwickeln gibt es eine Kommandozeile und ein Kit für JavaScript und Python.',
    laptop: 'OpenMates auf einem Laptop', phone: 'OpenMates auf einem Telefon',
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
