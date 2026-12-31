import { expect } from "vitest";
import { SESSION_ID_FORM } from "../../plugin/hooks/pool-rule.ts";

/** In an expected value, the session ID that the pool gives a session with a new conversation, whichever it is. */
export const NEW_SESSION = expect.stringMatching(SESSION_ID_FORM) as string;
