/**
 * The words of the share sheet, in English and German (owner, 26 Dec 2026). The language is the
 * one the app is set to; every other language reads the English ones until they are translated.
 */
import type { ShareDuration } from '@openmates/ui/src/services/shareEncryption';

const en = {
	share: 'Share',
	shared: 'Shared',
	close: 'Close',
	back: 'Back',
	embed: 'Embed',
	chat: 'Chat',
	short: 'Short',
	detailed: 'Detailed',
	send: 'Send',
	sendAgain: 'Send again',
	copyLink: 'Copy link',
	linkCopied: 'Link copied',
	linkReady: 'The link is ready',
	saveImage: 'Save image',
	saveFile: 'Save file',
	making: 'Making the link …',
	validFor: 'The link works for',
	passwordRow: 'Password',
	passwordSet: 'Set',
	none: 'None',
	passwordHelp: 'Whoever opens the link has to enter it. Up to 10 characters.',
	done: 'Done',
	privateDetails: 'Private details',
	hidden: 'Hidden',
	shown: 'Shown',
	hiddenHelp: 'Names and other details that were hidden from the AI stay hidden.',
	shownHelp: 'Whoever opens the link sees them.',
	readAll: 'They can read all {n} messages. Your chat stays as it is.',
	readAllUnknown: 'They can read all messages. Your chat stays as it is.',
	oneMore: 'and 1 more message',
	more: 'and {n} more messages',
	madeWith: 'Made with OpenMates',
	scan: 'Or let them scan it. Tap to fill the screen',
	code: 'QR code of the link',
	fillScreen: 'Fill the screen with the code',
	changeOptions: 'Change options',
	stop: 'Stop sharing',
	stopping: 'Stopping …',
	stopped: 'Sharing is stopped. The link no longer opens.',
	replaces: 'You get a new link. The one you sent before stops working.',
	failed: 'The link could not be made. Nothing is shared.',
	failedUnclear: 'The link could not be made, and we could not check that nothing is shared. Please tap "Stop sharing".',
	stopFailed: 'Sharing could not be stopped. The link still opens. Please try again.',
	imageFailed: 'The image could not be made on this device.',
	fileFailed: 'The file could not be saved.',
	copyFailed: 'The link is ready, but it could not be copied. Tap "Send again".'
};

const de: typeof en = {
	share: 'Teilen',
	shared: 'Geteilt',
	close: 'Schließen',
	back: 'Zurück',
	embed: 'Embed',
	chat: 'Chat',
	short: 'Kurz',
	detailed: 'Ausführlich',
	send: 'Senden',
	sendAgain: 'Noch einmal senden',
	copyLink: 'Link kopieren',
	linkCopied: 'Link kopiert',
	linkReady: 'Der Link ist fertig',
	saveImage: 'Bild sichern',
	saveFile: 'Datei sichern',
	making: 'Link wird erstellt …',
	validFor: 'Der Link gilt',
	passwordRow: 'Passwort',
	passwordSet: 'Gesetzt',
	none: 'Keins',
	passwordHelp: 'Wer den Link öffnet, muss es eingeben. Höchstens 10 Zeichen.',
	done: 'Fertig',
	privateDetails: 'Private Angaben',
	hidden: 'Verborgen',
	shown: 'Sichtbar',
	hiddenHelp: 'Namen und andere Angaben, die vor der KI verborgen wurden, bleiben verborgen.',
	shownHelp: 'Wer den Link öffnet, sieht sie.',
	readAll: 'Alle {n} Nachrichten sind lesbar. Dein Chat bleibt, wie er ist.',
	readAllUnknown: 'Alle Nachrichten sind lesbar. Dein Chat bleibt, wie er ist.',
	oneMore: 'und 1 weitere Nachricht',
	more: 'und {n} weitere Nachrichten',
	madeWith: 'Erstellt mit OpenMates',
	scan: 'Oder lass den Code scannen. Tippen füllt den Bildschirm',
	code: 'QR-Code des Links',
	fillScreen: 'Den Bildschirm mit dem Code füllen',
	changeOptions: 'Optionen ändern',
	stop: 'Nicht mehr teilen',
	stopping: 'Wird beendet …',
	stopped: 'Nicht mehr geteilt. Der Link lässt sich nicht mehr öffnen.',
	replaces: 'Du bekommst einen neuen Link. Der bisherige gilt dann nicht mehr.',
	failed: 'Der Link konnte nicht erstellt werden. Es ist nichts geteilt.',
	failedUnclear: 'Der Link konnte nicht erstellt werden, und wir konnten nicht prüfen, dass nichts geteilt ist. Bitte tippe auf „Nicht mehr teilen“.',
	stopFailed: 'Das Teilen konnte nicht beendet werden. Der Link lässt sich noch öffnen. Bitte versuche es noch einmal.',
	imageFailed: 'Das Bild konnte auf diesem Gerät nicht erstellt werden.',
	fileFailed: 'Die Datei konnte nicht gesichert werden.',
	copyFailed: 'Der Link ist fertig, ließ sich aber nicht kopieren. Tippe auf „Noch einmal senden“.'
};

export type ShareWords = typeof en;

const isGerman = (language: string | null | undefined): boolean => /^de\b/i.test(language ?? '');

export const shareWords = (language: string | null | undefined): ShareWords => (isGerman(language) ? de : en);

/** How long a link can work, as the encryption of the links allows it. */
export const DURATIONS: ShareDuration[] = [0, 3600, 86400, 604800, 1209600, 2592000, 7776000];

const TIMES: Record<ShareDuration, [string, string]> = {
	0: ['No limit', 'Unbegrenzt'],
	60: ['1 minute', '1 Minute'],
	600: ['10 minutes', '10 Minuten'],
	3600: ['1 hour', '1 Stunde'],
	86400: ['1 day', '1 Tag'],
	604800: ['7 days', '7 Tage'],
	1209600: ['14 days', '14 Tage'],
	2592000: ['30 days', '30 Tage'],
	7776000: ['90 days', '90 Tage']
};

export const durationWords = (seconds: ShareDuration, language: string | null | undefined): string => TIMES[seconds][isGerman(language) ? 1 : 0];
