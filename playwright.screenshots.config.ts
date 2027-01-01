import { defineConfig } from "@playwright/test";
import base from "./playwright.config";

/**
 * The README's screenshots (`npm run screenshots`): the app in a browser with the browser
 * tests' fake backends and a made-up project, so no path or name of the machine shows.
 */
export default defineConfig({
  ...base,
  testDir: "./tests/screenshots",
  retries: 0,
  use: {
    ...base.use,
    viewport: { width: 1600, height: 900 },
    deviceScaleFactor: 1,
  },
});
