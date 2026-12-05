import { useEffect, useState, type ReactNode } from "react";

/**
 * A message over the window's bottom-right corner that never moves the panels. It slides in
 * while `value` is set and out once it is cleared, showing the last value as it goes. With a
 * `duration` it clears itself through `onExpire` (paused while the pointer or focus is on it);
 * without one it waits for a choice, as a file conflict does.
 */
export function Toast<T>({
  value,
  duration,
  onExpire,
  children,
}: {
  value: T | null;
  duration?: number;
  onExpire?: () => void;
  children: (value: T) => ReactNode;
}) {
  const [shown, setShown] = useState<T | null>(value);
  const [held, setHeld] = useState(false);
  const leaving = value === null && shown !== null;
  if (value !== null && value !== shown) setShown(value);
  useEffect(() => {
    if (value === null || !duration || held) return;
    const timer = window.setTimeout(() => onExpire?.(), duration);
    return () => clearTimeout(timer);
    // A new value (even the same text reported again) starts the time again.
  }, [value, duration, held]);
  const gone = () => {
    setShown(null);
    setHeld(false);
  };
  // The end of the leave animation removes it; a timer too, as a hidden window may never
  // run that animation.
  useEffect(() => {
    if (!leaving) return;
    const timer = window.setTimeout(gone, 400);
    return () => clearTimeout(timer);
  }, [leaving]);
  if (shown === null) return null;
  return (
    <div
      className={leaving ? "toast leaving" : "toast"}
      role={leaving ? undefined : "alert"}
      aria-hidden={leaving || undefined}
      inert={leaving}
      onPointerEnter={() => setHeld(true)}
      onPointerLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null))
          setHeld(false);
      }}
      onAnimationEnd={(event) => {
        if (leaving && event.target === event.currentTarget) gone();
      }}
    >
      {children(shown)}
    </div>
  );
}

/** How long a plain message stays: longer texts get more time to be read. */
export function readingTime(text: string) {
  return Math.min(12_000, 5_000 + text.length * 40);
}
