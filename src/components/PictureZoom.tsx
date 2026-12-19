import { createPortal } from "react-dom";
import { useRef } from "react";
import { Dialog } from "./Dialog";
import { CloseIcon } from "./Icons";
import { PanZoom, type PanZoomMemory } from "./PanZoom";
import type { Size } from "./panZoomModel";

/**
 * A picture over the whole window, to read what is too small where it stands: Ctrl and the
 * wheel zoom, dragging moves it, Escape closes it. It lies in
 * the body, so the text's styles and search leave it alone.
 */
export function PictureZoom({
  url,
  size,
  label,
  onClose,
}: {
  url: string;
  size: Size;
  label: string;
  onClose: () => void;
}) {
  const memory = useRef<PanZoomMemory>({});
  return createPortal(
    <div className="picture-zoom">
      <Dialog title={label} onCancel={onClose}>
        <PanZoom size={size} memory={memory.current} label={label}>
          <img src={url} alt={label} draggable={false} />
        </PanZoom>
        <button
          type="button"
          className="picture-zoom-close"
          aria-label="Close"
          title="Close (Escape)"
          onClick={onClose}
        >
          <CloseIcon />
        </button>
      </Dialog>
    </div>,
    document.body,
  );
}
