// Sibling of ScribeAI #369 / MeetingMind errorHandler: body-parser errors carry their own 4xx (bad JSON, body too large).
// They are the request's fault: answer that status, never a reported 500.
import test from 'node:test';
import assert from 'node:assert/strict';
import { errorHandler } from '../../middleware/errorHandler.js';
import { _setSink } from '../../lib/failureReporter.js';

function fakeRes() {
    return { locals: {}, headersSent: false, code: null, body: null,
        status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
}

for (const [type, status, code] of [['entity.parse.failed', 400, 'INVALID_JSON'], ['entity.too.large', 413, 'PAYLOAD_TOO_LARGE'],
                                    ['encoding.unsupported', 415, 'BAD_REQUEST']]) {
    test(`${type} -> ${status}, not reported`, (t) => {
        const reports = [];
        _setSink(r => reports.push(r));
        t.after(() => _setSink(null));
        const err = Object.assign(new Error(type), { type, status, statusCode: status, expose: true });
        const res = fakeRes();
        errorHandler(err, { method: 'POST', path: '/api/projects' }, res, assert.fail);
        assert.equal(res.code, status);
        assert.equal(res.body.code, code);
        assert.equal(typeof res.body.error, 'string');
        assert.deepEqual(reports, []);
    });
}

test('an error with a 4xx status but no body-parser type is still a reported 500', (t) => {
    const reports = [];
    _setSink(r => reports.push(r));
    t.after(() => _setSink(null));
    const res = fakeRes();
    errorHandler(Object.assign(new Error('x'), { status: 404 }), { method: 'GET', path: '/x' }, res, assert.fail);
    assert.equal(res.code, 500);
    assert.equal(reports.length, 1);
});
