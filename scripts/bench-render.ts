// Frame time of the main page on the fleet fixture (PLAN-7 §14.4): the median of five rounds of 1,000 renders at 212×50.
import { performance } from "node:perf_hooks";
import { renderOverview } from "../src/dashboard/ui/views/overview.ts";
import { fleet } from "./fleet-fixture.ts";

const ctx = fleet(Date.now());
const round = (frames: number): number => {
	const start = performance.now();
	for (let frame = 0; frame < frames; frame++) renderOverview(ctx, 212, 50);
	return (performance.now() - start) / frames;
};
round(300);
const rounds = Array.from({ length: 5 }, () => round(1000)).sort((a, b) => a - b);
console.log(`main page 212×50: ${rounds[2].toFixed(3)} ms per frame (median of 5 × 1000; ${rounds[0].toFixed(3)}–${rounds[4].toFixed(3)})`);
