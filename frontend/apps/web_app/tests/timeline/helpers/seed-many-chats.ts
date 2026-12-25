/* eslint-disable @typescript-eslint/no-require-imports -- Playwright helpers expose CommonJS exports. */
/**
 * A project with hundreds of chats, as an account has after a year. Names and keys are encrypted by
 * the paired SDK like the app does it; the finished ciphertext is stored directly in the disposable
 * CI stack, because the API takes 60 project items a minute.
 */
import type { Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const { expect } = require('../../helpers/cookie-audit');
const { runPairedSdk } = require('../../helpers/persisted-chat-fixture');
const {
	createWorkflowCliHome,
	loginWorkflowCliViaPair,
	removeWorkflowCliHome,
	runWorkflowCliJson,
	workflowApiUrl
} = require('../../helpers/workflow-cli-e2e-helpers');

const root = path.resolve(__dirname, '../../../../../..');
/** The SDK helper and the stack answer within a minute; 300 chats at once would not fit. */
const AT_ONCE = 50;

const STORE = `
import asyncio,hashlib,json,logging,os,sys
logging.disable(logging.CRITICAL)
assert os.environ.get('OPENMATES_CI_ISOLATED')=='1'
from backend.core.api.app.services.cache import CacheService
from backend.core.api.app.services.directus.directus import DirectusService
from backend.core.api.app.tasks.persistence_tasks import _chat_list_cache_data_from_metadata,_chat_versions_from_metadata
sha=lambda value: hashlib.sha256(value.encode()).hexdigest()
async def main():
    data=json.load(sys.stdin); cache=CacheService(); directus=DirectusService(cache_service=cache)
    user=data['userId']; owner=sha(user); project=sha(data['projectId']); turn=asyncio.Semaphore(8)
    async def store(row):
        async with turn:
            at=row['at']; chat=row['chat']
            metadata={**chat,'created_at':at,'updated_at':at,'last_edited_overall_timestamp':at,'hashed_user_id':owner,
              'messages_v':1,'title_v':1,'metadata_v':1,'unread_count':0}
            created,_=await directus.chat.create_chat_in_directus(metadata)
            assert created, 'chat'
            message=await directus.chat.create_message_in_directus({**row['message'],'chat_id':chat['id'],'hashed_user_id':owner,'role':'user','created_at':at})
            assert message and message.get('id'), 'message'
            assert await cache.add_chat_to_ids_versions(user,chat['id'],at)
            assert await cache.set_chat_list_item_data(user,chat['id'],_chat_list_cache_data_from_metadata(metadata))
            assert await cache.set_chat_versions(user,chat['id'],_chat_versions_from_metadata(metadata))
            stored,_=await directus.create_item('project_items',{**row['item'],'item_type':'chat','hashed_project_id':project,'hashed_folder_id':None,
              'target_id_hash':sha(chat['id']),'hashed_user_id':owner,'hashed_team_id':None,'attached_by_user_hash':owner,
              'created_at':at,'updated_at':at,'position':row['position']})
            assert stored, 'item'
    try:
        await asyncio.gather(*(store(row) for row in data['rows']))
        await directus.project.increment_project_item_count(project,len(data['rows']),user)
        print('many chats stored')
    finally: await directus.close(); await cache.close()
asyncio.run(main())
`;

const ENCRYPT = `
	const user=await client.whoAmI(), master=client.getMasterKeyBytes();
	const project=(await client.getProject(input.projectId,{personal:true})).project;
	const projectKey=await client.decryptProjectKey(project,{personal:true}), rows=[];
	for (const {title,at,position} of input.chats) {
		const key=randomBytes(32), id=randomUUID();
		rows.push({at,position,
			chat:{id,encrypted_title:await encrypt(title,key),encrypted_chat_key:await encrypt(key,master)},
			message:{message_id:randomUUID(),encrypted_content:await encrypt(title,key),encrypted_sender_name:await encrypt('User',key)},
			item:{project_item_id:randomUUID(),target_id_encrypted:await encrypt(id,projectKey),encrypted_display_name:await encrypt('Kept name of '+title,projectKey),
				encrypted_note:await encrypt('',projectKey),encrypted_metadata:await encrypt('{}',projectKey)}});
	}
	process.stdout.write(JSON.stringify({userId:user.id,projectId:input.projectId,rows}));
`;

export interface ManyChats {
	projectId: string;
	/** Id and title of every chat, the newest first. */
	chats: { id: string; title: string }[];
}

/** One chat every hour back from now. They are filed in another order than they were written in. */
export async function seedManyChats(page: Page, projectName: string, count: number): Promise<ManyChats> {
	const apiUrl = workflowApiUrl();
	const home = createWorkflowCliHome('timeline-many-chats');
	try {
		await loginWorkflowCliViaPair(page, apiUrl, home, 'timeline-many-chats');
		await page.goto('about:blank');
		const made = await runWorkflowCliJson(apiUrl, home, ['projects', 'create', projectName, '--write-policy', 'always_ask', '--personal'], 'project');
		const projectId: string = (made.project ?? made).project_id;
		expect(projectId, 'the project was made').toBeTruthy();
		const now = Math.floor(Date.now() / 1000);
		const wanted = Array.from({ length: count }, (_, i) => ({ title: `Kitchen question ${count - i}`, at: now - 3600 * (i + 1) }));
		// 7 shares no factor with the counts used, so every place is taken once.
		const filed = wanted.map((_, i) => ({ ...wanted[(i * 7) % count], position: i }));
		expect(new Set(filed.map((c) => c.title)).size, 'every chat is filed once').toBe(count);
		const ids = new Map<string, string>();
		for (let start = 0; start < count; start += AT_ONCE) {
			const chats = filed.slice(start, start + AT_ONCE);
			const data = runPairedSdk(apiUrl, home, ENCRYPT, { projectId, chats }) as { rows: { chat: { id: string } }[] };
			const said = execFileSync(
				'docker',
				['compose', '-f', path.join(root, 'test-results/ci-private/compose.json'), 'exec', '-T', '-e', 'OPENMATES_CI_ISOLATED=1', 'api', 'python', '-c', STORE],
				{ cwd: root, input: JSON.stringify(data), encoding: 'utf8', timeout: 120_000 }
			);
			expect(said.trim().split('\n').at(-1)).toBe('many chats stored');
			chats.forEach((c, i) => ids.set(c.title, data.rows[i].chat.id));
		}
		return { projectId, chats: wanted.map(({ title }) => ({ id: ids.get(title) as string, title })) };
	} finally {
		removeWorkflowCliHome(home);
	}
}
