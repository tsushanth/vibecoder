import type { Metadata } from 'next';
import { canonicalUrl } from '@/lib/seo';
import { UseCasePage, metadataForUseCase } from '@/components/landing/UseCasePage';

export const metadata: Metadata = {
  ...metadataForUseCase('turn-idea-into-app'),
  alternates: { canonical: canonicalUrl('/use-cases/turn-idea-into-app') },
};

export default function Page() {
  return <UseCasePage slug="turn-idea-into-app" />;
}
