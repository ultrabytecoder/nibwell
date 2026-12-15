import { defineConfig } from "vite";
import { sveltekit } from "@sveltejs/kit/vite";
import { fileURLToPath } from "node:url";
import process from "node:process";
const host = process.env.TAURI_DEV_HOST;

// https://vite.dev/config/
export default defineConfig(() => ({
  plugins: [sveltekit()],

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || "127.0.0.1",
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
    // 4. pre-transform the entry components at server startup.
    //    `tauri dev` opens the webview the moment vite is listening, before
    //    the module graph is warm. If the first request hits a component's
    //    virtual `?svelte&type=style` module before the component is
    //    compiled, vite-plugin-svelte misses the compiled CSS and vite
    //    falls back to serving the raw .svelte source as CSS. The browser's
    //    CSS parser then swallows the first real rule (`.app { display:
    //    flex }`) via error recovery and the layout collapses (tree on top,
    //    tabs below it) until a file edit triggers HMR. Warming the layout
    //    and page (and, through them, everything they import) removes the
    //    race. (Same failure mode as pulsar-desktop's Tauri setup.)
    warmup: {
      clientFiles: ["./src/routes/+layout.svelte", "./src/routes/+page.svelte"],
    },
  },
  test: {
    environment: "jsdom",
    include: ["tests/frontend/**/*.test.ts", "tests/frontend/**/*.test.svelte.ts"],
    // vitest resolves `svelte` through the "default" export condition
    // (server entry), where `mount`/`unmount` do not exist. Alias the bare
    // "svelte" specifier to the client entry (absolute path, since the
    // package's exports map does not expose "./src/...") so component-level
    // tests can mount runes components. Subpath imports ("svelte/internal",
    // ...) are unaffected (exact-match alias).
    alias: [
      {
        find: /^svelte$/,
        replacement: fileURLToPath(
          new URL("./node_modules/svelte/src/index-client.js", import.meta.url),
        ),
      },
    ],
  },
}));
