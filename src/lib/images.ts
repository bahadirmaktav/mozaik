import { baseName } from "./paths";

const IMAGE_TYPES = new Map([
  ["png", "image/png"],
  ["jpg", "image/jpeg"],
  ["jpeg", "image/jpeg"],
  ["jfif", "image/jpeg"],
  ["gif", "image/gif"],
  ["webp", "image/webp"],
  ["svg", "image/svg+xml"],
  ["bmp", "image/bmp"],
  ["ico", "image/x-icon"],
  ["avif", "image/avif"],
]);
/** The MIME type of an image Excalidraw accepts (and the editors show), from its extension. */
export const imageType = (path: string) =>
  IMAGE_TYPES.get(/\.([^.\\/]+)$/.exec(path)?.[1].toLowerCase() ?? "");

/** The name and extension a shown picture is saved under, from its source and its type. */
export function pictureFile(source: string, type: string) {
  let path = source.replace(/[?#].*$/, "");
  try {
    path = decodeURIComponent(path);
  } catch {
    // A `%` of its own.
  }
  const file = baseName(path) || "picture";
  const own = /\.([^.]+)$/.exec(file)?.[1].toLowerCase() ?? "";
  const extension =
    IMAGE_TYPES.get(own) === type
      ? own
      : ([...IMAGE_TYPES].find(([, known]) => known === type)?.[0] ?? "png");
  const stem = IMAGE_TYPES.has(own) ? file.slice(0, -own.length - 1) : file;
  return { name: `${stem}.${extension}`, extension };
}
