/**
 * How everything that belongs to an account is written. A request that was allowed a moment ago can still be writing while
 * another one deletes the account's data or ends its sessions, and the store has no transactions. So whoever writes looks
 * again afterwards, and takes the write back when it is no longer allowed. Whoever deletes first removes what the writers
 * look at. One of the two always sees the other.
 */
export interface CommitSteps {
  write: () => Promise<void>;
  /** Reads the store again; an answer from before the write does not count. */
  stillAllowed: () => Promise<boolean>;
  /** Removes what `write` stored. It must work after a write that was only half done. */
  undo: () => Promise<void>;
}

/**
 * True when the write stays, false when it was taken back. Throws what a step throws.
 *
 * A write that fails may still have arrived, so it is looked at in the same way. When the look itself fails, nothing is
 * taken back: undoing can remove notes that are still wanted, and the caller reports the failure.
 */
export async function commitWrite({ write, stillAllowed, undo }: CommitSteps): Promise<boolean> {
  try {
    await write();
  } catch (error) {
    // The failure of the write is what the caller must hear about, whatever happens here.
    await stillAllowed()
      .then((allowed) => (allowed ? undefined : undo()))
      .catch(() => undefined);
    throw error;
  }
  if (await stillAllowed()) return true;
  await undo();
  return false;
}
