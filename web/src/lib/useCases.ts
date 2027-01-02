// Copy for the use-case pages (/use-cases/<slug>), one search phrase each. Every claim here is something the product does today:
// plain-words build, automated checks with a fix pass, live preview, versions, one-tap publish, custom domains, Android APK and
// Google Play (.aab) export, the Android app, the Telegram bot and Explore. Photos are Unsplash (free license), saved in
// public/images/use-cases. Keep it ASCII. Kept free of '@/' imports.

import type { USE_CASE_SLUGS } from './seo.ts';

export type UseCaseSlug = (typeof USE_CASE_SLUGS)[number];

export interface UseCase {
  slug: UseCaseSlug;
  metaTitle: string; // <= 60 characters
  metaDescription: string; // <= 155 characters
  eyebrow: string;
  h1: string;
  intro: string;
  hero: { src: string; alt: string };
  steps: ReadonlyArray<{ title: string; detail: string }>;
  highlights: ReadonlyArray<{ title: string; detail: string }>;
  ideasTitle: string;
  ideas: ReadonlyArray<string>;
  photo: { src: string; alt: string };
  photoCaption: { title: string; detail: string };
  faqs: ReadonlyArray<{ q: string; a: string }>;
  cta: string;
}

// Unsplash photo ids (unsplash.com/photos/<id>, Unsplash License): friends 1522202176988-66273c2fd55f, desk 1522199755839-a2bacb67c546,
// android 1598327105666-5b89351aff97, sketch 1581291518857-4e27b48ff24e, checklist 1484480974693-6ca0a78fb36b. 1200x800 JPEG.
const PHOTO = {
  friends: { src: '/images/use-cases/friends-building-together.jpg', alt: 'Three friends laughing together around a table with laptops' },
  desk: { src: '/images/use-cases/laptop-warm-desk.jpg', alt: 'A laptop on a wooden desk with warm string lights and a copper mug' },
  android: { src: '/images/use-cases/android-phone-apps.jpg', alt: 'An Android phone showing its home screen with app icons and the Play Store' },
  sketch: { src: '/images/use-cases/sketching-app-idea.jpg', alt: 'A hand sketching app screens on paper with a pen' },
  checklist: { src: '/images/use-cases/notebook-checklist.jpg', alt: 'A hand writing a checklist in a paper notebook' },
} as const;

export const USE_CASES: Record<UseCaseSlug, UseCase> = {
  'ai-app-builder': {
    slug: 'ai-app-builder',
    metaTitle: 'No-Code AI App Builder: Describe It, Get an App | VibeBuild',
    metaDescription: 'VibeBuild is an AI app builder for people who do not code. Describe your app in plain words and get a working app with a live link in minutes.',
    eyebrow: 'AI app builder',
    h1: 'The AI app builder that starts with one sentence',
    intro: 'Tell VibeBuild what you want in plain words. It plans the app, writes it, checks that it runs, and opens a live preview you can share. No code, no setup, no templates to fight with.',
    hero: PHOTO.friends,
    steps: [
      { title: 'Describe it', detail: 'Type what the app should do, the way you would explain it to a friend.' },
      { title: 'VibeBuild builds it', detail: 'The AI writes the app, then automated checks open it in a browser. When a check fails, the AI fixes the problem before showing you the result.' },
      { title: 'Try it live', detail: 'Your app opens in a live preview in about a minute. Tap around and see how it feels.' },
      { title: 'Change anything', detail: 'Ask for changes in the chat, like "add a dark mode". Every change is saved as a version you can go back to.' },
    ],
    highlights: [
      { title: 'One-tap publish', detail: 'Publish and your app gets its own web address on vibebuild.cc. You can also connect your own domain.' },
      { title: 'Build from anywhere', detail: 'Use it on the web, in the Android app, or by messaging the VibeBuild Telegram bot. Your projects stay in one account.' },
      { title: 'Start from a picture', detail: 'Paste a screenshot of a page you like and VibeBuild builds a page that looks like it.' },
      { title: 'Learn from others', detail: 'Explore apps other people built, open them, and remix one into your own starting point.' },
    ],
    ideasTitle: 'What people build with it',
    ideas: ['Habit and goal trackers', 'Budget and expense calculators', 'Quizzes and small games', 'Landing pages for a side project', 'Booking and sign-up forms', 'Dashboards for your own numbers'],
    photo: PHOTO.desk,
    photoCaption: { title: 'Made for people with ideas, not just developers', detail: 'If you can describe what you want, you can build it. Developers can use it too, to get a working first version fast.' },
    faqs: [
      { q: 'What is an AI app builder?', a: 'An AI app builder turns a plain-language description into a working app. With VibeBuild you describe the app, the AI writes it, and you get a live preview you can change by chatting.' },
      { q: 'Do I need to know how to code?', a: 'No. You describe what you want and ask for changes in plain words. VibeBuild writes and updates the code for you.' },
      { q: 'How long does a build take?', a: 'Most apps open in a live preview in about a minute.' },
      { q: 'Can I share what I build?', a: 'Yes. Publish your app and it gets a web address anyone can open. You can also connect your own domain.' },
    ],
    cta: 'Build your first app',
  },
  'build-android-app-without-code': {
    slug: 'build-android-app-without-code',
    metaTitle: 'Build an Android App Without Code | VibeBuild',
    metaDescription: 'Describe your app in plain words and VibeBuild builds it. Install it on your phone as an APK, or download an app bundle to publish on Google Play.',
    eyebrow: 'Android apps without code',
    h1: 'Build an Android app without writing code',
    intro: 'Describe the app you want and VibeBuild builds it for you. When you like it, download it as an Android APK to install on your phone, or as an app bundle (.aab) ready to upload to Google Play.',
    hero: PHOTO.android,
    steps: [
      { title: 'Describe your app', detail: 'Say what it should do and how it should look, in plain words. On the web or in the VibeBuild Android app.' },
      { title: 'Try it right away', detail: 'VibeBuild builds the app and opens a live preview in about a minute. Ask for changes until it feels right.' },
      { title: 'Download the APK', detail: 'Export an Android APK and install it on your phone to use your app like any other.' },
      { title: 'Publish on Google Play', detail: 'Choose Download for Google Play to get an app bundle (.aab). For a first release VibeBuild makes a new upload key for you.' },
    ],
    highlights: [
      { title: 'Your own package name', detail: 'Pick your app\'s permanent ID on Google Play, like com.yourname.appname.' },
      { title: 'Your key stays with you', detail: 'The upload key comes in your download with its password. VibeBuild does not keep a copy.' },
      { title: 'Updates the same way', detail: 'Change your app in the chat, then download a new bundle with your upload key attached for the next release.' },
      { title: 'Build on your phone', detail: 'The VibeBuild Android app lets you describe, preview and change apps on the go, synced with the web.' },
    ],
    ideasTitle: 'Android apps you can build this way',
    ideas: ['A habit tracker for your own routine', 'A shopping or packing list', 'A flashcard app for studying', 'A tip or unit calculator', 'A simple game for your kids', 'A menu or info app for a small business'],
    photo: PHOTO.friends,
    photoCaption: { title: 'Share it with the people who will use it', detail: 'Send the APK to friends and family, or put it on Google Play for everyone. Your app also keeps a web link, so it opens in any browser too.' },
    faqs: [
      { q: 'Can I really build an Android app without coding?', a: 'Yes. You describe the app in plain words and VibeBuild writes it. You then export it as an Android APK or as an app bundle for Google Play, without touching code.' },
      { q: 'What is the difference between the APK and the .aab?', a: 'The APK installs directly on an Android phone. The .aab (Android App Bundle) is the file you upload to Google Play Console to publish your app in the store.' },
      { q: 'Do I need a key to sign my app?', a: 'For a first release VibeBuild makes a new upload key for you and includes it, with its password, in the download. Keep it safe: you attach it again for every update.' },
      { q: 'Can I build from my phone?', a: 'Yes. The VibeBuild app on Google Play lets you describe, preview and change apps on your phone, and your projects sync with the web.' },
    ],
    cta: 'Build your Android app',
  },
  'turn-idea-into-app': {
    slug: 'turn-idea-into-app',
    metaTitle: 'Turn Your Idea Into an App in Minutes | VibeBuild',
    metaDescription: 'Have an app idea? Describe it in a sentence and VibeBuild turns it into a working app with a live link. Then shape it by chatting, no code needed.',
    eyebrow: 'From idea to app',
    h1: 'Turn your idea into an app today',
    intro: 'You do not need a developer, a design file or a plan to start. Write your idea in a sentence and VibeBuild turns it into a working app you can open, try and share.',
    hero: PHOTO.sketch,
    steps: [
      { title: 'Write the idea down', detail: 'One sentence is enough, like "a plant watering tracker that shows which plants are due today".' },
      { title: 'See it working', detail: 'VibeBuild plans the screens, writes the app and checks that it runs. It opens live in about a minute.' },
      { title: 'Shape it by talking', detail: 'Ask for what is missing: another screen, different colors, a new button. Each change is saved as a version.' },
      { title: 'Put it in front of people', detail: 'Publish to get a link anyone can open, connect your own domain, or export it for Android.' },
    ],
    highlights: [
      { title: 'Test an idea before you invest', detail: 'Get a working version in front of friends or customers and see if it is worth more of your time.' },
      { title: 'Start from a picture', detail: 'Have a sketch or a page you like? Paste a screenshot and VibeBuild builds a page that looks like it.' },
      { title: 'Ideas in any language', detail: 'Message the VibeBuild Telegram bot in any of 26 languages and get a live link back in the chat.' },
      { title: 'Borrow a head start', detail: 'Browse apps other people built on Explore and remix one into your own idea.' },
    ],
    ideasTitle: 'Ideas that make great first apps',
    ideas: ['A sign-up page for an event', 'A price calculator for your services', 'A recipe box for your family', 'A reading log or book club tracker', 'A quiz for your class or team', 'A portfolio page for your work'],
    photo: PHOTO.checklist,
    photoCaption: { title: 'That list of app ideas in your notes?', detail: 'Pick one and try it now. Building the first version takes about as long as making a coffee.' },
    faqs: [
      { q: 'How do I turn an idea into an app without coding?', a: 'Describe the idea to VibeBuild in plain words. It writes a working app, opens a live preview, and lets you change it by chatting until it matches what you had in mind.' },
      { q: 'How detailed does my idea need to be?', a: 'One sentence is enough to start. Add details later by asking for changes, for example "add a page for settings" or "make the buttons bigger".' },
      { q: 'What happens to my idea after it is built?', a: 'New apps are not listed anywhere: only you see them. If you publish one, anyone with its link can open it. You choose whether to show it on Explore.' },
      { q: 'Can I keep improving the app later?', a: 'Yes. Come back any time and ask for changes. Every change is saved as a version, so you can go back to an earlier one.' },
    ],
    cta: 'Turn my idea into an app',
  },
  'build-booking-app': {
    slug: 'build-booking-app',
    metaTitle: 'Build a Booking App Without Code | VibeBuild',
    metaDescription: 'Describe your booking app in plain words. VibeBuild builds it, publishes it to a link, and collects the bookings people send in your Data panel.',
    eyebrow: 'Booking apps',
    h1: 'Build a booking app for your business, no code needed',
    intro: 'Tell VibeBuild what people should be able to book: a haircut, a lesson, a table, a cleaning slot. It builds the booking page, checks that it works, and gives you a link to share with customers.',
    hero: PHOTO.desk,
    steps: [
      { title: 'Describe what people book', detail: 'For example "a booking page for my dog grooming service with three services, prices and a form to pick a day and time".' },
      { title: 'See it working', detail: 'VibeBuild writes the app and opens a live preview in about a minute. Try a booking yourself.' },
      { title: 'Make it yours', detail: 'Ask for changes in the chat: your colors, your opening hours, another service. Every change is saved as a version.' },
      { title: 'Share the link', detail: 'Publish it to its own web address and send it to customers, or connect your own domain.' },
    ],
    highlights: [
      { title: 'Bookings come to you', detail: 'When a visitor sends a booking, it is saved for you. You read the bookings, orders and messages people send in your Data panel in VibeBuild.' },
      { title: 'No sign-in for customers', detail: 'Customers open your link and book. They do not need an account.' },
      { title: 'Checked before you publish', detail: 'VibeBuild runs a security check on your app before it goes live and offers one-tap fixes.' },
      { title: 'Build on your phone', detail: 'Use the VibeBuild Android app to build and change your booking page on the go, synced with the web.' },
    ],
    ideasTitle: 'Booking apps people start with',
    ideas: ['Appointments for a salon or barber', 'Lessons with a tutor or coach', 'Table requests for a small restaurant', 'Home service visits like cleaning or plumbing', 'Sign-ups for a class or workshop', 'Room or equipment requests for a club'],
    photo: PHOTO.friends,
    photoCaption: { title: 'Made for small businesses and side projects', detail: 'Get a booking page up today, see if customers use it, and keep improving it by chatting.' },
    faqs: [
      { q: 'Can I build a booking app without coding?', a: 'Yes. Describe what people should book and VibeBuild builds the app for you. You change it by asking in plain words, and publish it to a link when it is ready.' },
      { q: 'Where do the bookings go?', a: 'Bookings that visitors send are saved for you, and you read them in your Data panel in VibeBuild.' },
      { q: 'Do my customers need an account?', a: 'No. Anyone with the link can open your booking page and send a booking.' },
      { q: 'Can I use my own domain?', a: 'Yes. A published app gets a web address on vibebuild.cc, and you can also connect your own domain.' },
    ],
    cta: 'Build my booking app',
  },
  'habit-tracker-app': {
    slug: 'habit-tracker-app',
    metaTitle: 'Make Your Own Habit Tracker App With AI | VibeBuild',
    metaDescription: 'Make a habit tracker that fits your routine. Describe it in plain words, VibeBuild builds it, and you change anything by chatting. No code needed.',
    eyebrow: 'Habit tracker apps',
    h1: 'Make a habit tracker that works the way you do',
    intro: 'Most habit apps make you fit their idea of a routine. Describe yours instead: the habits, how often, what counts as a win. VibeBuild builds the tracker and you keep shaping it until it feels right.',
    hero: PHOTO.checklist,
    steps: [
      { title: 'Describe your routine', detail: 'For example "a habit tracker for water, reading and a 20 minute walk, with a streak for each and a calm green design".' },
      { title: 'Try it right away', detail: 'VibeBuild builds the app and opens a live preview in about a minute. Tick off a habit and see how it feels.' },
      { title: 'Change anything', detail: 'Ask for a weekly view, a new habit, bigger buttons or a dark mode. Every change is saved as a version you can go back to.' },
      { title: 'Keep it on your phone', detail: 'Publish it and open the link on your phone, or build it in the VibeBuild Android app.' },
    ],
    highlights: [
      { title: 'Your habits, your rules', detail: 'Daily, weekly or a few times a week: describe how you track and the app is built around it.' },
      { title: 'Share it with a friend', detail: 'Publish your tracker and send the link, or make a shared one where a group keeps a leaderboard together.' },
      { title: 'Start from an idea card', detail: 'Not sure where to begin? Pick one of the idea cards in the app and change it into your own.' },
      { title: 'Free for now', detail: 'VibeBuild is free while it grows, with fair-use limits on builds and changes.' },
    ],
    ideasTitle: 'Trackers people build',
    ideas: ['A daily habit checklist with streaks', 'A water or sleep log', 'A reading log with a yearly goal', 'A workout tracker for your own plan', 'A study timer with a session count', 'A family chores chart'],
    photo: PHOTO.sketch,
    photoCaption: { title: 'Built for one person: you', detail: 'If an app store tracker never quite fit, describe the one you want and make it in a few minutes.' },
    faqs: [
      { q: 'Can I make my own habit tracker app without coding?', a: 'Yes. Describe the habits and how you want to track them, and VibeBuild builds the app. You change it by asking in plain words.' },
      { q: 'Can I use it on my phone?', a: 'Yes. Publish it and open its link on your phone, or build and change it in the VibeBuild Android app.' },
      { q: 'Can I track habits with friends?', a: 'Yes. Ask for a shared tracker, such as a group leaderboard, and everyone with the link can add to it without signing in.' },
      { q: 'Is it free?', a: 'VibeBuild is free for now, with no credit card. Fair use applies: up to 30 builds a day and 50 changes per project (current limits, they may change).' },
    ],
    cta: 'Make my habit tracker',
  },
};
