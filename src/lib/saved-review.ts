import type { RunRecording } from '@/core/runs/recording';
import { visitorFailure } from '@/lib/visitor-errors';
import { buildReviewModel, type ReviewModel } from '@/lib/review-model';

/** The whole recording at once. The recording schema guarantees that its last event is the run's `done` or `error`. */
export function savedModel(recording: RunRecording): ReviewModel {
  const { events, simulated } = recording;
  const status = events.at(-1)?.type === 'done' ? 'done' : 'error';
  return forVisitor(buildReviewModel({ events, status, error: null, simulated }), recording);
}

/**
 * The model as the page of a saved review shows it. A run that failed has no `done` event to name its reviewer, but its
 * recording does; and its message may have been written for the server's owner.
 */
export function forVisitor(model: ReviewModel, { provider, model: name }: Pick<RunRecording, 'provider' | 'model'>): ReviewModel {
  if (model.phase === 'running') return model;
  const reviewer = model.reviewer ?? { provider, model: name };
  return { ...model, reviewer, failure: visitorFailure(model.failure) };
}
