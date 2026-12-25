import '../helpers/env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readyAppName, readyPushText } from '../../lib/readyPush.js';
import { isDeadTokenError } from '../../services/pushService.js';

test('ready notice uses the approved wording, no "!" and no emoji', () => {
    const t = readyPushText(readyAppName('Plant Pal', 'make a plant app'));
    assert.deepEqual(t, { title: 'Your app is ready', body: '"Plant Pal" finished building. Tap to open it.' });
    assert.doesNotMatch(t.title + t.body, /!|\p{Extended_Pictographic}/u);
});

test('the app name falls back to the prompt and is shortened', () => {
    assert.equal(readyAppName(null, '  a   habit tracker '), 'a habit tracker');
    const long = readyAppName('', 'x'.repeat(100));
    assert.equal(long.length, 40);
    assert.ok(long.endsWith('…'));
});

test('an approved override body (auto-answer notice) keeps the new title', () => {
    assert.deepEqual(readyPushText('A', 'You didn\'t answer, so we built the first option: B. Tap to change it.'),
        { title: 'Your app is ready', body: 'You didn\'t answer, so we built the first option: B. Tap to change it.' });
});

test('dead FCM tokens are recognised; transient errors are not', () => {
    assert.equal(isDeadTokenError(404, '{"error":{"status":"NOT_FOUND","details":[{"errorCode":"UNREGISTERED"}]}}'), true);
    assert.equal(isDeadTokenError(404, '{"error":{"status":"NOT_FOUND"}}'), true);
    assert.equal(isDeadTokenError(400, '{"error":{"message":"The registration token is not a valid FCM registration token","status":"INVALID_ARGUMENT"}}'), true);
    assert.equal(isDeadTokenError(400, '{"error":{"message":"Invalid JSON payload","status":"INVALID_ARGUMENT"}}'), false);
    assert.equal(isDeadTokenError(429, 'QUOTA_EXCEEDED'), false);
    assert.equal(isDeadTokenError(503, 'UNAVAILABLE'), false);
    assert.equal(isDeadTokenError(401, 'UNAUTHENTICATED'), false);
});
