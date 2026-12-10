export const avatars = {
  spade: { label: "Spade", glyph: "♠", ascii: "S" },
  heart: { label: "Heart", glyph: "♥", ascii: "H" },
  diamond: { label: "Diamond", glyph: "♦", ascii: "D" },
  club: { label: "Club", glyph: "♣", ascii: "C" },
  scout: { label: "Scout", glyph: "△", ascii: "^" },
  ace: { label: "Ace", glyph: "★", ascii: "*" },
  bot: { label: "AI", glyph: "◇", ascii: "+" },
  codex: { label: "Codex", glyph: "⌘", ascii: "X" },
  deepseek: { label: "DeepSeek", glyph: "◈", ascii: "d" },
  openai: { label: "OpenAI", glyph: "◎", ascii: "o" },
} as const

export const accents = {
  gold: { label: "Gold", hex: "#E8C37A" },
  jade: { label: "Jade", hex: "#80C8AB" },
  blue: { label: "Blue", hex: "#91C0EB" },
  lilac: { label: "Lilac", hex: "#C0ACEA" },
  rose: { label: "Rose", hex: "#E5A2AA" },
} as const

export interface PlayerIdentity {
  readonly avatarId?: keyof typeof avatars
  readonly accentColor?: keyof typeof accents
}

export function parseIdentity(value: Record<string, unknown>): PlayerIdentity {
  const { avatarId, accentColor } = value
  if (avatarId !== undefined && (typeof avatarId !== "string" || !Object.hasOwn(avatars, avatarId))) throw new Error("Unknown avatar preset")
  if (accentColor !== undefined && (typeof accentColor !== "string" || !Object.hasOwn(accents, accentColor))) throw new Error("Unknown accent color")
  return {
    ...(avatarId === undefined ? {} : { avatarId: avatarId as keyof typeof avatars }),
    ...(accentColor === undefined ? {} : { accentColor: accentColor as keyof typeof accents }),
  }
}

export function playerIdentity(profile: PlayerIdentity, type: "human" | "agent", model?: { provider: string; model: string }) {
  const id = model?.model.toLowerCase()
  const fallback = type === "human" ? "spade" : model?.provider === "codex" ? "codex"
    : id?.includes("deepseek") ? "deepseek" : /^(gpt[-.]|o[1-9]($|-))/.test(id ?? "") ? "openai" : "bot"
  return { avatarId: profile.avatarId ?? fallback, accentColor: profile.accentColor ?? (type === "human" ? "gold" : "jade") }
}

export function avatarGlyph(id: keyof typeof avatars, ascii = process.env.ACEACE_ASCII_AVATARS === "1"): string {
  return avatars[id][ascii ? "ascii" : "glyph"]
}

export const avatarChoices = [{ value: "", label: "Auto" }, ...Object.entries(avatars).map(([value, avatar]) => ({
  value, label: `${avatarGlyph(value as keyof typeof avatars)} ${avatar.label}`,
}))]
export const accentChoices = [{ value: "", label: "Auto" }, ...Object.entries(accents).map(([value, color]) => ({ value, label: color.label }))]
