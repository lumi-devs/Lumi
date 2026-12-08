import type { ModuleLoader } from "@lumi/module-runtime";
import {
  isBotOwner,
  type PermitAccessConfig,
  type PermitRepository,
  type PermitTargetType,
  type Polarity,
  type PrivilegedPermitShape,
  requiresBotOwner,
} from "@lumi/permits";
import type { CardReply } from "@lumi/ui";
import type {
  AnySelectMenuInteraction,
  ButtonInteraction,
  ModalSubmitInteraction,
} from "discord.js";
import type { MessageModalSubmit } from "../common.js";

export interface CreateFlow {
  readonly kind: "create";
  namespace: string;
  nodes: string[];
  polarity: Polarity;
  name: string | undefined;
}

export interface AssignFlow {
  readonly kind: "assign";
  permitId: number;
  targetType: PermitTargetType;
  targetId: string | undefined;
}

export type PermitInteraction =
  | ButtonInteraction
  | AnySelectMenuInteraction
  | MessageModalSubmit;

export type AnyPermitInteraction =
  | ButtonInteraction
  | AnySelectMenuInteraction
  | ModalSubmitInteraction;

export interface PermitCardContext {
  readonly permitRepo: PermitRepository;
  readonly guildId: string;
  readonly moduleLoader: ModuleLoader;
  readonly config: PermitAccessConfig;
  interaction: PermitInteraction;
  nodeCatalog(): Promise<string[]>;
  creatableNodeCatalog(): Promise<string[]>;
  canManagePrivilegedPermit(permit: PrivilegedPermitShape): boolean;
  privilegedPermitError(): CardReply;
  missingPermitCard(): CardReply;
}

export interface PermitHost extends PermitCardContext {
  mainCard(page: number): Promise<CardReply>;
  reorderCard(page: number): Promise<CardReply>;
  detailCard(permitId: number): Promise<CardReply>;
  unassignCard(permitId: number): Promise<CardReply>;
  deleteCard(permitId: number): Promise<CardReply>;
  createCard(flow: CreateFlow): Promise<CardReply>;
  explainCard(): CardReply;
  assignCard(flow: AssignFlow): Promise<CardReply>;
  assignExpiryCard(flow: AssignFlow): Promise<CardReply>;
}

export function canManagePrivilegedPermit(
  context: Pick<PermitCardContext, "interaction">,
  permit: PrivilegedPermitShape,
): boolean {
  return (
    !requiresBotOwner(permit) || isBotOwner(context.interaction.user.id)
  );
}
