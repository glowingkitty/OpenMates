/* Internal, fail-closed endpoint for atomic encrypted Project embed revisions. */
import { createHash, timingSafeEqual } from 'node:crypto';
import { readScopedEmbedPage } from './scoped-reads.js';
import { adoptProjectEmbed, deleteProjectItem, renameProjectItem } from './project-items.js';
import { commitUserEmbedRevision } from './user-revisions.js';
import { applyTeamKeyRotation, removeTeamMember } from './team-key-rotation.js';
import { activateEmbedArchiveReader, commitChatDiagramRevision, commitEmbedRevision, stageClock, finalizeEmbedArchiveCopy,
  prepareEmbedArchiveCopy, retireEmbedArchiveCopy,
  pruneEmbedArchivePayload, publishEmbedSnapshot, writeLegacyEmbed, writeLegacyEmbedKey, writeLegacyEmbedDiff, ProtocolError } from './operations.js';

const TOKEN_HEADER = 'x-internal-service-token';
const tokenDigest = (value) => createHash('sha256').update(value, 'utf8').digest();

export function isAuthorized(headers, configuredToken) {
  if (typeof configuredToken !== 'string' || !configuredToken) return false;
  const supplied = headers?.[TOKEN_HEADER];
  if (typeof supplied !== 'string' || !supplied) return false;
  return timingSafeEqual(tokenDigest(supplied), tokenDigest(configuredToken));
}

export default {
  id: 'embed-version-transaction',
  handler: (router, { database, env, logger }) => {
    router.post('/scoped-read', async (req, res) => {
      if (!isAuthorized(req.headers, env.INTERNAL_API_SHARED_TOKEN)) {
        return res.status(401).json({ error: { code: 'internal_auth_failed' } });
      }
      try {
        return res.status(200).json({ data: await readScopedEmbedPage(database, req.body) });
      } catch (error) {
        if (error instanceof ProtocolError) {
          return res.status(error.status).json({ error: { code: error.code } });
        }
        logger.error({ code: 'scoped_read_failed' }, 'Encrypted embed continuation failed');
        return res.status(500).json({ error: { code: 'scoped_read_failed' } });
      }
    });
    router.get('/health', (req, res) => {
      if (!isAuthorized(req.headers, env.INTERNAL_API_SHARED_TOKEN)) {
        return res.status(401).json({ error: { code: 'internal_auth_failed' } });
      }
      return res.status(200).json({ data: { status: 'ok', protocol_version: 1 } });
    });
    router.post('/', async (req, res) => {
      if (!isAuthorized(req.headers, env.INTERNAL_API_SHARED_TOKEN)) {
        logger.warn({ code: 'internal_auth_failed' }, 'Embed revision transaction rejected');
        return res.status(401).json({ error: { code: 'internal_auth_failed' } });
      }
      const clock = stageClock();
      try {
        const data = await commitEmbedRevision(database, req.body, clock);
        // Stage names and milliseconds only: where a commit waits (pool, locks, writes).
        logger.info(clock.stages, `Embed revision transaction timing ${Object.entries(clock.stages).map(([name, ms]) => `${name}=${ms}`).join(' ')}`);
        return res.status(200).json({ data });
      } catch (error) {
        if (error instanceof ProtocolError) {
          logger.warn({ code: error.code }, 'Embed revision transaction rejected');
          return res.status(error.status).json({ error: { code: error.code } });
        }
        logger.error({ code: 'transaction_failed' }, 'Embed revision transaction failed');
        return res.status(500).json({ error: { code: 'transaction_failed' } });
      }
    });
    router.post('/chat-diagram-revision', async (req, res) => {
      if (!isAuthorized(req.headers, env.INTERNAL_API_SHARED_TOKEN)) {
        return res.status(401).json({ error: { code: 'internal_auth_failed' } });
      }
      try {
        return res.status(200).json({ data: await commitChatDiagramRevision(database, req.body) });
      } catch (error) {
        if (error instanceof ProtocolError) {
          logger.warn({ code: error.code }, 'Chat diagram revision rejected');
          return res.status(error.status).json({ error: { code: error.code } });
        }
        logger.error({ code: 'transaction_failed' }, 'Chat diagram revision transaction failed');
        return res.status(500).json({ error: { code: 'transaction_failed' } });
      }
    });
    // Internal service token only; called by the first-party session route
    // POST /v1/embeds/{embed_id}/user-revisions with opaque client ciphertext.
    router.post('/user-revision', async (req, res) => {
      if (!isAuthorized(req.headers, env.INTERNAL_API_SHARED_TOKEN)) {
        return res.status(401).json({ error: { code: 'internal_auth_failed' } });
      }
      try {
        return res.status(200).json({ data: await commitUserEmbedRevision(database, req.body) });
      } catch (error) {
        if (error instanceof ProtocolError) {
          logger.warn({ code: error.code }, 'User embed revision rejected');
          return res.status(error.status).json({ error: { code: error.code } });
        }
        logger.error({ code: 'user_revision_failed' }, 'User embed revision transaction failed');
        return res.status(500).json({ error: { code: 'user_revision_failed' } });
      }
    });
    // Internal-only Team key lifecycle operations. Both lock the Team row first.
    for (const [path, operation, errorCode] of [
      ['/team-key-rotation', applyTeamKeyRotation, 'team_key_rotation_failed'],
      ['/team-member-removal', removeTeamMember, 'team_member_removal_failed'],
    ]) {
      router.post(path, async (req, res) => {
        if (!isAuthorized(req.headers, env.INTERNAL_API_SHARED_TOKEN)) {
          return res.status(401).json({ error: { code: 'internal_auth_failed' } });
        }
        try {
          return res.status(200).json({ data: await operation(database, req.body) });
        } catch (error) {
          if (error instanceof ProtocolError) return res.status(error.status).json({ error: { code: error.code } });
          logger.error({ code: errorCode }, 'Team key lifecycle transaction failed');
          return res.status(500).json({ error: { code: errorCode } });
        }
      });
    }
    router.post('/snapshots', async (req, res) => {
      if (!isAuthorized(req.headers, env.INTERNAL_API_SHARED_TOKEN)) {
        return res.status(401).json({ error: { code: 'internal_auth_failed' } });
      }
      try {
        return res.status(200).json({ data: await publishEmbedSnapshot(database, req.body) });
      } catch (error) {
        if (error instanceof ProtocolError) {
          logger.warn({ code: error.code }, 'Embed snapshot rejected');
          return res.status(error.status).json({ error: { code: error.code } });
        }
        logger.error({ code: 'snapshot_transaction_failed' }, 'Embed snapshot transaction failed');
        return res.status(500).json({ error: { code: 'snapshot_transaction_failed' } });
      }
    });
    // Internal service token only; first-party encrypted material, no public allowlist.
    router.post('/legacy-embed-key-write', async (req, res) => {
      if (!isAuthorized(req.headers, env.INTERNAL_API_SHARED_TOKEN)) {
        return res.status(401).json({ error: { code: 'internal_auth_failed' } });
      }
      try {
        return res.status(200).json({ data: await writeLegacyEmbedKey(database, req.body) });
      } catch (error) {
        if (error instanceof ProtocolError) return res.status(error.status).json({ error: { code: error.code } });
        logger.error({ code: 'key_transaction_failed' }, 'Legacy wrapper transaction failed');
        return res.status(500).json({ error: { code: 'key_transaction_failed' } });
      }
    });
    // Internal-only; ciphertext from the authenticated first-party WebSocket.
    // No developer/public route, paid inference, or new permission surface.
    router.post('/legacy-embed-diff-write', async (req, res) => {
      if (!isAuthorized(req.headers, env.INTERNAL_API_SHARED_TOKEN)) {
        return res.status(401).json({ error: { code: 'internal_auth_failed' } });
      }
      try {
        return res.status(200).json({ data: await writeLegacyEmbedDiff(database, req.body) });
      } catch (error) {
        if (error instanceof ProtocolError) return res.status(error.status).json({ error: { code: error.code } });
        logger.error({ code: 'history_transaction_failed' }, 'Legacy encrypted history transaction failed');
        return res.status(500).json({ error: { code: 'history_transaction_failed' } });
      }
    });
    router.post('/legacy-embed-write', async (req, res) => {
      if (!isAuthorized(req.headers, env.INTERNAL_API_SHARED_TOKEN)) {
        return res.status(401).json({ error: { code: 'internal_auth_failed' } });
      }
      try {
        return res.status(200).json({ data: await writeLegacyEmbed(database, req.body) });
      } catch (error) {
        if (error instanceof ProtocolError) {
          logger.warn({ code: error.code }, 'Legacy embed write rejected');
          return res.status(error.status).json({ error: { code: error.code } });
        }
        logger.error({ code: 'legacy_embed_write_failed' }, 'Legacy embed write failed');
        return res.status(500).json({ error: { code: 'legacy_embed_write_failed' } });
      }
    });
    // Internal service token only; first-party Project link operations from the API.
    for (const [path, operation] of [
      ['/project-items/adopt', adoptProjectEmbed],
      ['/project-items/rename', renameProjectItem],
      ['/project-items/delete', deleteProjectItem],
    ]) router.post(path, async (req, res) => {
      if (!isAuthorized(req.headers, env.INTERNAL_API_SHARED_TOKEN)) {
        return res.status(401).json({ error: { code: 'internal_auth_failed' } });
      }
      try {
        return res.status(200).json({ data: await operation(database, req.body) });
      } catch (error) {
        if (error instanceof ProtocolError) {
          logger.warn({ code: error.code }, 'Project item operation rejected');
          return res.status(error.status).json({ error: { code: error.code } });
        }
        logger.error({ code: 'project_item_transaction_failed' }, 'Project item operation failed');
        return res.status(500).json({ error: { code: 'project_item_transaction_failed' } });
      }
    });
    for (const [path, operation] of [
      ['/archive-prepare', prepareEmbedArchiveCopy],
      ['/archive-retire', retireEmbedArchiveCopy],
      ['/archive-copy', finalizeEmbedArchiveCopy],
    ]) router.post(path, async (req, res) => {
      if (!isAuthorized(req.headers, env.INTERNAL_API_SHARED_TOKEN)) {
        return res.status(401).json({ error: { code: 'internal_auth_failed' } });
      }
      try {
        return res.status(200).json({ data: await operation(database, req.body) });
      } catch (error) {
        if (error instanceof ProtocolError) {
          logger.warn({ code: error.code }, 'Embed archive copy rejected');
          return res.status(error.status).json({ error: { code: error.code } });
        }
        logger.error({ code: 'archive_copy_transaction_failed' }, 'Embed archive copy transaction failed');
        return res.status(500).json({ error: { code: 'archive_copy_transaction_failed' } });
      }
    });
    for (const [path, operation] of [
      ['/archive-activate', activateEmbedArchiveReader],
      ['/archive-prune', pruneEmbedArchivePayload],
    ]) {
      router.post(path, async (req, res) => {
        if (!isAuthorized(req.headers, env.INTERNAL_API_SHARED_TOKEN)) {
          return res.status(401).json({ error: { code: 'internal_auth_failed' } });
        }
        try {
          return res.status(200).json({ data: await operation(database, req.body) });
        } catch (error) {
          if (error instanceof ProtocolError) {
            logger.warn({ code: error.code }, 'Embed archive transition rejected');
            return res.status(error.status).json({ error: { code: error.code } });
          }
          logger.error({ code: 'archive_transition_failed' }, 'Embed archive transition failed');
          return res.status(500).json({ error: { code: 'archive_transition_failed' } });
        }
      });
    }
  },
};
