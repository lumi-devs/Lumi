export type ConfigFieldType =
  | "boolean"
  | "number"
  | "string"
  | "channel"
  | "role"
  | "multi-channel"
  | "multi-role"
  | "json"
  | "select"
  | "multi-string"
  | "escalation";

export interface ConfigField {
  key: string;
  label: string;
  type: ConfigFieldType;
  description?: string;
  required?: boolean;
  default?: unknown;
  choices?: string[];
  channelTypes?: number[];
  category?: string;
  min?: number;
  max?: number;
  integer?: boolean;
}

export interface ModuleManifest {
  apiVersion: 2;
  name: string;
  displayName: string;
  emoji: string;
  description: string;
  version: string;
  category?: string;
  entry: string;
  configKey?: string;
  minBotVersion?: string;
  maxBotVersion?: string;
  endUserDataStatement?: string;
  dependencies: Record<string, string>;
  requirements: string[];
  conflicts: string[];
  capabilities: Array<{ name: string; version: string; provides: string[] }>;
  configFields: ConfigField[];
}
