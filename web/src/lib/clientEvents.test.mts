import test from 'node:test';
import assert from 'node:assert/strict';
import { clientEventBody, firstThisSession, trackClientEvent, CLIENT_EVENTS_ON } from './clientEvents.ts';

const PID = '0a1b2c3d-1111-2222-3333-444455556666';

test('the body carries only the event and the named fields; a project event without a valid project id is not sent', () => {
  assert.deepEqual(clientEventBody('share_clicked', { projectId: PID, method: 'whatsapp', surface: 'visitor_kit' }), { event: 'share_clicked', projectId: PID, method: 'whatsapp', surface: 'visitor_kit' });
  assert.equal(clientEventBody('project_opened', {}), null);
  assert.equal(clientEventBody('project_opened', { projectId: 'not-a-uuid' }), null);
  assert.deepEqual(clientEventBody('link_copied', { projectId: PID, surface: 'visitor_kit' }), { event: 'link_copied', surface: 'visitor_kit' }, 'no project id where the funnel does not need it');
  assert.deepEqual(clientEventBody('custom_domain_add_clicked', { projectId: PID }), { event: 'custom_domain_add_clicked' });
  assert.equal(clientEventBody('visitor_kit_shown', { projectId: 'jane@example.com' }), null);
  assert.deepEqual(clientEventBody('door_clicked', { door: 'domain' }), { event: 'door_clicked', door: 'domain' });
});

test('fire and forget: posts once, swallows a rejection or a throw, and does nothing when switched off or invalid', async () => {
  const calls: unknown[][] = [];
  trackClientEvent(async (p, b) => { calls.push([p, b]); }, 'project_opened', { projectId: PID }, true);
  assert.deepEqual(calls, [['/api/events/client', { event: 'project_opened', projectId: PID }]]);
  assert.doesNotThrow(() => trackClientEvent(async () => { throw new Error('offline'); }, 'project_opened', { projectId: PID }, true));
  assert.doesNotThrow(() => trackClientEvent(() => { throw new Error('sync'); }, 'project_opened', { projectId: PID }, true));
  await new Promise((r) => setTimeout(r, 5)); // an unhandled rejection would fail the run
  const off: unknown[] = [];
  trackClientEvent(async (p) => { off.push(p); }, 'project_opened', { projectId: PID }, false);
  trackClientEvent(async (p) => { off.push(p); }, 'project_opened', { projectId: 'x' }, true);
  assert.deepEqual(off, []);
});

test('on by default in the environment of the tests', () => {
  assert.equal(process.env.NEXT_PUBLIC_CLIENT_EVENTS, undefined);
  assert.equal(CLIENT_EVENTS_ON, true);
});

test('once per tab session per key; blocked storage still lets the event through', () => {
  const m = new Map<string, string>();
  const s = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); } };
  assert.equal(firstThisSession('a', s), true);
  assert.equal(firstThisSession('a', s), false);
  assert.equal(firstThisSession('b', s), true);
  const blocked = { getItem: () => { throw new Error('x'); }, setItem: () => { throw new Error('x'); } };
  assert.equal(firstThisSession('a', blocked), true);
  assert.equal(firstThisSession('a', null), true);
});
