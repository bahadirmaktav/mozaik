import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import { matches } from "../../workspace/keybindings";

/** The space left above a message the view is scrolled to. */
const MARGIN = 12;

/** Scrolls to the user's message before or after the view's top; past the last, to the end. */
function toMessage(view: HTMLElement, step: 1 | -1) {
  const top = view.getBoundingClientRect().top + MARGIN;
  const offsets = [...view.querySelectorAll(".agent-user")].map(
    (message) => message.getBoundingClientRect().top - top,
  );
  // The message the view is at already is neither.
  const offset =
    step < 0 ? offsets.filter((o) => o < -2).pop() : offsets.find((o) => o > 2);
  if (offset !== undefined) view.scrollTop += offset;
  else if (step > 0) view.scrollTop = view.scrollHeight;
}

/**
 * The keys that help reading a conversation while the Agent is focused: `agent.previous` and
 * `agent.next` go between the user's messages, `agent.details` switches what this returns:
 * whether every step shows its input and result. What the user reads keeps its place as the steps around it open and close.
 */
export function useReading(
  focused: boolean,
  root: RefObject<HTMLElement | null>,
  scroller: RefObject<HTMLElement | null>,
  stick: RefObject<boolean>,
) {
  const [details, setDetails] = useState(false);
  const reading = useRef<{ element: Element; top: number } | null>(null);
  useEffect(() => {
    if (!focused) return;
    const down = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const step = matches(event, "agent.previous")
        ? -1
        : matches(event, "agent.next")
          ? 1
          : 0;
      if (!step && !matches(event, "agent.details")) return;
      // Not from a dialog over the panel; a click on the conversation leaves the focus on the body.
      const target = event.target as Node;
      const panel = root.current?.parentElement;
      if (target !== document.body && !panel?.contains(target)) return;
      event.preventDefault();
      const view = scroller.current;
      if (step) {
        if (!view) return;
        // New output must not take the view back before its scroll event comes.
        if (step < 0) stick.current = false;
        toMessage(view, step);
        return;
      }
      const top = view?.getBoundingClientRect().top ?? 0;
      // The first message or answer in view: unlike a step, it stays as it is.
      const element = [
        ...(view?.querySelectorAll(".agent-user, .agent-answer-wrap") ?? []),
      ].find((item) => item.getBoundingClientRect().bottom > top);
      reading.current = element
        ? { element, top: element.getBoundingClientRect().top }
        : null;
      setDetails((now) => !now);
    };
    window.addEventListener("keydown", down);
    return () => window.removeEventListener("keydown", down);
  }, [focused, root, scroller, stick]);
  useLayoutEffect(() => {
    const view = scroller.current;
    const kept = reading.current;
    reading.current = null;
    if (!view) return;
    if (stick.current) view.scrollTop = view.scrollHeight;
    else if (kept)
      view.scrollTop += kept.element.getBoundingClientRect().top - kept.top;
  }, [details, scroller, stick]);
  return details;
}
