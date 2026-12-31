/** The settings of an account (`acct:<acct>:settings`). Server-only. */
import type { AccountStore } from "../store/types";
import { commitWrite } from "./commit";
import { ACCOUNT_TTL_SECONDS, accountSettingsKey } from "./keys";
import { type AccountSettings, AccountSettingsSchema, DEFAULT_ACCOUNT_SETTINGS, parseRecord } from "./types";

/** The stored settings, or the defaults when there are none that can be read. */
export async function readAccountSettings(store: AccountStore, accountId: string): Promise<AccountSettings> {
  return (
    parseRecord(AccountSettingsSchema, await store.get(accountSettingsKey(accountId))) ?? DEFAULT_ACCOUNT_SETTINGS
  );
}

/**
 * Stores all settings. `stillAllowed` says whether the account still has the epoch of the session that asks; false when
 * it does not: then nothing is stored any more. Throws when the store fails.
 */
export async function saveAccountSettings(
  store: AccountStore,
  accountId: string,
  { reviewMode }: Omit<AccountSettings, "v">,
  { stillAllowed }: { stillAllowed: () => Promise<boolean> },
): Promise<boolean> {
  const key = accountSettingsKey(accountId);
  const settings: AccountSettings = { v: 1, reviewMode };
  return commitWrite({
    write: () => store.set(key, settings, { ttlSeconds: ACCOUNT_TTL_SECONDS.settings }),
    stillAllowed,
    undo: () => store.del(key),
  });
}
