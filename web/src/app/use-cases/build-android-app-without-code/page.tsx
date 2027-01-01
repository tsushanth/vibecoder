import type { Metadata } from 'next';
import { canonicalUrl } from '@/lib/seo';
import { UseCasePage, metadataForUseCase } from '@/components/landing/UseCasePage';

export const metadata: Metadata = {
  ...metadataForUseCase('build-android-app-without-code'),
  alternates: { canonical: canonicalUrl('/use-cases/build-android-app-without-code') },
};

export default function Page() {
  return <UseCasePage slug="build-android-app-without-code" />;
}
