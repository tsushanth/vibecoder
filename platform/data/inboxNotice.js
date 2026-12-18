// The sentence added to the sign-in email of an app that has an `inbox` table (the app's maker reads what people send there, with the
// address they signed in with). Wording is the owner's to approve (docs: wording-1207-dataview); it is used only while INBOX_ENABLED is on.
export const INBOX_SIGNIN_NOTICE = 'The person who made this app can see your email address and what you send in it.';
export const hasInboxTable = (spec) => !!spec?.tables && Object.values(spec.tables).some((t) => t?.access === 'inbox');
