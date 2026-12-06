// Themes: each variant names its official palette colours by role; tokens() turns roles into the app's semantic tokens,
// so components never know which theme is on. The Default theme has no entry here: it is the stylesheet itself
// (base.css), applied whenever <html> carries no data-palette.
//
// Sources (MIT, notices in THIRD_PARTY_NOTICES.md): rose-pine/neovim lua/rose-pine/palette.lua · catppuccin/nvim lua/catppuccin/palettes/*.lua ·
// datsfilipe/vesper.nvim lua/vesper/colors.lua (its mix() values resolved) · scottmckendry/cyberdream.nvim
// lua/cyberdream/colors.lua. Syntax roles follow each theme's own highlight groups (Keyword, String, Number,
// Comment, Operator, Delimiter). Where the app needs a step a palette does not have (a hover layer, a tint), it is
// mixed from two of the palette's own colours.

export type Mode = "light" | "dark";

interface Roles {
  mode: Mode;
  /** page, chrome, raised, hover, pressed */
  bg: string;
  bg1: string;
  bg2: string;
  bg3: string;
  bg4: string;
  elev: string;
  fg: string;
  fg2: string;
  fg3: string;
  fg4: string;
  accent: string;
  accentFg: string;
  accentText: string;
  good: string;
  warn: string;
  bad: string;
  add: string;
  rem: string;
  chg: string;
  /** JSON values */
  str: string;
  num: string;
  bool: string;
  nul: string;
  key: string;
  punct: string;
  /** SQL syntax */
  sx: { kw: string; str: string; num: string; cm: string; op: string; pu: string };
  cats: [string, string, string, string, string, string];
  pg: string;
  my: string;
  mark: string;
  tip: string;
  tipFg: string;
  segBg: string;
  segOn: string;
}

export interface Variant {
  id: string;
  name: string;
  mode: Mode;
  r: Roles;
}
export interface Family {
  id: ThemeId;
  name: string;
  variants: Variant[];
  /** What "Automatic" picks for each appearance; a dark-only theme has no light. */
  auto: { light?: string; dark: string };
}
export type ThemeId = "loupe" | "rose-pine" | "catppuccin" | "vesper" | "cyberdream";

/* Colour arithmetic ----------------------------------------------------------- */
const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
/** `t` of a, the rest b. */
export function mix(a: string, b: string, t: number) {
  const [x, y] = [rgb(a), rgb(b)];
  return "#" + x.map((v, i) => Math.round(v * t + y[i] * (1 - t)).toString(16).padStart(2, "0")).join("");
}
const alpha = (h: string, a: number) => `rgba(${rgb(h).join(", ")}, ${a})`;
const lum = (h: string) => {
  const [r, g, b] = rgb(h).map((v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export const contrast = (a: string, b: string) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};
/** `c`, drawn towards `to` in 5% steps until it keeps 4.6:1 (AA with a margin) against every colour in `on`. */
export function legible(c: string, to: string, on: string[]) {
  for (let i = 0; i < 20; i++) {
    const x = mix(to, c, i / 20);
    if (on.every((b) => contrast(x, b) >= 4.6)) return x;
  }
  return to;
}
/**
 * A tone as text on its own tint (banners, transaction bars, pills, sheets): drawn towards the ink as far as it must be
 * to read on the tint over the page, the panel or a sheet, and in dark themes over Liquid Glass's content and sheets
 * (the panel lifted by the ink: 3% surface + 8% band with Increase Contrast; the sheet mixed with the pressed fill).
 */
export function toneInk(tone: string, a: number, r: Pick<Roles, "mode" | "fg" | "bg" | "bg1" | "bg4" | "elev">) {
  return legible(tone, r.fg, toneBases(r).map((b) => mix(tone, b, a)));
}
export const toneBases = (r: Pick<Roles, "mode" | "fg" | "bg" | "bg1" | "bg4" | "elev">) =>
  [r.bg, r.bg1, r.elev, ...(r.mode === "dark" ? [mix(r.fg, r.bg1, 0.11), mix(r.elev, r.bg4, 0.7)] : [])];

/* Palettes ------------------------------------------------------------------- */
const ROSE = {
  main: { _nc: "#16141f", base: "#191724", surface: "#1f1d2e", overlay: "#26233a", muted: "#6e6a86", subtle: "#908caa", text: "#e0def4", love: "#eb6f92", gold: "#f6c177", rose: "#ebbcba", pine: "#31748f", foam: "#9ccfd8", iris: "#c4a7e7", low: "#21202e", med: "#403d52", high: "#524f67" },
  moon: { _nc: "#1f1d30", base: "#232136", surface: "#2a273f", overlay: "#393552", muted: "#6e6a86", subtle: "#908caa", text: "#e0def4", love: "#eb6f92", gold: "#f6c177", rose: "#ea9a97", pine: "#3e8fb0", foam: "#9ccfd8", iris: "#c4a7e7", low: "#2a283e", med: "#44415a", high: "#56526e" },
  dawn: { _nc: "#f8f0e7", base: "#faf4ed", surface: "#fffaf3", overlay: "#f2e9e1", muted: "#9893a5", subtle: "#797593", text: "#464261", love: "#b4637a", gold: "#ea9d34", rose: "#d7827e", pine: "#286983", foam: "#56949f", iris: "#907aa9", low: "#f4ede8", med: "#dfdad9", high: "#cecacd" },
};
type RosePalette = (typeof ROSE)["main"];
function rosePine(p: RosePalette, mode: Mode): Roles {
  const L = mode === "light";
  return {
    mode,
    bg: p.base,
    bg1: L ? p.low : p.surface,
    bg2: L ? p.overlay : p.low,
    bg3: L ? mix(p.overlay, p.med, 0.5) : p.overlay,
    bg4: p.med,
    elev: p.surface,
    fg: p.text,
    fg2: mix(p.text, p.subtle, 0.45),
    fg3: p.subtle,
    fg4: p.muted,
    // Rosé Pine selects in iris (its Visual group); text on it is the base.
    accent: p.iris,
    accentFg: L ? p.surface : p.base,
    accentText: L ? mix(p.iris, p.text, 0.7) : p.iris,
    good: L ? p.pine : p.foam,
    warn: p.gold,
    bad: p.love,
    // git_add foam, git_change rose, git_delete love
    add: L ? p.pine : p.foam,
    rem: p.love,
    chg: p.rose,
    str: p.gold,
    num: p.rose,
    bool: p.iris,
    nul: p.muted,
    key: L ? p.pine : p.foam,
    punct: p.subtle,
    sx: { kw: p.pine, str: p.gold, num: p.gold, cm: p.subtle, op: p.subtle, pu: p.subtle },
    cats: [p.foam, p.gold, p.love, p.iris, p.pine, p.rose],
    pg: L ? p.pine : p.foam,
    my: p.rose,
    mark: p.gold,
    tip: L ? p.text : p.med,
    tipFg: L ? p.surface : p.text,
    segBg: L ? p.overlay : p._nc,
    segOn: L ? p.surface : p.med,
  };
}

const CAT = {
  latte: { rosewater: "#dc8a78", flamingo: "#dd7878", pink: "#ea76cb", mauve: "#8839ef", red: "#d20f39", maroon: "#e64553", peach: "#fe640b", yellow: "#df8e1d", green: "#40a02b", teal: "#179299", sky: "#04a5e5", sapphire: "#209fb5", blue: "#1e66f5", lavender: "#7287fd", text: "#4c4f69", subtext1: "#5c5f77", subtext0: "#6c6f85", overlay2: "#7c7f93", overlay1: "#8c8fa1", overlay0: "#9ca0b0", surface2: "#acb0be", surface1: "#bcc0cc", surface0: "#ccd0da", base: "#eff1f5", mantle: "#e6e9ef", crust: "#dce0e8" },
  frappe: { rosewater: "#f2d5cf", flamingo: "#eebebe", pink: "#f4b8e4", mauve: "#ca9ee6", red: "#e78284", maroon: "#ea999c", peach: "#ef9f76", yellow: "#e5c890", green: "#a6d189", teal: "#81c8be", sky: "#99d1db", sapphire: "#85c1dc", blue: "#8caaee", lavender: "#babbf1", text: "#c6d0f5", subtext1: "#b5bfe2", subtext0: "#a5adce", overlay2: "#949cbb", overlay1: "#838ba7", overlay0: "#737994", surface2: "#626880", surface1: "#51576d", surface0: "#414559", base: "#303446", mantle: "#292c3c", crust: "#232634" },
  macchiato: { rosewater: "#f4dbd6", flamingo: "#f0c6c6", pink: "#f5bde6", mauve: "#c6a0f6", red: "#ed8796", maroon: "#ee99a0", peach: "#f5a97f", yellow: "#eed49f", green: "#a6da95", teal: "#8bd5ca", sky: "#91d7e3", sapphire: "#7dc4e4", blue: "#8aadf4", lavender: "#b7bdf8", text: "#cad3f5", subtext1: "#b8c0e0", subtext0: "#a5adcb", overlay2: "#939ab7", overlay1: "#8087a2", overlay0: "#6e738d", surface2: "#5b6078", surface1: "#494d64", surface0: "#363a4f", base: "#24273a", mantle: "#1e2030", crust: "#181926" },
  mocha: { rosewater: "#f5e0dc", flamingo: "#f2cdcd", pink: "#f5c2e7", mauve: "#cba6f7", red: "#f38ba8", maroon: "#eba0ac", peach: "#fab387", yellow: "#f9e2af", green: "#a6e3a1", teal: "#94e2d5", sky: "#89dceb", sapphire: "#74c7ec", blue: "#89b4fa", lavender: "#b4befe", text: "#cdd6f4", subtext1: "#bac2de", subtext0: "#a6adc8", overlay2: "#9399b2", overlay1: "#7f849c", overlay0: "#6c7086", surface2: "#585b70", surface1: "#45475a", surface0: "#313244", base: "#1e1e2e", mantle: "#181825", crust: "#11111b" },
};
type CatPalette = (typeof CAT)["mocha"];
function catppuccin(c: CatPalette, mode: Mode): Roles {
  const L = mode === "light";
  return {
    mode,
    bg: c.base,
    bg1: c.mantle,
    bg2: mix(c.base, c.surface0, 0.5),
    bg3: c.surface0,
    bg4: c.surface1,
    elev: L ? c.base : mix(c.base, c.surface0, 0.4),
    fg: c.text,
    fg2: c.subtext1,
    fg3: c.subtext0,
    fg4: c.overlay1,
    // Mauve is Catppuccin's own accent (its default flavour colour).
    accent: c.mauve,
    accentFg: c.base,
    accentText: c.mauve,
    good: c.green,
    warn: L ? c.peach : c.yellow,
    bad: c.red,
    add: c.green,
    rem: c.red,
    chg: c.blue,
    str: c.green,
    num: c.peach,
    bool: c.pink,
    nul: c.overlay1,
    key: c.blue,
    punct: c.overlay2,
    sx: { kw: c.mauve, str: c.green, num: c.peach, cm: c.overlay2, op: c.sky, pu: c.overlay2 },
    cats: [c.blue, c.green, c.peach, c.mauve, c.teal, c.pink],
    pg: c.blue,
    my: c.teal,
    mark: c.yellow,
    tip: L ? c.text : c.surface1,
    tipFg: L ? c.base : c.text,
    segBg: c.crust,
    segOn: L ? c.base : c.surface1,
  };
}

// vesper.nvim colors.lua, with its mix() calls evaluated: fg = mix(#FFFFFF, #000000, .80), green = mix(#99FFE4, #000000, .85),
// comment = mix(#8b8b8b, #000000, .90).
const V = { bg: "#101010", bgDark: "#161616", bgDarker: "#232323", bgFloat: "#282828", bgOption: "#343434", fg: "#CCCCCC", fgAlt: "#FEFEFE", fgInactive: "#65737E", primary: "#A0A0A0", comment: "#7D7D7D", green: "#82D9C2", mint: "#99FFE4", red: "#FF8080", orange: "#FFCFA8", yellowDark: "#FFC799", symbol: "#65737E", secondary: "#FFFFFF" };
const vesper: Roles = {
  mode: "dark",
  bg: V.bg,
  bg1: V.bgDark,
  bg2: mix(V.bgDark, V.bgDarker, 0.5),
  bg3: V.bgDarker,
  bg4: V.bgOption,
  elev: V.bgFloat,
  fg: V.fg,
  fg2: V.primary,
  fg3: V.comment,
  fg4: V.fgInactive,
  // Vesper's warm peach is its one accent; everything else is grey and mint.
  accent: V.yellowDark,
  accentFg: V.bg,
  accentText: V.yellowDark,
  good: V.mint,
  warn: V.yellowDark,
  bad: V.red,
  add: V.mint,
  rem: V.red,
  chg: V.orange,
  str: V.green,
  num: V.secondary,
  bool: V.orange,
  nul: V.symbol,
  key: V.primary,
  punct: V.symbol,
  sx: { kw: V.primary, str: V.green, num: V.secondary, cm: V.comment, op: V.primary, pu: V.symbol },
  cats: [V.yellowDark, V.mint, V.red, V.primary, V.symbol, V.secondary],
  pg: V.mint,
  my: V.yellowDark,
  mark: V.yellowDark,
  tip: V.bgOption,
  tipFg: V.fgAlt,
  segBg: V.bg,
  segOn: V.bgOption,
};

const CYBER = {
  dark: { bg: "#16181a", bg_alt: "#1e2124", bg_highlight: "#3c4048", fg: "#ffffff", grey: "#7b8496", blue: "#5ea1ff", green: "#5eff6c", cyan: "#5ef1ff", red: "#ff6e5e", yellow: "#f1ff5e", magenta: "#ff5ef1", pink: "#ff5ea0", orange: "#ffbd5e", purple: "#bd5eff" },
  light: { bg: "#ffffff", bg_alt: "#eaeaea", bg_highlight: "#acacac", fg: "#16181a", grey: "#7b8496", blue: "#0057d1", green: "#008b0c", cyan: "#008c99", red: "#d11500", yellow: "#997b00", magenta: "#d100bf", pink: "#f40064", orange: "#d17c00", purple: "#a018ff" },
};
function cyberdream(t: (typeof CYBER)["dark"], mode: Mode): Roles {
  const L = mode === "light";
  return {
    mode,
    bg: t.bg,
    bg1: L ? mix(t.bg, t.bg_alt, 0.5) : t.bg_alt,
    bg2: L ? mix(t.bg, t.bg_alt, 0.3) : mix(t.bg_alt, t.bg_highlight, 0.75),
    bg3: L ? t.bg_alt : mix(t.bg_alt, t.bg_highlight, 0.5),
    bg4: mix(t.bg_alt, t.bg_highlight, L ? 0.7 : 0.15),
    elev: L ? t.bg : t.bg_alt,
    fg: t.fg,
    fg2: mix(t.fg, t.grey, L ? 0.7 : 0.55),
    fg3: L ? mix(t.fg, t.grey, 0.3) : t.grey,
    fg4: L ? t.grey : mix(t.grey, t.bg, 0.7),
    accent: t.blue,
    accentFg: t.bg,
    accentText: t.blue,
    good: t.green,
    // WarningMsg is orange; on white the darker "yellow" (an ochre) reads as a warning and stays legible.
    warn: L ? t.yellow : t.orange,
    bad: t.red,
    add: t.green,
    rem: t.red,
    chg: t.blue,
    str: t.green,
    num: t.orange,
    bool: t.cyan,
    nul: t.grey,
    key: t.blue,
    punct: t.grey,
    sx: { kw: t.orange, str: t.green, num: t.orange, cm: t.grey, op: t.purple, pu: t.fg },
    cats: [t.blue, t.green, t.orange, t.purple, t.cyan, t.pink],
    pg: t.blue,
    my: t.cyan,
    mark: t.yellow,
    tip: L ? t.fg : t.bg_highlight,
    tipFg: L ? t.bg : t.fg,
    segBg: L ? t.bg_alt : t.bg,
    segOn: L ? t.bg : t.bg_highlight,
  };
}

const v = (id: string, name: string, r: Roles): Variant => ({ id, name, mode: r.mode, r });

export const FAMILIES: Family[] = [
  {
    id: "loupe",
    name: "Default",
    variants: [],
    auto: { light: "light", dark: "dark" },
  },
  {
    id: "rose-pine",
    name: "Rosé Pine",
    variants: [v("rose-pine-main", "Main", rosePine(ROSE.main, "dark")), v("rose-pine-moon", "Moon", rosePine(ROSE.moon, "dark")), v("rose-pine-dawn", "Dawn", rosePine(ROSE.dawn, "light"))],
    auto: { light: "rose-pine-dawn", dark: "rose-pine-main" },
  },
  {
    id: "catppuccin",
    name: "Catppuccin",
    variants: [v("catppuccin-latte", "Latte", catppuccin(CAT.latte, "light")), v("catppuccin-frappe", "Frappé", catppuccin(CAT.frappe, "dark")), v("catppuccin-macchiato", "Macchiato", catppuccin(CAT.macchiato, "dark")), v("catppuccin-mocha", "Mocha", catppuccin(CAT.mocha, "dark"))],
    auto: { light: "catppuccin-latte", dark: "catppuccin-mocha" },
  },
  {
    id: "vesper",
    name: "Vesper",
    variants: [v("vesper", "Dark", vesper)],
    auto: { dark: "vesper" },
  },
  {
    id: "cyberdream",
    name: "Cyberdream",
    variants: [v("cyberdream-dark", "Dark", cyberdream(CYBER.dark, "dark")), v("cyberdream-light", "Light", cyberdream(CYBER.light, "light"))],
    auto: { light: "cyberdream-light", dark: "cyberdream-dark" },
  },
];
export const THEME_IDS = FAMILIES.map((f) => f.id);
export const family = (id: string) => FAMILIES.find((f) => f.id === id) ?? FAMILIES[0];

/** What is on screen for a theme, its chosen variant ("auto" or an id) and the appearance the Mac and Settings ask for. */
export interface Resolved {
  mode: Mode;
  /** The variant's id, or null for the Default theme (base.css). */
  palette: string | null;
  /** The theme follows Light / Dark / System (rather than being fixed by an explicit or dark-only variant). */
  follows: boolean;
}
export function resolveTheme(themeId: string, variant: string, want: Mode): Resolved {
  const f = family(themeId);
  if (f.id === "loupe") return { mode: want, palette: null, follows: true };
  const explicit = f.variants.find((x) => x.id === variant);
  if (explicit) return { mode: explicit.mode, palette: explicit.id, follows: false };
  const id = (want === "light" && f.auto.light) || f.auto.dark;
  return { mode: f.variants.find((x) => x.id === id)!.mode, palette: id, follows: !!f.auto.light };
}

/* Tokens -------------------------------------------------------------------- */
/** Every semantic token base.css defines, from a variant's roles. Alphas and tints follow the Default theme's ratios. */
export function tokens(r: Roles): Record<string, string> {
  const L = r.mode === "light";
  const ink = r.fg;
  const deep = mix(r.bg, "#000000", 0.45);
  const tint = (c: string, light: number, dark: number) => mix(c, r.bg, L ? light : dark);
  return {
    "--bg": r.bg,
    "--bg-1": r.bg1,
    "--bg-2": r.bg2,
    "--bg-3": r.bg3,
    "--bg-4": r.bg4,
    "--elev": alpha(r.elev, L ? 0.97 : 0.96),
    "--tip": r.tip,
    "--tip-fg": r.tipFg,
    "--line": alpha(ink, L ? 0.09 : 0.075),
    "--line-2": alpha(ink, L ? 0.14 : 0.12),
    "--line-3": alpha(ink, L ? 0.23 : 0.21),
    "--row-line": alpha(ink, L ? 0.06 : 0.05),
    "--col-line": alpha(ink, L ? 0.045 : 0.04),
    "--hatch": alpha(ink, L ? 0.07 : 0.07),
    "--shadow-pop": L
      ? `0 0 0 1px ${alpha(ink, 0.1)}, 0 12px 32px ${alpha(ink, 0.14)}, 0 2px 6px ${alpha(ink, 0.06)}`
      : `0 0 0 1px ${alpha(ink, 0.11)}, 0 16px 40px rgba(0, 0, 0, 0.55), 0 2px 8px rgba(0, 0, 0, 0.35)`,
    "--shadow-seg": L ? `0 1px 2px ${alpha(ink, 0.12)}, 0 0 0 0.5px ${alpha(ink, 0.12)}` : `0 1px 2px rgba(0, 0, 0, 0.4), 0 0 0 0.5px ${alpha(ink, 0.13)}`,
    "--shadow-pin": L ? `6px 0 10px -6px ${alpha(ink, 0.18)}` : "6px 0 10px -6px rgba(0, 0, 0, 0.55)",
    "--scrim": L ? alpha(r.bg1, 0.6) : alpha(deep, 0.55),
    "--scroll": alpha(ink, L ? 0.15 : 0.16),

    "--fg": r.fg,
    "--fg-2": r.fg2,
    "--fg-3": r.fg3,
    "--fg-4": r.fg4,

    "--accent": r.accent,
    "--accent-2": mix(r.accent, L ? "#000000" : "#ffffff", 0.88),
    "--accent-fg": r.accentFg,
    "--accent-text": r.accentText,
    "--accent-mark": r.accent,
    "--accent-bg": alpha(r.accent, L ? 0.09 : 0.14),
    "--accent-line": alpha(r.accent, L ? 0.42 : 0.55),
    "--sel-bg": tint(r.accent, 0.12, 0.2),
    "--sel-hover": tint(r.accent, 0.16, 0.25),
    // The editor's text selection: a tint that reads as a highlight on the page itself (--sel-bg is a list-row tint, too faint for that).
    "--sel-ed": mix(r.accent, r.bg, 0.28),

    "--t-str": r.str,
    "--t-num": r.num,
    "--t-bool": r.bool,
    "--t-null": r.nul,
    "--t-key": r.key,
    "--t-punct": r.punct,
    "--sx-kw": r.sx.kw,
    "--sx-str": r.sx.str,
    "--sx-num": r.sx.num,
    "--sx-cm": r.sx.cm,
    "--sx-op": r.sx.op,
    "--sx-pu": r.sx.pu,

    "--good": r.good,
    "--good-bg": alpha(r.good, L ? 0.1 : 0.14),
    "--warn": r.warn,
    "--warn-bg": alpha(r.warn, L ? 0.13 : 0.14),
    "--bad": r.bad,
    "--bad-bg": alpha(r.bad, L ? 0.09 : 0.15),
    // Text on solid warning / danger buttons: what the theme puts on its accent, on the tone drawn towards the ink
    // where the tone alone is too light for it (--*-fill).
    "--warn-fg": r.accentFg,
    "--bad-fg": r.accentFg,
    "--warn-fill": legible(r.warn, r.fg, [r.accentFg]),
    "--bad-fill": legible(r.bad, r.fg, [r.accentFg]),
    "--good-ink": toneInk(r.good, L ? 0.1 : 0.14, r),
    "--warn-ink": toneInk(r.warn, L ? 0.13 : 0.14, r),
    "--bad-ink": toneInk(r.bad, L ? 0.09 : 0.15, r),
    "--tag-bg": alpha(ink, L ? 0.06 : 0.08),

    "--add": r.add,
    "--add-bg": tint(r.add, 0.1, 0.14),
    "--add-line": tint(r.add, 0.42, 0.36),
    "--rem": r.rem,
    "--rem-bg": tint(r.rem, 0.1, 0.14),
    "--rem-line": tint(r.rem, 0.42, 0.36),
    "--chg": r.chg,
    "--chg-bg": tint(r.chg, 0.1, 0.14),
    "--chg-line": tint(r.chg, 0.42, 0.36),

    "--hist": alpha(r.accent, L ? 0.34 : 0.45),
    "--mark-bg": alpha(r.mark, L ? 0.3 : 0.26),
    ...Object.fromEntries(r.cats.map((c, i) => [`--cat-${i + 1}`, c])),

    "--pg": r.pg,
    "--pg-bg": alpha(r.pg, L ? 0.1 : 0.14),
    "--my": r.my,
    "--my-bg": alpha(r.my, L ? 0.1 : 0.14),
    "--seg-bg": r.segBg,
    "--seg-on": r.segOn,
    "color-scheme": r.mode,
  };
}

/** One rule per variant. Two attribute selectors, so a variant wins over data-theme on the same element (previews). */
export function themeCss() {
  return FAMILIES.flatMap((f) => f.variants)
    .map((x) => `[data-palette="${x.id}"][data-palette] {\n${Object.entries(tokens(x.r)).map(([k, val]) => `  ${k}: ${val};`).join("\n")}\n}`)
    .join("\n");
}
