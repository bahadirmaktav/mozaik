/**
 * The parts of VS Code's find widget that the IDE terminal's and the Markdown preview's Find
 * share (the editors' widget is CodeMirror's panel, styled the same through `cm-find`).
 */
const PATHS = {
  up: "M8 12V4M4 8l4-4 4 4",
  down: "M8 4v8M4 8l4 4 4-4",
  close: "M4 4l8 8M12 4l-8 8",
};
const Icon = ({ name }: { name: keyof typeof PATHS }) => (
  <svg viewBox="0 0 16 16" aria-hidden="true">
    <path d={PATHS[name]} />
  </svg>
);

export function FindToggle({
  label,
  text,
  on,
  className,
  onClick,
}: {
  label: string;
  text: string;
  on: boolean;
  className?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={className ? `cm-find-toggle ${className}` : "cm-find-toggle"}
      title={label}
      aria-label={label.replace(/ \(.*\)$/, "")}
      aria-pressed={on}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
    >
      {text}
    </button>
  );
}
export function FindAction({
  label,
  icon,
  onClick,
}: {
  label: string;
  icon: keyof typeof PATHS;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="cm-find-action"
      title={label}
      aria-label={label.replace(/ \(.*\)$/, "")}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
    >
      <Icon name={icon} />
    </button>
  );
}
