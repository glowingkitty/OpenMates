/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
/** Leaves the wallet of a test account with exactly nothing, in the disposable database of an isolated run. */
const { execFileSync } = require('node:child_process');
const path = require('node:path');

function emptyWallet(email: string): void {
	const root = process.env.OPENMATES_CI_SOURCE_ROOT || path.resolve(__dirname, '../../../../..');
	const out: string = execFileSync(
		'docker',
		['compose', '-f', path.join(root, 'test-results/ci-private/compose.json'), 'exec', '-T', '-e', 'OPENMATES_CI_ISOLATED=1', 'api', 'python', '-c', `
import asyncio, base64, hashlib, os, sys
assert os.environ['OPENMATES_CI_ISOLATED'] == '1' and os.environ['SERVER_ENVIRONMENT'] == 'development'
from backend.core.api.app.services.cache import CacheService
from backend.core.api.app.services.directus.directus import DirectusService
from backend.core.api.app.utils.encryption import EncryptionService
async def main():
    email = sys.stdin.read().strip().lower()
    cache, encryption = CacheService(), EncryptionService()
    directus = DirectusService(cache_service=cache, encryption_service=encryption)
    _, user, _ = await directus.get_user_by_hashed_email(base64.b64encode(hashlib.sha256(email.encode()).digest()).decode())
    _, profile, _ = await directus.get_user_profile(user['id'])
    nothing, _ = await encryption.encrypt_with_user_key('0', profile['vault_key_id'])
    assert await directus.update_user(user['id'], {'encrypted_credit_balance': nothing})
    profile['credits'] = 0
    await cache.set_user(profile, user_id=user['id'])
    print('emptied')
    await directus.close()
    await cache.close()
asyncio.run(main())
`],
		{ cwd: root, input: email, encoding: 'utf8', timeout: 60_000 }
	);
	if (!out.includes('emptied')) throw new Error('The wallet of the test account was not emptied.');
}

module.exports = { emptyWallet };
