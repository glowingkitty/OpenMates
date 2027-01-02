/**
 * Whether the text field closes once a message has left. While the message is on its way the
 * field may be closed, opened again, or stand on another card than the one it was sent from.
 */
export interface FieldAfterSending {
	/** The field still belongs to the place the message was sent from. */
	samePlace: boolean;
	/** It is the very field the message was written in, not one opened later. */
	stillOpen: boolean;
	empty: boolean;
	dictating: boolean;
}

/** Opening the card of the new question on the way leaves the same field there with nothing in it: that one closes too. */
export function closesAfterSending(field: FieldAfterSending): boolean {
	return field.samePlace || (field.stillOpen && field.empty && !field.dictating);
}
