// Builds the exact prompts the worker sends (rules + format, and the user message) for the replay set, for the two arms:
//   before = rules as they are with locale rules off, after = with the locale rules on. VIBE rules are on in both (production setting).
//   node build-system.mjs <out-dir>   ->  system_before.txt, system_after.txt, user_<id>.txt
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { withVibeRules } from '../../lib/vibe.js';
import { buildMessages } from '../../lib/generate.js';
import { applyLocaleRules } from '../../lib/localeRules.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// CLAUDE_MD lives in server.js (which starts the server on import), so it is read from the source text.
const src = fs.readFileSync(path.join(HERE, '../../server.js'), 'utf8');
const CLAUDE_MD = /const CLAUDE_MD = `([\s\S]*?)`;\n/.exec(src)[1].replace(/\\`/g, '`');

const out = process.argv[2];
if (!out) { console.error('usage: build-system.mjs <out-dir>'); process.exit(2); }
fs.mkdirSync(out, { recursive: true });
const prompts = JSON.parse(fs.readFileSync(path.join(HERE, 'prompts.json'), 'utf8'));
for (const [arm, on] of [['before', false], ['after', true]]) {
    const rules = applyLocaleRules(withVibeRules(CLAUDE_MD, true), on);
    const msgs = buildMessages({ rules, prompt: 'x' });
    fs.writeFileSync(path.join(out, `system_${arm}.txt`), msgs[0].content);
}
const rules = withVibeRules(CLAUDE_MD, true);
for (const p of prompts) fs.writeFileSync(path.join(out, `user_${p.id}.txt`), buildMessages({ rules, prompt: p.prompt })[1].content);
console.log(`wrote 2 system prompts and ${prompts.length} user messages to ${out}`);
