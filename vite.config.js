import { defineConfig } from "vite";
import { resolve } from "node:path";

export default defineConfig({
  base: "./",
  build: {
    outDir: "dist",
    target: "esnext",
    chunkSizeWarningLimit: 4000,
    rollupOptions: {
      input: {
        index: resolve(import.meta.dirname, "index.html"), // the PDF reader window: a tab for each open PDF
        settings: resolve(import.meta.dirname, "settings.html"),
        overlay: resolve(import.meta.dirname, "overlay.html"),
        worker: resolve(import.meta.dirname, "worker.html"),
        shii: resolve(import.meta.dirname, "shii.html"),
        folio: resolve(import.meta.dirname, "folio.html"), // the PDF reader
      },
    },
  },
  server: { port: 5174, strictPort: true },
});
