// Turns an uploaded static-site ZIP (or pasted HTML) into a clean bundle for a new project. Pure: bytes in, bytes out. It never runs
// anything and never touches the disk or the network.
//
// What is kept: files with an allowed extension whose bytes look like that type, under a plain relative path, below the site root.
// What is dropped (and listed): everything else, including dot-files, node_modules, source files, server scripts, symlinks.
// What refuses the import: an unsafe archive (see zipKit), no index.html, a framework SOURCE project (it needs a build first), and
// the same secrets / outside-request scan the generator applies to its own output.
import { readZip, writeZip, ZipError, IMPORT_LIMITS } from './zipKit.js';
import { scanFrontEnd, scanSecretsOnly } from './vendor/scanner.js';

export const ALLOWED_EXT = new Set([
    'html', 'htm', 'css', 'js', 'mjs', 'json', 'svg', 'txt', 'md', 'xml', 'webmanifest',
    'png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'ico', 'woff', 'woff2', 'ttf', 'otf',
]);
const TEXT_EXT = new Set(['html', 'htm', 'css', 'js', 'mjs', 'json', 'svg', 'txt', 'md', 'xml', 'webmanifest']);
const SCANNED_EXT = new Set(['html', 'htm', 'js', 'mjs', 'svg', 'css']);          // read for secrets and for obvious outside requests
const SECRET_ONLY_EXT = new Set(['json', 'webmanifest', 'txt', 'md', 'xml']);      // read for secrets only
// Names the platform itself reads or injects. A stranger's ZIP does not get to supply them.
const RESERVED_ROOT = new Set(['vibe.manifest.json', 'vibe.schema.json', 'vibe.jobs.json', 'vibe.js', 'vibedata.js', 'hooks.js', 'pack.config.js']);
const HEAD_BYTES = 256 * 1024; // the page head is all the title, framework and link checks need; longer text is not read by those checks
const JUNK_SEGMENTS = new Set(['__macosx', 'node_modules', '.git', '.github', '.svn', '.hg']);
export const PROXY_HOST = 'vibe-proxy.vibebuild.cc'; // the one host a generated app may call; keep in step with worker/lib/scan.js
const BUILD_DIRS = ['dist', 'build', 'out', 'docs', 'public'];
export const MAX_PASTE_BYTES = 1024 * 1024;

const startsWith = (b, ...bytes) => bytes.every((v, i) => b[i] === v);
const ascii = (b, from, s) => b.length >= from + s.length && b.subarray(from, from + s.length).toString('latin1') === s;
// What the first bytes of each binary type must look like: an HTML page renamed logo.png is dropped, not stored as an "image".
const MAGIC = {
    png: (b) => startsWith(b, 0x89, 0x50, 0x4e, 0x47),
    jpg: (b) => startsWith(b, 0xff, 0xd8, 0xff),
    jpeg: (b) => startsWith(b, 0xff, 0xd8, 0xff),
    gif: (b) => ascii(b, 0, 'GIF8'),
    webp: (b) => ascii(b, 0, 'RIFF') && ascii(b, 8, 'WEBP'),
    avif: (b) => ascii(b, 4, 'ftypavif') || ascii(b, 4, 'ftypavis'),
    ico: (b) => startsWith(b, 0, 0, 1, 0),
    woff: (b) => ascii(b, 0, 'wOFF'),
    woff2: (b) => ascii(b, 0, 'wOF2'),
    ttf: (b) => startsWith(b, 0, 1, 0, 0) || ascii(b, 0, 'true'),
    otf: (b) => ascii(b, 0, 'OTTO'),
};

const extOf = (p) => { const base = p.split('/').pop(); const i = base.lastIndexOf('.'); return i > 0 ? base.slice(i + 1).toLowerCase() : ''; };

/** Why a file may not be kept, or null. */
export function fileProblem(path, data) {
    const segs = path.split('/');
    const base = segs[segs.length - 1];
    if (segs.some((s) => JUNK_SEGMENTS.has(s.toLowerCase()))) return 'junk_folder';
    if (segs.some((s) => s.startsWith('.'))) return 'hidden_file';   // .env, .htaccess, .DS_Store, ._x ...
    if (/^(?:thumbs\.db|desktop\.ini)$/i.test(base)) return 'junk_file';
    if (base.toLowerCase() === 'claude.md' || (segs.length === 1 && RESERVED_ROOT.has(base.toLowerCase()))) return 'reserved_file';
    const ext = extOf(path);
    if (!ALLOWED_EXT.has(ext)) return 'file_type_not_allowed';
    if (data.length === 0) return 'empty_file';
    if (TEXT_EXT.has(ext)) {
        if (data.subarray(0, 8192).includes(0)) return 'binary_content';
        if (ext === 'svg' && !/<svg[\s>]/i.test(data.subarray(0, 4096).toString('utf8'))) return 'content_mismatch';
        if (ext === 'json' || ext === 'webmanifest') { try { JSON.parse(data.toString('utf8')); } catch { return 'invalid_json'; } }
    } else if (!MAGIC[ext](data)) return 'content_mismatch';
    return null;
}

/**
 * Finds the folder inside the archive that holds the site: the top of the archive, the single folder GitHub wraps a download in, or a
 * build output folder (dist, build, out, docs, public) inside either. Returns the prefix ('' or 'dir/') or null.
 */
export function findSiteRoot(paths) {
    const set = new Set(paths);
    const tops = new Set(paths.map((p) => p.split('/')[0]));
    const wrapper = tops.size === 1 && paths.every((p) => p.includes('/')) ? `${[...tops][0]}/` : null;
    const bases = wrapper ? ['', wrapper] : [''];
    const candidates = [];
    for (const b of bases) candidates.push(b);
    for (const b of bases) for (const d of BUILD_DIRS) candidates.push(`${b}${d}/`);
    return candidates.filter((c) => set.has(`${c}index.html`));
}

// A page whose entry script is a source file (Vite / CRA / Parcel before building) cannot run as it is.
const FRAMEWORK_SOURCE = /<script\b[^>]{0,500}?\bsrc\s{0,20}=\s{0,20}["']\/?(?:\.\/)?src\/[^"']{1,200}\.(?:tsx?|jsx|vue|svelte)["']/i;

const REFUSAL = {
    unsafe_path: 'The ZIP contains a file path that is not allowed (absolute, parent-folder or unusual characters).',
    zip_too_large: 'The ZIP is larger than 5 MB.',
    invalid_zip: 'That does not look like a valid ZIP file.',
    unsupported_zip: 'This kind of ZIP is not supported (ZIP64 or split archives). Re-create it as a normal ZIP.',
    too_many_entries: 'The ZIP has too many files.',
    too_many_files: 'The ZIP has too many files.',
    file_too_large: 'One file in the ZIP is larger than 2 MB.',
    archive_too_large_unpacked: 'The ZIP is too large once unpacked.',
    suspicious_compression: 'The ZIP was refused because a file is compressed in a suspicious way.',
    overlapping_entries: 'The ZIP is malformed and was refused.',
    duplicate_entry: 'The ZIP has two files with the same name.',
    path_conflict: 'The ZIP has a file and a folder with the same name.',
    encrypted_entry: 'Password-protected ZIPs are not supported.',
    unsupported_compression: 'The ZIP uses a compression method that is not supported.',
    corrupt_entry: 'The ZIP is damaged (a file does not match its checksum).',
};
const fail = (status, code, message, extra = {}) => ({ ok: false, status, code, message, ...extra });

function deriveTitle(indexHtml, hint) {
    const clean = (s) => String(s || '').replace(/<[^>]*>/g, ' ').replace(/[\0-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
    const explicit = clean(hint);
    if (explicit) return explicit;
    const m = /<title[^>]{0,200}>([\s\S]{0,300}?)<\/title>/i.exec(indexHtml.slice(0, HEAD_BYTES));
    return clean(m && m[1]) || 'Imported app';
}

/** Local files the page points at that are not in the bundle (warnings only). */
function missingReferences(indexPath, indexHtml, have) {
    const dir = indexPath.includes('/') ? indexPath.slice(0, indexPath.lastIndexOf('/') + 1) : '';
    const out = [];
    for (const m of indexHtml.slice(0, HEAD_BYTES).matchAll(/\b(?:src|href)\s{0,10}=\s{0,10}["']([^"']{1,300})["']/gi)) {
        const ref = m[1].trim().replace(/[#?].*$/s, '');
        if (!ref || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(ref)) continue;
        const target = ref.startsWith('/') ? ref.slice(1) : `${dir}${ref}`.replace(/^\.\//, '');
        if (target.includes('..') || !/\.[A-Za-z0-9]{1,6}$/.test(target)) continue;
        if (!have.has(target) && !out.includes(target)) out.push(target);
        if (out.length >= 10) break;
    }
    return out;
}

/**
 * @param {{ zip?: Buffer, html?: string, title?: string }} input exactly one of zip / html
 * @returns {{ok:true, bundle:Buffer, title:string, files:{path:string,size:number}[], skipped:{path:string,reason:string}[], warnings:string[], siteRoot:string}
 *         | {ok:false, status:number, code:string, message:string, findings?:object[]}}
 */
export function prepareImport({ zip, html, title: titleHint } = {}, { limits = IMPORT_LIMITS } = {}) {
    let candidates = [];
    const skipped = [];
    let siteRoot = '';
    if (typeof html === 'string') {
        const data = Buffer.from(html, 'utf8');
        if (data.length > MAX_PASTE_BYTES) return fail(413, 'html_too_large', 'Pasted HTML is larger than 1 MB.');
        if (!/</.test(html) || html.trim().length < 15) return fail(422, 'no_index_html', 'Paste a full HTML page.');
        candidates = [{ path: 'index.html', data }];
    } else if (Buffer.isBuffer(zip)) {
        let read;
        try { read = readZip(zip, { limits, onUnsafePath: 'reject' }); }
        catch (err) {
            if (err instanceof ZipError) return fail(err.code === 'zip_too_large' || err.code === 'file_too_large' || err.code === 'archive_too_large_unpacked' ? 413 : 400, err.code, REFUSAL[err.code] || 'The ZIP could not be read.');
            throw err;
        }
        skipped.push(...read.skipped);
        const roots = findSiteRoot(read.files.map((f) => f.path));
        if (roots.length === 0) return fail(422, 'no_index_html', 'No index.html found. Import a static site: index.html at the top of the ZIP, or inside a dist, build or out folder.');
        const byPath = new Map(read.files.map((f) => [f.path, f]));
        // First root whose page is not an unbuilt framework entry. A framework source project with no build folder is a clear, specific refusal.
        siteRoot = null;
        for (const r of roots) { if (!FRAMEWORK_SOURCE.test(byPath.get(`${r}index.html`).data.toString('utf8', 0, HEAD_BYTES))) { siteRoot = r; break; } }
        if (siteRoot === null) return fail(422, 'framework_source', 'This looks like an unbuilt framework project (its page loads source files such as /src/main.tsx). Run its build and import the build folder (dist, build or out) instead.');
        for (const f of read.files) {
            if (!f.path.startsWith(siteRoot)) { skipped.push({ path: f.path, reason: 'outside_site_root' }); continue; }
            candidates.push({ path: f.path.slice(siteRoot.length), data: f.data });
        }
    } else return fail(400, 'bad_request', 'Send a ZIP file or pasted HTML.');

    const kept = [];
    for (const f of candidates) {
        const why = fileProblem(f.path, f.data);
        if (why) skipped.push({ path: f.path, reason: why }); else kept.push(f);
    }
    const index = kept.find((f) => f.path === 'index.html');
    if (!index) return fail(422, 'no_index_html', 'No usable index.html after removing files that are not allowed.', { skipped: skipped.slice(0, 50) });
    if (index.data.toString('utf8').trim().length < 15) return fail(422, 'no_index_html', 'index.html is empty.');

    // A best-effort check, not a guarantee: it looks for obvious hard-coded keys and obvious calls to other sites (the scanner the generator
    // uses on its own output, vendored byte-identical). It does not stop an app from reaching other hosts in ways it does not look for.
    // (The scanner reads only .html/.js/.mjs by name, so a .svg or .css is handed over under an .html name and mapped back for the report.)
    const scanInput = {}, secretInput = {}, realPath = {};
    for (const f of kept) {
        const ext = extOf(f.path);
        if (SCANNED_EXT.has(ext)) { const key = ext === 'svg' || ext === 'css' ? `${f.path}.html` : f.path; scanInput[key] = f.data.toString('utf8'); realPath[key] = f.path; }
        else if (SECRET_ONLY_EXT.has(ext)) { secretInput[f.path] = f.data.toString('utf8'); realPath[f.path] = f.path; }
    }
    const problems = [...scanFrontEnd(scanInput, { allowedHosts: [PROXY_HOST] }).problems, ...scanSecretsOnly(secretInput).problems];
    if (problems.length > 0) {
        const findings = problems.slice(0, 20).map(({ kind, file, line }) => ({ kind, file: realPath[file] || file, line }));
        return fail(422, 'scan_failed', 'The import was refused by a best-effort check: it found what looks like a secret key, or a call to another site. Remove those and try again. The check is not a guarantee.', { findings });
    }

    const warnings = [];
    const indexText = index.data.toString('utf8');
    if (!/name=["']viewport["']/i.test(indexText)) warnings.push('missing_viewport_meta');
    const external = indexText.slice(0, HEAD_BYTES).match(/(?:src|href)\s{0,10}=\s{0,10}["']https?:\/\/[^"']{1,500}["']/gi);
    if (external) warnings.push(`external_resources:${external.length}`);
    const missing = missingReferences('index.html', indexText, new Set(kept.map((f) => f.path)));
    for (const m of missing) warnings.push(`missing_file:${m}`);

    kept.sort((a, b) => (a.path === 'index.html' ? -1 : b.path === 'index.html' ? 1 : a.path.localeCompare(b.path)));
    const bundle = writeZip(kept);
    return {
        ok: true, bundle, siteRoot,
        title: deriveTitle(indexText, titleHint),
        files: kept.map((f) => ({ path: f.path, size: f.data.length })),
        skipped: skipped.slice(0, 50), warnings,
    };
}
