// Test-only extension standing in for the GatPi-Harness roadmap with nested detail: publishes the
// plan the host and Android fixtures use, entries included, at session start.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { roadmapFixture } from "../../scripts/roadmap-fixture.ts";

export default function roadmapTreePublisher(pi: ExtensionAPI): void {
	pi.on("session_start", () => {
		pi.events.emit("roadmap:changed", roadmapFixture());
	});
}
