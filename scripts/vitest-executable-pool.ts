// A Vitest pool like the built-in `forks` pool, except that its workers run in a JavaScript
// executable of your choice, such as another Node release, instead of the one running Vitest.
//
// The worker is Vitest's own: this only passes `execPath` to the `child_process.fork()` call the
// `forks` pool makes, so the executable needs Node's APIs, including the IPC channel `fork()` opens.
import { fork, type ChildProcess } from "node:child_process"
import { ForksPoolWorker, type PoolOptions, type PoolRunnerInitializer } from "vitest/node"

export function executablePool(execPath: string): PoolRunnerInitializer {
  return {
    // Not "forks": Vitest would take that name to mean its built-in pool.
    name: `forks:${execPath}`,
    createPoolWorker: (options) => new ExecutableForksPoolWorker(options, execPath),
  }
}

class ExecutableForksPoolWorker extends ForksPoolWorker {
  readonly #execPath: string

  constructor(options: PoolOptions, execPath: string) {
    super(options)
    this.#execPath = execPath
  }

  override async start(): Promise<void> {
    // `ForksPoolWorker.start()` forks only when no child process exists yet, so create it here
    // with the same options plus `execPath`, and let the original do the rest.
    const worker = this as unknown as { _fork?: ChildProcess }
    worker._fork ??= fork(this.entrypoint, [], {
      env: this.env,
      execArgv: this.execArgv,
      stdio: "pipe",
      serialization: "advanced",
      execPath: this.#execPath,
    })
    return super.start()
  }
}
