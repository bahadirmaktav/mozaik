import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { Select } from "./Select";

/**
 * A date and time in Mozaik's colors instead of the WebView's own picker: an icon (with the
 * time once chosen) that opens a month to pick a day from and the hour and minute under it. The value is a `datetime-local`
 * string (local time, to the minute), empty for none.
 */
export function DateTimeField({
  value,
  onChange,
  label,
  empty,
  title,
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
  /** What the field is called without a value, when it shows its icon alone. */
  empty: string;
  title?: string;
}) {
  const field = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const picked = parseLocal(value);
  return (
    <span className="task-date-field">
      <button
        ref={field}
        type="button"
        className={picked ? "" : "unset"}
        aria-label={`${label}: ${picked ? longText(picked) : empty}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={title}
        onClick={() => setOpen((shown) => !shown)}
      >
        <CalendarIcon />
        {picked && <span>{shortText(picked)}</span>}
      </button>
      {picked && (
        <button
          type="button"
          className="task-date-clear"
          aria-label={`Clear ${label}`}
          title="Clear"
          onClick={() => onChange("")}
        >
          ×
        </button>
      )}
      {open && (
        <DatePopup
          anchor={field.current!}
          label={label}
          value={picked}
          onChange={(date) => onChange(date ? localValue(date) : "")}
          onClose={(focus) => {
            setOpen(false);
            if (focus) field.current?.focus();
          }}
        />
      )}
    </span>
  );
}

function DatePopup({
  anchor,
  label,
  value,
  onChange,
  onClose,
}: {
  anchor: HTMLElement;
  label: string;
  value: Date | null;
  onChange: (date: Date | null) => void;
  onClose: (focus: boolean) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const today = startOfDay(new Date());
  // The day the arrow keys move; the month shown is its month.
  const [cursor, setCursor] = useState(() => startOfDay(value ?? new Date()));
  const [position, setPosition] = useState({ left: 0, top: 0 });
  // A press outside closes it, except on the field, which toggles it itself.
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!ref.current?.contains(target) && !anchor.contains(target))
        close.current(false);
    };
    const blur = () => close.current(false);
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("blur", blur);
    };
  }, [anchor]);
  useLayoutEffect(() => {
    const box = anchor.getBoundingClientRect();
    const own = ref.current!.getBoundingClientRect();
    // Under the field, or over it when the window has no room below.
    const below = box.bottom + 4;
    const top =
      below + own.height <= window.innerHeight - 4
        ? below
        : Math.max(4, box.top - own.height - 4);
    setPosition({
      left: Math.max(4, Math.min(box.left, window.innerWidth - own.width - 4)),
      top,
    });
  }, [anchor]);
  const focusCursor = useRef(true);
  useLayoutEffect(() => {
    if (!focusCursor.current) return;
    focusCursor.current = false;
    ref.current
      ?.querySelector<HTMLButtonElement>('[data-cursor="true"]')
      ?.focus();
  });

  const time = value ?? nextHour();
  function pick(day: Date) {
    const date = new Date(day);
    date.setHours(time.getHours(), time.getMinutes(), 0, 0);
    setCursor(startOfDay(date));
    onChange(date);
  }
  function setTime(hours: number, minutes: number) {
    const date = new Date(value ?? cursor);
    date.setHours(hours, minutes, 0, 0);
    onChange(date);
  }
  function move(next: Date) {
    focusCursor.current = true;
    setCursor(next < today ? today : next);
  }
  function dayKey(event: KeyboardEvent<HTMLButtonElement>) {
    const steps: Record<string, number> = {
      ArrowLeft: -1,
      ArrowRight: 1,
      ArrowUp: -7,
      ArrowDown: 7,
    };
    if (event.key in steps) move(addDays(cursor, steps[event.key]));
    else if (event.key === "PageUp" || event.key === "PageDown")
      move(addMonths(cursor, event.key === "PageUp" ? -1 : 1));
    else if (event.key === "Home") move(addDays(cursor, -weekday(cursor)));
    else if (event.key === "End") move(addDays(cursor, 6 - weekday(cursor)));
    else return;
    event.preventDefault();
  }

  const first = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
  const days = Array.from({ length: 42 }, (_, index) =>
    addDays(first, index - weekday(first)),
  );
  const names = days
    .slice(0, 7)
    .map((day) => day.toLocaleDateString(undefined, { weekday: "short" }));
  const past = !!value && value.getTime() < Date.now();
  const canGoBack = first > new Date(today.getFullYear(), today.getMonth(), 1);
  return (
    <div
      ref={ref}
      className="menu task-date-popup"
      role="dialog"
      aria-label={label}
      style={position}
      onKeyDown={(event) => {
        // The details close on Escape: here it only closes the picker.
        event.stopPropagation();
        if (event.key === "Escape") {
          event.preventDefault();
          onClose(true);
        }
      }}
    >
      <div className="task-date-month">
        <button
          type="button"
          aria-label="Previous month"
          disabled={!canGoBack}
          onClick={() => setCursor(addMonths(cursor, -1))}
        >
          ‹
        </button>
        <strong aria-live="polite">
          {first.toLocaleDateString(undefined, {
            month: "long",
            year: "numeric",
          })}
        </strong>
        <button
          type="button"
          aria-label="Next month"
          onClick={() => setCursor(addMonths(cursor, 1))}
        >
          ›
        </button>
      </div>
      <div className="task-date-grid" role="grid" aria-label="Days">
        {names.map((name, index) => (
          <span key={index} className="task-date-weekday" aria-hidden="true">
            {name}
          </span>
        ))}
        {days.map((day) => {
          const chosen = !!value && sameDay(day, value);
          const isCursor = sameDay(day, cursor);
          return (
            <button
              key={day.getTime()}
              type="button"
              role="gridcell"
              className={[
                day.getMonth() !== first.getMonth() && "outside",
                sameDay(day, today) && "today",
                chosen && "chosen",
              ]
                .filter(Boolean)
                .join(" ")}
              aria-selected={chosen}
              aria-label={day.toLocaleDateString(undefined, {
                dateStyle: "full",
              })}
              disabled={day < today}
              data-cursor={isCursor}
              tabIndex={isCursor ? 0 : -1}
              onClick={() => pick(day)}
              onKeyDown={dayKey}
            >
              {day.getDate()}
            </button>
          );
        })}
      </div>
      <div className="task-date-time">
        <span>Time</span>
        <Select
          aria-label="Hour"
          value={time.getHours()}
          onChange={(event) =>
            setTime(Number(event.target.value), time.getMinutes())
          }
        >
          {Array.from({ length: 24 }, (_, hour) => (
            <option key={hour} value={hour}>
              {two(hour)}
            </option>
          ))}
        </Select>
        <span aria-hidden="true">:</span>
        <Select
          aria-label="Minute"
          value={time.getMinutes()}
          onChange={(event) =>
            setTime(time.getHours(), Number(event.target.value))
          }
        >
          {Array.from({ length: 60 }, (_, minute) => (
            <option key={minute} value={minute}>
              {two(minute)}
            </option>
          ))}
        </Select>
      </div>
      {past && (
        <p className="tasks-error" role="alert">
          This time has passed.
        </p>
      )}
      <div className="task-date-actions">
        <button
          type="button"
          onClick={() => {
            onChange(null);
            onClose(true);
          }}
        >
          Clear
        </button>
        <button type="button" onClick={() => onClose(true)}>
          Done
        </button>
      </div>
    </div>
  );
}

const two = (value: number) => String(value).padStart(2, "0");

/** The value of a `datetime-local` field for a time: local, to the minute. */
export function localValue(date: Date) {
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}T${two(date.getHours())}:${two(date.getMinutes())}`;
}
function parseLocal(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!match) return null;
  const [, year, month, day, hours, minutes] = match.map(Number);
  return new Date(year, month - 1, day, hours, minutes);
}
const startOfDay = (date: Date) =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate());
const addDays = (date: Date, days: number) =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
function addMonths(date: Date, months: number) {
  const month = new Date(date.getFullYear(), date.getMonth() + months, 1);
  const last = new Date(month.getFullYear(), month.getMonth() + 1, 0);
  month.setDate(Math.min(date.getDate(), last.getDate()));
  return month;
}
/** Monday first, as ISO weeks. */
const weekday = (date: Date) => (date.getDay() + 6) % 7;
const sameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() &&
  a.getMonth() === b.getMonth() &&
  a.getDate() === b.getDate();
function nextHour() {
  const date = new Date();
  date.setHours(date.getHours() + 1, 0, 0, 0);
  return date;
}
const shortText = (date: Date) =>
  date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const longText = (date: Date) =>
  date.toLocaleString(undefined, { dateStyle: "full", timeStyle: "short" });

function CalendarIcon() {
  return (
    <svg
      className="icon"
      width="14"
      height="14"
      viewBox="0 0 16 16"
      aria-hidden="true"
    >
      <rect
        x="2"
        y="3"
        width="12"
        height="11"
        rx="1.5"
        fill="none"
        stroke="currentColor"
      />
      <path d="M2 6.5h12M5 1.5v3M11 1.5v3" stroke="currentColor" />
    </svg>
  );
}
