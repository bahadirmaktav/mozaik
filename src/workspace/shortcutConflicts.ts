import { keysOf, shortcuts } from "./keybindings";

/** Other shortcuts that the same keys would also trigger in that place. */
export function conflicts(
  id: string,
  keys: string,
  custom?: Record<string, string>,
) {
  const own = shortcuts.find((s) => s.id === id)!;
  return shortcuts.filter(
    (s) =>
      s.id !== id &&
      keys &&
      keysOf(s.id, custom) === keys &&
      ([s.scope, own.scope].includes("Workspace") ||
        // The same scope, or "Tasks and Notes" with either of them.
        s.scope.includes(own.scope) ||
        own.scope.includes(s.scope) ||
        // Editing shortcuts apply in the Code Editor too.
        (/Editor/.test(s.scope) && /Editor/.test(own.scope))),
  );
}
