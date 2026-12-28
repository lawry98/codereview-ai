'use client';

import type { SupportedLanguage } from '@/types';

export interface ImprovedCodeProps {
  /** The code as it was submitted. */
  original: string;
  improved: string;
  language: SupportedLanguage;
  /** Default true. */
  wrap?: boolean;
}

/** STUB (phase A): B2 replaces the body with a diff of `original` against `improved` and "Copy improved code". */
export default function ImprovedCode({ improved }: ImprovedCodeProps) {
  return (
    <pre>
      <code>{improved}</code>
    </pre>
  );
}
