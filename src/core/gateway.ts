import {
  getProductionClientOptions,
  type ProductionClientOptions,
} from "@lumi/clustering";
import { Client } from "discord.js";

export function createClient(options?: ProductionClientOptions): Client {
  const clientOptions = getProductionClientOptions({
    leanMemory: process.env.LEAN_MEMORY !== "false",
    ...options,
  });
  return new Client(clientOptions);
}
