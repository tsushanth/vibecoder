// Files that are never part of a published site: anything in a dot folder or named with a leading dot (repository folders,
// environment files and the like; /.well-known/ excepted), and key or credential files. Some stored sites hold such files
// from an earlier builder. Those requests are answered 404 and new deploys leave the files out. Nothing stored is changed.
// Same rule as backend/lib/hiddenFiles.js (each service deploys on its own).

const SECRET_NAME = /^(?:id_(?:rsa|dsa|ecdsa|ed25519)|credentials\.json|secrets\.json|service[-_]?account[^/]*\.json|[^/]*firebase-adminsdk[^/]*\.json|[^/]*\.(?:pem|key|p12|pfx|jks|keystore))$/;

const hiddenSegment = (segment) => {
  const s = segment.replace(/^ +|[ .]+$/g, ""); // "." and ".." come out empty: they name no file
  return (s.startsWith(".") && s !== ".well-known") || SECRET_NAME.test(s);
};

/**
 * Whether a path could reach such a file: any folder, any letter case, percent encoding (also doubled), backslashes, and
 * whatever the storage client's URL handling drops (control characters, a query or fragment, a trailing slash).
 */
export function isHiddenPath(requestPath) {
  let p = String(requestPath ?? "");
  for (let i = 0; i < 4; i++) {
    const next = p.replace(/%([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
    if (next === p) break;
    p = next;
  }
  return p.replace(/[\u0000-\u001f\u007f]/g, "").toLowerCase().split(/[/\\?#]/).some(hiddenSegment);
}
