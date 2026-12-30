// "Download for Google Play" (switched on by the API: GET /api/projects/modes says aabExport: true). With it off the project page is
// exactly as before. Pure helpers here (tested in playExport.test.mts); the component is components/project/PlayExport.tsx.
// The upload key the creator attaches is read in the browser and sent once in the export request; it is never stored here.

const JAVA_RESERVED = new Set(('abstract assert boolean break byte case catch char class const continue default do double else enum extends final ' +
  'finally float for goto if implements import instanceof int interface long native new package private protected public return short static ' +
  'strictfp super switch synchronized this throw throws transient try void volatile while true false null _ var record yield sealed permits').split(' '));
const SEGMENT = /^[a-z][a-z0-9_]*$/;

export type PackageProblem = 'package_format' | 'package_reserved' | 'package_example';

/** The same rules the API checks (backend lib/aabExport.js). `defaultPackage` is this project's own com.vibebuild.app.a… name. */
export function packageProblem(name: string, defaultPackage: string): PackageProblem | null {
  if (typeof name !== 'string' || name.length === 0 || name.length > 100) return 'package_format';
  const parts = name.split('.');
  if (parts.length < 2) return 'package_format';
  for (const p of parts) if (!SEGMENT.test(p) || JAVA_RESERVED.has(p)) return 'package_format';
  if ((name === 'com.vibebuild' || name.startsWith('com.vibebuild.')) && name !== defaultPackage) return 'package_reserved';
  if (name === 'com.example' || name.startsWith('com.example.')) return 'package_example';
  return null;
}

export const KEY_ACCEPT = '.jks,.keystore,.p12,.pfx,application/x-java-keystore,application/x-pkcs12';
export const MAX_KEY_BYTES = 64 * 1024;

export type KeyFileProblem = 'key_type' | 'key_size';

/** A keystore file the creator attaches: one of the usual extensions, not empty, at most 64 KB. */
export function keyFileProblem(name: string, size: number): KeyFileProblem | null {
  if (!/\.(jks|keystore|p12|pfx)$/i.test(String(name || ''))) return 'key_type';
  if (!(size > 0) || size > MAX_KEY_BYTES) return 'key_size';
  return null;
}

/** Message key (under `playExport.errors`) for an API code; unknown codes read as the general failure. */
export function playErrorKey(code: unknown): string {
  switch (code) {
    case 'package_format': return 'playExport.errors.packageFormat';
    case 'package_reserved': return 'playExport.errors.packageReserved';
    case 'package_example': return 'playExport.errors.packageExample';
    case 'package_locked': return 'playExport.errors.packageLocked';
    case 'key_invalid': return 'playExport.errors.keyInvalid';
    case 'key_type': return 'playExport.errors.keyType';
    case 'key_size': return 'playExport.errors.keySize';
    case 'key_missing': return 'playExport.errors.keyMissing';
    case 'password_missing': return 'playExport.errors.passwordMissing';
    case 'no_host': return 'playExport.errors.noHost';
    case 'busy': case 'rate_limited': return 'playExport.errors.busy';
    default: return 'playExport.errors.failed';
  }
}

export interface AttachedKey { jks: string; password: string; alias: string }

/** The request body: the package name only when it can still be chosen, the key only for an update. */
export function exportBody({ packageName, locked, key }: { packageName: string; locked: boolean; key: AttachedKey | null }): Record<string, unknown> {
  return { ...(locked ? {} : { packageName: packageName.trim() }), ...(key ? { key: { jks: key.jks, password: key.password, alias: key.alias.trim() || 'upload' } } : {}) };
}

/** Base64 of an ArrayBuffer (no data: prefix). */
export function base64OfBytes(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
