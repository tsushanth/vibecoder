import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// The API refuses a description or change over 2000 characters, so no box that sends one may hold more.
const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const fields = (src: string) => src.match(/<(?:textarea|input)\b[\s\S]*?\/>/g) ?? [];

test('every box for a change or a description stops at the length the server takes', () => {
  for (const [file, ids] of [
    ['components/builder/ChatPanel.tsx', ['chat-tweak']],
    ['app/(app)/project/new/page.tsx', ['create-tweak']],
  ] as const) {
    const src = read(file);
    for (const id of ids) {
      const field = fields(src).find((f) => f.includes(`id="${id}"`));
      assert.ok(field, `${file}: no field ${id}`);
      const max = field.match(/maxLength=\{(\w+)\}/)?.[1];
      const value = max && /^\d+$/.test(max) ? Number(max) : Number(src.match(new RegExp(`const ${max} = (\\d+);`))?.[1]);
      assert.equal(value, 2000, `${file}: ${id}`);
    }
  }
});
