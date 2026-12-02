// What a machine is, as opposed to how busy it is: read once, when its manager or its relay starts.
import { readFileSync } from "node:fs";
import { cpus, machine, release, type, uptime, version } from "node:os";
import { WINDOWS } from "../../platform/index.ts";

export interface MachineInfo {
	/** The operating system as it names itself: `Fedora Linux 44 (Workstation Edition)`, `Windows 11 Pro`. */
	os: string;
	/** `Linux 7.3.6-200.fc44.x86_64`. */
	kernel: string;
	/** `x86_64`, `aarch64`. */
	arch: string;
	/** The processor's model name; empty where the system does not give one. */
	cpu: string;
	/** When the machine started, by its own clock. */
	bootedAt: number;
}

/** The name a distribution gives itself in the text of its os-release file. */
export function osReleaseName(text: string): string | undefined {
	const value = /^PRETTY_NAME=(.*)$/m.exec(text)?.[1].trim();
	return value?.replace(/^(["'])(.*)\1$/, "$2") || undefined;
}

function osName(): string {
	if (WINDOWS) return version();
	try {
		return osReleaseName(readFileSync("/etc/os-release", "utf8")) ?? type();
	} catch {
		return type();
	}
}

export function machineInfo(now: number = Date.now()): MachineInfo {
	// Where the system names no model (some ARM boards), Node says `unknown`.
	const model = (cpus()[0]?.model ?? "").replace(/\s+/g, " ").trim();
	return { os: osName(), kernel: `${type()} ${release()}`, arch: machine(), cpu: model === "unknown" ? "" : model, bootedAt: Math.round(now - uptime() * 1000) };
}
