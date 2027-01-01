import type { Metadata } from 'next';
import { canonicalUrl, openGraphFor } from '@/lib/seo';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { MarketingHeader, MarketingFooter } from '@/components/landing/MarketingChrome';

const articles: Record<string, { title: string; seoTitle: string; description: string; date: string; readTime: string; content: string }> = {
  'what-is-vibe-coding': {
    seoTitle: 'What Is Vibe Coding? A Plain Guide | VibeBuild',
    description: 'Vibe coding means describing the app you want in plain language and letting AI write it. How it works, who it is for, and how to try it today.',
    title: 'What Is Vibe Coding? The Future of Software Development',
    date: '2026-03-20',
    readTime: '6 min read',
    content: `
## The Rise of Vibe Coding

Vibe coding is a revolutionary approach to software development where you describe what you want to build in natural language, and AI generates the complete application for you. Instead of writing code line by line, you communicate your vision — the "vibe" — and intelligent systems translate that into functional software.

The term was coined by Andrej Karpathy in early 2025, and it has since become one of the fastest-growing trends in the developer community. But vibe coding isn't just for developers — it's opening up app creation to designers, entrepreneurs, students, and anyone with an idea.

## How Vibe Coding Works

Traditional development requires you to learn programming languages, understand frameworks, manage dependencies, and debug complex issues. Vibe coding simplifies this to a conversation:

1. **Describe your app** — Tell the AI what you want. "Build me a task manager with categories, due dates, and a dark theme."
2. **AI generates the code** — The system creates HTML, CSS, and JavaScript (or any framework) based on your description.
3. **Review and iterate** — See a live preview, then refine with follow-up instructions. "Make the sidebar collapsible" or "Add a calendar view."
4. **Deploy instantly** — One click publishes your app to a live URL.

## Why Vibe Coding Matters

### Democratizing Software Creation
Not everyone who has great app ideas knows how to code. Vibe coding removes the technical barrier entirely. A teacher can build a classroom quiz app. A small business owner can create a customer portal. A designer can prototype a full application, not just a mockup.

### Speed of Development
What traditionally takes weeks can now happen in minutes. VibeBuild users regularly go from idea to deployed app in under 10 minutes. This isn't about replacing professional developers — it's about eliminating the boilerplate and busywork that slows everyone down.

### Learning by Doing
Interestingly, vibe coding is also a powerful learning tool. By seeing the AI-generated code alongside the live preview, aspiring developers can understand how apps are structured. It's like having a senior developer pair-programming with you at all times.

## Vibe Coding with VibeBuild

VibeBuild adds checks to vibe coding:

- **Build** — AI creates the app from your description
- **Check** — automated checks, including opening the app in a browser, look for problems
- **Fix** — when a check fails, the AI is asked to fix it before you see the app

You then try the app in the live preview and ask for changes until it does what you want.

## The Future

Vibe coding is still in its early days. As AI models become more capable, we'll see even more complex applications generated from simple descriptions. Full-stack apps with databases, authentication, and real-time features are already possible. The gap between "I have an idea" and "I have a live app" has never been smaller.

Whether you're a seasoned developer looking to prototype faster or someone who's never written a line of code, vibe coding opens up new possibilities. The future of software development isn't about writing more code — it's about describing better visions.
    `,
  },
  'build-web-app-without-coding': {
    seoTitle: 'How to Build a Web App Without Coding | VibeBuild',
    description: 'A step-by-step guide to going from an app idea to a live web app without writing code: describe it, test the preview, refine it and publish.',
    title: 'How to Build a Web App Without Writing a Single Line of Code',
    date: '2026-03-18',
    readTime: '8 min read',
    content: `
## From Idea to Live App in Minutes

You don't need to be a programmer to build a web app. With AI-powered tools like VibeBuild, anyone can go from an idea to a fully functional, deployed web application without writing a single line of code. Here's exactly how to do it.

## Step 1: Define Your App Idea

Before you start, spend a few minutes thinking about what you want to build. The clearer your description, the better the result. Good descriptions include:

- **What the app does** — "A recipe organizer where I can save, tag, and search recipes"
- **Key features** — "It should have categories, a search bar, and the ability to add photos"
- **Design preferences** — "Modern, clean design with a warm color palette"
- **Target audience** — "For home cooks who want to organize family recipes"

## Step 2: Generate Your App

Open VibeBuild and paste your description into the prompt. VibeBuild takes it from there:

1. The AI writes the complete app
2. Automated checks look for errors, including opening the app in a browser
3. When a check fails, the AI is asked to fix the problem

When it is done you get a live preview you can try right away.

## Step 3: Iterate and Refine

Your first generation is a starting point. Use follow-up prompts to refine:

- "Add a dark mode toggle"
- "Make the recipe cards show cooking time"
- "Add a favorites section at the top"
- "Change the header color to dark green"

Each iteration builds on the previous version, so you never lose progress.

## Step 4: Deploy to a Live URL

When you're happy with your app, click "Publish." VibeBuild gives you a live URL instantly — no server setup, no domain configuration, no hosting fees. Your app is accessible to anyone with the link.

You can also connect a custom domain for a fully branded experience.

## Step 5: Share and Get Feedback

Share your app URL with friends, colleagues, or potential users. Because VibeBuild apps are standard web apps, they work on any device — desktop, tablet, or mobile.

## Real Examples from the Community

VibeBuild users have built everything from:
- **Personal finance trackers** that visualize spending patterns
- **Workout logging apps** with exercise libraries and progress charts
- **Study flashcard systems** with spaced repetition algorithms
- **Small business landing pages** with contact forms and testimonials
- **Interactive quizzes and games** for education and entertainment

All without writing a single line of code.

## Tips for Better Results

1. **Be specific** — "A blue button" is better than "make it look nice"
2. **Describe behavior** — "When the user clicks Add, show a form with name and email fields"
3. **Iterate in small steps** — One change at a time gives you more control
4. **Look at community apps** — Browse other users' projects for inspiration

## Getting Started

Ready to build? Head to [VibeBuild](https://vibebuild.cc/signup) and create your free account. VibeBuild is free for now, with every feature included and no credit card needed. A generous daily fair-use limit keeps things fair for everyone — plenty to prototype and experiment.

The barrier between having an idea and having a live app has never been lower. What will you build?
    `,
  },
  'vibebuild-vs-bolt-vs-lovable': {
    seoTitle: 'VibeBuild vs Bolt vs Lovable: AI App Builders Compared',
    description: 'Comparing three AI app builders, VibeBuild, Bolt and Lovable: how each one works, who it suits, and what to look for when you choose one.',
    title: 'VibeBuild vs Bolt vs Lovable: Which AI App Builder Should You Use?',
    date: '2026-03-15',
    readTime: '10 min read',
    content: `
## Choosing the Right AI App Builder

The AI app builder space has exploded in 2025-2026, with several platforms competing to be the best way to turn ideas into functional applications. In this comparison, we'll look at three popular options: VibeBuild, Bolt, and Lovable.

## Overview

### VibeBuild
VibeBuild writes your app with AI, runs automated checks on it, and asks the AI to fix what fails before you see it. Available on the web and as an Android app, and you can export an app as an Android APK.

### Bolt (by StackBlitz)
Bolt runs entirely in the browser using WebContainers technology. It can install npm packages, run Node.js, and create full-stack applications. Strong focus on the developer experience.

### Lovable
Lovable (formerly GPT Engineer) specializes in creating React applications with Supabase backends. It emphasizes full-stack capabilities with database integration out of the box.

## Feature Comparison

### Code Quality
- **VibeBuild**: Automated checks catch many errors and ask the AI to fix them before you see the app.
- **Bolt**: Generates code in a single pass. Quality depends heavily on prompt quality. May require more manual iteration.
- **Lovable**: Good React code generation, but sometimes over-engineers simple apps with unnecessary abstractions.

### Deployment
- **VibeBuild**: One-click deploy to a live URL. Custom domains are included. Community sharing built in.
- **Bolt**: Preview in browser, but deployment requires manual export or StackBlitz hosting.
- **Lovable**: Deploys to Netlify or similar services. Requires connecting external accounts.

### Community
- **VibeBuild**: Built-in community gallery where you can browse, fork, and remix other users' apps. This is a unique differentiator.
- **Bolt**: No built-in community features.
- **Lovable**: Discord community, but no in-app sharing.

### Pricing
- **VibeBuild**: Free for now, every feature included, with a daily fair-use limit
- **Bolt**: Free tier with limited tokens, Pro at $20/month
- **Lovable**: Free tier with limited credits, paid plans start at $20/month

### Mobile Access
- **VibeBuild**: Android app for building on the go (no iPhone app)
- **Bolt**: Browser-only
- **Lovable**: Browser-only

## When to Use Each

**Choose VibeBuild if:**
- You want the fastest path from idea to deployed app
- You value community and discovering what others have built
- You want to build on an Android phone
- You want affordable pricing

**Choose Bolt if:**
- You're a developer who wants full control over the tech stack
- You need npm packages and Node.js capabilities
- You're building complex full-stack applications

**Choose Lovable if:**
- You specifically need React + Supabase apps
- You want AI-generated database schemas
- You're building data-driven applications

## Conclusion

Each platform has its strengths. VibeBuild excels at speed, simplicity, and community — making it ideal for rapid prototyping, non-developers, and anyone who wants to go from idea to live app as fast as possible. Bolt and Lovable offer more developer-oriented features for those who need fine-grained control.

The best way to decide? Try all three with their free tiers and see which workflow clicks for you.
    `,
  },
  '5-apps-you-can-build-with-ai': {
    seoTitle: '5 Apps You Can Build With AI in Minutes | VibeBuild',
    description: 'Five example apps you can build by describing them to an AI app builder, from a budget tracker to a quiz, with the prompts to try yourself.',
    title: '5 Impressive Apps You Can Build with AI in Under 10 Minutes',
    date: '2026-03-12',
    readTime: '5 min read',
    content: `
## What Can You Really Build?

When people hear "AI app builder," they often imagine simple landing pages or basic to-do lists. But the reality is far more impressive. Here are five real-world apps built by VibeBuild users — each created in under 10 minutes.

## 1. Personal Budget Dashboard

**Prompt:** "Build a personal finance dashboard where I can add income and expenses by category, see a monthly summary with charts, and track my savings goal progress."

**What it does:**
- Add transactions with amount, category, and date
- Pie chart showing spending by category
- Line chart showing monthly trends
- Savings goal tracker with progress bar
- Responsive design that works on mobile

This kind of app would typically take a developer several days to build. With VibeBuild, it was generated, refined, and deployed in 8 minutes.

## 2. Interactive Quiz Game

**Prompt:** "Create a trivia quiz app with multiple choice questions about world geography. Include a score tracker, timer for each question, and a results screen with the correct answers highlighted."

**What it does:**
- 20 geography questions with 4 options each
- 30-second timer per question
- Score tracking and streak counter
- Detailed results page showing right/wrong answers
- Shareable results link

## 3. Workout Log & Timer

**Prompt:** "Build a workout tracker with a list of common exercises. Let me create custom workouts, log sets and reps, and include a rest timer between sets. Dark theme."

**What it does:**
- Exercise library with categories (upper body, lower body, cardio)
- Custom workout builder with drag-and-drop
- Set/rep logging with weight tracking
- Built-in rest timer with sound notification
- Workout history with volume charts

## 4. Recipe Collection Manager

**Prompt:** "A recipe app where I can paste recipe URLs or type them manually, organize by meal type, search by ingredient, and scale serving sizes up or down."

**What it does:**
- Add recipes manually or import from text
- Tag by meal type, cuisine, and difficulty
- Ingredient-based search
- Serving size scaler that adjusts all quantities
- Shopping list generator

## 5. Team Standup Board

**Prompt:** "Build a daily standup board for a small team. Each person can post what they did yesterday, what they're doing today, and any blockers. Show a timeline view of past standups."

**What it does:**
- Team member profiles with avatars
- Daily standup form with three sections
- Timeline view of all past standups
- Blocker highlighting with notification dots
- Export to clipboard for sharing in Slack

## How to Build Your Own

Every one of these apps started as a single sentence and was refined with 2-3 follow-up prompts. The key is starting with a clear description and then iterating.

Browse the [VibeBuild community gallery](/browse) to see hundreds more examples, fork any project that inspires you, and start building your own. What app will you create in the next 10 minutes?
    `,
  },
  'ai-app-development-best-practices': {
    seoTitle: 'AI App Builder Best Practices and Prompts | VibeBuild',
    description: 'How to get better results from an AI app builder: write clear prompts, build in small steps, test the preview and ask for focused changes.',
    title: 'Best Practices for AI-Assisted App Development',
    date: '2026-03-10',
    readTime: '7 min read',
    content: `
## Getting the Most Out of AI App Builders

AI app builders are powerful tools, but like any tool, the results depend on how you use them. Here are practices that work well for VibeBuild users.

## Writing Better Prompts

### Be Specific About Functionality
Instead of: "Build me a task manager"

Try: "Build a task manager with three columns: To Do, In Progress, and Done. Tasks can be dragged between columns. Each task has a title, description, priority (low/medium/high shown as colored dots), and due date. Include a button to add new tasks that opens a modal form."

### Describe the User Experience
Tell the AI how the app should feel to use:
- "When a task is completed, animate it sliding out with a subtle celebration effect"
- "The sidebar should collapse to icons only on mobile"
- "Show a loading skeleton while data is being fetched"

### Specify Design Preferences Early
Rather than generating and then trying to change the entire look:
- "Use a dark theme with a navy blue background and electric blue accents"
- "Minimal, clean design inspired by Linear or Notion"
- "Rounded corners, subtle shadows, plenty of whitespace"

## Iterating Effectively

### One Change at a Time
The biggest mistake new users make is cramming multiple changes into one prompt. Instead of:

"Add dark mode, fix the layout on mobile, change the header, and add a search bar"

Break it into individual prompts:
1. "Add a dark mode toggle in the top right corner"
2. "Make the card grid responsive — single column on mobile, two on tablet, three on desktop"
3. "Add a search bar above the cards that filters by title"

### Build Incrementally
Start with the core functionality, then add features:
1. First prompt: Core app with basic features
2. Second prompt: UI polish and responsiveness
3. Third prompt: Advanced features and edge cases
4. Fourth prompt: Performance and final touches

### Keep What Works
If you like the current design but want to change functionality, say so: "Keep the current design exactly as is, but add a filter dropdown above the list."

## Common Patterns That Work Well

### For Dashboards
"Build a dashboard with a sidebar navigation, a top stats row showing 4 key metrics with up/down indicators, and a main content area with a data table and chart."

### For Forms
"Create a multi-step form wizard with a progress indicator. Step 1: personal info. Step 2: preferences. Step 3: review and submit. Validate each step before allowing next."

### For Landing Pages
"Build a SaaS landing page with: hero section with headline and CTA, features grid (6 features with icons), pricing table (three plans), testimonials carousel, and footer with links."

## Deploying and Sharing

### Test Before You Share
Click through every feature of your app before publishing. Test on both desktop and mobile viewports. Try edge cases — what happens with empty states? Very long text? Many items?

### Use Descriptive Titles
A good project title helps others find your app in the community gallery and helps you remember what each project does. "Personal Finance Dashboard v2" is better than "Test App 3."

### Fork and Learn
One of the best ways to improve is to browse the community gallery, find apps you admire, fork them, and study how they're built. Then apply those patterns to your own projects.

## Conclusion

AI app building is a skill that improves with practice. The more apps you build, the better you'll get at writing prompts that produce exactly what you want on the first try. Start small, iterate often, and don't be afraid to experiment. The best app you'll build is always the next one.
    `,
  },
};

export function generateStaticParams() {
  return Object.keys(articles).map((slug) => ({ slug }));
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const article = articles[slug];
  if (!article) return { title: 'Post Not Found' };
  return {
    // Written per post (<= 60 / <= 155 chars); the old ones cut the first 160 characters of the markdown, headings run together.
    title: article.seoTitle,
    description: article.description,
    openGraph: openGraphFor(`/blog/${slug}`, article.seoTitle, article.description, 'article'),
    alternates: { canonical: canonicalUrl(`/blog/${slug}`) },
  };
}

export default async function BlogPost({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const article = articles[slug];
  if (!article) notFound();

  return (
    <div className="min-h-screen bg-background text-foreground">
      <MarketingHeader />

      <article className="max-w-3xl mx-auto px-6 py-12">
        <Link href="/blog" className="text-sm text-accent-hover hover:underline mb-6 inline-block">
          ← Back to Blog
        </Link>

        <h1 className="font-display text-4xl font-bold mb-4 leading-tight">{article.title}</h1>
        <div className="flex items-center gap-4 text-sm text-muted mb-10">
          <span>{article.date}</span>
          <span>{article.readTime}</span>
        </div>

        <div
          className="prose prose-invert prose-lg max-w-none
            [&_h2]:text-2xl [&_h2]:font-bold [&_h2]:mt-10 [&_h2]:mb-4
            [&_h3]:text-xl [&_h3]:font-semibold [&_h3]:mt-8 [&_h3]:mb-3
            [&_p]:text-muted [&_p]:leading-relaxed [&_p]:mb-4
            [&_ul]:list-disc [&_ul]:pl-6 [&_ul]:mb-4 [&_ul]:space-y-1
            [&_li]:text-muted
            [&_strong]:text-foreground [&_strong]:font-semibold
            [&_a]:text-accent-hover [&_a]:underline
            [&_blockquote]:border-l-2 [&_blockquote]:border-accent [&_blockquote]:pl-4 [&_blockquote]:italic [&_blockquote]:text-muted"
          dangerouslySetInnerHTML={{
            __html: article.content
              .replace(/^## (.+)$/gm, '<h2>$1</h2>')
              .replace(/^### (.+)$/gm, '<h3>$1</h3>')
              .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
              .replace(/\[(.+?)\]\((.+?)\)/g, '<a href="$2">$1</a>')
              .replace(/^- (.+)$/gm, '<li>$1</li>')
              .replace(new RegExp('(<li>.*<\\/li>\\n?)+', 'gs'), '<ul>$&</ul>')
              .replace(/^(?!<[hula])((?!<\/).+)$/gm, '<p>$1</p>')
              .replace(/<p>\s*<\/p>/g, '')
              .replace(/\n{2,}/g, '\n'),
          }}
        />

        {/* CTA */}
        <div className="mt-12 p-8 bg-card border border-border rounded-xl text-center">
          <h3 className="text-xl font-bold mb-2">Ready to start building?</h3>
          <p className="text-muted mb-4">Try VibeBuild free — describe your app and watch it come to life.</p>
          <Link
            href="/signup"
            className="inline-block px-6 py-3 bg-accent hover:bg-accent-hover text-white font-semibold rounded-xl transition"
          >
            Get Started Free
          </Link>
        </div>
      </article>

      <MarketingFooter />
    </div>
  );
}
