/** Where the summary was scrolled to, so "back" from an opened result returns to the same place. */
import type { Which } from './strings';

let place: { which: Which; top: number } | null = null;

export const keepPlace = (which: Which, top: number): void => void (place = { which, top });
export const placeOf = (which: Which): number => (place?.which === which ? place.top : 0);
export const forgetPlace = (): void => void (place = null);
