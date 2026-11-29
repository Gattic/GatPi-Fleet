// Child process of oauth-renewal.ts: renews one stored login through Pi's runtime and exits,
// taking the runtime with it. Exit status 0 means Pi resolved the login.
const [authFile, provider] = process.argv.slice(2);
if (!authFile || !provider) throw new Error("usage: renew-process AUTH_FILE PROVIDER");

// A started refresh is never abandoned (see oauth-renewal.ts). What stops the dashboard (a closed
// terminal, a service manager) signals its whole process group, this process included.
for (const signal of ["SIGHUP", "SIGINT", "SIGTERM"] as const) process.on(signal, () => {});

// Imported after the handlers, so the signals are ignored from the start and not only once Pi's runtime has loaded.
const { ModelRuntime } = await import("@earendil-works/pi-coding-agent");
const runtime = await ModelRuntime.create({ authPath: authFile, modelsPath: null, refreshOnCreate: false });
await runtime.getAuth(provider);
process.exit(0);
