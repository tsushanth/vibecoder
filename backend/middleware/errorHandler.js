
import { reportBackendError } from '../lib/failureReporter.js';

export function errorHandler(err, req, res, next) {
    // raw-body: the client closed the connection mid-request. Nobody is listening, so it is not a server failure.
    if (err?.type === 'request.aborted') return;
    // Other body-parser / raw-body errors carry their own 4xx (bad JSON, body too large, bad encoding): the request's
    // fault, not a server failure. Answer that status; never a reported 500 (same as MeetingMind's handler).
    if (typeof err?.type === 'string' && Number.isInteger(err.status) && err.status >= 400 && err.status < 500) {
        const known = {
            'entity.parse.failed': { code: 'INVALID_JSON', error: 'The request body is not valid JSON.' },
            'entity.too.large': { code: 'PAYLOAD_TOO_LARGE', error: 'The request body is too large.' },
        };
        const body = known[err.type] ?? { code: 'BAD_REQUEST', error: 'The request body could not be read.' };
        if (!res.headersSent) res.status(err.status).json(body);
        return;
    }
    console.error('Unhandled error:', err.message);
    reportBackendError(req, err, 500);
    res.locals.failureReported = true; // serverErrorReport must not send a second email for this response
    res.status(500).json({ error: 'Internal server error' });
}
