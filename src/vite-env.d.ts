/// <reference types="vite/client" />

/** package.json's version, set by Vite (`vite.config.ts`). */
declare const __APP_VERSION__: string;

declare module "mozaik-browser-fs-access" {
  export { fileOpen } from "browser-fs-access";
}
interface Window {
  EXCALIDRAW_ASSET_PATH?: string | string[];
}
