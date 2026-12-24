/**
 * Bring-your-own-key (BYOK) request contract (ARCHITECTURE.md, "BYOK").
 *
 * A run request may carry `byok: { provider, apiKey }`. The key is used for that one request only (a provider built
 * with it, then dropped) and skips demo credits. It is never logged, stored, emitted in run events or shared:
 * every validation message here is a fixed string, so no error or issue ever echoes the value.
 *
 * SDK-free and server-free, so client code (the BYOK panel) may import it and validate with the same schema.
 */
import { z } from "zod";

import { formatIssues, InputError } from "./errors";

/** Providers a visitor can bring a key for (the mock needs no key). */
export const BYOK_PROVIDERS = ["anthropic", "openai"] as const;
export type ByokProvider = (typeof BYOK_PROVIDERS)[number];

export const BYOK_KEY_MIN_LENGTH = 20;
export const BYOK_KEY_MAX_LENGTH = 512;

/** Printable ASCII without the space (0x21..0x7E): API keys never contain whitespace or other characters. */
const BYOK_KEY_PATTERN = /^[\x21-\x7E]+$/;

/** The one message callers show for any invalid BYOK value. */
export const BYOK_INVALID_MESSAGE = "The API key format is not valid.";

// Fixed messages only: Zod's defaults can describe the received input, and nothing here may echo a key.
export const ByokSchema = z.object(
  {
    provider: z.enum(BYOK_PROVIDERS, { error: "Provider must be one of: anthropic, openai" }),
    apiKey: z
      .string({ error: "API key must be a string" })
      .trim()
      .min(BYOK_KEY_MIN_LENGTH, { error: `API key must be at least ${BYOK_KEY_MIN_LENGTH} characters` })
      .max(BYOK_KEY_MAX_LENGTH, { error: `API key must be at most ${BYOK_KEY_MAX_LENGTH} characters` })
      .regex(BYOK_KEY_PATTERN, { error: "API key must be printable ASCII without spaces" }),
  },
  { error: "BYOK must be an object with provider and apiKey" },
);

export type Byok = z.infer<typeof ByokSchema>;

/**
 * Parses an optional BYOK value from a request body: `undefined`/`null` -> `null` (no key; demo credits apply);
 * a valid value -> `Byok` with the key trimmed; anything else -> `InputError(BYOK_INVALID_MESSAGE)` whose issues
 * name only the field and a fixed reason. The Zod error is not attached as `cause`.
 */
export function parseByok(value: unknown): Byok | null {
  if (value === undefined || value === null) {
    return null;
  }
  const result = ByokSchema.safeParse(value);
  if (!result.success) {
    throw new InputError(BYOK_INVALID_MESSAGE, { issues: formatIssues(result.error.issues) });
  }
  return result.data;
}
