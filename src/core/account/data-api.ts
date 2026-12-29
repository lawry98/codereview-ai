/** What history, notes, settings and deletion add to the public API of core. `src/core/index.ts` re-exports it. */
export {
  deleteHistory,
  deleteHistoryRun,
  findHistoryEntry,
  historyEntryOf,
  isInHistory,
  listHistory,
  readHistory,
  recordHistory,
  type HistoryEntryOptions,
  type HistoryListItem,
  type RecordHistoryOptions,
} from "./history";
export {
  addComment,
  clearPostedMarks,
  deleteComment,
  readPostedMarks,
  readRunNotes,
  setFindingStatus,
  writePostedMarks,
  type AddCommentResult,
  type FindingComment,
  type FindingNotes,
  type FindingRef,
  type NewComment,
  type PostedMarks,
  type RunNotes,
  type RunRef,
} from "./triage";
export { readAccountSettings, saveAccountSettings } from "./settings";
export { deleteAccountData } from "./delete-data";
