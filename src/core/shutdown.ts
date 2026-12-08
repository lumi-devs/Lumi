import type { Logger } from "@lumi/observability";

export interface ShutdownStep {
  readonly name: string;
  readonly action: () => unknown | Promise<unknown>;
}

export interface ShutdownCoordinator {
  add(step: ShutdownStep): void;
  installSignalHandlers(): void;
  run(): Promise<void>;
}

export function createShutdownCoordinator(
  logger: Logger,
  timeoutMs = 15_000,
): ShutdownCoordinator {
  const steps: ShutdownStep[] = [];
  let running: Promise<void> | null = null;
  let signalsInstalled = false;

  async function execute(): Promise<void> {
    const forceTimer = setTimeout(() => {
      logger.error(`Shutdown timed out after ${timeoutMs}ms, forcing exit`);
      process.exit(1);
    }, timeoutMs);
    forceTimer.unref();

    try {
      for (const step of [...steps]) {
        try {
          await step.action();
        } catch (error) {
          logger.error("Shutdown step failed", {
            step: step.name,
            error,
          });
        }
      }
    } finally {
      clearTimeout(forceTimer);
    }
  }

  return {
    add(step: ShutdownStep): void {
      steps.unshift(step);
    },
    installSignalHandlers(): void {
      if (signalsInstalled) return;
      signalsInstalled = true;
      for (const signal of ["SIGINT", "SIGTERM"] as const) {
        process.on(signal, () => {
          if (running) {
            logger.warn(`Received second ${signal}, forcing immediate exit`);
            process.exit(1);
          }
          logger.info(`Received ${signal}, shutting down gracefully...`);
          running = execute().finally(() => process.exit(0));
        });
      }
    },
    run(): Promise<void> {
      running ??= execute();
      return running;
    },
  };
}
