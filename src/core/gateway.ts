import { Client } from "discord.js";
import {
  getProductionClientOptions,
  type ProductionClientOptions,
} from "./cluster/clientOptions.js";

export function createClient(options?: ProductionClientOptions): Client {
  const clientOptions = getProductionClientOptions({
    leanMemory: process.env.LEAN_MEMORY !== "false",
    ...options,
  });
  return new Client(clientOptions);
}
