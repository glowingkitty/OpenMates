/* eslint-disable @typescript-eslint/no-require-imports -- Existing CLI test helpers expose CommonJS exports. */
import { expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const { CLI_DIST } = require('./cli-test-helpers');
const { workflowCliEnv } = require('./workflow-cli-e2e-helpers');
const root = path.resolve(__dirname, '../../../../..');
const compose = path.join(root, 'test-results/ci-private/compose.json');

export function runPairedSdk<Result>(apiUrl: string, home: string, program: string, payload: unknown = {}): Result {
  const modulePath = path.join(path.dirname(CLI_DIST), 'cli-internal-client.js');
  expect(fs.existsSync(modulePath), 'Candidate SDK must be built').toBe(true);
  const source = `
    const {pathToFileURL} = require('node:url');
    const {webcrypto,randomUUID,randomBytes} = require('node:crypto');
    (async () => {
      const {OpenMatesClient} = await import(pathToFileURL(process.argv[1]).href);
      const client = OpenMatesClient.load({apiUrl: process.env.OPENMATES_API_URL});
      const input = JSON.parse(process.argv[2]);
      const encrypt = async (value,key) => {
        const iv=randomBytes(12), cryptoKey=await webcrypto.subtle.importKey('raw',key,'AES-GCM',false,['encrypt']);
        const bytes=typeof value==='string'?Buffer.from(value):value;
        const encrypted=await webcrypto.subtle.encrypt({name:'AES-GCM',iv},cryptoKey,bytes);
        return Buffer.concat([iv,Buffer.from(encrypted)]).toString('base64');
      };
      ${program}
    })().catch(() => { console.error('Paired SDK fixture failed'); process.exit(1); });
  `;
  return JSON.parse(execFileSync('node', ['-e', source, modulePath, JSON.stringify(payload)], {
    cwd: root, env: workflowCliEnv(apiUrl, home), encoding: 'utf8', timeout: 60_000,
  }).trim()) as Result;
}

export function managePersistedChatFixtures(payload: unknown, operation: 'seed' | 'active' | 'complete' | 'cleanup'): void {
  expect(fs.existsSync(compose), 'Requires disposable coordinator compose').toBe(true);
  const program = `
import asyncio,hashlib,json,logging,os,sys,time,uuid
logging.disable(logging.CRITICAL)
assert os.environ.get('OPENMATES_CI_ISOLATED')=='1'
from backend.core.api.app.services.cache import CacheService
from backend.core.api.app.services.directus.directus import DirectusService
from backend.core.api.app.tasks.persistence_tasks import _chat_list_cache_data_from_metadata,_chat_versions_from_metadata
async def main():
    data=json.load(sys.stdin); cache=CacheService(); directus=DirectusService(cache_service=cache)
    owner=hashlib.sha256(data['userId'].encode()).hexdigest()
    try:
        for row in data['chats']:
            if data['operation']=='seed':
                timestamp=int(time.time())-60
                metadata={'created_at':timestamp,'updated_at':timestamp,'last_edited_overall_timestamp':timestamp,
                  **{key:value for key,value in row.items() if key!='seed_message'},'hashed_user_id':owner,
                  'messages_v':1,'title_v':1,'metadata_v':1,'unread_count':0}
                created,_=await directus.chat.create_chat_in_directus(metadata)
                assert created, 'Ciphertext chat seed failed'
                message=await directus.chat.create_message_in_directus({**row['seed_message'],'chat_id':row['id'],'hashed_user_id':owner,'role':'user','created_at':metadata['created_at']})
                assert message and message.get('id'), 'Ciphertext message seed failed'
                assert await cache.add_chat_to_ids_versions(data['userId'],row['id'],metadata['last_edited_overall_timestamp'])
                assert await cache.set_chat_list_item_data(data['userId'],row['id'],_chat_list_cache_data_from_metadata(metadata))
                assert await cache.set_chat_versions(data['userId'],row['id'],_chat_versions_from_metadata(metadata))
            else:
                metadata=await directus.chat.get_chat_metadata(row['id'])
                assert metadata and metadata.get('hashed_user_id')==owner, 'Only fixture-owned records may change'
                if data['operation']=='active':
                    if row.get('parent_id'): assert await cache.set_active_ai_task(row['id'],'sidebar-fixture-task',ttl=600)
                elif data['operation']=='complete': await cache.clear_active_ai_task(row['id'])
                elif data['operation']=='cleanup':
                    await cache.clear_active_ai_task(row['id'])
                    await directus.delete_item('messages',str(uuid.uuid5(uuid.NAMESPACE_DNS,row['seed_message']['message_id'])))
                    await directus.delete_item('chats',row['id'])
                    await cache.remove_chat_from_ids_versions(data['userId'],row['id'])
        print('persisted chat fixture applied')
    finally: await directus.close(); await cache.close()
asyncio.run(main())
`;
  const output = execFileSync('docker', ['compose', '-f', compose, 'exec', '-T', '-e', 'OPENMATES_CI_ISOLATED=1', 'api', 'python', '-c', program], {
    cwd: root, input: JSON.stringify({ ...(payload as object), operation }), encoding: 'utf8', timeout: 60_000,
  });
  // Backend imports may print library notices (e.g. a deprecation line) before the marker; the marker must be the last line.
  expect(output.trim().split('\n').at(-1)).toBe('persisted chat fixture applied');
}
