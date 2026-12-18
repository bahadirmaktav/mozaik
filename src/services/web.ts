import { native } from "./native";

/** Opens an address in the system's default browser; browser tests replace it. Rust takes
 * only http and https addresses. */
export const webBackend = {
  open: (url: string) => native<void>("open_web_address", { url }),
};
export const isWebAddress = (href: string) => /^https?:\/\//i.test(href);
let report: ((error: unknown) => void) | null = null;
/** Where a browser that does not open is reported: the App's notice. */
export function setWebErrors(next: typeof report) {
  report = next;
}
/** Only for the user's own click. */
export function openWebAddress(url: string) {
  void webBackend.open(url).catch((error: unknown) => report?.(error));
}
