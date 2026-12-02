// Internal service endpoint. The CMS port is private. Admin CLI requests run
// inside the API container and use the same service authentication.
import { createHash, timingSafeEqual } from 'node:crypto';
import { executeOperation, ProviderSpendError } from './operations.js';

const digest = (value) => createHash('sha256').update(value, 'utf8').digest();

export function isAuthorized(supplied, secret) {
  return typeof supplied === 'string' && typeof secret === 'string' && Boolean(secret)
    && timingSafeEqual(digest(supplied), digest(secret));
}

export default {
  id: 'provider-spend-transaction',
  handler: (router, { database, env, logger }) => {
    router.post('/', async (req, res) => {
      if (!isAuthorized(req.headers['x-internal-service-token'], env.INTERNAL_API_SHARED_TOKEN)) {
        return res.status(401).json({ error: { code: 'internal_auth_failed' } });
      }
      try {
        const data = await executeOperation(database, req.body?.operation, req.body?.data);
        return res.json({ data });
      } catch (error) {
        if (error instanceof ProviderSpendError) {
          return res.status(error.status).json({ error: { code: error.code } });
        }
        logger.error({ code: 'provider_spend_transaction_failed' }, 'Provider spend transaction failed');
        return res.status(500).json({ error: { code: 'transaction_failed' } });
      }
    });
  },
};
