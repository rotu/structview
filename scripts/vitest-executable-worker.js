// The worker process for scripts/vitest-executable-pool.ts: runs test files for Vitest in a
// child process, through Vitest's documented worker API (`vitest/worker`), talking to Vitest over
// the IPC channel that `child_process.fork()` opens. It is the same thing Vitest's built-in `forks`
// worker does.
//
// Plain JavaScript, not TypeScript: it runs in whichever Node binary the pool was given, which may
// not strip TypeScript types.
import { init, runBaseTests, setupEnvironment } from "vitest/worker"

if (!process.send) {
  throw new Error("Expected to be started by child_process.fork(), with an IPC channel")
}

// Keep these before any test file runs, in case a test replaces them
const processExit = process.exit.bind(process)
const processSend = process.send.bind(process)
const processOn = process.on.bind(process)
const processOff = process.off.bind(process)
const processRemoveAllListeners = process.removeAllListeners.bind(process)

// Once Vitest has gone, there is no one to report results to: stop rather than retry sending
function onError(error) {
  if (error?.code === "ERR_IPC_CHANNEL_CLOSED" || error?.code === "EPIPE") processExit(1)
}
function onDisconnect() {
  processExit(1)
}
processOn("error", onError)
processOn("disconnect", onDisconnect)

init({
  post: (message) => processSend(message),
  on: (callback) => processOn("message", callback),
  off: (callback) => processOff("message", callback),
  teardown: () => {
    processRemoveAllListeners("message")
    processOff("error", onError)
    processOff("disconnect", onDisconnect)
    process.exit = processExit
  },
  runTests: (state, traces) => runBaseTests("run", state, traces),
  collectTests: (state, traces) => runBaseTests("collect", state, traces),
  setup: setupEnvironment,
})
