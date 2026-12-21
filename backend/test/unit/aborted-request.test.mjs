import test from 'node:test';
import assert from 'node:assert/strict';
import { errorHandler } from '../../middleware/errorHandler.js';
import { _setSink } from '../../lib/failureReporter.js';

test('a disconnected upload needs no response or failure report', (t) => {
    const reports = [];
    _setSink(report => reports.push(report));
    t.after(() => _setSink(null));
    const req = { method: 'POST', path: '/upload' };
    const err = Object.assign(new Error('upload cancelled'), { type: 'request.aborted' });
    errorHandler(err, req, {}, assert.fail);
    assert.deepEqual(reports, []);
    const res = {
        locals: {},
        status(code) { assert.equal(code, 500); return this; },
        json(body) { assert.deepEqual(body, { error: 'Internal server error' }); },
    };
    errorHandler(new Error('real server failure'), req, res, assert.fail);
    assert.equal(res.locals.failureReported, true);
    assert.equal(reports.length, 1);
});
