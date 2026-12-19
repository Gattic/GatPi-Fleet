// Discovers bridge sockets, keeps one connection per pi process, and sends commands.
import { lstatSync, readdirSync, unlinkSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { join } from "node:path";
import { endpointIsFile, endpointRoot } from "../../platform/index.ts";
import {
	applyPatch,
	type BridgeMessage,
	type Command,
	encodeMessage,
	LineDecoder,
	PROTOCOL_VERSION,
	pidFromSocketName,
	type Query,
	type QueryOf,
	type QueryResults,
	type SessionState,
	type SessionIdentity,
	sameSession,
} from "../../protocol/index.ts";

export interface BridgeEvents {
	onState(pid: number, state: SessionState): void;
	onBye(pid: number, reason: string): void;
	onDisconnect(pid: number): void;
	onIncompatible(pid: number, version: number): void;
}

interface Pending {
	resolve: (value: unknown) => void;
	reject: (error: Error) => void;
	timer: NodeJS.Timeout;
	/** A command may have run although no answer came; a query changes nothing. */
	command: boolean;
}

interface Connection {
	pid: number;
	socket: Socket;
	state?: SessionState;
	pending: Map<number, Pending>;
}

const COMMAND_TIMEOUT_MS = 5000;

export function pidAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
}

export class UncertainCommandError extends Error {}

export class BridgeHub {
	private readonly connections = new Map<number, Connection>();
	/** Instance ids of bridges that spoke another protocol version, by pid. */
	/** Pids whose bridge spoke another version, and which version was last reported for each. */
	private readonly incompatible = new Map<number, string>();
	private nextId = 1;
	private readonly dir: string;
	private readonly events: BridgeEvents;
	private readonly workspacePilot: boolean;

	constructor(dir: string, events: BridgeEvents, options: { workspacePilot?: boolean } = {}) {
		this.dir = dir;
		this.events = events;
		this.workspacePilot = options.workspacePilot === true;
	}

	scan(): void {
		let names: string[];
		try {
			names = readdirSync(endpointRoot(this.dir));
		} catch {
			return;
		}
		for (const name of names) {
			const pid = pidFromSocketName(name);
			if (pid === undefined || this.connections.has(pid)) continue;
			if (this.workspacePilot) {
				// A stale socket name is not authority to probe a possibly reused PID.
				const file = lstatSync(join(this.dir, name), { throwIfNoEntry: false });
				if (!file?.isSocket() || file.uid !== process.getuid?.()) continue;
			} else if (!pidAlive(pid)) {
				// A socket file is left behind by a pi that crashed or was killed; a named pipe goes with its server.
				if (endpointIsFile()) {
					try {
						unlinkSync(join(this.dir, name));
					} catch {}
				}
				continue;
			}
			// A reloaded bridge recreates its endpoint with a new instance id, so a connect that only meets
			// an incompatible instance again is cheap and harmless; the hello below decides.
			this.open(pid, join(endpointRoot(this.dir), name));
		}
	}

	send(target: SessionIdentity, command: Command): Promise<unknown> {
		return this.request(target, { command });
	}

	/** What the session answers to `query`. It reads only, so no answer is a failure that may be asked again. */
	query<K extends Query["kind"]>(target: SessionIdentity, query: QueryOf<K>): Promise<QueryResults[K]> {
		return this.request(target, { query }) as Promise<QueryResults[K]>;
	}

	private request(target: SessionIdentity, body: { command: Command } | { query: Query }): Promise<unknown> {
		const connection = this.connections.get(target.pid);
		if (!connection?.state) return Promise.reject(new Error("session is not connected"));
		if (!sameSession(connection.state, target)) return Promise.reject(new Error("session changed; refresh before sending"));
		const id = this.nextId++;
		const identity = { pid: target.pid, sessionId: target.sessionId, instanceId: target.instanceId };
		const command = "command" in body;
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				connection.pending.delete(id);
				reject(command ? new UncertainCommandError("No acknowledgement; execution outcome is unknown") : new Error("session did not answer"));
			}, COMMAND_TIMEOUT_MS);
			connection.pending.set(id, { resolve, reject, timer, command });
			connection.socket.write(encodeMessage(command ? { type: "command", id, target: identity, command: body.command } : { type: "query", id, target: identity, query: body.query }));
		});
	}

	isConnected(pid: number): boolean {
		return Boolean(this.connections.get(pid)?.state);
	}

	close(): void {
		for (const connection of this.connections.values()) connection.socket.destroy();
		this.connections.clear();
	}

	private open(pid: number, path: string): void {
		const socket = connect(path);
		const connection: Connection = { pid, socket, pending: new Map() };
		this.connections.set(pid, connection);
		const decoder = new LineDecoder();
		socket.setEncoding("utf8");
		socket.on("data", (chunk: string) => {
			let messages: unknown[];
			try {
				messages = decoder.push(chunk);
			} catch {
				socket.destroy();
				return;
			}
			for (const message of messages) {
				// An incompatible hello destroys the socket; the snapshot sent with it has the wrong shape.
				if (socket.destroyed) return;
				this.handle(connection, message as BridgeMessage);
			}
		});
		socket.on("error", () => {});
		socket.on("close", () => {
			if (this.connections.get(pid) === connection) this.connections.delete(pid);
			for (const pending of connection.pending.values()) {
				clearTimeout(pending.timer);
				pending.reject(pending.command ? new UncertainCommandError("Session disconnected before acknowledgement; execution outcome is unknown") : new Error("session disconnected before it answered"));
			}
			if (connection.state) this.events.onDisconnect(pid);
		});
	}

	private handle(connection: Connection, message: BridgeMessage): void {
		switch (message.type) {
			case "hello":
				if (message.version !== PROTOCOL_VERSION) {
					// The same bridge answers every scan until it is reloaded; report it once per version.
					const reported = this.incompatible.get(connection.pid);
					this.incompatible.set(connection.pid, String(message.version));
					if (reported !== String(message.version)) this.events.onIncompatible(connection.pid, message.version);
					connection.socket.destroy();
				} else {
					this.incompatible.delete(connection.pid);
				}
				return;
			case "snapshot":
				connection.state = message.state;
				this.events.onState(connection.pid, connection.state);
				return;
			case "patch":
				if (!connection.state) return;
				connection.state = applyPatch(connection.state, message.changes);
				this.events.onState(connection.pid, connection.state);
				return;
			case "ack": {
				const pending = connection.pending.get(message.id);
				if (!pending) return;
				connection.pending.delete(message.id);
				clearTimeout(pending.timer);
				if (message.ok) pending.resolve(message.receipt);
				else pending.reject(new Error(message.error ?? "command failed"));
				return;
			}
			case "result": {
				const pending = connection.pending.get(message.id);
				if (!pending) return;
				connection.pending.delete(message.id);
				clearTimeout(pending.timer);
				if (message.ok) pending.resolve(message.value);
				else pending.reject(new Error(message.error));
				return;
			}
			case "bye":
				this.events.onBye(connection.pid, message.reason);
				return;
		}
	}
}
