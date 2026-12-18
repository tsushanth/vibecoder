/** The first `max` characters of `text`, never half of a two-unit character (an emoji): the database refuses such a row (PGRST102). */
export function cutText(text, max) {
    return String(text ?? '').slice(0, max).replace(/[\uD800-\uDBFF]$/, '');
}
