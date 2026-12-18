import { useEffect, useState } from "react";
import { svgFile } from "../../editor-core/mermaid";
import { PAPER } from "../../editor-core/plantuml";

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
