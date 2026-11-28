// Response headers for every page. Referrer-Policy "strict-origin": a link or a page load leaving a page sends the origin only, never
// the path, so a hard navigation from a signed-in page (/project/<id>) to a public page cannot carry that path to the visit counter
// as the "page you came from". Cross-origin visitors arriving from elsewhere are unaffected (their own policy applies).
export const SECURITY_HEADERS = [{ key: 'Referrer-Policy', value: 'strict-origin' }];
