import { useEffect, useRef, useState, type CSSProperties } from "react";
import { ExpandIcon } from "./Icons";
import { PictureZoom } from "./PictureZoom";
import type { Size } from "./panZoomModel";
import "./zoom-picture.css";

/**
 * A picture that a click, or its Enlarge button, shows over the window. In a link it stays the
 * link's.
 */
export function ZoomPicture({
  url,
  label,
  alt = label,
  source,
  title,
  className,
  width,
  height,
  float,
  smallest = 48,
  onError,
}: {
  url: string;
  label: string;
  alt?: string;
  /** What it is saved under: its path or name. */
  source: string;
  title?: string;
  className?: string;
  width?: string;
  height?: string;
  float?: "left" | "right";
  /** Smaller pictures are icons and badges, with nothing more to see in them. */
  smallest?: number;
  onError?: () => void;
}) {
  const picture = useRef<HTMLImageElement>(null);
  const expand = useRef<HTMLButtonElement>(null);
  const [small, setSmall] = useState(false);
  // Its own size while it is shown over the window.
  const [zoomed, setZoomed] = useState<Size | null>(null);
  useEffect(() => {
    if (!zoomed) return;
    const button = expand.current;
    return () => button?.focus({ preventScroll: true });
  }, [zoomed]);
  const open = () => {
    const { naturalWidth, naturalHeight } = picture.current!;
    if (small || !naturalWidth || !naturalHeight) return;
    if (picture.current!.closest(".md-link")) return;
    setZoomed({ width: naturalWidth, height: naturalHeight });
  };
  // A share of the text's width is the frame's, which is as wide as the picture otherwise.
  const share = width?.endsWith("%");
  const frame: CSSProperties = { float, width: share ? width : undefined };
  return (
    <span className={`zoom-picture${small ? " small" : ""}`} style={frame}>
      <img
        ref={picture}
        className={className}
        src={url}
        alt={alt}
        title={title}
        style={{ width: share ? "100%" : width, height }}
        draggable={false}
        onLoad={(event) => {
          const { naturalWidth, naturalHeight } = event.currentTarget;
          setSmall(Math.min(naturalWidth, naturalHeight) < smallest);
        }}
        onClick={open}
        onError={onError}
      />
      <button
        ref={expand}
        type="button"
        className="zoom-picture-expand"
        aria-label={`Enlarge ${label}`}
        title="Enlarge"
        onClick={open}
      >
        <ExpandIcon />
      </button>
      {zoomed && (
        <PictureZoom
          url={url}
          size={zoomed}
          label={label}
          source={source}
          onClose={() => setZoomed(null)}
        />
      )}
    </span>
  );
}
