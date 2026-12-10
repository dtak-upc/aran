import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'
import jsxA11y from 'eslint-plugin-jsx-a11y'
import { defineConfig, globalIgnores } from 'eslint/config'

const INTL_FORMATTERS = {
  selector: "MemberExpression[object.name='Intl'][property.name=/^(DateTimeFormat|NumberFormat|RelativeTimeFormat)$/]",
  message: 'Intl formatters live in src/lib/format.ts, so every number and time reads the same way on every screen.',
}

// Tailwind's built-in palette, as a utility with a shade (`text-emerald-400`, `hover:bg-rose-500/10`).
const PALETTES = 'slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose'
const RAW_PALETTE = `/(^|[\\s:"'\`])(text|bg|border|ring|fill|stroke|from|to|via|divide|outline|decoration|accent|caret|shadow|placeholder)-(${PALETTES})-[0-9]{2,3}(\\x2f[0-9]+)?($|[\\s"'\`])/`
// `text-muted-foreground/60`: a token text colour with an alpha. `foreground` itself is exempt — at
// 70 % and above it still reaches 7:1.
const FADED_TEXT = '/(^|[\\s:"\'`])(placeholder:)?text-(muted-foreground|primary|accent|success|warning|error|info)\\x2f[0-9]+($|[\\s"\'`])/'

export default defineConfig([
  globalIgnores(['dist']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
      jsxA11y.flatConfigs.recommended,
    ],
    languageOptions: {
      globals: globals.browser,
    },
    rules: {
      // Honour the usual convention: a leading underscore marks a binding that is
      // deliberately unused (a stub's parameters, a positional placeholder).
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
      // Warn, don't fail. Both rules police the fetch-on-mount-then-setState
      // pattern, and the idiomatic way to satisfy them is to move data fetching
      // out of effects into a data-fetching library. D8 adopted TanStack Query
      // and UI Tier C7 moved the list views' reads onto it (hooks/queries.ts);
      // the god components' remaining effects move with their own redesigns, and
      // until then these flag the architecture, not a defect, so they should not
      // gate the build. Genuine derived-state cases have been fixed at the call site.
      'react-hooks/set-state-in-effect': 'warn',
      'react-hooks/refs': 'warn',
    },
  },
  {
    // One formatting layer (UI audit J8-F19, D3): a number or a time is formatted in
    // `src/lib/format.ts` and nowhere else. A locale-dependent call renders "2.100.000" on a Spanish
    // OS; `getHours` prints a bare time of day with no date and no zone — the finding itself.
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/lib/format.ts', 'src/**/*.test.{ts,tsx}', 'src/test/**'],
    rules: {
      'no-restricted-properties': [
        'error',
        ...['toLocaleString', 'toLocaleDateString', 'toLocaleTimeString'].map((property) => ({
          property,
          message: 'Format through src/lib/format.ts (formatCount, formatDateTime, formatDate, …): an unpinned locale prints "2.100.000" and a time with no zone.',
        })),
        ...['getHours', 'getMinutes', 'getSeconds'].map((property) => ({
          property,
          message: 'A bare time of day has no date and no zone: use formatDateTime / formatAsOf from src/lib/format.ts.',
        })),
      ],
      'no-restricted-syntax': ['error', INTL_FORMATTERS],
    },
  },
  {
    // Colour comes from the skin's tokens (UI audit J8-F11, D2). A raw palette shade is one value in
    // both skins: `text-emerald-400` is 2.5:1 on the light skin's white rows, and `text-violet-300`
    // on a violet tint 1.4:1. `text-success`, `bg-warning/10`, `border-error/30` … have a light and a
    // dark value that `src/lib/tokenContrast.test.ts` holds at WCAG AA. Text at a fraction of its
    // token (`text-muted-foreground/60`) is banned for the same reason — it is below 4.5:1 in
    // both skins; fade a decorative icon with `opacity-*`, a disabled control with `opacity-50`.
    // `src/components/ui` is the design system and may define what the tokens cannot express.
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/lib/format.ts', 'src/components/ui/**', 'src/**/*.test.{ts,tsx}', 'src/test/**', 'src/services/demo/**'],
    rules: {
      'no-restricted-syntax': [
        'error',
        INTL_FORMATTERS,
        {
          selector: `Literal[value=${RAW_PALETTE}]`,
          message: 'Use a skin token (text-success, bg-warning/10, border-error/30, text-info, text-primary…), not a raw palette shade: it is one colour in both skins and fails WCAG AA in one of them.',
        },
        {
          selector: `TemplateElement[value.raw=${RAW_PALETTE}]`,
          message: 'Use a skin token (text-success, bg-warning/10, border-error/30, text-info, text-primary…), not a raw palette shade: it is one colour in both skins and fails WCAG AA in one of them.',
        },
        {
          selector: `Literal[value=${FADED_TEXT}]`,
          message: 'Text at a fraction of its token is below 4.5:1 in both skins. Use the full token (text-muted-foreground is already the quiet tier); fade a decorative icon with opacity-*.',
        },
        {
          selector: `TemplateElement[value.raw=${FADED_TEXT}]`,
          message: 'Text at a fraction of its token is below 4.5:1 in both skins. Use the full token (text-muted-foreground is already the quiet tier); fade a decorative icon with opacity-*.',
        },
      ],
    },
  },
  {
    files: ['e2e/**/*.ts', 'playwright.config.ts', 'playwright.demo.config.ts'],
    languageOptions: {
      globals: globals.node,
    },
    rules: {
      // Page objects legitimately export non-component values from files that
      // sit outside the React tree.
      'react-refresh/only-export-components': 'off',
      // Playwright fixture factories conventionally name their second
      // parameter `use` (`async ({ page }, use) => { await use(...) }`) —
      // that is Playwright's API, not React's. The rule can't tell the two
      // apart by name and flags every fixture in fixtures.ts as an illegal
      // hook call; e2e/**/*.ts never contains real React components or
      // hooks, so the whole rule is a false positive here.
      'react-hooks/rules-of-hooks': 'off',
    },
  },
])
