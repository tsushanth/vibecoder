// Maps a verifier's raw result to the verdict the app sees. Four verdicts only: ok | risky | invalid | unknown.
const MAP = {
    ok: { verdict: 'ok', reason: 'deliverable' },
    catch_all: { verdict: 'risky', reason: 'catch_all' },
    disposable: { verdict: 'risky', reason: 'disposable' },
    invalid: { verdict: 'invalid', reason: 'mailbox_not_found' },
    unknown: { verdict: 'unknown', reason: 'could_not_confirm' },
    error: { verdict: 'unknown', reason: 'provider_error' },
};
export const verdictFor = (result) => ({ ...(Object.hasOwn(MAP, result) ? MAP[result] : MAP.error) });
export const VERDICTS = Object.freeze(['ok', 'risky', 'invalid', 'unknown']);
