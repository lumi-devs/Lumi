import {
  type ModuleServices,
  mapWithConcurrency,
  requireGuildId,
  withKeyLock,
} from "@lumi/module-kit";
import {
  cardCreateOptions,
  createActionButton,
  createStringSelectMenu,
  ephemeralCard,
  makeInfoCard,
  row,
} from "@lumi/ui";
import {
  ActionRowBuilder,
  type ButtonInteraction,
  ButtonStyle,
  ChannelType,
  type GuildMember,
  type Interaction,
  MessageFlags,
  type ModalActionRowComponentBuilder,
  ModalBuilder,
  type ModalSubmitInteraction,
  PermissionFlagsBits,
  TextInputBuilder,
  TextInputStyle,
  type ThreadChannel,
} from "discord.js";
import { replyError, replySuccess } from "../../shared/replies.js";
import {
  accessContextFromInteraction,
  resolveStaffThreadMemberIds,
  ticketAccess,
} from "./access.js";
import { autoAssignTicket } from "./assignment.js";
import { applyAutoTags } from "./autotags.js";
import { cancelCloseTicket, confirmCloseTicket } from "./commands/ticket.js";
import {
  getTicketsConfig,
  isTicketsModuleEnabled,
  type TicketMenuQuestion,
  type TicketQuestion,
  type TicketsConfig,
  type TicketTextQuestion,
} from "./config.js";
import { escapeHtml } from "./html.js";
import { ticketThreadName } from "./naming.js";
import { ticketInfoCard, ticketOpenedCard } from "./panel.js";
import { feedbackEnabledFor, validateTicketOpen } from "./policy.js";
import { updateTicketPriority } from "./priority.js";
import {
  countGuildTickets,
  findCategory,
  findPanel,
  findTicketById,
  invalidateTicketChannelCache,
  listTicketNotes,
  questionsOf,
  type TicketCategoryRecord,
  type TicketPanelRecord,
  type TicketRecord,
} from "./repository.js";
import {
  parseTicketId,
  TicketIds,
  type TicketRouteKey,
} from "./routing.js";
import {
  createTicketOpenSession,
  deleteTicketOpenSession,
  getTicketOpenSession,
  type TicketOpenSession,
  updateTicketOpenSession,
} from "./sessions.js";
import { ensureTicketSla } from "./sla.js";
import { isPriority, validateFeedback } from "./validation.js";

const DefaultQuestion: TicketQuestion = {
  type: "text",
  label: "How can we help?",
  placeholder: "Describe your issue or request.",
  required: true,
  style: "long",
  maxLength: 1000,
};

function isMenuQuestion(
  question: TicketQuestion,
): question is TicketMenuQuestion {
  return question.type === "menu";
}

function openQuestions(category: TicketCategoryRecord): TicketQuestion[] {
  const questions = questionsOf(category);
  return questions.length > 0 ? questions : [DefaultQuestion];
}

function nextMenuIndex(
  questions: TicketQuestion[],
  answers: (string | null)[],
  from: number,
): number | null {
  for (let i = from; i < questions.length; i++) {
    if (isMenuQuestion(questions[i]!) && answers[i] === null) return i;
  }
  return null;
}

function textEntries(
  questions: TicketQuestion[],
): { index: number; question: TicketTextQuestion }[] {
  return questions.flatMap((question, index) =>
    isMenuQuestion(question) ? [] : [{ index, question }],
  );
}

function memberRoleIds(interaction: Interaction): string[] {
  const member = interaction.member;
  if (!member || !("roles" in member)) return [];
  const roles = member.roles;
  return Array.isArray(roles) ? roles : [...roles.cache.keys()];
}

function buildTextModal(
  questions: { index: number; question: TicketTextQuestion }[],
  customId: string,
  title: string,
): ModalBuilder {
  const modal = new ModalBuilder().setCustomId(customId).setTitle(title);
  for (const entry of questions.slice(0, 5)) {
    const question = entry.question;
    const input = new TextInputBuilder()
      .setCustomId(`t${entry.index}`)
      .setLabel(question.label.slice(0, 45))
      .setStyle(
        question.style === "long"
          ? TextInputStyle.Paragraph
          : TextInputStyle.Short,
      )
      .setRequired(question.required);
    if (question.placeholder) input.setPlaceholder(question.placeholder);
    if (question.maxLength) input.setMaxLength(question.maxLength);
    modal.addComponents(
      new ActionRowBuilder<ModalActionRowComponentBuilder>().addComponents(
        input,
      ),
    );
  }
  return modal;
}

async function showTextModal(
  interaction: Interaction,
  questions: { index: number; question: TicketTextQuestion }[],
  customId: string,
): Promise<void> {
  if (!interaction.isModalSubmit() && "showModal" in interaction) {
    await interaction.showModal(
      buildTextModal(questions, customId, "Open Ticket"),
    );
  }
}

async function showMenuStep(
  interaction: Interaction,
  services: ModuleServices,
  session: TicketOpenSession,
  questions: TicketQuestion[],
  from: number,
): Promise<void> {
  const index = nextMenuIndex(questions, session.answers, from);
  if (index === null) {
    await afterMenuQuestions(interaction, services, session, questions);
    return;
  }

  const question = questions[index];
  if (!question || !isMenuQuestion(question)) return;

  const menu = createStringSelectMenu({
    customId: TicketIds.openMenu(session.token, index),
    placeholder: question.placeholder ?? question.label,
    options: question.options.map((option, optionIndex) => ({
      label: option.label,
      value: String(optionIndex),
      ...(option.description ? { description: option.description } : {}),
    })),
    minValues: question.required ? question.minValues : 0,
    maxValues: question.maxValues,
  });

  const actionRows = [row(menu)];
  if (!question.required) {
    actionRows.push(
      row(
        createActionButton({
          customId: TicketIds.openSkip(session.token, index),
          label: "Skip",
          style: ButtonStyle.Secondary,
        }),
      ),
    );
  }

  const card = ephemeralCard(
    makeInfoCard(
      `Question ${index + 1} of ${questions.length}`,
      [
        question.label,
        question.required
          ? "This question is required."
          : "This question is optional — use Skip to leave it blank.",
      ],
      {
        footer: "This prompt expires in 15 minutes",
        actionRows,
        separatorAboveActionRows: true,
      },
    ),
  );

  if (
    interaction.isRepliable() &&
    (interaction.deferred || interaction.replied)
  ) {
    if ("update" in interaction) {
      await interaction
        .update(cardCreateOptions(card) as never)
        .catch(() => undefined);
    }
  } else if (interaction.isRepliable()) {
    await interaction.reply(card).catch(() => undefined);
  }
}

async function afterMenuQuestions(
  interaction: Interaction,
  services: ModuleServices,
  session: TicketOpenSession,
  questions: TicketQuestion[],
): Promise<void> {
  const entries = textEntries(questions);
  if (entries.length > 0) {
    await showTextModal(
      interaction,
      entries,
      TicketIds.openModal(session.token),
    );
    return;
  }
  await finishSession(interaction, services, session, questions);
}

async function finishSession(
  interaction: Interaction,
  services: ModuleServices,
  session: TicketOpenSession,
  questions: TicketQuestion[],
): Promise<void> {
  const guildId = requireGuildId(interaction.guildId);
  if (!guildId) {
    await replyError(
      interaction,
      "Server only",
      "Tickets can only be opened in a server. Run the panel from a server channel.",
    );
    return;
  }

  const policy = await validateTicketOpen(services, {
    guildId,
    userId: interaction.user.id,
    roleIds: memberRoleIds(interaction),
    panelId: session.panelId,
    categoryId: session.categoryId,
  });
  if (!policy.ok) {
    await deleteTicketOpenSession(services, session.token);
    await replyError(interaction, policy.title, policy.body);
    return;
  }

  const answers = questions.map((_, index) => session.answers[index] ?? "");
  await deleteTicketOpenSession(services, session.token);
  await createTicketFromAnswers(
    interaction,
    services,
    policy.panel,
    policy.category,
    policy.config,
    answers,
    questions,
  );
}

async function showTicketOpenMenu(
  interaction: Interaction,
  services: ModuleServices,
  panel: TicketPanelRecord,
  category: TicketCategoryRecord,
): Promise<void> {
  const questions = openQuestions(category);
  if (!questions.some(isMenuQuestion)) {
    const entries = textEntries(questions);
    await showTextModal(
      interaction,
      entries,
      TicketIds.modalOpen(panel.id, category.id),
    );
    return;
  }

  const guildId = requireGuildId(interaction.guildId);
  if (!guildId) return;
  const session = await createTicketOpenSession(services, {
    guildId,
    userId: interaction.user.id,
    panelId: panel.id,
    categoryId: category.id,
  });
  session.answers = Array.from({ length: questions.length }, () => null);
  await updateTicketOpenSession(services, session);
  await showMenuStep(interaction, services, session, questions, 0);
}

async function createTicketFromAnswers(
  interaction: Interaction,
  services: ModuleServices,
  panel: TicketPanelRecord,
  category: TicketCategoryRecord,
  config: TicketsConfig,
  answers: string[],
  questions: TicketQuestion[],
): Promise<void> {
  const guildId = requireGuildId(interaction.guildId);
  const guild = interaction.guild;
  if (!guildId || !guild) {
    await replyError(
      interaction,
      "Server only",
      "Tickets can only be opened in a server. Run the panel from a server channel.",
    );
    return;
  }

  if (
    interaction.isRepliable() &&
    !interaction.deferred &&
    !interaction.replied
  ) {
    if (interaction.isModalSubmit()) {
      await interaction
        .deferReply({ flags: MessageFlags.Ephemeral })
        .catch(() => undefined);
    } else if ("deferUpdate" in interaction) {
      await interaction.deferUpdate().catch(() => undefined);
    }
  }

  const parent = await guild.channels.fetch(panel.channelId).catch(() => null);
  if (!parent || !("threads" in parent) || !parent.isTextBased()) {
    await replyError(
      interaction,
      "Panel unavailable",
      "The panel channel was deleted or I cannot see it. Ask an administrator to check the setup with `/ticket setup panel`.",
    );
    return;
  }

  const me =
    guild.members.me ?? (await guild.members.fetchMe().catch(() => null));
  const parentPermissions = me ? parent.permissionsFor(me) : null;
  const missingThreadPermissions =
    !parentPermissions?.has(PermissionFlagsBits.CreatePrivateThreads) ||
    !parentPermissions.has(PermissionFlagsBits.ManageThreads);
  if (missingThreadPermissions) {
    await replyError(
      interaction,
      "Missing thread permissions",
      `I need **Create Private Threads** and **Manage Threads** in <#${panel.channelId}> to open a private ticket thread.\nGrant both permissions and press the panel again — no ticket was created.`,
    );
    return;
  }

  const member = interaction.member as GuildMember | null;
  const subject = answers[0]?.trim().slice(0, 120) || null;

  let acquired = false;
  const created = await withKeyLock(
    services,
    `tickets:create:${guildId}`,
    async () => {
      acquired = true;
      const number = (await countGuildTickets(services, guildId)) + 1;
      const threadName = ticketThreadName(category.namingTemplate, {
        number,
        user:
          (interaction.member as GuildMember | null)?.displayName ??
          interaction.user.displayName,
        username: interaction.user.username,
        userId: interaction.user.id,
        category: category.name,
      });

      let thread: ThreadChannel;
      try {
        thread = await parent.threads.create({
          name: threadName,
          type: ChannelType.PrivateThread,
          invitable: false,
          reason: `Ticket opened by ${interaction.user.tag}`,
        } as never);
      } catch {
        return { ok: false as const, reason: "thread" as const };
      }

      try {
        const ticket = await services.db.tickets.createTicket({
          guildId,
          channelId: thread.id,
          userId: interaction.user.id,
          categoryId: category.id,
          subject,
          priority: isPriority(category.defaultPriority)
            ? category.defaultPriority
            : "normal",
        });
        await invalidateTicketChannelCache(services, thread.id);
        return { ok: true as const, thread, ticket };
      } catch {
        await thread.delete("Ticket creation failed").catch(() => undefined);
        return { ok: false as const, reason: "db" as const };
      }
    },
    { lockTtlMs: 15_000, deadlineMs: 5_000 },
  ).catch((error) => {
    if (acquired) throw error;
    return null;
  });

  if (!created) {
    await replyError(
      interaction,
      "Ticket busy",
      "Another ticket is being created in this server. Try again in a moment.",
    );
    return;
  }

  if (!created.ok) {
    await replyError(
      interaction,
      "Ticket creation failed",
      created.reason === "thread"
        ? "I could not create a private thread here. Check my **Create Private Threads** permission."
        : "Could not save the ticket. Please try again.",
    );
    return;
  }

  const { thread, ticket } = created;

  await thread.members.add(interaction.user.id).catch(() => undefined);
  if (member && member.id !== interaction.user.id) {
    await thread.members.add(member.id).catch(() => undefined);
  }

  // Private threads are invisible to staff unless they are explicit members
  // (or hold Manage Threads in the parent channel). Add the configured staff
  // roles, capped so a large staff team cannot stall the open flow.
  const staffRoleIds = [
    ...new Set([...category.staffRoleIds, ...config.staffRoleIds]),
  ];
  const staffMemberIds = await resolveStaffThreadMemberIds(
    guild,
    staffRoleIds,
  ).catch(() => []);
  await mapWithConcurrency(
    staffMemberIds.filter((memberId) => memberId !== interaction.user.id),
    5,
    async (memberId) => {
      await thread.members.add(memberId).catch(() => undefined);
    },
  ).catch(() => undefined);

  const ticketRecord = ticket as TicketRecord;
  await ensureTicketSla(services, ticketRecord, config).catch(() => undefined);
  const assignee = await autoAssignTicket(
    services,
    guild,
    ticketRecord,
    config,
  ).catch(() => null);
  if (assignee) {
    await thread.members.add(assignee).catch(() => undefined);
  }

  const answerLines = questions.flatMap((question, index) => {
    const answer = answers[index]?.trim();
    if (!answer) return [];
    return [`**${escapeHtml(question.label)}**`, answer];
  });

  const summary =
    answerLines.length > 0
      ? answerLines.join("\n")
      : "No answers were provided when this ticket was opened.";
  await services.db.tickets
    .createMessage({
      ticketId: ticket.id,
      authorId: interaction.user.id,
      authorName: interaction.user.username,
      content: summary,
      attachments: [],
    })
    .catch(() => undefined);

  const pingRoles = category.pingRoleIds;
  const openingCard = ticketOpenedCard(
    ticket,
    category,
    answers,
    questions,
    interaction.user.id,
    pingRoles,
  );
  await thread
    .send({
      ...cardCreateOptions(openingCard),
      ...(pingRoles.length > 0
        ? { allowedMentions: { roles: pingRoles } }
        : {}),
    })
    .catch(() => undefined);

  await applyAutoTags(services, config, ticket, thread, summary).catch(
    () => undefined,
  );

  await replySuccess(
    interaction,
    "Ticket Opened",
    `Your ${category.emoji ? `${category.emoji} ` : ""}**${category.name}** ticket is ready: <#${thread.id}>`,
  );
}

async function openTicketFromModal(
  interaction: ModalSubmitInteraction,
  services: ModuleServices,
  panelId: string,
  categoryId: string,
): Promise<void> {
  const guildId = requireGuildId(interaction.guildId);
  if (!guildId) return;
  const policy = await validateTicketOpen(services, {
    guildId,
    userId: interaction.user.id,
    roleIds: memberRoleIds(interaction),
    panelId,
    categoryId,
  });
  if (!policy.ok) {
    await replyError(interaction, policy.title, policy.body);
    return;
  }

  const questions = openQuestions(policy.category);
  const answers = questions.map((_, index) =>
    interaction.fields.getTextInputValue(`t${index}`).trim(),
  );
  await createTicketFromAnswers(
    interaction,
    services,
    policy.panel,
    policy.category,
    policy.config,
    answers,
    questions,
  );
}

async function handleMenuSelect(
  interaction: Interaction & { values: string[] },
  services: ModuleServices,
  token: string,
  index: number,
): Promise<void> {
  const session = await getTicketOpenSession(services, token);
  if (
    !session ||
    session.guildId !== interaction.guildId ||
    session.userId !== interaction.user.id
  ) {
    await replyError(
      interaction,
      "Prompt expired",
      "This prompt expired before it finished. Start again from the ticket panel.",
    );
    return;
  }

  const category = await findCategory(
    services,
    session.guildId,
    session.categoryId,
  );
  if (!category) {
    await replyError(
      interaction,
      "Category missing",
      "This category was deleted before the ticket opened. Start again from the ticket panel.",
    );
    return;
  }
  const questions = openQuestions(category);
  const question = questions[index];
  if (!question || !isMenuQuestion(question)) {
    await replyError(
      interaction,
      "Prompt expired",
      "This prompt expired before it finished. Start again from the ticket panel.",
    );
    return;
  }

  const selected = interaction.values
    .map((value) => question.options[Number(value)]?.label ?? value)
    .join(", ");
  session.answers[index] = selected;
  await updateTicketOpenSession(services, session);
  await showMenuStep(interaction, services, session, questions, index + 1);
}

async function handleSkip(
  interaction: ButtonInteraction,
  services: ModuleServices,
  token: string,
  index: number,
): Promise<void> {
  const session = await getTicketOpenSession(services, token);
  if (
    !session ||
    session.guildId !== interaction.guildId ||
    session.userId !== interaction.user.id
  ) {
    await replyError(
      interaction,
      "Prompt expired",
      "This prompt expired before it finished. Start again from the ticket panel.",
    );
    return;
  }
  const category = await findCategory(
    services,
    session.guildId,
    session.categoryId,
  );
  if (!category) {
    await replyError(
      interaction,
      "Category missing",
      "This category was deleted before the ticket opened. Start again from the ticket panel.",
    );
    return;
  }
  session.answers[index] = "";
  await updateTicketOpenSession(services, session);
  await showMenuStep(
    interaction,
    services,
    session,
    openQuestions(category),
    index + 1,
  );
}

async function handleSessionModal(
  interaction: ModalSubmitInteraction,
  services: ModuleServices,
  token: string,
): Promise<void> {
  const session = await getTicketOpenSession(services, token);
  if (
    !session ||
    session.guildId !== interaction.guildId ||
    session.userId !== interaction.user.id
  ) {
    await replyError(
      interaction,
      "Prompt expired",
      "This prompt expired before it finished. Start again from the ticket panel.",
    );
    return;
  }
  const category = await findCategory(
    services,
    session.guildId,
    session.categoryId,
  );
  if (!category) {
    await replyError(
      interaction,
      "Category missing",
      "This category was deleted before the ticket opened. Start again from the ticket panel.",
    );
    return;
  }
  const questions = openQuestions(category);
  for (const entry of textEntries(questions)) {
    session.answers[entry.index] = interaction.fields
      .getTextInputValue(`t${entry.index}`)
      .trim();
  }
  await finishSession(interaction, services, session, questions);
}

async function handleFeedback(
  interaction: Interaction,
  services: ModuleServices,
  ticketId: string,
  rating: number,
): Promise<void> {
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    return;
  }
  const guildId = requireGuildId(interaction.guildId);
  if (!guildId) return;

  const ticket = await findTicketById(services, ticketId);
  if (!ticket || ticket.guildId !== guildId) {
    await replyError(
      interaction,
      "Ticket missing",
      "That ticket was deleted. Check `/ticket list` for open tickets.",
    );
    return;
  }
  const config = await getTicketsConfig(services, guildId);
  const validation = validateFeedback(
    ticket,
    interaction.user.id,
    rating,
    feedbackEnabledFor(config, ticket.category),
  );
  if (!validation.ok) {
    await replyError(interaction, "Feedback not accepted", validation.reason);
    return;
  }
  await services.db.tickets.updateTicket(ticketId, { feedback: rating });
  await invalidateTicketChannelCache(services, ticket.channelId);
  await threadMessage(
    interaction,
    "Feedback recorded",
    `**Rating** — ${rating} of 5`,
  ).catch(() => undefined);
  await replySuccess(interaction, "Feedback recorded", `**Rating** — ${rating} of 5`);
}

async function threadMessage(
  interaction: Interaction & { channel: unknown },
  title: string,
  content: string,
): Promise<void> {
  const channel = interaction.channel;
  if (channel && "send" in channel) {
    const card = makeInfoCard(title, content, { footer: "Ticket feedback" });
    await (channel as ThreadChannel)
      .send(cardCreateOptions(card))
      .catch(() => undefined);
  }
}

async function openPanelCategory(
  interaction: Interaction,
  services: ModuleServices,
  guildId: string,
  panelId: string,
  categoryId: string,
): Promise<void> {
  const panel = await findPanel(services, panelId);
  const category = await findCategory(services, guildId, categoryId);
  if (!panel || !category || panel.guildId !== guildId) {
    await replyError(
      interaction,
      "Panel unavailable",
      "This panel was deleted. Ask an administrator to post a new one with `/ticket setup panel`.",
    );
    return;
  }
  const policy = await validateTicketOpen(services, {
    guildId,
    userId: interaction.user.id,
    roleIds: memberRoleIds(interaction),
    panelId,
    categoryId,
  });
  if (!policy.ok) {
    await replyError(interaction, policy.title, policy.body);
    return;
  }
  await showTicketOpenMenu(
    interaction,
    services,
    policy.panel,
    policy.category,
  );
}

async function handlePrioritySelect(
  interaction: Interaction,
  services: ModuleServices,
  ticketId: string,
): Promise<void> {
  if (!interaction.isStringSelectMenu()) return;
  const guildId = requireGuildId(interaction.guildId);
  if (!guildId) return;

  const ticket = await findTicketById(services, ticketId);
  if (!ticket || ticket.guildId !== guildId) {
    await replyError(
      interaction,
      "Ticket missing",
      "That ticket was deleted. Check `/ticket list` for open tickets.",
    );
    return;
  }
  if (ticket.status !== "open") {
    await replyError(
      interaction,
      "Ticket closed",
      "This ticket is closed and its priority can no longer change.",
    );
    return;
  }

  const config = await getTicketsConfig(services, guildId);
  const context = accessContextFromInteraction(interaction);
  if (!context) return;
  const access = await ticketAccess(
    services,
    context,
    config,
    ticket.category?.staffRoleIds ?? [],
  );
  if (!access.isStaff) {
    await replyError(
      interaction,
      "Staff only",
      "You need a ticket staff role or the **tickets.manage** permit to change priority.",
    );
    return;
  }

  const value = interaction.values[0];
  if (!isPriority(value)) {
    await replyError(
      interaction,
      "Invalid priority",
      "Choose low, normal, high, or urgent.",
    );
    return;
  }

  const updated = await updateTicketPriority(services, ticket, value, config);
  const notes = await listTicketNotes(services, ticket.id);
  await interaction
    .update(cardCreateOptions(ticketInfoCard(updated, notes.length)) as never)
    .catch(() => undefined);
}

type TicketInteractionKind = "button" | "select" | "modal";

export interface TicketRouteHandler {
  readonly kind: TicketInteractionKind;
  readonly run: (
    interaction: Interaction,
    services: ModuleServices,
    args: readonly string[],
    guildId: string,
  ) => Promise<void>;
}

function integerArg(value: string | undefined): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) ? parsed : Number.NaN;
}

/**
 * The only customId→handler table for the module. Typed as a total
 * `Record<TicketRouteKey, …>` so an emitter added to `TicketIdSpecs` without a
 * handler fails typecheck; the routing test asserts the reverse direction.
 */
export const TicketRouteHandlers: Record<TicketRouteKey, TicketRouteHandler> = {
  "panel:select": {
    kind: "select",
    async run(interaction, services, args, guildId) {
      const panelId = args[0];
      const categoryId = "values" in interaction ? interaction.values[0] : null;
      if (!panelId || !categoryId) return;
      await openPanelCategory(
        interaction as never,
        services,
        guildId,
        panelId,
        categoryId,
      );
    },
  },
  "panel:open": {
    kind: "button",
    async run(interaction, services, args, guildId) {
      const [panelId, categoryId] = args;
      if (!panelId || !categoryId) return;
      await openPanelCategory(
        interaction as never,
        services,
        guildId,
        panelId,
        categoryId,
      );
    },
  },
  "modal:open": {
    kind: "modal",
    async run(interaction, services, args) {
      const [panelId, categoryId] = args;
      if (!panelId || !categoryId) return;
      await openTicketFromModal(
        interaction as ModalSubmitInteraction,
        services,
        panelId,
        categoryId,
      );
    },
  },
  "open:menu": {
    kind: "select",
    async run(interaction, services, args) {
      const [token, rawIndex] = args;
      const index = integerArg(rawIndex);
      if (!token || !Number.isInteger(index)) return;
      await handleMenuSelect(
        interaction as never,
        services,
        token,
        index,
      );
    },
  },
  "open:skip": {
    kind: "button",
    async run(interaction, services, args) {
      const [token, rawIndex] = args;
      const index = integerArg(rawIndex);
      if (!token || !Number.isInteger(index)) return;
      await handleSkip(
        interaction as ButtonInteraction,
        services,
        token,
        index,
      );
    },
  },
  "open:modal": {
    kind: "modal",
    async run(interaction, services, args) {
      const token = args[0];
      if (!token) return;
      await handleSessionModal(
        interaction as ModalSubmitInteraction,
        services,
        token,
      );
    },
  },
  "close:confirm": {
    kind: "button",
    async run(interaction, services, args) {
      const ticketId = args[0];
      if (!ticketId) return;
      await confirmCloseTicket(
        interaction as ButtonInteraction,
        services,
        ticketId,
      );
    },
  },
  "close:cancel": {
    kind: "button",
    async run(interaction) {
      await cancelCloseTicket(interaction as ButtonInteraction);
    },
  },
  "feedback:rate": {
    kind: "button",
    async run(interaction, services, args) {
      const [ticketId, rawRating] = args;
      const rating = integerArg(rawRating);
      if (!ticketId || !Number.isInteger(rating)) return;
      await handleFeedback(
        interaction as never,
        services,
        ticketId,
        rating,
      );
    },
  },
  "priority:set": {
    kind: "select",
    async run(interaction, services, args) {
      const ticketId = args[0];
      if (!ticketId) return;
      await handlePrioritySelect(interaction, services, ticketId);
    },
  },
};

function interactionKindOf(
  interaction: Interaction,
): TicketInteractionKind | null {
  if (interaction.isModalSubmit()) return "modal";
  if (interaction.isButton()) return "button";
  if (interaction.isAnySelectMenu()) return "select";
  return null;
}

export async function handleTicketInteraction(
  interaction: Interaction,
  services: ModuleServices,
): Promise<void> {
  if (!interaction.isRepliable()) return;
  if (
    !("customId" in interaction) ||
    typeof interaction.customId !== "string"
  ) {
    return;
  }
  const parsed = parseTicketId(interaction.customId);
  if (!parsed) return;
  const handler = TicketRouteHandlers[parsed.route];

  const guildId = requireGuildId(interaction.guildId);
  if (!guildId) return;
  if (interactionKindOf(interaction) !== handler.kind) return;
  if (!isTicketsModuleEnabled(services, guildId)) {
    await replyError(
      interaction,
      "Tickets disabled",
      "Tickets are off on this server. An administrator can enable the module with `/lumi`.",
    );
    return;
  }

  await handler.run(interaction, services, parsed.args, guildId);
}
