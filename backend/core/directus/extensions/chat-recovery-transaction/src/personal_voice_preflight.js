// Specification: specifications/features/video-call/specification.yml
// Internal operation for a signed-in Personal call whose exact turn was admitted by the API.

export async function preparePersonalVoiceAdmission(database, data, now, guards, timing) {
  if (data.teamHash) guards.fail(404, 'chat_not_found');
  timing?.enter('transaction_setup');
  return database.transaction(async (trx) => {
    timing?.enter('account_lock');
    await guards.account(trx, data.ownerHash);
    timing?.enter('protocol_read');
    const protocol = await guards.protocol(trx);
    // The existing route owns legacy behavior. This probe makes no writes on fallback.
    if (!protocol || Number(protocol.protocol_epoch) !== 1) return { atomic_fallback: true };
    if (protocol.sends_paused) guards.fail(503, 'inference_temporarily_paused');
    const result = await guards.prepare(trx, data, now, { accountAlreadyLocked: true, personalVoiceOnly: true, timing });
    timing?.enter('commit_result');
    return result;
  });
}
