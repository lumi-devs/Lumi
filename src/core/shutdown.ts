import type { Logger } from "@lumi/foundation";

export interface ShutdownStep {
  readonly name: string;
  readonly action: () => unknown | Promise<unknown>;
}

export function registerShutdownHandlers(
  logger: Logger,
  steps: readonly ShutdownStep[],
  timeoutMs = 15_000,
): void {
  let isShuttingDown = false;

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, async () => {
      if (isShuttingDown) {
        logger.warn(`Received second ${signal}, forcing immediate exit`);
        process.exit(1);
      }
      isShuttingDown = true;
      logger.info(`Received ${signal}, shutting down gracefully...`);

      const forceTimer = setTimeout(() => {
        logger.error(`Shutdown timed out after ${timeoutMs}ms, forcing exit`);
        process.exit(1);
      }, timeoutMs);
      forceTimer.unref();

      try {
        for (const step of steps) {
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
        process.exit(0);
      }
    });
  }
}
