import type { Metadata } from 'next';
import { canonicalUrl } from '@/lib/seo';
import { UseCasePage, metadataForUseCase } from '@/components/landing/UseCasePage';

export const metadata: Metadata = {
  ...metadataForUseCase('build-booking-app'),
  alternates: { canonical: canonicalUrl('/use-cases/build-booking-app') },
};

export default function Page() {
  return <UseCasePage slug="build-booking-app" />;
}
