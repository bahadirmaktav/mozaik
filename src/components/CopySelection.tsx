import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Menu } from "./Menu";
import "./copy-selection.css";

interface Selected {
  /** False when the selection is gone, such as by an answer drawn again. */
  copy: () => boolean;
  text: string;
  /** The field, editor or terminal it is in: it has the focus again once the menu closes. */
  field?: HTMLElement;
}

/** What is selected where the user points: in a terminal, a text field or editor, or the page. */
function selectedAt(target: Element): Selected | null {
  const terminal = target.closest(".terminal-host");
  const field = terminal
    ? terminal.querySelector("[data-selection]") &&
      terminal.querySelector<HTMLElement>("textarea")
    : target.closest<HTMLElement>(
        "input, textarea, [contenteditable='true'], [contenteditable='']",
      );
  // xterm.js, CodeMirror and fields copy their own selection while they have the focus.
  const copyFrom = (element: HTMLElement) => () => {
    element.focus({ preventScroll: true });
    return document.execCommand("copy");
  };
  if (terminal)
    return field ? { copy: copyFrom(field), text: "", field } : null;
  if (
    field instanceof HTMLInputElement ||
    field instanceof HTMLTextAreaElement
  ) {
    const text = field.value.slice(
      field.selectionStart ?? 0,
      field.selectionEnd ?? 0,
    );
    return text && field.getAttribute("type") !== "password"
      ? { copy: copyFrom(field), text, field }
      : null;
  }
  const selection = window.getSelection();
  const text = selection?.toString() ?? "";
  if (!selection?.rangeCount || !text.trim()) return null;
  const range = selection.getRangeAt(0).cloneRange();
  if (!range.intersectsNode(target)) return null;
  if (field) return { copy: copyFrom(field), text, field };
  return {
    copy: () => {
      if (range.collapsed) return false;
      selection.removeAllRanges();
      selection.addRange(range);
      return document.execCommand("copy");
    },
    text,
  };
}

/** Text that is only read, or a terminal: there a copy leaves no other trace. */
function tells(target: EventTarget | null) {
  const element =
    target instanceof Element ? target : (target as Node | null)?.parentElement;
  const terminal = element?.closest(".terminal-host");
  if (terminal) return Boolean(terminal.querySelector("[data-selection]"));
  if (element?.closest("input, textarea, [contenteditable]")) return false;
  return Boolean(window.getSelection()?.toString().trim());
}

/** In a modal dialog the menu and the tip belong to it: the rest of the page lies behind it. */
const layer = (element: Element | null) =>
  element?.closest("dialog") ?? document.body;

/**
 * Copying selected text anywhere in the window: a right click on it offers Copy where the
 * module has no menu of its own, and a copy of read-only or terminal text says "Copied" at the
 * pointer.
 */
export function CopySelection() {
  const [menu, setMenu] = useState<
    (Selected & { x: number; y: number; host: Element }) | null
  >(null);
  const [tip, setTip] = useState<{
    x: number;
    y: number;
    host: Element;
    id: number;
  } | null>(null);
  const pointer = useRef({ x: 0, y: 0 });
  const say = (target: Element | null) =>
    setTip((last) => ({
      // Kept inside the window, above the pointer.
      x: Math.max(40, Math.min(pointer.current.x, window.innerWidth - 40)),
      y: Math.max(36, pointer.current.y - 10),
      host: layer(target),
      id: (last?.id ?? 0) + 1,
    }));
  useEffect(() => {
    const point = (event: PointerEvent) => {
      pointer.current = { x: event.clientX, y: event.clientY };
    };
    const open = (event: MouseEvent) => {
      const target = event.target as Element;
      if (event.defaultPrevented) return;
      const selected = selectedAt(target);
      if (!selected) return;
      event.preventDefault();
      setMenu({
        ...selected,
        x: event.clientX,
        y: event.clientY,
        host: layer(target),
      });
    };
    const copied = (event: ClipboardEvent) => {
      if (tells(event.target))
        say(event.target instanceof Element ? event.target : null);
    };
    window.addEventListener("pointerdown", point, true);
    window.addEventListener("pointerup", point, true);
    // On the body: after the modules' own menus, before the document stops the WebView's.
    document.body.addEventListener("contextmenu", open);
    document.addEventListener("copy", copied, true);
    return () => {
      window.removeEventListener("pointerdown", point, true);
      window.removeEventListener("pointerup", point, true);
      document.body.removeEventListener("contextmenu", open);
      document.removeEventListener("copy", copied, true);
    };
  }, []);
  useEffect(() => {
    if (!tip) return;
    const timer = setTimeout(() => setTip(null), 1200);
    return () => clearTimeout(timer);
  }, [tip]);
  return (
    <>
      {menu &&
        createPortal(
          <Menu
            label="Selected text"
            x={menu.x}
            y={menu.y}
            onClose={() => {
              setMenu(null);
              menu.field?.focus({ preventScroll: true });
            }}
            items={[
              {
                label: "Copy",
                shortcut: "Ctrl+C",
                action: () => {
                  if (!menu.copy() && menu.text)
                    void navigator.clipboard.writeText(menu.text).then(
                      () => say(menu.host),
                      () => {},
                    );
                },
              },
            ]}
          />,
          menu.host,
        )}
      {tip &&
        createPortal(
          <div
            key={tip.id}
            className="copied-tip"
            role="status"
            style={{ left: tip.x, top: tip.y }}
          >
            Copied
          </div>,
          tip.host,
        )}
    </>
  );
}
