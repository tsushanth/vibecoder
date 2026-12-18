// App-specific progress lines (build server lib/progressText.js): the line for the stage a build is in, written for this app in the
// request's language ("Setting up the menu and the WhatsApp order…"). The stage itself still comes only from the build server.
// Off unless PROGRESS_TEXT_ENABLED is exactly "true": then the line is dropped on arrival and progress is exactly as before.
export const progressTextOn = (env = process.env) => env.PROGRESS_TEXT_ENABLED === 'true';

export const STAGE_TEXT_MAX = 120;

/** One plain line from the build server, checked again here (no links, markup or control characters), or null. */
export function cleanStageText(v) {
    if (typeof v !== 'string') return null;
    const s = v
        .replace(/https?:\/\/\S+|www\.\S+/gi, ' ')
        .replace(/<[^>]{0,200}>/g, '')
        .replace(/[\u0000-\u001f\u007f‪-‮⁦-⁩]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    if (!/[\p{L}\p{N}]/u.test(s)) return null;
    const chars = Array.from(s);
    return chars.length <= STAGE_TEXT_MAX ? s : `${chars.slice(0, STAGE_TEXT_MAX - 1).join('')}…`;
}
