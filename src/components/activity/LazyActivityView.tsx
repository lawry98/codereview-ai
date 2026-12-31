'use client';

import type { ActivityViewProps } from '@/components/activity/ActivityView';
import { onDemand } from '@/components/source/on-demand';

const { OnDemand, preload } = onDemand<ActivityViewProps>(
  () => import('@/components/activity/ActivityView'),
  'The activity',
);

/** `ActivityView`, loaded when its tab is opened. `SourcePane` calls `preloadActivity` when the browser is idle. */
export default OnDemand;
export const preloadActivity = preload;
