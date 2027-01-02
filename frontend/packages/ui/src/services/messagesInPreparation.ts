/**
 * Messages this page has already saved on the device but not yet handed to the sender.
 *
 * The composer saves a message before its last check. The resend after a reconnect looks for exactly
 * such saved messages; without this it could send one before that check and a second time beside the
 * composer. The list lives in page memory only: after a reload every saved message is resent as before.
 */
const inPreparation = new Set<string>();

export function holdMessageInPreparation(messageId: string): void {
  inPreparation.add(messageId);
}

/** From here the sender owns the message, including its resend. */
export function releaseMessageInPreparation(messageId: string): void {
  inPreparation.delete(messageId);
}

export function releaseAllMessagesInPreparation(): void {
  inPreparation.clear();
}

export function isMessageInPreparation(messageId: string): boolean {
  return inPreparation.has(messageId);
}
