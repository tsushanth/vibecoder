import type { Metadata } from 'next';
import { canonicalUrl } from '@/lib/seo';
import { UseCasePage, metadataForUseCase } from '@/components/landing/UseCasePage';

export const metadata: Metadata = {
  ...metadataForUseCase('ai-app-builder'),
  alternates: { canonical: canonicalUrl('/use-cases/ai-app-builder') },
};

export default function Page() {
  return <UseCasePage slug="ai-app-builder" />;
}
