/** What posting findings as a person adds to the public API of core. `src/core/index.ts` re-exports it. */
export {
  createPostPreview,
  postReview,
  type PostedReview,
  type PostFailure,
  type PostingDeps,
  type PostPreviewRequest,
  type PostReviewRequest,
} from "./posting";
