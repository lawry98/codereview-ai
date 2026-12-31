import type { ReactNode } from 'react';

import RequestedAddress from '@/components/not-found/RequestedAddress';
import FooterNote from '@/components/shell/FooterNote';

/**
 * The frame of both "not found" pages: the address that was asked for as a line of the listing, then what happened and
 * what to do next. Everything but the address is server-rendered.
 */
export default function NotFoundPage({
  title,
  children,
  actions,
}: {
  title: string;
  children: ReactNode;
  actions: ReactNode;
}) {
  return (
    <div className="flex min-h-[calc(100dvh-var(--header-h))] flex-col">
      <RequestedAddress />
      <div className="max-w-[32rem] px-5 pt-8 pb-12 max-md:px-4 max-md:pt-6">
        <h1 className="text-xl font-semibold tracking-[-0.01em] text-balance">{title}</h1>
        <div className="mt-3 space-y-2 text-foreground-soft">{children}</div>
        <div className="mt-6 flex flex-wrap gap-2">{actions}</div>
      </div>
      <FooterNote className="mt-auto px-5 py-4 max-md:px-4" />
    </div>
  );
}
