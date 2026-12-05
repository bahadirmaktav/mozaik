import { Dialog } from "./Dialog";

/** About Mozaik: what the app is and which version runs, opened from the window's mark. */
export function AboutDialog({ onClose }: { onClose: () => void }) {
  return (
    <Dialog title="About Mozaik" onCancel={onClose}>
      <div className="about">
        <img
          src="/mozaik.svg"
          alt=""
          className="about-logo"
          draggable={false}
        />
        <div>
          <div className="about-name">Mozaik</div>
          <div className="about-version">Version {__APP_VERSION__}</div>
        </div>
      </div>
      <p className="about-text">
        An offline, minimalist desktop workspace for Windows and Linux Wayland.
      </p>
      <dl className="about-facts">
        <dt>Built with</dt>
        <dd>Tauri 2, Rust, React and CodeMirror 6</dd>
        <dt>License</dt>
        <dd>GPL-3.0-or-later</dd>
      </dl>
      <div className="dialog-actions">
        <button data-autofocus onClick={onClose}>
          Close
        </button>
      </div>
    </Dialog>
  );
}
