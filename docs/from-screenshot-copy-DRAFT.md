# /from-screenshot wording: APPROVED by the owner 2026-12-06

Status: **approved** on 2026-12-06 (owner: "approve the wording and the pictures note"): sections 1 to 4 as written, with the
noStorageLine kept, consent as text above the button (no ticked box), providers not named, and the pictures note added to section 2.
Section 5 items are still not wired. The page reads every visible string from one file,
`web/src/lib/fromScreenshotCopy.ts`; to change wording, edit that file and this one together (a test,
`web/src/lib/fromScreenshotCopy.test.mts`, fails if a string in the file is missing from this document or the other way round
for the quoted strings below). Any change needs the owner's OK.

Rules applied: no vendor names (the disclosure says "AI model companies"); the privacy facts follow the 12-04 approved privacy
text (the picture is not stored in the database or in the app's files; a copy of the code can stay in a private repository until
the `delete_repo` scope is added, which is why "we do not keep the picture" is about the picture only); English only.

Source of the consent and disclosure lines: section 5.2 of the reach report
(`.../ext-next/reach/1-vibebuild.md`, "Proposed web drop-zone line" and the in-panel text), adapted for the web page.

## 1. The two lines that matter most (shown above the build button, before anything is sent)

| Id | Text |
|---|---|
| consentLine | Your picture is sent to AI model companies to build the app. Do not add private pages or personal details. |
| providerDisclosure | The AI companies that process it have their own terms, and we have not checked how long they keep it. Text in the picture can end up in the app, and anyone with the app’s address can see it once you publish. |
| noStorageLine | We do not keep the picture after the build. |

Open question for the owner: `noStorageLine` is true for builds from 12-04 on (verified with a throwaway account, DEPLOYED.md),
but the private code copy of a deleted project can survive until `delete_repo` is added. The line is about the picture, not the
code copy. Keep, soften, or drop?

## 2. Page text

| Id | Text |
|---|---|
| metaTitle | Screenshot to app - recreate a page from a picture \| VibeBuild |
| metaDescription | Paste or upload a screenshot and VibeBuild builds a web page that looks like it. |
| title | Recreate a page from a screenshot |
| subtitle | Paste, drop or choose a picture of a page or a sketch. VibeBuild builds a web app that looks like it. |
| picturesNote | Pictures are not carried over. Check the text. |
| dropPrompt | Paste a screenshot (Ctrl+V or Cmd+V), drop a picture here, or |
| chooseFile | choose a file |
| dropActive | Drop the picture to add it |
| formatsHint | PNG, JPEG, WebP or GIF, up to 15 MB. |
| previewAlt | The picture that will be sent |
| previewLabel | This is the exact picture that will be sent. |
| removePicture | Remove picture |
| replacePicture | Use a different picture |
| noteLabel | Anything the build should know (optional) |
| notePlaceholder | For example: make the menu a hamburger menu on phones |
| buildButton | Send picture and build |
| signedOutButton | Sign in to build |
| signedOutNote | You will be asked to sign in first. Your picture stays in this browser until the build starts. |
| haveAccount | Already have an account? Sign in |
| working | Preparing the picture… |

## 3. Problems

| Id | Text |
|---|---|
| errorType | That file is not a supported picture. Use PNG, JPEG, WebP or GIF. |
| errorSize | That picture is larger than 15 MB. Use a smaller one. |
| errorEmpty | That file is empty. |
| errorUnreadable | We could not read that picture. Try another one. |
| errorKeep | We could not keep the picture while you sign in. Add it again after signing in. |

## 4. Sent to the builder, shown to the person only as the project's title and description

| Id | Text |
|---|---|
| DEFAULT_BUILD_PROMPT | Recreate the page shown in the attached picture as closely as you can: the same layout, colours, fonts, spacing and text. |

If the person types a note, it is appended as `Also: <note>` (up to 500 characters).

## 5. Proposed but NOT wired yet

- Post-build line on a picture build, from the report: "Check the app for text copied from your picture before you publish it."
  It needs a small change on the Create page result screen; held until the wording is approved.
- Replacing the Create page's own attach hint ("AI will use this as visual guidance") with the consent line, so a picture attached
  there gets the same disclosure. That is a change to existing, already approved wording on another page; not touched here.

## 6. Decisions asked of the owner

1. Approve or edit sections 1 to 4.
2. Consent as a ticked box, or the text above the button only? Built as text above the button (the press of "Send picture and
   build" is the act). A ticked box is stronger evidence of consent but costs conversions; recommend text only on the web page,
   and the in-panel text with an explicit Send button in the extension.
3. Whether to name the AI providers. Built without names ("AI model companies"); the report's facts list them.
