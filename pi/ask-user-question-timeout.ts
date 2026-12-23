import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { resolveAskUserQuestionTiming } from "./config.ts";

/** A synchronous config lookup on Pi's in-process event bus. The dialog owns the timer. */
export const ASK_USER_QUESTION_TIMEOUT_CONFIG = "pi-cc-todo:resolve-ask-user-question-timeout";

export function registerAskUserQuestionTimeoutConfig(pi: ExtensionAPI): void {
	pi.events.on(ASK_USER_QUESTION_TIMEOUT_CONFIG, (data) => {
		if (!data || typeof data !== "object" || Array.isArray(data)) return;
		Object.assign(data, resolveAskUserQuestionTiming());
	});
}
