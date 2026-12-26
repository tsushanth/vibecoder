// The reference picture a creator attaches: checked from its bytes, stripped of what the model does not need (camera
// metadata such as the place a photo was taken, comments, anything appended after the picture), and sent only to models
// that accept pictures.

// The models of the default chain whose public OpenRouter listing includes picture input (checked 2026-12-03);
// deepseek/deepseek-v4-pro is text only. DIRECT_VISION_MODELS replaces the list; set to an empty string, no picture is sent.
export const DEFAULT_VISION_MODELS = ['openai/gpt-5.6-luna', 'openai-direct/gpt-5.6-luna', 'moonshotai/kimi-k2.7-code'];
export const MAX_IMAGE_BYTES = 15 * 1024 * 1024;

export function visionModelSet(env = process.env) {
    const raw = env?.DIRECT_VISION_MODELS;
    const list = raw === undefined ? DEFAULT_VISION_MODELS : String(raw).split(',');
    return new Set(list.map((m) => m.trim()).filter(Boolean));
}

function sniffMime(buf) {
    if (buf.length >= 8 && buf.readUInt32BE(0) === 0x89504e47 && buf.readUInt32BE(4) === 0x0d0a1a0a) return 'image/png';
    if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
    if (buf.length >= 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
    if (buf.length >= 6 && /^GIF8[79]a$/.test(buf.toString('latin1', 0, 6))) return 'image/gif';
    return null;
}

// Which way up a camera JPEG goes (1-8), read from its Exif block. null when it does not say.
function exifOrientation(seg) {
    if (seg.length < 18 || seg.toString('latin1', 4, 10) !== 'Exif\0\0') return null;
    const t = seg.subarray(10);
    const le = t.toString('latin1', 0, 2) === 'II';
    const u16 = (o) => (le ? t.readUInt16LE(o) : t.readUInt16BE(o));
    const u32 = (o) => (le ? t.readUInt32LE(o) : t.readUInt32BE(o));
    const ifd = u32(4);
    if (ifd + 2 > t.length) return null;
    for (let i = 0, n = u16(ifd); i < n; i++) {
        const e = ifd + 2 + i * 12;
        if (e + 12 > t.length) break;
        if (u16(e) === 0x0112) { const v = u16(e + 8); return v >= 1 && v <= 8 ? v : null; }
    }
    return null;
}

// An Exif block that says only which way up the picture goes.
const orientationSegment = (v) => Buffer.from([0xff, 0xe1, 0x00, 0x22, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00, 0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08, 0x00, 0x01, 0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, v, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);

// Keeps the picture data, the JFIF and Adobe headers and the colour profile. Returns null for a file that cannot be walked.
function cleanJpeg(buf) {
    const out = [buf.subarray(0, 2)];
    let orientation = null;
    let i = 2;
    while (i + 1 < buf.length) {
        if (buf[i] !== 0xff) return null;
        const marker = buf[i + 1];
        if (marker === 0xff) { i += 1; continue; } // fill byte
        if (marker === 0xd9) { // end of picture: whatever follows (a motion photo's video, a second image) is left behind
            out.push(buf.subarray(i, i + 2));
            if (orientation > 1) out.splice(1, 0, orientationSegment(orientation));
            return Buffer.concat(out);
        }
        if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { out.push(buf.subarray(i, i + 2)); i += 2; continue; }
        if (i + 4 > buf.length) return null;
        const len = buf.readUInt16BE(i + 2);
        const end = i + 2 + len;
        if (len < 2 || end > buf.length) return null;
        const seg = buf.subarray(i, end);
        if (marker === 0xe1) orientation ??= exifOrientation(seg);
        const isApp = marker >= 0xe0 && marker <= 0xef;
        const keepApp = marker === 0xe0 || marker === 0xee || (marker === 0xe2 && seg.toString('latin1', 4, 15) === 'ICC_PROFILE');
        if (marker !== 0xfe && (!isApp || keepApp)) out.push(seg);
        i = end;
        if (marker === 0xda) { // compressed data runs until the next real marker
            let j = i;
            while (j + 1 < buf.length && !(buf[j] === 0xff && buf[j + 1] !== 0x00 && buf[j + 1] !== 0xff && !(buf[j + 1] >= 0xd0 && buf[j + 1] <= 0xd7))) j += 1;
            if (j + 1 >= buf.length) return null;
            out.push(buf.subarray(i, j));
            i = j;
        }
    }
    return null;
}

const PNG_DROP = new Set(['eXIf', 'tEXt', 'zTXt', 'iTXt', 'tIME']);
function cleanPng(buf) {
    const out = [buf.subarray(0, 8)];
    for (let i = 8; i + 12 <= buf.length;) {
        const end = i + 12 + buf.readUInt32BE(i);
        if (end > buf.length) return null;
        const type = buf.toString('latin1', i + 4, i + 8);
        if (!PNG_DROP.has(type)) out.push(buf.subarray(i, end));
        if (type === 'IEND') return Buffer.concat(out);
        i = end;
    }
    return null;
}

function cleanWebp(buf) {
    const total = Math.min(buf.length, 8 + buf.readUInt32LE(4));
    const chunks = [];
    for (let i = 12; i + 8 <= total;) {
        const size = buf.readUInt32LE(i + 4);
        if (i + 8 + size > total) return null;
        const end = Math.min(total, i + 8 + size + (size & 1));
        const type = buf.toString('latin1', i, i + 4);
        if (type !== 'EXIF' && type !== 'XMP ') {
            const chunk = Buffer.from(buf.subarray(i, end));
            if (type === 'VP8X' && size >= 1) chunk[8] &= ~0x0c; // "has Exif" and "has XMP" flags
            chunks.push(chunk);
        }
        i = end;
    }
    if (!chunks.length) return null;
    const body = Buffer.concat([Buffer.from('WEBP'), ...chunks]);
    const head = Buffer.alloc(8);
    head.write('RIFF', 0);
    head.writeUInt32LE(body.length, 4);
    return Buffer.concat([head, body]);
}

const CLEAN = { 'image/jpeg': cleanJpeg, 'image/png': cleanPng, 'image/webp': cleanWebp, 'image/gif': (b) => b };

/** { ok:true, image:{ dataUrl, mime, bytes } } or { ok:false, reason: 'image_unreadable' | 'image_too_large' }. */
export function prepareImage(base64, { maxBytes = MAX_IMAGE_BYTES } = {}) {
    const unreadable = { ok: false, reason: 'image_unreadable' };
    if (typeof base64 !== 'string' || !base64) return unreadable;
    const text = base64.replace(/^data:[^,]*,/, '');
    // size from the text length, before decoding anything large (the extra eighth allows for line breaks in the text)
    if (text.length > Math.ceil(maxBytes / 3) * 4 * 1.125) return { ok: false, reason: 'image_too_large' };
    const buf = Buffer.from(text, 'base64');
    if (buf.length > maxBytes) return { ok: false, reason: 'image_too_large' };
    const mime = sniffMime(buf);
    if (!mime) return unreadable; // includes HEIC, which the models do not take
    const clean = CLEAN[mime](buf);
    if (!clean) return unreadable;
    return { ok: true, image: { dataUrl: `data:${mime};base64,${clean.toString('base64')}`, mime, bytes: clean.length } };
}
