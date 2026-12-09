export const QuoteCard = {
  width: 1200,
  height: 630,
  background: "#000000",
} as const;

export const QuoteText = {
  color: "#FFFFFF",
  sizeRatio: 0.062,
  minSizeRatio: 0.03,
  lineHeight: 1.35,
  maxLines: 13,
} as const;

export const QuoteName = {
  color: "#FFFFFF",
  sizeRatio: 0.04,
  prefix: "- ",
  gapRatio: 0.055,
} as const;

export const QuoteHandle = {
  color: "#9A9A9A",
  sizeRatio: 0.028,
  prefix: "@",
  gapRatio: 0.012,
} as const;

export const QuoteWatermark = {
  color: "#6E6E6E",
  sizeRatio: 0.04,
  marginRatio: 0.04,
} as const;

export const QuoteAvatar = {
  widthRatio: 0.5,
  fallbackBackground: "#1E1E1E",
  fallbackColor: "#8A8A8A",
  initialSizeRatio: 0.22,
  gradientStartRatio: 0.22,
  gradientEndRatio: 0.5,
  gradientStops: [
    [0, 0],
    [0.55, 0.8],
    [1, 1],
  ] as ReadonlyArray<readonly [number, number]>,
} as const;

export const QuoteTextArea = {
  sideGapRatio: 0.04,
  topRatio: 0.1,
  heightRatio: 0.68,
} as const;

export const QuoteEmoji = {
  sideMarginRatio: 0.08,
  topMarginRatio: 0.1,
  cdnSize: 64,
} as const;

export const QuoteFontStack = '"M PLUS Rounded 1c", "Noto Sans JP", sans-serif';
