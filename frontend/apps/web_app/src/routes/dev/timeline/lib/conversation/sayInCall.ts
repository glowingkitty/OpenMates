/**
 * Words typed into a running call. The call itself would send them as they are, so they go through
 * the check of every typed message first: the whole check on the device, repeated until it has
 * really finished, and then the comparison with the newest own entries that a message gets right
 * before it leaves. What it finds is hidden; what was hidden is not stored, so the call's text
 * shows the placeholder.
 */
import { redactTextForRouting } from '@openmates/ui/src/components/enter_message/handlers/sendHandlers';
import { filterWithFreshPersonalPrivacy, freshPersonalPrivacyForSend } from '@openmates/ui/src/services/preparedPrivacyForSend';
import { voiceCallController } from '@openmates/ui/src/services/voiceCall';
import { getActiveTeamContextSnapshot } from '@openmates/ui/src/stores/teamStore';
import { SettingsLoadingError, untilFinished } from '../input/checkAgain';
import { afresh, settingsReady, tellChecking } from '../input/settingsRest';
import { stopIfChanged } from './ready';

async function checked(words: string): Promise<string> {
	const safeWords = await redactTextForRouting(words);
	if (safeWords === null) throw new SettingsLoadingError();
	// As for every message: the server keeps the newest entries of a person, not those of a team.
	if (getActiveTeamContextSnapshot().teamId) return safeWords;
	return filterWithFreshPersonalPrivacy(safeWords, await freshPersonalPrivacyForSend(crypto.randomUUID())).content;
}

/**
 * False when the call does not take the words. Throws, with nothing sent, when the check cannot be
 * finished or when the account or team changed while it ran.
 */
export async function sayInCall(chatId: string, words: string, sameSender: () => boolean): Promise<boolean> {
	const told = tellChecking();
	let safeWords: string;
	try {
		safeWords = await untilFinished(() => checked(words), {
			ready: settingsReady,
			afresh,
			note: () => console.info('[timeline/conversation] the privacy check of words for the call did not finish')
		});
	} finally {
		told();
	}
	stopIfChanged(sameSender);
	return voiceCallController.submitText(chatId, safeWords);
}
