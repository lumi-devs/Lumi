import { type ChildProcess, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { AudioEngine } from "./lib/env.js";

interface AudioServerManagerOptions {
  engine: AudioEngine;
  host: string;
  port: number;
  password: string;
  dataDir?: string;
  nodelinkCluster?: boolean;
  readyTimeoutMs?: number;
  log?: (message: string) => void;
}

const LAVALINK_JAR_URL =
  "https://github.com/lavalink-devs/Lavalink/releases/latest/download/Lavalink.jar";
const NODELINK_REPO_URL = "https://github.com/PerformanC/NodeLink.git";

function runCommand(cmd: string, args: string[], cwd: string): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(cmd, args, { cwd, stdio: "ignore" });
    child.once("error", reject);
    child.once("exit", (code) => {
      if (code === 0) resolvePromise();
      else
        reject(new Error(`${cmd} ${args.join(" ")} exited with code ${code}`));
    });
  });
}

async function isEndpointReady(
  host: string,
  port: number,
  password: string,
): Promise<boolean> {
  try {
    const res = await fetch(`http://${host}:${port}/v4/info`, {
      headers: { Authorization: password },
      signal: AbortSignal.timeout(1500),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Manages a local NodeLink (JS-native) or Java Lavalink audio server process.
 */
export class AudioServerManager {
  private readonly options: Required<AudioServerManagerOptions>;
  private process: ChildProcess | null = null;

  constructor(options: AudioServerManagerOptions) {
    this.options = {
      ...options,
      dataDir: resolve(options.dataDir ?? join(process.cwd(), "data", "audio")),
      nodelinkCluster: options.nodelinkCluster ?? false,
      readyTimeoutMs: options.readyTimeoutMs ?? 45_000,
      log: options.log ?? ((msg) => console.log(`[audio:server] ${msg}`)),
    };
  }

  /** Starts the managed server if the configured endpoint is not already reachable. */
  async ensureRunning(): Promise<boolean> {
    const { host, port, password, engine, log } = this.options;
    if (await isEndpointReady(host, port, password)) {
      log(`Using existing ${engine} server at ${host}:${port}`);
      return false;
    }

    if (engine === "nodelink") {
      await this.startNodeLink();
    } else {
      await this.startLavalink();
    }

    await this.waitUntilReady();
    log(`Managed ${engine} server ready at ${host}:${port}`);
    return true;
  }

  /** Stops the managed server process if this instance spawned it. */
  async stop(): Promise<void> {
    const child = this.process;
    this.process = null;
    if (!child || child.killed) return;

    await new Promise<void>((resolvePromise) => {
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        resolvePromise();
      }, 3000);
      child.once("exit", () => {
        clearTimeout(timer);
        resolvePromise();
      });
      child.kill("SIGTERM");
    });
  }

  private async startNodeLink(): Promise<void> {
    const dir = join(this.options.dataDir, "nodelink");
    const entry = join(dir, "src", "index.ts");
    await mkdir(this.options.dataDir, { recursive: true });

    if (!existsSync(entry)) {
      this.options.log("Cloning NodeLink...");
      await runCommand(
        "git",
        ["clone", "--depth", "1", NODELINK_REPO_URL, dir],
        this.options.dataDir,
      );
      this.options.log("Installing NodeLink dependencies...");
      await runCommand(
        "bun",
        ["install", "--production", "--ignore-scripts"],
        dir,
      );
    }

    await this.configureNodeLink(dir);

    this.process = spawn(
      "node",
      [
        "--dns-result-order=ipv4first",
        "--experimental-strip-types",
        "src/index.ts",
      ],
      {
        cwd: dir,
        stdio: "ignore",
      },
    );
    this.process.once("error", (err) => {
      this.options.log(`nodelink process error: ${err.message}`);
      this.process = null;
    });
  }

  private async configureNodeLink(dir: string): Promise<void> {
    const defaultCfgPath = join(dir, "config.default.ts");
    const cfgPath = join(dir, "config.ts");
    if (existsSync(cfgPath) || !existsSync(defaultCfgPath)) return;

    let cfg = (await readFile(defaultCfgPath, "utf8"))
      .replace(
        /host:\s*['"][^'"]+['"]/,
        `host: ${JSON.stringify(this.options.host)}`,
      )
      .replace(/port:\s*\d+/, `port: ${this.options.port}`)
      .replace(
        /password:\s*['"][^'"]+['"]/,
        `password: ${JSON.stringify(this.options.password)}`,
      )
      .replace(/useBunServer:\s*true/, "useBunServer: false")
      .replace(/opusComplexity:\s*\d+/, "opusComplexity: 10");

    const withProcessingMode = cfg.replace(
      /processingMode:\s*['"][^'"]+['"]/g,
      "processingMode: 'protected'",
    );
    if (!withProcessingMode.includes("processingMode: 'protected'")) {
      throw new Error(
        "NodeLink config.default.ts does not declare processingMode; refusing to start in an unknown mode.",
      );
    }
    cfg = withProcessingMode;

    if (!this.options.nodelinkCluster) {
      cfg = cfg
        .replace(/(cluster:\s*\{\s*enabled:\s*)true/, "$1false")
        .replace(
          /(specializedSourceWorker:\s*\{\s*enabled:\s*)true/,
          "$1false",
        );
    }

    await writeFile(cfgPath, cfg, "utf8");
  }

  private async startLavalink(): Promise<void> {
    const dir = join(this.options.dataDir, "lavalink");
    const jarPath = join(dir, "Lavalink.jar");
    const ymlPath = join(dir, "application.yml");
    await mkdir(dir, { recursive: true });

    if (!existsSync(jarPath)) {
      this.options.log("Downloading Lavalink.jar...");
      const res = await fetch(LAVALINK_JAR_URL);
      if (!res.ok) {
        throw new Error(`Failed to download Lavalink.jar (${res.status})`);
      }
      await writeFile(jarPath, Buffer.from(await res.arrayBuffer()));
    }

    if (!existsSync(ymlPath)) {
      const yml = [
        "server:",
        `  port: ${this.options.port}`,
        `  address: ${JSON.stringify(this.options.host)}`,
        "lavalink:",
        "  server:",
        `    password: ${JSON.stringify(this.options.password)}`,
        "logging:",
        "  level:",
        "    root: WARN",
        "",
      ].join("\n");
      await writeFile(ymlPath, yml, "utf8");
    }

    this.process = spawn("java", ["-jar", jarPath], {
      cwd: dir,
      stdio: "ignore",
    });
    this.process.once("error", (err) => {
      this.options.log(`lavalink process error: ${err.message}`);
      this.process = null;
    });
  }

  private async waitUntilReady(): Promise<void> {
    const { host, port, password, readyTimeoutMs } = this.options;
    const deadline = Date.now() + readyTimeoutMs;

    while (Date.now() < deadline) {
      if (this.process && this.process.exitCode !== null) {
        throw new Error(
          `Managed audio server exited early with code ${this.process.exitCode}`,
        );
      }
      if (await isEndpointReady(host, port, password)) return;
      await Bun.sleep(250);
    }

    await this.stop();
    throw new Error(
      `Timed out after ${readyTimeoutMs}ms waiting for audio server at ${host}:${port}`,
    );
  }
}
