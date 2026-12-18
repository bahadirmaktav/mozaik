import { useEffect, useState } from "react";
import { plantumlBackend } from "../../services/plantuml";
import { svgFile } from "../../editor-core/mermaid";

/** PlantUML draws dark lines for a white page. */
export const PAPER = "#ffffff";

let queue: Promise<unknown> = Promise.resolve();
/** One Java at a time; a source typed over while it waited is never drawn (null). */
export function renderPlantuml(source: string, wanted: () => boolean) {
  const run = queue.then(() =>
    wanted() ? plantumlBackend.render(source) : null,
  );
  queue = run.catch(() => {});
  return run;
}

/** The drawing as a picture, never as markup of the page: nothing in it runs or links. */
export function PlantumlPicture({ svg }: { svg: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    const next = URL.createObjectURL(svgFile(svg, PAPER));
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [svg]);
  return url && <img src={url} alt="PlantUML diagram" draggable={false} />;
}
