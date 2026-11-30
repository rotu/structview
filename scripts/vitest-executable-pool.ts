// A Vitest pool whose workers run in a JavaScript executable of your choice, such as another Node
// release, instead of the one running Vitest.
//
// Built on Vitest's documented custom pool API (https://vitest.dev/guide/advanced/pool): a
// `PoolRunnerInitializer` that makes `PoolWorker`s. Each worker is a child process started with
// `child_process.fork()` and the chosen `execPath`, running ./vitest-executable-worker.js, which
// talks to Vitest over the IPC channel `fork()` opens. The executable therefore needs Node's APIs,
// including that IPC channel.
import { fork, type ChildProcess } from "node:child_process"
import { fileURLToPath } from "node:url"
import type { PoolOptions, PoolRunnerInitializer, PoolWorker, WorkerRequest } from "vitest/node"

const workerScript = fileURLToPath(new URL("./vitest-executable-worker.js", import.meta.url))

/** How long `stop()` waits for a worker to exit after SIGTERM before sending SIGKILL */
const KILL_TIMEOUT_MS = 10_000

export function executablePool(execPath: string): PoolRunnerInitializer {
  // The initializer and its workers must have the same name. Not "forks": Vitest would take that
  // name to mean its built-in pool.
  const name = `forks:${execPath}`
  return { name, createPoolWorker: (options) => new ExecutablePoolWorker(name, execPath, options) }
}

class ExecutablePoolWorker implements PoolWorker {
  readonly name: string
  readonly #execPath: string
  readonly #options: PoolOptions
  #child: ChildProcess | undefined

  constructor(name: string, execPath: string, options: PoolOptions) {
    this.name = name
    this.#execPath = execPath
    this.#options = options
  }

  /** The running child process. Vitest calls `start()` before anything that needs it. */
  get #process(): ChildProcess {
    if (!this.#child) throw new Error("The worker has not been started, or has been stopped")
    return this.#child
  }

  async start(): Promise<void> {
    this.#child ??= fork(workerScript, [], {
      execPath: this.#execPath,
      execArgv: this.#options.execArgv,
      env: this.#options.env,
      // Output goes straight to Vitest's own terminal; test console calls are sent over IPC anyway
      stdio: ["inherit", "inherit", "inherit", "ipc"],
      // Structured clone, as Vitest's forks pool uses, so messages can hold more than JSON can
      serialization: "advanced",
    })
  }

  async stop(): Promise<void> {
    const child = this.#child
    if (!child) return
    const exited = new Promise<void>((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) resolve()
      else child.once("exit", () => resolve())
    })
    const killTimer = setTimeout(() => child.kill("SIGKILL"), KILL_TIMEOUT_MS)
    child.kill()
    await exited
    clearTimeout(killTimer)
    this.#child = undefined
  }

  send(message: WorkerRequest): void {
    this.#process.send(message)
  }

  on(event: string, callback: (...args: any[]) => void): void {
    this.#process.on(event, callback)
  }

  off(event: string, callback: (...args: any[]) => void): void {
    this.#process.off(event, callback)
  }

  deserialize(data: unknown): unknown {
    // Messages arrive already deserialized, by the IPC channel's structured clone
    return data
  }
}
