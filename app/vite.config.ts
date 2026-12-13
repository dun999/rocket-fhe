import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import path from "node:path";

export default defineConfig({
  plugins: [react()],
  // separate optimizer caches so a local and a Sepolia dev server can run side by side
  cacheDir: process.env.VITE_NETWORK === "sepolia" ? "node_modules/.vite-sepolia" : "node_modules/.vite",
  resolve: {
    alias: [
      // local mock FHE only: swap the Node-only relayer entry for a browser shim
      { find: /^@zama-fhe\/relayer-sdk\/node$/, replacement: path.resolve(import.meta.dirname, "src/lib/shims/relayer-sdk-node.ts") },
    ],
  },
  server: {
    port: 5173,
    fs: { allow: [path.resolve(import.meta.dirname, "..")] },
  },
  optimizeDeps: {
    // the Zama SDK ships its own web worker + wasm; let Vite leave it alone
    exclude: ["@zama-fhe/sdk", "@fhevm/sdk"],
  },
  worker: { format: "es" },
  build: { target: "es2022", chunkSizeWarningLimit: 4000 },
});
