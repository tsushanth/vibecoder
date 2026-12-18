// Where the Android app lives (VibeBuild has no iPhone app). Edit this file to change a store link.

const PLAY_BASE = 'https://play.google.com/store/apps/details?id=com.kreativekoala.vibecoder';

/** Google Play listing, tagged so installs started from the landing page can be told apart. */
// `referrer` is what Google Play passes to the app after install (and shows in Play Console acquisition reports).
export const PLAY_STORE_URL = `${PLAY_BASE}&utm_source=vibebuild_web&utm_medium=landing&referrer=${encodeURIComponent('utm_source=vibebuild_web&utm_medium=landing&utm_campaign=play_badge')}`;
