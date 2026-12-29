'use client';

import { onDemand } from '@/components/source/on-demand';
import type { ReviewWorkspaceProps } from '@/components/workspace/ReviewWorkspace';

const { OnDemand, preload, useIsThere } = onDemand<ReviewWorkspaceProps>(
  () => import('@/components/workspace/ReviewWorkspace'),
  'The review',
);

/**
 * `ReviewWorkspace` for the start page, which has no review to show at first. The page calls `preloadWorkspace` when the
 * browser is idle and when a review starts, and keeps its own screen until `useWorkspaceIsThere` says so.
 */
export default OnDemand;
export const preloadWorkspace = preload;
export const useWorkspaceIsThere = useIsThere;
