// Files that never leave with a copy of an app: anything in a dot folder or named with a leading dot (repository folders,
// environment files and the like; .well-known excepted), and key or credential files. Some stored bundles hold such files
// from an earlier builder. Every copy handed out leaves them out. Stored bundles are not changed.
// Same rule as deploy-server/hiddenFiles.js (each service deploys on its own).
import { entriesOf, rewriteWithout } from './referencePicture.js';

const SECRET_NAME = /^(?:id_(?:rsa|dsa|ecdsa|ed25519)|credentials\.json|secrets\.json|service[-_]?account[^/]*\.json|[^/]*firebase-adminsdk[^/]*\.json|[^/]*\.(?:pem|key|p12|pfx|jks|keystore))$/;

const hiddenSegment = (segment) => {
    const s = segment.replace(/^ +|[ .]+$/g, ''); // "." and ".." come out empty: they name no file
    return (s.startsWith('.') && s !== '.well-known') || SECRET_NAME.test(s);
};

export const isHiddenName = (name) => String(name).replace(/[\u0000-\u001f\u007f]/g, '').toLowerCase().split(/[/\\]/).some(hiddenSegment);

/**
 * The bundle without such files: the same string when it holds none. null when it cannot be read as a zip yet names a
 * repository or environment file: nothing is handed out then.
 */
export function withoutHiddenFiles(bundle) {
    if (typeof bundle !== 'string' || !bundle) return bundle;
    const zip = Buffer.from(bundle, 'base64');
    const read = entriesOf(zip);
    if (!read) return /(?:^|[^a-z0-9])\.(?:git[/\\]|env)/i.test(zip.toString('latin1')) ? null : bundle;
    const drop = new Set(read.list.filter((e) => isHiddenName(e.name)));
    return drop.size ? rewriteWithout(zip, read.list, read.start, drop) : bundle;
}
