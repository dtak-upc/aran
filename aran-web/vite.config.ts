import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { readFileSync } from 'node:fs'
import { fileURLToPath, URL } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import license from 'rollup-plugin-license'

// Node 25 turned Web Storage on by default: a global `localStorage` that, with no
// `--localstorage-file`, has no working methods and shadows jsdom's, so every DOM test that
// touches storage threw "localStorage.getItem is not a function". The flag exists from Node 22
// (where storage is still off) and is unknown to Node 20, which would refuse to start a worker.
const NODE_MAJOR = Number(process.versions.node.split('.')[0])
const TEST_EXEC_ARGV = NODE_MAJOR >= 22 ? ['--no-experimental-webstorage'] : []

// The bundled fonts are under the SIL Open Font License, which asks that its text travels with
// them. Nothing imports the file, so without this the built bundle would carry the fonts alone.
const fontLicence = (): Plugin => ({
  name: 'aran-font-licence',
  generateBundle() {
    this.emitFile({
      type: 'asset',
      fileName: 'assets/OFL.txt',
      source: readFileSync(fileURLToPath(new URL('./src/assets/fonts/OFL.txt', import.meta.url))),
    })
  },
})

// ===========================================================================
//  Vite configuration — Aran React frontend
//
//  The dev server proxies /api to the Spring Boot application on :8081 so the
//  SPA and API share an origin in development (no CORS config needed locally).
// ===========================================================================
export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    fontLicence(),
    // Each npm package the bundle redistributes, with its licence and NOTICE text, built from the
    // modules that actually landed in a chunk (a dependency nothing imports is not listed). The
    // product image copies the file to /licenses beside the server's own list.
    license({
      thirdParty: {
        output: { file: fileURLToPath(new URL('./dist/THIRD-PARTY-NOTICES.txt', import.meta.url)) },
      },
    }),
  ],

  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },

  // Targets are env-driven so the Playwright suite can point a second dev
  // server at its own isolated backend. Defaults are the dev ports, so
  // `make frontend` behaves exactly as before.
  server: {
    // `??` only falls back on null/undefined, so a *set-but-empty*
    // VITE_DEV_PORT (`Number('') === 0`) or a non-numeric value
    // (`Number('x') === NaN`) would bind port 0 or crash. `||` falls back on
    // any falsy result — including 0 and NaN — to the dev default, 5173.
    port: Number(process.env.VITE_DEV_PORT) || 5173,
    proxy: {
      '/api': {
        target: process.env.VITE_API_TARGET ?? 'http://localhost:8081',
        changeOrigin: true,
      },
      '/actuator': {
        target: process.env.VITE_API_TARGET ?? 'http://localhost:8081',
        changeOrigin: true,
      },
      '/auth': {
        target: process.env.VITE_AUTH_TARGET ?? 'http://localhost:8080',
        changeOrigin: true,
        rewrite: (path: string) => path.replace(/^\/auth/, ''),
      },
    },
  },
  // Two projects, one `vitest run` (D8's frontend test layer, UI Tier B0).
  //
  // `unit` is every test that existed before: Node, no DOM, `renderToStaticMarkup` at most.
  // `dom` is opt-in by file name — `*.dom.test.ts(x)` — and gets jsdom, Testing Library's
  // cleanup, the jest-dom matchers and an MSW server that fails any /api call the test did
  // not answer (src/test/domSetup.ts). A per-file `@vitest-environment` docblock could switch
  // the environment but not the setup, and the MSW lifecycle must not run under the unit tests
  // that stub `fetch` by hand. How to write one: README.md, "Component tests".
  test: {
    globalSetup: ['./src/test/globalSetup.ts'],
    execArgv: TEST_EXEC_ARGV,
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          environment: 'node',
          include: ['src/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}'],
          exclude: ['**/node_modules/**', '**/.git/**', 'src/**/*.dom.test.{ts,tsx}'],
        },
      },
      {
        extends: true,
        test: {
          name: 'dom',
          environment: 'jsdom',
          include: ['src/**/*.dom.test.{ts,tsx}'],
          setupFiles: ['./src/test/domSetup.ts'],
        },
      },
    ],
  },
} as import('vite').UserConfig)
