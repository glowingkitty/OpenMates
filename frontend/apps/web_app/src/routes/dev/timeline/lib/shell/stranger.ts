/**
 * Whether this page was most likely opened by somebody who sees the first screen: nobody ever
 * signed in on this browser, and no question was asked without an account in this tab. Known at
 * the first drawing, before anything is loaded, so nothing has to move or vanish later. It only
 * decides what is drawn meanwhile; who may really enter is decided by mayVisit.ts.
 */
import { getLastAuthMethod } from '@openmates/ui/src/utils/lastAuthMethod';

/** As in anonymousChatKeyWrapping.ts, which would bring all of the encryption into the first drawing. */
export const GUEST_KEY = 'openmates_anonymous_chat_key';

export const isStranger = (): boolean => getLastAuthMethod() === null && !sessionStorage.getItem(GUEST_KEY);
