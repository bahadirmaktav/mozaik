import { useEffect, useState } from "react";
import { agentBackend } from "../../services/agent";

/** The branch each folder is on: read as the list shows, when the window gets the focus again and
 * when `turns` changes (an agent's turn may have switched it). Nothing polls. */
export function useBranches(folders: string[], turns: number) {
  const [branches, setBranches] = useState<Record<string, string | null>>({});
  const key = JSON.stringify([...folders].sort());
  useEffect(() => {
    const asked = JSON.parse(key) as string[];
    if (!asked.length) return;
    let live = true;
    const read = () =>
      void agentBackend.branches(asked).then(
        (found) => {
          if (live)
            setBranches(
              Object.fromEntries(asked.map((folder, i) => [folder, found[i]])),
            );
        },
        // Without them the list is as useful.
        () => {},
      );
    read();
    window.addEventListener("focus", read);
    return () => {
      live = false;
      window.removeEventListener("focus", read);
    };
  }, [key, turns]);
  return branches;
}
