import { useEffect, useRef, useState } from "react";
import { keysOf, matches } from "../../workspace/keybindings";
import { InlineName } from "../../components/InlineName";
import { DriveIcon, FileIcon, FolderIcon } from "../../components/Icons";
import { type Drive } from "../../services/filesystem";
import { pins, usePins, type Pin } from "../../services/pins";
import { formatSize } from "./model";
import {
  Menu,
  Popup,
  useDismiss,
  usePlacement,
  type MenuItem,
} from "../../components/Menu";
import { message } from "./parts";

export function PinMenu({
  x,
  y,
  current,
  isPinned,
  onActivate,
  onToggle,
  onError,
  onClose,
}: {
  x: number;
  y: number;
  current: string | null;
  isPinned: (path: string) => boolean;
  onActivate: (path: string, kind: string) => void;
  onToggle: (path: string) => void;
  onError: (error: unknown) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const { pins: list, error } = usePins();
  const [naming, setNaming] = useState<string | null>(null);
  useDismiss(ref, onClose);
  const position = usePlacement(ref, x, y);
  useEffect(() => {
    ref.current?.querySelector<HTMLButtonElement>("button")?.focus();
  }, []);
  const guard = (work: Promise<unknown>) => void work.catch(onError);
  return (
    <Popup
      ref={ref}
      label="Pinned items"
      role="dialog"
      style={position}
      onClose={onClose}
    >
      <div className="pin-list">
        {list.map((pin, index) => (
          <div
            key={pin.id}
            className={`pin-row ${pin.missing ? "missing" : ""}`}
          >
            {naming === pin.id ? (
              <PinNaming pin={pin} onDone={() => setNaming(null)} />
            ) : (
              <button
                className="pin-open"
                title={pin.missing ? `${pin.path} (missing)` : pin.path}
                disabled={pin.missing}
                onClick={() => onActivate(pin.path, pin.kind)}
              >
                <span className="fm-icon">
                  {pin.kind === "directory" ? <FolderIcon /> : <FileIcon />}
                </span>
                <span className="fm-label">{pin.name}</span>
                {pin.missing && <span className="pin-missing">Missing</span>}
              </button>
            )}
            <button
              aria-label={`Rename ${pin.name}`}
              title="Rename"
              onClick={() => setNaming(pin.id)}
            >
              ✎
            </button>
            <button
              aria-label={`Move ${pin.name} up`}
              disabled={index === 0}
              onClick={() => guard(pins.move(pin.id, -1))}
            >
              ▲
            </button>
            <button
              aria-label={`Move ${pin.name} down`}
              disabled={index === list.length - 1}
              onClick={() => guard(pins.move(pin.id, 1))}
            >
              ▼
            </button>
            <button
              aria-label={`Unpin ${pin.name}`}
              onClick={() => guard(pins.remove(pin.id))}
            >
              ×
            </button>
          </div>
        ))}
        {!list.length && (
          <p className="muted pin-empty">
            Nothing pinned. Right-click a file or folder and choose Pin.
          </p>
        )}
        {error && <p className="pin-error">{error}</p>}
      </div>
      {current && (
        <button className="pin-current" onClick={() => onToggle(current)}>
          {isPinned(current) ? "Unpin this folder" : "Pin this folder"}
        </button>
      )}
    </Popup>
  );
}

/** A pin's name typed in its row; the file keeps its own. Cleared, the file's name shows. */
function PinNaming({ pin, onDone }: { pin: Pin; onDone: () => void }) {
  return (
    <span className="pin-naming">
      <InlineName
        label={`Name for ${pin.name}`}
        initial={pin.name}
        submit={(name) =>
          pins.rename(pin.id, name).then(
            () => null,
            (e) => message(e),
          )
        }
        onDone={onDone}
      />
    </span>
  );
}

/** Pinned items at the left of the panel, as a file explorer's quick access. */
export function PinSidebar({
  width,
  current,
  dropTarget,
  isPinned,
  onActivate,
  onToggle,
  onError,
}: {
  width: number;
  current: string | null;
  dropTarget: string | null;
  isPinned: (path: string) => boolean;
  onActivate: (path: string, kind: string) => void;
  onToggle: (path: string) => void;
  onError: (error: unknown) => void;
}) {
  const { pins: list, error } = usePins();
  const [naming, setNaming] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; pin: Pin } | null>(
    null,
  );
  const guard = (work: Promise<unknown>) => void work.catch(onError);
  const items = (pin: Pin): MenuItem[] => {
    const index = list.findIndex((p) => p.id === pin.id);
    return [
      {
        label: "Open",
        disabled: pin.missing,
        action: () => onActivate(pin.path, pin.kind),
      },
      {
        label: "Rename",
        shortcut: keysOf("files.rename"),
        action: () => setNaming(pin.id),
      },
      "separator",
      {
        label: "Move Up",
        disabled: index === 0,
        action: () => guard(pins.move(pin.id, -1)),
      },
      {
        label: "Move Down",
        disabled: index === list.length - 1,
        action: () => guard(pins.move(pin.id, 1)),
      },
      "separator",
      { label: "Unpin", action: () => guard(pins.remove(pin.id)) },
    ];
  };
  return (
    <aside className="fm-pins" aria-label="Pinned items" style={{ width }}>
      <ul>
        {list.map((pin) => (
          <li
            key={pin.id}
            className={`pin-row ${pin.missing ? "missing" : ""}${
              dropTarget === pin.path ? " drop-ok" : ""
            }`}
            data-drop-directory={
              pin.kind === "directory" && !pin.missing ? pin.path : undefined
            }
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setMenu({ x: e.clientX, y: e.clientY, pin });
            }}
          >
            {naming === pin.id ? (
              <PinNaming pin={pin} onDone={() => setNaming(null)} />
            ) : (
              <button
                className="pin-open"
                title={pin.missing ? `${pin.path} (missing)` : pin.path}
                disabled={pin.missing}
                onClick={() => onActivate(pin.path, pin.kind)}
                onKeyDown={(e) => {
                  if (matches(e.nativeEvent, "files.rename")) {
                    e.preventDefault();
                    setNaming(pin.id);
                  }
                }}
              >
                <span className="fm-icon">
                  {pin.kind === "directory" ? <FolderIcon /> : <FileIcon />}
                </span>
                <span className="fm-label">{pin.name}</span>
              </button>
            )}
          </li>
        ))}
      </ul>
      {!list.length && (
        <p className="muted pin-empty">
          Nothing pinned. Right-click a file or folder and choose Pin.
        </p>
      )}
      {error && <p className="pin-error">{error}</p>}
      {current && (
        <button className="pin-current" onClick={() => onToggle(current)}>
          {isPinned(current) ? "Unpin this folder" : "Pin this folder"}
        </button>
      )}
      {menu && (
        <Menu
          label={`Pinned item ${menu.pin.name}`}
          items={items(menu.pin)}
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
        />
      )}
    </aside>
  );
}

/** The This PC page: the drives with their used space; a click opens one. */
export function Drives({
  drives,
  onOpen,
}: {
  drives: Drive[] | null;
  onOpen: (path: string) => void;
}) {
  if (!drives) return <p className="fm-state muted">Loading…</p>;
  return (
    <ul className="fm-drives" aria-label="Drives">
      {drives.map((drive) => {
        const used =
          drive.total && drive.free !== null
            ? (drive.total - drive.free) / drive.total
            : null;
        return (
          <li key={drive.path}>
            <button
              className="fm-drive"
              title={drive.path}
              onClick={() => onOpen(drive.path)}
            >
              <span className="fm-drive-icon">
                <DriveIcon />
              </span>
              <span className="fm-drive-text">
                <span className="fm-label">{drive.name}</span>
                {used !== null && (
                  <span
                    className={`fm-drive-bar${used > 0.9 ? " full" : ""}`}
                    role="meter"
                    aria-label={`${drive.name} used`}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.round(used * 100)}
                  >
                    <span style={{ width: `${used * 100}%` }} />
                  </span>
                )}
                <span className="fm-drive-space muted">
                  {drive.total !== null && drive.free !== null
                    ? `${formatSize(drive.free)} free of ${formatSize(drive.total)}`
                    : drive.kind === "network"
                      ? "Network drive"
                      : "Not available"}
                </span>
              </span>
            </button>
          </li>
        );
      })}
      {!drives.length && <p className="fm-state muted">No drives found.</p>}
    </ul>
  );
}
