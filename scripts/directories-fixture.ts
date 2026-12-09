// What the gateway answers about a host's folders, shared by host tests and Android wire fixtures (api/fixtures/directories.json).
import { directoriesProjection } from "../src/server/sessions.ts";

/** A folder of a remote host with its hidden folder last, and the top of the gateway's machine: no parent, a listing cut short. */
export function directoriesFixture() {
	return {
		folder: directoriesProjection("box00", { path: "/home/user/code", parent: "/home/user", directories: ["alpha", "Project Two", ".cache"], truncated: false }),
		root: directoriesProjection(undefined, { path: "/", parent: null, directories: ["home", "srv"], truncated: true }),
	};
}
