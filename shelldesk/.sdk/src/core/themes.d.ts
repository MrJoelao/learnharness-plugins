/**
 * THEMES (theme wave, 2026-11-04): the color vocabulary the user picks,
 * imports and exports, and its translation into the shadcn tokens the
 * components already consume. Pure and browser-safe: the layout (first
 * paint), the provider, the Settings section and the themes API share it.
 *
 * A theme is 12 colors plus the variant it renders as (dark/light), its
 * style, fonts, heading weight and session-name face (file format 2;
 * format-1 files, colors and mode only, upgrade on read). Built-in
 * presets live here; custom ones are JSON files under
 * config.THEMES_DIR (the ThemeStore port).
 *
 * A theme owns the whole look (phase 2): the settings record names the
 * active theme by id and keeps only personal settings (reading size,
 * ligatures, transcript width, …). Customising a preset saves a copy,
 * "<Preset> (custom)" with `basedOn` = the preset; presets never change.
 * See docs/themes.md.
 */
/** The variant on screen: the `dark`/`light` class on <html>. */
export type ThemeMode = "dark" | "light";
/** The 12 theme colors, in the order the Settings grid shows them. */
export declare const THEME_COLOR_KEYS: readonly ["background", "accent", "surface", "bold", "border", "italic", "text", "code", "textMuted", "error", "success", "warning"];
/** One of the twelve theme colors. */
export type ThemeColorKey = (typeof THEME_COLOR_KEYS)[number];
/** A validated #rgb / #rrggbb string: only isHex and parseHex make one. */
export type Hex = string & {
    readonly __hex: unique symbol;
};
/** The UI line color: a hex, or "auto" = the text color at 12%. */
export type LineColor = "auto" | Hex;
/** A full palette: every key a hex, `border` a LineColor. */
export type ThemeColors = Record<Exclude<ThemeColorKey, "border">, Hex> & {
    border: LineColor;
};
/** The style ids a theme can name; THEME_STYLES (theme-styles.ts) holds
 *  each one's tokens. */
export declare const THEME_STYLE_IDS: readonly ["default", "brutalist", "glass"];
export type ThemeStyle = (typeof THEME_STYLE_IDS)[number];
export declare function isThemeStyle(value: unknown): value is ThemeStyle;
/** Length caps: a name shows in a card and a font name in a CSS value. */
export declare const THEME_NAME_MAX = 80;
export declare const FONT_NAME_MAX = 200;
/** The theme file format this build writes; newer files are refused. */
export declare const THEME_FILE_FORMAT = 2;
/** What a format-1 file and a preset get: the factory heading weight
 *  (900) and serif session names. */
export declare const DEFAULT_HEADING_WEIGHT = 900;
export declare const DEFAULT_SESSION_NAME_SERIF = true;
/** The file / JSON shape (import, export and THEMES_DIR), format 2. */
export interface ThemeFile {
    format: typeof THEME_FILE_FORMAT;
    name: string;
    mode: ThemeMode;
    colors: ThemeColors;
    style: ThemeStyle;
    /** CSS font-family values; null keeps the style's / stylesheet's. */
    fonts: {
        ui: string | null;
        reading: string | null;
    };
    headingWeight: number;
    sessionNameSerif: boolean;
    /** The preset this theme was copied from, or null. */
    basedOn: string | null;
}
/** A theme in the catalog: a preset (`builtin`) or an imported file,
 *  addressed by its slug id. */
export interface Theme extends ThemeFile {
    id: string;
    builtin: boolean;
}
/** The theme a record without `appearance.theme` renders. */
export declare const DEFAULT_THEME_ID = "default";
/** #rgb / #rrggbb (case-insensitive). Mirrors settings.isHexColor without
 *  importing it (settings.ts imports this module's types). */
export declare function isHex(value: unknown): value is Hex;
/** A hex literal known to be valid (presets, tests); throws otherwise. */
export declare function parseHex(value: string): Hex;
/** Validate a theme file, upgrading format 1 (no `format`): `{ ok: false,
 *  error }` names the first bad field so the import card can say what is
 *  wrong. Unknown keys drop. A format-1 border becomes "auto" unless the
 *  file carried `borderOverride: true`, which keeps its hex. */
export declare function parseThemeFile(raw: unknown, enforceCaps?: boolean): {
    ok: true;
    theme: ThemeFile;
} | {
    ok: false;
    error: string;
};
/** The sanitizer form for files already on disk: the theme, or null when
 *  anything is off. Length caps apply only where a user writes. */
export declare function sanitizeThemeFile(raw: unknown): ThemeFile | null;
/** "Rosé Pine Moon" → "rose-pine-moon". Empty when nothing survives. */
export declare function themeIdFromName(name: string): string;
/** The first free slot for `name`: "<name>" with its slug id, then
 *  "<name> 2" with "<id>-2", … `taken` decides which slots are in use. */
export declare function nextThemeSlot(name: string, taken: (slot: {
    id: string;
    name: string;
}) => boolean): {
    id: string;
    name: string;
};
/** Valid theme ids: the slug grammar themeIdFromName produces. */
export declare function isThemeId(value: unknown): value is string;
/** The presets, in grid order. Default = the app's original dark palette
 *  (app/globals.css carries it as literals; tests pin the two equal).
 *  Catppuccin: base/surface0/surface1, mauve accent, lavender/pink/peach
 *  emphasis; Latte takes mantle/surface0 instead, because surface0 on a
 *  light page reads as a heavy gray slab, and Frappé's bold is flamingo
 *  (owner, 2026-11-04).
 *  Rosé Pine: base/surface/highlight-med, iris accent, iris/rose/gold
 *  emphasis. Gruvbox Dark: medium (bg0/bg0_s/bg2) with the bright
 *  accents; orange accent, blue/purple/aqua emphasis. Ivory: warm ivory
 *  page, terracotta accent, blue/green/clay emphasis. Pastel: a gray-cream
 *  page with soft green, purple and orange inks. NvChad Onedark: base46's
 *  onedark. Brutalist / Brutalist Light: pure black or white page, gray
 *  surface, text-colored accent, desaturated status colors, on the
 *  `brutalist` style (square, mono, flat). Liquid Glass / Liquid Glass
 *  Dark: Apple system colors on the `glass` style, bold headings, sans
 *  session names. */
export declare const BUILTIN_THEMES: readonly Theme[];
/** The app's original dark palette, and the fallback for a missing id. */
export declare const DEFAULT_THEME: Theme;
/** Preset ids are reserved: imports never take them, DELETE refuses them. */
export declare function isBuiltinThemeId(id: string): boolean;
/** The active theme: the record's id among builtins and customs, or
 *  Default when the id is absent or its file is gone. */
export declare function resolveTheme(id: string | null | undefined, customs?: readonly Theme[]): Theme;
/** Shift every channel by `add`, clamped to 0–255 (always #rrggbb out). */
export declare function shiftHex(hex: string, add: number): string;
/** The CSS a "auto" line color paints: the text color at 12%. */
export declare const AUTO_LINE = "color-mix(in oklab, var(--foreground) 12%, transparent)";
/** THE adapter: 12 theme colors → the CSS variables set on <html>.
 *  `--accent` stays the shadcn HOVER surface (derived from `surface`, so
 *  hovers never turn the highlight color); the theme's accent is
 *  `--lh-accent` (ring, toggles, the selected theme card). UI lines
 *  (`--border`, `--input`) are `border`: "auto" = the text color at 12%. */
export declare function themeVars(c: ThemeColors, mode: ThemeMode): Record<string, string>;
