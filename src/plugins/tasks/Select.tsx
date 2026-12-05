import type { ComponentProps } from "react";

/**
 * A select with the Branch field's ▾ at its right instead of the WebView's own arrow, so the
 * Tasks forms' lists all look alike. The arrow is drawn over the select and lets clicks through.
 */
export function Select({ className, ...props }: ComponentProps<"select">) {
  return (
    <span className={`select-field${className ? ` ${className}` : ""}`}>
      <select {...props} />
      <span className="select-field-arrow" aria-hidden="true">
        ▾
      </span>
    </span>
  );
}
