import type { Metadata } from 'next';
import { canonicalUrl } from '@/lib/seo';
import { UseCasePage, metadataForUseCase } from '@/components/landing/UseCasePage';

export const metadata: Metadata = {
  ...metadataForUseCase('habit-tracker-app'),
  alternates: { canonical: canonicalUrl('/use-cases/habit-tracker-app') },
};

export default function Page() {
  return <UseCasePage slug="habit-tracker-app" />;
}
