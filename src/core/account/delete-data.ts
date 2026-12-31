/** Deleting an account's data. Server-only. */
import type { AccountStore } from "../store/types";
import { deleteHistory } from "./history";
import { accountSettingsKey } from "./keys";

/**
 * Deletes everything an account has stored except its sessions: every review with its notes and share link, the preview
 * and the settings.
 *
 * The caller must end all sessions of the account **first**. That changes the epoch, and a request that is still
 * writing takes its write back only when it sees the change; the other way round its data would stay. The epoch itself
 * has to stay, or the ended sessions would be valid again. After a failure this can be repeated.
 */
export async function deleteAccountData(store: AccountStore, accountId: string): Promise<void> {
  await deleteHistory(store, accountId);
  await store.del(accountSettingsKey(accountId));
}
