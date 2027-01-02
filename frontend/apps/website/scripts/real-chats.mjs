/**
 * Writes src/lib/design/realChats.json: what the six example chats on the start page cost.
 * The credits come from the recorded chats, the cents from shared/config/pricing.yml. Nothing is typed by hand.
 *   node scripts/real-chats.mjs           writes the file
 *   node scripts/real-chats.mjs --check   fails when the file is behind
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../../..');
const OUT = path.join(HERE, '../src/lib/design/realChats.json');
const CHATS = {
  plumber: 'private-plumber-email',
  bike: 'berlin-morning-bike-forecast',
  places: 'berlin-mitte-work-friendly-restaurants',
  recipes: 'vegetarian-recipes-from-fridge-vegetables',
  icons: 'dashboard-sidebar-svg-icons',
  page: 'screenshot-to-html-pricing-card',
};
const PACK = 10000;

const sum = (text, field) => [...text.matchAll(new RegExp(`"${field}":\\s*(\\d+)`, 'g'))].reduce((all, match) => all + Number(match[1]), 0);

function credits(slug) {
  const source = fs.readFileSync(path.join(ROOT, `frontend/packages/ui/src/demo_chats/data/example_chats/${slug}.ts`), 'utf8');
  const usage = source.indexOf('usage_entries');
  const charged = sum(source.slice(usage), 'credits');
  const shown = sum(source.slice(0, usage), 'response_credits');
  if (!charged || charged !== shown) throw new Error(`${slug}: the answer says ${shown} credits, its list adds up to ${charged}`);
  return charged;
}

const packs = [...fs.readFileSync(path.join(ROOT, 'shared/config/pricing.yml'), 'utf8').matchAll(/- credits: (\d+)\s+price:\s+eur: ([\d.]+)/g)].map((match) => ({ credits: Number(match[1]), euro: Number(match[2]) }));
const pack = packs.find((entry) => entry.credits === PACK);
if (!pack) throw new Error(`pricing.yml has no pack with ${PACK} credits`);
const smallest = packs.reduce((a, b) => (a.credits < b.credits ? a : b));
const chats = Object.entries(CHATS)
  .map(([id, slug]) => ({ id, slug, credits: credits(slug) }))
  .map((chat) => ({ ...chat, cents: Math.round((chat.credits * pack.euro * 1000) / pack.credits) / 10 }))
  .sort((a, b) => a.credits - b.credits);
const text = `${JSON.stringify({ pack, smallest, chats }, null, 2)}\n`;

if (process.argv.includes('--check')) {
  if (fs.readFileSync(OUT, 'utf8') !== text) {
    console.error('The prices on the start page are behind: run node frontend/apps/website/scripts/real-chats.mjs');
    process.exit(1);
  }
} else fs.writeFileSync(OUT, text);
