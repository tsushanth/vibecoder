import type { NextConfig } from "next";
import createNextIntlPlugin from 'next-intl/plugin';
import { SECURITY_HEADERS } from './src/lib/securityHeaders';
import { NOINDEX_HEADERS } from './src/lib/seo';

const nextConfig: NextConfig = {
  output: "standalone",
  async headers() {
    return [{ source: '/:path*', headers: SECURITY_HEADERS }, ...NOINDEX_HEADERS];
  },
};

const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts');
export default withNextIntl(nextConfig);
