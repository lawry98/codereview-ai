'use client';

import type { ImprovedCodeProps } from '@/components/source/ImprovedCode';
import { onDemand } from '@/components/source/on-demand';

const { OnDemand, preload } = onDemand<ImprovedCodeProps>(
  () => import('@/components/source/ImprovedCode'),
  'The improved version',
);

/** `ImprovedCode` with the comparison it needs, loaded when its tab is opened. */
export default OnDemand;
export const preloadImprovedCode = preload;
