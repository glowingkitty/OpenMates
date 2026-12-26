/** Which answers have more to show than their own sentences. */
import type { CardPicture } from '../core/types';
import { answerPicture } from '../pictures/answer/answerPicture';

/** Drawn of sentences alone, or nothing at all: above the same sentences it would only say them twice. */
export const onlyWords = (p: CardPicture | undefined): boolean => !p?.url && (!p?.drawn || ['answer', 'text', 'quote', 'question'].includes(p.drawn.layout));

/** An answer without any embed (`words`: its text alone) has a picture when that holds a table, steps, a list, a number or code. */
export const wordsShow = (words: string): boolean => !onlyWords({ kind: 'text', drawn: answerPicture(words, '') });
