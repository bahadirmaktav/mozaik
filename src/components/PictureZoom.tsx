import { createPortal } from "react-dom";
import { useRef, useState } from "react";
import { pictureFile } from "../lib/images";
import { pictureData } from "../lib/pictures";
import { drawingsBackend } from "../services/drawings";
import { Dialog } from "./Dialog";
import { CloseIcon } from "./Icons";
import { PanZoom, type PanZoomMemory } from "./PanZoom";
import type { Size } from "./panZoomModel";

/** The picture as PNG, the one kind the clipboard takes. */
async function asPng(image: HTMLImageElement, size: Size) {
  const canvas = document.createElement("canvas");
  canvas.width = size.width;
  canvas.height = size.height;
  canvas.getContext("2d")!.drawImage(image, 0, 0, size.width, size.height);
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      (blob) =>
        blob ? resolve(blob) : reject(new Error("The picture is too large.")),
      "image/png",
    ),
  );
}

/**
 * A picture over the whole window, to read what is too small where it stands: Ctrl and the
 * wheel zoom, dragging moves it, Escape closes it. It is
 * saved as the file it is, and copied as PNG. It lies in the body, so the text's styles and search leave it alone.
 */
export function PictureZoom({
  url,
  size,
  label,
  source,
  onClose,
}: {
  url: string;
  size: Size;
  label: string;
  /** What it is saved under: its path or name. */
  source: string;
  onClose: () => void;
}) {
  const memory = useRef<PanZoomMemory>({});
  const image = useRef<HTMLImageElement>(null);
  const [note, setNote] = useState("");
  /** Runs an action and says how it ended; an empty answer (a cancelled dialog) says nothing. */
  const run = (action: () => Promise<string>) => {
    setNote("");
    action().then(setNote, (error: unknown) =>
      setNote(error instanceof Error ? error.message : String(error)),
    );
  };
  async function save() {
    const data = pictureData(url);
    if (!data) throw new Error("The picture is no longer shown.");
    const { name, extension } = pictureFile(source, data.type);
    const path = await drawingsBackend.export(data, name, extension);
    return path ? "Saved" : "";
  }
  async function copy() {
    const png = asPng(image.current!, size);
    await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
    return "Copied";
  }
  return createPortal(
    <div className="picture-zoom">
      <Dialog title={label} onCancel={onClose}>
        <PanZoom size={size} memory={memory.current} label={label}>
          <img ref={image} src={url} alt={label} draggable={false} />
        </PanZoom>
        <div className="picture-zoom-actions">
          <span role="status">{note}</span>
          <button type="button" onClick={() => run(copy)}>
            Copy
          </button>
          <button type="button" onClick={() => run(save)}>
            Save As…
          </button>
          <button
            type="button"
            aria-label="Close"
            title="Close (Escape)"
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </div>
      </Dialog>
    </div>,
    document.body,
  );
}
