import { native } from "./native";

/** Rust runs the plantuml.jar of the settings with Java; browser tests replace it. */
export const plantumlBackend = {
  render: (source: string) => native<string>("plantuml_render", { source }),
};
