// A version (commit) id as git prints it: 7 to 40 hex characters. Anything else is refused before it is used.
export const isCommitSha = (s) => typeof s === 'string' && /^[0-9a-f]{7,40}$/i.test(s);
