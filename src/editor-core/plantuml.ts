import { plantumlBackend } from "../services/plantuml";

/** PlantUML draws dark lines for a white page. */
export const PAPER = "#ffffff";
/** A pause in typing before Java is started for the new source. */
export const PLANTUML_DELAY = 900;

let queue: Promise<unknown> = Promise.resolve();
/** One Java at a time; a source typed over while it waited is never drawn (null). */
export function renderPlantuml(source: string, wanted: () => boolean) {
  const run = queue.then(() =>
    wanted() ? plantumlBackend.render(source) : null,
  );
  queue = run.catch(() => {});
  return run;
}
