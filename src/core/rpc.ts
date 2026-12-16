import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type {
  Logger,
} from "@lumi/observability";

export interface RpcServerOptions {
  port: number;
  host?: string;
  handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
  logger?: Logger;
}

export class RpcServer {
  private server: ReturnType<typeof createServer>;
  private readonly port: number;
  private readonly host: string;
  private readonly handler: (
    req: IncomingMessage,
    res: ServerResponse,
  ) => Promise<void>;

  constructor(options: RpcServerOptions) {
    this.port = options.port;
    this.host = options.host ?? "127.0.0.1";
    this.handler = options.handler;

    this.server = createServer(async (req, res) => {
      try {
        await this.handler(req, res);
      } catch (error) {
        options.logger?.error("Unhandled RPC request error", {
          url: req.url,
          method: req.method,
          error,
        });
        if (!res.headersSent) {
          res.statusCode = 500;
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify({ error: "Internal Server Error" }));
        }
      }
    });
    this.server.requestTimeout = 30_000;
    this.server.headersTimeout = 10_000;
    this.server.keepAliveTimeout = 65_000;
  }

  async start(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(this.port, this.host, () => {
        this.server.off("error", reject);
        resolve();
      });
    });
  }

  async stop(): Promise<void> {
    return new Promise((resolve) => {
      this.server.closeIdleConnections?.();
      this.server.close(() => resolve());
    });
  }
}

export function createRpcServer(options: RpcServerOptions): RpcServer {
  return new RpcServer(options);
}
