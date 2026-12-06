/**
 * Tabs Home is light: warm stained page, dark text, gray cards.
 * `HOME_DARK` remains for the wallet chip's dark variant (Food discovery).
 */
/** Clean warm off-white — only a hint of warmth so gray cards still lift. */
export const HOME_COLD_START_BG = "#F6F4EF";

export const HOME_LIGHT = {
  page: HOME_COLD_START_BG,
  card: "#FFFFFF",
  /** Service tiles, footer, and Home tab bar — light gray so they read on the page. */
  serviceCard: "#E6E8ED",
  border: "rgba(20, 80, 70, 0.12)",
  text: "#1C2430",
  textMuted: "#5C6B66",
  textDim: "#6B7280",
  weather: "#FFFFFF",
  iconChip: "#FFFFFF",
  cardPress: "rgba(15, 23, 42, 0.06)",
} as const;

export const HOME_DARK = {
  /** Page — darker so grey tiles clearly lift off. */
  page: "#2C2C30",
  /**
   * Magicpin-like service tile — true mid grey (not near-black).
   * Must stay clearly lighter than `page`.
   */
  card: "#585858",
  cardElevated: "#646464",
  /** Press / hover wash — grey lift, never mint. */
  cardPress: "rgba(255,255,255,0.14)",
  border: "rgba(255,255,255,0.10)",
  text: "#FFFFFF",
  textMuted: "#D0D0D6",
  textDim: "#A0A0A8",
  weather: "#3A3A42",
  iconChip: "#3A3A42",
} as const;
