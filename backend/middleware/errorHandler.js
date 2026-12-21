
import { reportBackendError } from '../lib/failureReporter.js';

export function errorHandler(err, req, res, next) {
    // raw-body: the client closed the connection mid-request. Nobody is listening, so it is not a server failure.
    if (err?.type === 'request.aborted') return;
    console.error('Unhandled error:', err.message);
    reportBackendError(req, err, 500);
    res.locals.failureReported = true; // serverErrorReport must not send a second email for this response
    res.status(500).json({ error: 'Internal server error' });
}
