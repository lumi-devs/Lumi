export const QuoteModuleName = "quote";
export const QuoteConfigKey = "quote";
export const QuoteDefaultWatermark = "Make it a Quote";
export const QUOTE_REMOVE_PREFIX = "quote:rm:" as const;

export const QuoteThemes = ["dark", "color"] as const;

export const QuoteNameSources = ["nickname", "global"] as const;
export type QuoteNameSource = (typeof QuoteNameSources)[number];

export const QuoteAvatarSources = ["guild", "global"] as const;
export type QuoteAvatarSource = (typeof QuoteAvatarSources)[number];
