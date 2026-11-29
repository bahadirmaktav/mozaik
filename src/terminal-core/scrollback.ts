/** The Terminal setting's scrollback lines, kept apart from the lazy xterm.js runtime so the
 * App sets it without loading the emulator. Every kept cell costs memory (12 bytes). */
let lines = 1000;
const listeners = new Set<(lines: number) => void>();

export const currentScrollback = () => lines;
export function setScrollback(next: number) {
  if (next === lines) return;
  lines = next;
  listeners.forEach((listener) => listener(next));
}
export function onScrollback(listener: (lines: number) => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
