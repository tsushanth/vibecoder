// ALL visible wording of the /from-screenshot page lives in this one file, so it can be swapped in one place.
//
// STATUS: APPROVED by the owner on 2026-12-06 (sections 1 to 4 of docs/from-screenshot-copy-DRAFT.md as written, plus the
// pictures note). The same strings are written out in that document (a test keeps the two in step); change both together and
// get the owner's OK for any change. English only; the translations (the site's other languages, and the Chrome extension
// listing) come later.
//
// Rules this wording follows: no vendor names (the provider disclosure says "AI model companies"); no claim the product does not
// keep (the picture is not stored by us after a build, per the 12-04 approved privacy text, but the provider retention is unknown,
// and the text says so); no promise about price.

export const COPY_STATUS = 'APPROVED 2026-12-06' as const;

export const SCREENSHOT_COPY = {
  // Page metadata
  metaTitle: 'Screenshot to app - recreate a page from a picture | VibeBuild',
  metaDescription: 'Paste or upload a screenshot and VibeBuild builds a web page that looks like it.',

  // Heading area
  title: 'Recreate a page from a screenshot',
  subtitle: 'Paste, drop or choose a picture of a page or a sketch. VibeBuild builds a web app that looks like it.',

  // Expectation note under the subtitle (owner approved 2026-12-06)
  picturesNote: 'Pictures are not carried over. Check the text.',

  // Drop zone
  dropPrompt: 'Paste a screenshot (Ctrl+V or Cmd+V), drop a picture here, or',
  chooseFile: 'choose a file',
  dropActive: 'Drop the picture to add it',
  formatsHint: 'PNG, JPEG, WebP or GIF, up to 15 MB.',

  // After a picture is added
  previewAlt: 'The picture that will be sent',
  previewLabel: 'This is the exact picture that will be sent.',
  removePicture: 'Remove picture',
  replacePicture: 'Use a different picture',

  // Optional note
  noteLabel: 'Anything the build should know (optional)',
  notePlaceholder: 'For example: make the menu a hamburger menu on phones',

  // Consent and provider disclosure (from section 5.2 of the reach report, adapted for the web page).
  // consentLine is shown directly above the build button, before anything is sent.
  consentLine: 'Your picture is sent to AI model companies to build the app. Do not add private pages or personal details.',
  providerDisclosure: 'The AI companies that process it have their own terms, and we have not checked how long they keep it. Text in the picture can end up in the app, and anyone with the app’s address can see it once you publish.',
  noStorageLine: 'We do not keep the picture after the build.',

  // Build button and sign-in
  buildButton: 'Send picture and build',
  signedOutButton: 'Sign in to build',
  signedOutNote: 'You will be asked to sign in first. Your picture stays in this browser until the build starts.',
  haveAccount: 'Already have an account? Sign in',
  working: 'Preparing the picture…',

  // Problems
  errorType: 'That file is not a supported picture. Use PNG, JPEG, WebP or GIF.',
  errorSize: 'That picture is larger than 15 MB. Use a smaller one.',
  errorEmpty: 'That file is empty.',
  errorUnreadable: 'We could not read that picture. Try another one.',
  errorKeep: 'We could not keep the picture while you sign in. Add it again after signing in.',
} as const;

export type ScreenshotCopy = typeof SCREENSHOT_COPY;

/**
 * Sent to the build as the description when the person adds no note. It is an instruction to the builder, not shown on the
 * page; it becomes the project's description and title, so the words matter and are in the drafts file too.
 */
export const DEFAULT_BUILD_PROMPT =
  'Recreate the page shown in the attached picture as closely as you can: the same layout, colours, fonts, spacing and text.';

/** Prefix for a typed note, added after the default instruction. */
export const NOTE_PREFIX = 'Also: ';

/** Longest note the page accepts; the default instruction plus the prefix plus the note stays under the build endpoint's 2000. */
export const NOTE_MAX = 500;
