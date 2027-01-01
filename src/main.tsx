import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { CopySelection } from "./components/CopySelection";
import { initializeTaskAgentEvents } from "./plugins/tasks/agentSessions";

// The WebView's own menu (Back, Save as, Print…) never appears; tools open their own menus.
document.addEventListener("contextmenu", (event) => event.preventDefault());
initializeTaskAgentEvents();

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
    <CopySelection />
  </React.StrictMode>,
);
