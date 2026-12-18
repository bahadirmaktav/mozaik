import { expect, it } from "vitest";
import {
  createSession,
  renameSession,
  reportedFolder,
  sessionTitle,
  setSessionFolder,
} from "./sessions";

it("reads the folder a shell reports", () => {
  expect(reportedFolder('"C:\\Work\\my app"')).toBe("C:\\Work\\my app");
  expect(reportedFolder("file://host/home/me/a%20b")).toBe("/home/me/a b");
  expect(reportedFolder("file:///C:/Work")).toBe("C:/Work");
  expect(reportedFolder("50")).toBeNull();
  expect(reportedFolder("file:///%E0%A4%A")).toBeNull();
});

it("names a tab by the shell's folder until the user names it", () => {
  const id = createSession();
  expect(sessionTitle(id)).toBe("Terminal");
  setSessionFolder(id, '"C:\\Work\\api"');
  expect(sessionTitle(id)).toBe("api");
  setSessionFolder(id, '"C:\\"');
  expect(sessionTitle(id)).toBe("C:");
  renameSession(id, "Build");
  setSessionFolder(id, "/home/me/web/");
  expect(sessionTitle(id)).toBe("Build");
  renameSession(id, " ");
  expect(sessionTitle(id)).toBe("web");
  // A coding agent keeps its own name.
  const agent = createSession(null, null, null, null, "claude");
  setSessionFolder(agent, "/home/me/web");
  expect(sessionTitle(agent)).toBe("Terminal");
});
