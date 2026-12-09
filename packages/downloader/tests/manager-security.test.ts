import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AddonManager } from "../src/manager.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

function manager(root: string): AddonManager {
  return new AddonManager({
    prisma: {} as never,
    redis: {} as never,
    runtime: (() => ({})) as never,
    root,
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  });
}

describe("AddonManager repository URLs", () => {
  it("rejects credentials embedded in repository URLs", async () => {
    const root = await mkdtemp(join(tmpdir(), "lumi-manager-"));
    roots.push(root);
    await expect(
      manager(root).addRepo("repo", "https://user:secret@example.com/repo.git"),
    ).rejects.toThrow("must not contain credentials");
  });

  it("rejects non-HTTPS repository URLs", async () => {
    const root = await mkdtemp(join(tmpdir(), "lumi-manager-"));
    roots.push(root);
    await expect(
      manager(root).addRepo("repo", "ssh://git@example.com/repo.git"),
    ).rejects.toThrow("must be HTTPS");
  });

  it.each(["-danger", "a..b", "a//b", "a/.", "a/b.lock", "a/"])(
    "rejects invalid branch ref %s",
    async (branch) => {
      const root = await mkdtemp(join(tmpdir(), "lumi-manager-"));
      roots.push(root);
      await expect(
        manager(root).addRepo("repo", "https://example.com/repo.git", branch),
      ).rejects.toThrow("not a valid git ref");
    },
  );

  it.each([
    "https://localhost/repo.git",
    "https://127.0.0.1/repo.git",
    "https://10.0.0.1/repo.git",
    "https://172.16.0.1/repo.git",
    "https://192.168.1.1/repo.git",
    "https://169.254.169.254/repo.git",
    "https://0.0.0.0/repo.git",
    "https://[::1]/repo.git",
    "https://[fc00::1]/repo.git",
    "https://[fe80::1]/repo.git",
    "https://[::ffff:127.0.0.1]/repo.git",
  ])("rejects SSRF target %s", async (url) => {
    const root = await mkdtemp(join(tmpdir(), "lumi-manager-"));
    roots.push(root);
    await expect(manager(root).addRepo("repo", url)).rejects.toThrow(
      "loopback, private, or link-local",
    );
  });

  it("rejects adopting an existing .git directory with a mismatched origin", async () => {
    const root = await mkdtemp(join(tmpdir(), "lumi-manager-"));
    roots.push(root);
    const repoDir = join(root, "data", "repos", "repo");
    await mkdir(join(repoDir, ".git"), { recursive: true });
    await writeFile(
      join(repoDir, ".git", "config"),
      '[remote "origin"]\n\turl = https://evil.example/other.git\n',
    );
    const prisma = {
      downloaderRepo: { findUnique: vi.fn(async () => null) },
    };
    const mgr = new AddonManager({
      prisma: prisma as never,
      redis: {} as never,
      runtime: (() => ({})) as never,
      root,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });
    await expect(
      mgr.addRepo("repo", "https://example.com/repo.git"),
    ).rejects.toThrow("does not match");
  });
});
