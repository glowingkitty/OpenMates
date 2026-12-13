// Atomic admission of an ordinary turn in a saved Personal chat.
//
// It runs prepare_preflight and enqueue_inference in one transaction, in their
// established lock order (account -> protocol -> deletion -> chat -> preflight)
// and with the same checks, so a saved chat needs one durable round trip before
// its turn can be dispatched instead of two. The outbox stays HELD exactly as
// after enqueue_inference; dispatch still releases it. Anything outside the
// ordinary case (legacy epoch, paused sends, Team, Direct or shared chats)
// rolls back and answers { atomic_fallback: true }, so the caller runs the
// established two-step path with nothing written.

class SavedAdmissionUnavailable extends Error {}

export function savedAdmissionOperations(h) {
  const {
    fail, PREFLIGHTS, parsePreflightData, requireUnfencedRecoveryAccount, sharedAdmissionProtocolState,
    preparePreflightInTransaction, authorizedOutputChat, directChatMarked, holdInferenceOutbox,
    initializeRoutingProof, responseForPreflight, stablePreflightUuid,
  } = h;

  async function admitSavedPersonal(database, raw, now, timing) {
    const data = parsePreflightData(raw, 'admit_saved_personal');
    if (data.teamHash || !(data.expectedVersion >= 1) || data.chatMetadata || data.queuedAfterTaskId) {
      fail(400, 'invalid_saved_personal_admission');
    }
    const { ownerHash } = data;
    try {
      timing?.enter('transaction_setup');
      return await database.transaction(async (trx) => {
        try {
          timing?.enter('account_lock');
          await requireUnfencedRecoveryAccount(trx, ownerHash);
          timing?.enter('protocol_read');
          const protocol = await sharedAdmissionProtocolState(trx);
          if (!protocol || Number(protocol.protocol_epoch) !== 1 || protocol.sends_paused) {
            throw new SavedAdmissionUnavailable();
          }
          timing?.enter('chat_lock_reads');
          const prepared = await preparePreflightInTransaction(trx, data, now,
            { accountAlreadyLocked: true, timing });
          timing?.enter('post_prepare_reads');
          // The same checks enqueue_inference applies to the locked row.
          const row = await trx(PREFLIGHTS).where({ id: prepared.preflight_id }).forUpdate().first();
          if (!row || row.hashed_user_id !== ownerHash || row.device_hash !== data.deviceHash
            || row.chat_id !== data.chatId) fail(404, 'preflight_not_found');
          if (row.deletion_invalidated_at) fail(409, 'preflight_invalidated');
          if (row.inference_commitment !== data.commitment) fail(409, 'preflight_mismatch');
          const chat = await authorizedOutputChat(trx, row.chat_id, ownerHash);
          if (chat.hashed_team_id != null || directChatMarked(chat) || chat.chat_visibility === 'direct'
            || chat.participant_user_hashes != null || chat.participant_key_envelopes != null) {
            throw new SavedAdmissionUnavailable();
          }
          const taskId = stablePreflightUuid(row.id, 'inference-task');
          const billingId = stablePreflightUuid(row.id, 'billing-identity');
          const outboxId = stablePreflightUuid(row.id, 'inference-outbox');
          if (['ENQUEUED', 'RUNNING', 'FAILED', 'TERMINAL', 'CONSUMED'].includes(row.state)) {
            if (row.inference_task_id !== taskId || row.billing_identity !== billingId
              || row.outbox_id !== outboxId) fail(409, 'enqueue_identity_mismatch');
            return responseForPreflight(row);
          }
          if (row.state !== 'PREPARED') fail(409, 'invalid_preflight_state');
          if (new Date(row.expires_at) <= now) fail(410, 'preflight_expired');
          timing?.enter('outbox_write');
          const enqueued = await holdInferenceOutbox(trx, row, ownerHash, taskId, billingId, outboxId, now);
          await initializeRoutingProof(trx,
            { ...row, state: 'ENQUEUED', inference_task_id: taskId, outbox_id: outboxId },
            chat, ownerHash, { protocolHeldAndChecked: true, timing });
          return enqueued;
        } catch (error) {
          timing?.failHere();
          throw error;
        } finally {
          timing?.enter('commit_result');
        }
      });
    } catch (error) {
      if (error instanceof SavedAdmissionUnavailable) return { atomic_fallback: true };
      throw error;
    }
  }

  return { admit_saved_personal: admitSavedPersonal };
}
