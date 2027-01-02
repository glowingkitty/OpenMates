/**
 * Stop sharing one of the user's own chats.
 *
 * The server closes the shared link first. Only after it confirmed that does the
 * device mark the chat as private, so a chat is never shown as "not shared" while
 * its link still opens. Every "Stop sharing" control uses this one function.
 */
import { getApiEndpoint } from '../config/api';
import { chatDB } from './db';
import { shareMetadataQueue } from './shareMetadataQueue';

/** Throws when the server did not confirm; the chat then stays marked as shared. */
export async function stopChatSharing(chatId: string): Promise<void> {
  // A share update that is still waiting to be sent would open the link again.
  await shareMetadataQueue.holdChat(chatId);
  try {
    const response = await fetch(getApiEndpoint('/v1/share/chat/unshare'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        'Origin': window.location.origin,
      },
      body: JSON.stringify({ chat_id: chatId }),
      credentials: 'include',
    });
    if (!response.ok) throw new Error(`Stop sharing was refused with status ${response.status}`);
    const result: { success?: boolean } = await response.json();
    if (result.success !== true) throw new Error('Stop sharing was not confirmed by the server');
  } catch (error) {
    shareMetadataQueue.releaseChat(chatId);
    throw error;
  }

  await shareMetadataQueue.dropChatUpdates(chatId);
  const chat = await chatDB.getChat(chatId);
  if (chat) {
    await chatDB.updateChat({
      ...chat,
      is_shared: false,
      is_private: true,
      share_pii: false,
      share_highlights: false,
      encrypted_shared_short_url: null,
    });
  }
  window.dispatchEvent(new CustomEvent('chatSharingStopped', { detail: { chat_id: chatId } }));
}
