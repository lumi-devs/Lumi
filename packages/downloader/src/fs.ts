import { stat } from "node:fs/promises";
import { isMissingPath } from "@lumi/module-runtime";

export { isMissingPath };

export async function pathExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (isMissingPath(error)) return false;
    throw error;
  }
}
