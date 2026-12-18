// The privacy page wording for PostHog (signed-in pages only). It is returned only when the tool itself is switched on (the same
// NEXT_PUBLIC_POSTHOG_KEY that lib/posthog.ts needs), so the text cannot ship without the tool and the tool cannot run without the text.
// Wording needs the owner's approval before the key is set in production (standing rule).

import { isPublicProjectKey } from './posthog.ts';

export const POSTHOG_PRIVACY_HEADING = 'Signed-in pages (PostHog)';

export const POSTHOG_PRIVACY_TEXT =
  'The signed-in pages of the website (the dashboard, the app builder, settings, upgrade, welcome and community pages) use PostHog, a product analytics service hosted in the United States. ' +
  'It is not loaded on the public pages listed above, on the sign-in and sign-up pages, or in the Android app. ' +
  'After you sign in, PostHog receives your VibeBuild account ID (never your email address or phone number), the pages you open with any code or token removed from the address, ' +
  'your browser, operating system and device type, your approximate location worked out from your IP address, the campaign tag or website you came from on your first visit, ' +
  'a short reason code when a build, a change or an export fails, and details of technical errors that happen in your browser. ' +
  'It does not receive your prompts or your apps’ files, and it does not record your screen or your clicks. ' +
  'It keeps a random identifier in your browser’s local storage, not in a cookie. ' +
  'We use it to see whether people come back and what fails. ' +
  'It does nothing if your browser sends Do Not Track or Global Privacy Control.';

/** The heading and text to show, or null when PostHog is not switched on in this build. */
export function posthogPrivacy(key: string | undefined): { heading: string; text: string } | null {
  if (!isPublicProjectKey(key)) return null;
  return { heading: POSTHOG_PRIVACY_HEADING, text: POSTHOG_PRIVACY_TEXT };
}
