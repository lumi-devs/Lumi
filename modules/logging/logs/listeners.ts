import type { ListenerDefinition, ModuleServices } from "@lumi/module-kit";

type LogListenerArgs<Args extends readonly unknown[]> = [
  ...Args,
  ModuleServices,
];

/**
 * Wraps a listener so a formatter, cache, or Discord failure can never escape
 * the handler. The module runtime also catches listener errors, but keeping the
 * boundary local means direct (test) invocations behave the same way.
 */
export function logListener<Args extends readonly unknown[]>(
  event: string,
  handler: (...args: LogListenerArgs<Args>) => Promise<void>,
): ListenerDefinition {
  return {
    event,
    handler: (async (...raw: unknown[]) => {
      const services = raw.at(-1) as ModuleServices | undefined;
      try {
        await (handler as (...args: unknown[]) => Promise<void>)(...raw);
      } catch (error) {
        services?.observability?.logger?.warn?.(
          `[logging] ${event} listener failed`,
          { event, error },
        );
      }
    }) as ListenerDefinition["handler"],
  };
}
