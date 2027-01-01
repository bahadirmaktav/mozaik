# Native checks: Agent

Needs Claude Code, Codex and OpenCode installed and logged in. These use the accounts' limits.

85. Add **Agent** and start a Claude session in a Git folder. Before any message the ring shows the
    context and the limits, the plug the number of connected MCP servers, the model its version, and the
    folder its branch. Opening the ring twice does not change the limits.
86. Ask for a small change to a file: the permission shows, **Allow** writes the file, and the
    answer's table and code show. Ask for something long and press Escape: it stops.
    The steps between two answers are one line that counts them, MCP calls by server; it opens with a click,
    and Alt+O opens and closes all with their output while the text being read keeps its place.
    Alt+Up and Alt+Down go between your messages, also during an answer.
87. Paste a screenshot with Ctrl+V and ask what it shows.
88. `/mcp` opens the servers; turn one off and on, and compare with `claude`'s own `/mcp`.
89. Pick another model, then one under **More models**, and send a message with each.
90. With two Claude profiles: each shows its account; log one out (two presses) and in again through
    the browser. A session of the second profile, written to, comes back in that profile after
    Mozaik is closed and opened.
91. Close Mozaik with sessions of all three agents open: those written to come back, and a message
    continues each. One never written to does not come back.
92. From a folder's **Conversations** open, rename and remove one; Claude's is in the Recycle Bin.
93. Send a message to Codex and to OpenCode, each with a permission allowed.
94. **IDE: Open in Agent…** opens the project's folder with the agent picked, with the Agent closed and
    with it open in another window. **Open in IDE** on a folder's row opens an IDE window.
95. Switch the branch in a terminal and come back to the Agent's window: the list shows the new one.
96. Close the Agent and then Mozaik during an answer: no `claude`, `codex` or `opencode` process that
    Mozaik started is left.
