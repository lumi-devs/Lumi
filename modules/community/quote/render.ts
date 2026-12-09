import type { Message } from "discord.js";
import type { QuoteAvatarSource, QuoteNameSource } from "./constants.js";
import { extractQuoteText, resolveTextMentions } from "./reference.js";
import { renderQuoteCard } from "./render/card.js";

export interface QuoteRenderOptions {
  color: boolean;
  watermark: string;
  nameSource: QuoteNameSource;
  avatarSource: QuoteAvatarSource;
  stripMarkdown: boolean;
  resolveMentions: boolean;
}

export type QuoteInput =
  | {
      kind: "message";
      message: Message;
      options: QuoteRenderOptions;
    }
  | {
      kind: "text";
      text: string;
      username: string;
      displayName: string;
      avatarUrl: string;
      options: QuoteRenderOptions;
    };

export interface QuoteRenderer {
  render(input: QuoteInput): Promise<Buffer>;
}

interface QuoteView {
  text: string;
  username: string;
  displayName: string;
  avatarUrl: string;
}

const MarkdownRules: ReadonlyArray<readonly [RegExp, string]> = [
  [/```[a-z0-9]*\n?([\s\S]*?)```/gi, "$1"],
  [/`([^`]+)`/g, "$1"],
  [/\*\*\*([^*]+)\*\*\*/g, "$1"],
  [/\*\*([^*]+)\*\*/g, "$1"],
  [/\*([^*]+)\*/g, "$1"],
  [/___([^_]+)___/g, "$1"],
  [/__([^_]+)__/g, "$1"],
  [/_([^_]+)_/g, "$1"],
  [/~~([^~]+)~~/g, "$1"],
  [/\|\|([^|]+)\|\|/g, "$1"],
  [/^>\s?/gm, ""],
  [/^#{1,6}\s+/gm, ""],
];

export const stripMarkdown = (text: string): string =>
  MarkdownRules.reduce(
    (value, [pattern, replacement]) => value.replace(pattern, replacement),
    text,
  );

function viewOf(input: QuoteInput): QuoteView {
  if (input.kind === "text") {
    return {
      text: input.text,
      username: input.username,
      displayName: input.displayName,
      avatarUrl: input.avatarUrl,
    };
  }

  const { message, options } = input;
  const author = message.author;
  const member = message.member;
  const raw = extractQuoteText(message);
  const displayName =
    options.nameSource === "nickname"
      ? (member?.displayName ?? author.globalName ?? author.username)
      : (author.globalName ?? author.username);
  const avatarUrl =
    options.avatarSource === "guild" && member
      ? member.displayAvatarURL({ size: 256, extension: "png" })
      : author.displayAvatarURL({ size: 256, extension: "png" });

  return {
    text: options.resolveMentions
      ? resolveTextMentions(raw, message.guild ?? null)
      : raw,
    username: author.username,
    displayName,
    avatarUrl,
  };
}

export const defaultQuoteRenderer: QuoteRenderer = {
  async render(input) {
    const view = viewOf(input);
    const text = input.options.stripMarkdown
      ? stripMarkdown(view.text)
      : view.text;

    return renderQuoteCard({
      text,
      username: view.username,
      displayName: view.displayName,
      avatarUrl: view.avatarUrl,
      watermark: input.options.watermark,
      grayscale: !input.options.color,
    });
  },
};
