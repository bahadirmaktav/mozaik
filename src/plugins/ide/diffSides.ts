import type { MergeView } from "@codemirror/merge";
import type { EditorView } from "@codemirror/view";

/** The narrowest a side may become, as a share of both. */
const MIN_SHARE = 0.1;
/** The left side's share of the width, kept for the next comparison while the window lasts. */
let share = 0.5;
/** A wheel step of at least this many pixels is a mouse's notch, not a touchpad's. */
const NOTCH = 50;
/** How fast a notch's scroll closes in on its end, in milliseconds. */
const GLIDE = 45;
/** Whether two scroll positions are more than a pixel apart. */
const differs = (a: number, b: number) => Math.abs(a - b) >= 1;
export const clampShare = (value: number) =>
  Math.min(1 - MIN_SHARE, Math.max(MIN_SHARE, value));

/**
 * The two sides of a comparison: a line between them that a drag moves (a double click puts it
 * back in the middle), and a horizontal scrollbar under each side at the bottom of the view.
 * The merge view makes each side as tall as its text and scrolls them together, so the sides'
 * own horizontal scrollbars lie under their last line; these bars stand in for them.
 */
export class DiffSides {
  readonly bars = document.createElement("div");
  private readonly splitter = document.createElement("div");
  private readonly sides: {
    view: EditorView;
    bar: HTMLDivElement;
    inner: HTMLDivElement;
  }[];
  private frame = 0;
  private readonly resize = new ResizeObserver(() => this.schedule());

  constructor(private readonly merge: MergeView) {
    const wrapA = merge.a.dom.parentElement!;
    this.splitter.className = "diff-splitter";
    this.splitter.setAttribute("role", "separator");
    this.splitter.setAttribute("aria-orientation", "vertical");
    this.splitter.setAttribute("aria-label", "Resize the comparison's sides");
    // Right of the old side, before the revert arrows if there are any.
    wrapA.after(this.splitter);
    this.splitter.addEventListener("pointerdown", this.press);
    this.splitter.addEventListener("dblclick", () => this.setShare(0.5));
    this.bars.className = "diff-hbars";
    this.sides = [merge.a, merge.b].map((view) => {
      const bar = document.createElement("div");
      bar.className = "diff-hbar";
      bar.setAttribute("aria-hidden", "true");
      const inner = document.createElement("div");
      bar.append(inner);
      this.bars.append(bar);
      bar.addEventListener("scroll", () => this.scrolled(bar));
      view.scrollDOM.addEventListener("scroll", () =>
        this.scrolled(view.scrollDOM),
      );
      view.dom.addEventListener("wheel", this.wheel, { passive: false });
      this.resize.observe(view.scrollDOM);
      this.resize.observe(view.contentDOM);
      return { view, bar, inner };
    });
    this.apply();
  }

  /** How far the comparison is scrolled sideways; a narrower side stops at its own end. */
  private left = 0;
  /** The farthest the wider side scrolls. */
  private end = 0;
  /** Where each element was put, so that its scroll event is not taken for the user's. */
  private readonly placed = new Map<HTMLElement, number>();
  private target = 0;
  private glide = 0;

  /**
   * As in VS Code, the sides scroll sideways together (up and down they already do: the
   * merge view is one scroller). Both sides and both bars move in the same frame; a side
   * that only followed the other's scroll events would lag behind it and stutter.
   */
  private scrollTo(left: number, from?: HTMLElement) {
    this.left = left;
    for (const { view, bar } of this.sides)
      for (const element of [view.scrollDOM, bar]) {
        if (element === from) continue;
        const before = element.scrollLeft;
        if (!differs(before, left)) continue;
        element.scrollLeft = left;
        // Read back: the browser clamps it to that side's width. Unmoved, no scroll follows.
        const now = element.scrollLeft;
        if (differs(now, before)) this.placed.set(element, now);
      }
  }
  /** A bar's drag, or a side scrolled by its cursor or a selection: the rest follows. */
  private scrolled(element: HTMLElement) {
    const left = element.scrollLeft;
    const placed = this.placed.get(element);
    this.placed.delete(element);
    // Positions can be fractional (zoomed screens) while a bar rounds them: within a pixel
    // they are the same place, or each would keep nudging the other.
    if (placed !== undefined && !differs(placed, left)) return;
    if (!differs(this.left, left)) return;
    this.stop();
    this.scrollTo(left, element);
  }
  /**
   * Sideways wheel and touchpad scrolls are done here. The browser would scroll the side
   * under the pointer on its own thread and the other side a frame or more later.
   */
  private wheel = (event: WheelEvent) => {
    if (event.ctrlKey || !event.cancelable || this.end <= 0) return;
    const sideways = event.deltaX || (event.shiftKey ? event.deltaY : 0);
    if (
      !sideways ||
      (!event.shiftKey && Math.abs(event.deltaY) > Math.abs(sideways))
    )
      return;
    event.preventDefault();
    const unit =
      event.deltaMode === WheelEvent.DOM_DELTA_LINE
        ? 16
        : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
          ? (event.currentTarget as HTMLElement).clientWidth
          : 1;
    const delta = sideways * unit;
    const base = this.glide ? this.target : Math.min(this.left, this.end);
    this.target = Math.min(this.end, Math.max(0, base + delta));
    if (
      Math.abs(delta) < NOTCH ||
      matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      this.stop();
      this.scrollTo(this.target);
    } else if (!this.glide) this.glideOn(performance.now());
  };
  /** Moves toward the target each frame, so a mouse wheel's notch does not jump. */
  private glideOn(last: number) {
    this.glide = requestAnimationFrame((now) => {
      const rest = this.target - this.left;
      const step = rest * (1 - Math.exp(-Math.max(now - last, 1) / GLIDE));
      if (Math.abs(rest) < 1.5) {
        this.glide = 0;
        this.scrollTo(this.target);
        return;
      }
      // At least a pixel: a smaller step would not move the sides.
      this.scrollTo(this.left + (Math.abs(step) < 1 ? Math.sign(rest) : step));
      this.glideOn(now);
    });
  }
  private stop() {
    if (this.glide) cancelAnimationFrame(this.glide);
    this.glide = 0;
  }

  private apply() {
    const [a, b] = [this.merge.a, this.merge.b].map(
      (v) => v.dom.parentElement!,
    );
    a.style.flexGrow = String(share);
    b.style.flexGrow = String(1 - share);
    this.schedule();
  }
  setShare(value: number) {
    share = clampShare(value);
    this.apply();
  }

  /** Places the bars under their sides, at the next frame. */
  schedule() {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.place();
    });
  }
  private place() {
    if (!this.bars.isConnected) return;
    const origin = this.bars.getBoundingClientRect().left;
    let any = false;
    this.end = 0;
    for (const { view, bar, inner } of this.sides) {
      const scroller = view.scrollDOM;
      const box = scroller.getBoundingClientRect();
      const wide = scroller.scrollWidth > scroller.clientWidth + 1;
      any ||= wide;
      if (wide)
        this.end = Math.max(
          this.end,
          scroller.scrollWidth - scroller.clientWidth,
        );
      bar.style.left = `${box.left - origin}px`;
      bar.style.width = `${scroller.clientWidth}px`;
      bar.style.visibility = wide ? "" : "hidden";
      inner.style.width = `${scroller.scrollWidth}px`;
      if (differs(bar.scrollLeft, scroller.scrollLeft)) {
        bar.scrollLeft = scroller.scrollLeft;
        this.placed.set(bar, bar.scrollLeft);
      }
    }
    this.bars.hidden = !any;
  }

  private press = (event: PointerEvent) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const { splitter } = this;
    const editors = splitter.parentElement!;
    // The share counts the sides only: the line and the arrows between them keep their width.
    const fixed = [...editors.children].reduce(
      (sum, child) =>
        child === this.merge.a.dom.parentElement ||
        child === this.merge.b.dom.parentElement
          ? sum
          : sum + (child as HTMLElement).offsetWidth,
      0,
    );
    const box = editors.getBoundingClientRect();
    const sides = box.width - fixed;
    if (sides <= 0) return;
    splitter.setPointerCapture(event.pointerId);
    splitter.classList.add("dragging");
    const grab = event.clientX - splitter.getBoundingClientRect().left;
    const move = (e: PointerEvent) =>
      this.setShare((e.clientX - grab - box.left) / sides);
    const end = () => {
      splitter.removeEventListener("pointermove", move);
      splitter.removeEventListener("pointerup", end);
      splitter.removeEventListener("pointercancel", end);
      splitter.classList.remove("dragging");
    };
    splitter.addEventListener("pointermove", move);
    splitter.addEventListener("pointerup", end);
    splitter.addEventListener("pointercancel", end);
  };

  destroy() {
    this.stop();
    for (const { view } of this.sides)
      view.dom.removeEventListener("wheel", this.wheel);
    if (this.frame) cancelAnimationFrame(this.frame);
    this.resize.disconnect();
    this.splitter.remove();
    this.bars.remove();
  }
}
