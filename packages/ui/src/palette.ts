export type CardAccent =
  | "info"
  | "success"
  | "warning"
  | "danger"
  | "muted"
  | "gold"
  | "purple"
  | "cyan";

export const CardAccents: Record<CardAccent, number> = {
  info: 0xffd43b,
  success: 0x12b886,
  warning: 0xf59f00,
  danger: 0xfa5252,
  muted: 0x4e5058,
  gold: 0xffd43b,
  purple: 0x9775fa,
  cyan: 0x22b8cf,
};
