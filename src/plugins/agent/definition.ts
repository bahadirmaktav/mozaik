import type { PluginDefinition } from "../contract";
import {
  claimPanel,
  createPanel,
  disposePanel,
  subscribe,
  title,
} from "./store";

export const agentPlugin: PluginDefinition = {
  id: "agent",
  name: "Agent",
  minimum: { width: 360, height: 260 },
  float: { width: 900, height: 660 },
  create: createPanel,
  loadView: () => import("./Agent"),
  title,
  // The agents keep their conversations themselves: closing the panel loses nothing.
  modified: () => false,
  subscribe,
  beforeClose: () => true,
  claim: claimPanel,
  dispose: disposePanel,
};
