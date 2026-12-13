import { defineConfig } from "@playwright/test";

/**
 * Browser end-to-end tests: full matches played through the real UI on the local chain
 * (hardhat node + mock FHEVM) with the app's dev wallets (?dev=5, ?dev=6), so no wallet extension
 * is needed. Starts both servers unless they are already running.
 *
 *   cd app && npx playwright test
 */
export default defineConfig({
  testDir: "e2e",
  testMatch: /.*\.pw\.ts$/,
  timeout: 600_000,
  workers: 1,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: "http://127.0.0.1:5199",
    viewport: { width: 1024, height: 640 },
    trace: "retain-on-failure",
    video: "retain-on-failure",
  },
  webServer: [
    {
      command: "npx hardhat node",
      cwd: "../contracts",
      url: "http://127.0.0.1:8545",
      reuseExistingServer: true,
      timeout: 180_000,
    },
    {
      command: "npx vite --port 5199 --strictPort --host 127.0.0.1",
      url: "http://127.0.0.1:5199",
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
  ],
});
