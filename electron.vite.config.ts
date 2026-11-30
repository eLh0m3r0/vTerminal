import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';
import type { Plugin } from 'vite';
import { contentSecurityPolicy } from './src/shared/security/csp';

const alias = { '@shared': resolve('src/shared') };

/** Injects the Content-Security-Policy meta tag; dev mode needs the Vite client + HMR socket. */
function cspPlugin(): Plugin {
  let dev = false;
  return {
    name: 'vterm-csp',
    configResolved(config) {
      dev = config.command === 'serve';
    },
    transformIndexHtml(html) {
      const policy = contentSecurityPolicy({ dev });
      return html.replace(
        '<!-- CSP -->',
        `<meta http-equiv="Content-Security-Policy" content="${policy}" />`,
      );
    },
  };
}

/**
 * `<link rel="modulepreload">` for chunks the renderer imports dynamically right at start-up (the
 * terminal engine): they are fetched and compiled in parallel with the entry chunk instead of
 * after it has run, so keeping them out of the entry adds no round trip.
 */
function preloadChunks(modules: readonly string[]): Plugin {
  return {
    name: 'vterm-preload-chunks',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(_html, { bundle }) {
        const chunks = Object.values(bundle ?? {}).flatMap((output) =>
          output.type === 'chunk' ? [output] : [],
        );
        return modules.map((module) => {
          const chunk = chunks.find((candidate) => candidate.facadeModuleId === module);
          if (!chunk) throw new Error(`no chunk to preload for ${module}`);
          // Its static imports would only be fetched once it is parsed (the entry is loaded).
          const entries = new Set(chunks.flatMap((c) => (c.isEntry ? [c.fileName] : [])));
          if (chunk.imports.some((name) => !entries.has(name)))
            throw new Error(`${chunk.fileName} imports chunks that would load after it`);
          return {
            tag: 'link',
            attrs: { rel: 'modulepreload', crossorigin: true, href: `./${chunk.fileName}` },
            injectTo: 'head',
          };
        });
      },
    },
  };
}

export default defineConfig({
  main: {
    resolve: { alias },
    build: {
      rolldownOptions: {
        input: { index: resolve('src/main/index.ts') },
      },
    },
  },
  preload: {
    resolve: { alias },
    build: {
      rolldownOptions: {
        input: { index: resolve('src/preload/index.ts') },
        // Sandboxed preloads must be a single CommonJS file.
        output: { format: 'cjs' },
      },
    },
  },
  renderer: {
    root: resolve('src/renderer'),
    resolve: { alias },
    plugins: [
      react(),
      cspPlugin(),
      preloadChunks([resolve('src/renderer/features/terminal/controller.ts')]),
    ],
    build: {
      // Electron 45 runs Chromium 156 (nothing of ours needs lowering for either: the output is
      // identical to chrome140's).
      target: 'chrome156',
      // electron-vite leaves output unminified; the renderer's initial JS should be small.
      minify: true,
      // The entry chunk is React DOM (~200 kB) + the app shell; xterm.js (~350 kB with its addons
      // and the terminal controller) is a chunk preloaded next to it, everything else (WebGL,
      // search, item views, M2 editors/previews) is lazy. Loaded from disk, never network.
      chunkSizeWarningLimit: 800,
      modulePreload: { polyfill: false },
      rolldownOptions: {
        input: { index: resolve('src/renderer/index.html') },
      },
    },
  },
});
