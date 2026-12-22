FROM node:20-slim AS builder
WORKDIR /app

# Copy package files
COPY package*.json ./

# Install all dependencies (including devDependencies for build)
RUN npm ci

# Copy source code
COPY . .

# NEXT_PUBLIC_* vars must be available at build time (Next.js inlines them
# into the client bundle). Receive via --build-arg from fly.toml.
ARG NEXT_PUBLIC_SUPABASE_URL
ARG NEXT_PUBLIC_SUPABASE_ANON_KEY
ARG NEXT_PUBLIC_API_URL
ARG NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY
# Set to 0 (flyctl deploy --build-arg NEXT_PUBLIC_VIBEBUILD_ALL_FREE=0) to bring the paid plans back; unset or empty = free for now.
ARG NEXT_PUBLIC_VIBEBUILD_ALL_FREE
# Build-time switches for the creator's Data panel and Code view (1 = shown; unset = hidden). The server has its own switch for each.
ARG NEXT_PUBLIC_DATA_VIEW
ARG NEXT_PUBLIC_CODE_VIEW
# "Send to GitHub" under the Code view (1 = shown). The export route always requires the creator's own sign-in token.
ARG NEXT_PUBLIC_GITHUB_EXPORT_UI
ARG NEXT_PUBLIC_KNOWLEDGE_UI
ARG NEXT_PUBLIC_VERSION_PREVIEW_UI
ARG NEXT_PUBLIC_TWEAK_PICTURE_UI
# PostHog for signed-in pages (lib/posthog.ts). Unset or empty = PostHog is not loaded and the privacy page does not mention it. Host defaults to https://us.i.posthog.com.
ARG NEXT_PUBLIC_POSTHOG_KEY
ARG NEXT_PUBLIC_POSTHOG_HOST
# Language-first starter chips and chip-versus-typed tagging (docs/language-first-chips.md). Off unless exactly "true".
ARG NEXT_PUBLIC_LANGUAGE_FIRST
ENV NEXT_PUBLIC_SUPABASE_URL=$NEXT_PUBLIC_SUPABASE_URL
ENV NEXT_PUBLIC_SUPABASE_ANON_KEY=$NEXT_PUBLIC_SUPABASE_ANON_KEY
ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL
ENV NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY=$NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY
ENV NEXT_PUBLIC_VIBEBUILD_ALL_FREE=$NEXT_PUBLIC_VIBEBUILD_ALL_FREE
ENV NEXT_PUBLIC_DATA_VIEW=$NEXT_PUBLIC_DATA_VIEW
ENV NEXT_PUBLIC_CODE_VIEW=$NEXT_PUBLIC_CODE_VIEW
ENV NEXT_PUBLIC_GITHUB_EXPORT_UI=$NEXT_PUBLIC_GITHUB_EXPORT_UI
ENV NEXT_PUBLIC_KNOWLEDGE_UI=$NEXT_PUBLIC_KNOWLEDGE_UI
ENV NEXT_PUBLIC_VERSION_PREVIEW_UI=$NEXT_PUBLIC_VERSION_PREVIEW_UI
ENV NEXT_PUBLIC_TWEAK_PICTURE_UI=$NEXT_PUBLIC_TWEAK_PICTURE_UI
ENV NEXT_PUBLIC_POSTHOG_KEY=$NEXT_PUBLIC_POSTHOG_KEY
ENV NEXT_PUBLIC_POSTHOG_HOST=$NEXT_PUBLIC_POSTHOG_HOST
ENV NEXT_PUBLIC_LANGUAGE_FIRST=$NEXT_PUBLIC_LANGUAGE_FIRST

# Build Next.js (standalone output)
RUN npm run build

# --- Production image ---
FROM node:20-slim AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=8080
ENV HOSTNAME=0.0.0.0

# Copy standalone server + static assets
COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/.next/static ./.next/static
COPY --from=builder /app/public ./public

EXPOSE 8080

CMD ["node", "server.js"]
