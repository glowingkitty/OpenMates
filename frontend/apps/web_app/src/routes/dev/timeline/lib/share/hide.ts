/** Takes the stand-ins of private details out of what is shared as a picture: neither the detail nor its technical name is seen. */
const STAND_IN = /\[[A-Z][A-Z0-9_]*_\d+(?:_[^\]\s]*)?\]/g;

export const hidePrivate = (text: string): string => text.replace(STAND_IN, '•••');
