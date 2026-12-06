// Synthetic pending questions shared by the host projection checks and Android's wire fixture: two that an
// ACP server asked together, as GatPi-Harness offers them (numbered options, Markdown wording).
import type { PendingQuestion, SessionState } from "../src/protocol/index.ts";
import { approvalsSessionState } from "./approvals-fixture.ts";

export function questionsFixture(): PendingQuestion[] {
	return [
		{
			id: "question-5d0c7f4e-2a61-4b9e-9f13-0c8e2d1a7b34",
			text: "[app/build.gradle.kts](file:///project/app/build.gradle.kts) sets versionCode = 1 and versionName = \"1.0.0\".\nHow should the release be versioned?",
			options: ["1. (Recommended) Bump versionCode to 2 and versionName to 1.0.1", "2. Keep versionCode 1 and versionName 1.0.0", "3. I will specify the versions"],
			since: 1_700_000_000_000,
		},
		{
			id: "question-9b47e2d8-6c1a-4f3e-8d25-7a9c0e4b1f62",
			text: "Should R8 code and resource shrinking be enabled for the release build?",
			options: ["1. (Recommended) Enable R8 shrinking with keep rules for persisted enums", "2. Leave shrinking off"],
			since: 1_700_000_000_004,
		},
	];
}

/** A working session waiting on the person: its agent asked the questions inside a running turn. */
export function questionsSessionState(questions?: PendingQuestion[]): SessionState {
	return { ...approvalsSessionState(), phase: "working", activity: { kind: "tool", tool: "acp_tool", since: 1 }, questions };
}
