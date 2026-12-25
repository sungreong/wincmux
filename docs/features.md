# Features

| Area | WinCMux capabilities |
|---|---|
| Workspaces | Create, describe, pin, reorder, and inspect Git status |
| Panes and groups | Split, resize, focus, move, swap, hide, and reattach terminals |
| Terminal | Windows ConPTY, UTF-8 output, scrollback, clipboard shortcuts, and wrapped URL copy |
| SSH and Docker | Import Windows SSH aliases or enter a host manually. Open running containers in separate tabs and view files or Git changes in the selected folder |
| Korean input | WebView2 text editor with IME composition handling and draft insertion |
| Session history | Reopen recorded commands and resume detected Codex and Claude conversations |
| Agent status | Explicit OSC 7501 reports take priority over text detection; pane badges show approval needs, work, unacknowledged results, acknowledgement, errors, and uncertainty; workspace summaries count attention and activity |
| Notifications | Detect input requests, completions, and usage limits in local, SSH, and Docker workspaces. Open the associated live pane from an alert |
| Agent assets | Inspect supported workspace configuration and edit allowlisted text instructions |
| Input assets | Save and reuse text snippets and clipboard or imported images |
| Integrations | Open the workspace in Explorer or VS Code and use the local JSON-RPC bridge |

## Team view and accounts

| View | What it shows |
|---|---|
| All tasks | Current activity and latest replies across workspaces, with workspace tags and links to the source pane. |
| Workspace cards | Open terminal count, working sessions, current completions and unread results. Filter by tool or status to see matching workspaces and their matching task counts. Expand a group for its members. |
| Remote team view | Jump to the original pane in a connected SSH, Docker or Docker-over-SSH window. Return to team view to see its latest result. |
| Files and Git | Focus the tree on a folder, remove search conditions individually, expand image previews, or inspect staged and working-tree changes separately. |
| Completed task history | Earlier completed turns, including prior results from the same pane. |
| Accounts | Register named Claude Code and Codex profiles individually or in bulk. Query each signed-in account for its usage windows and reset times. |
| MCP | `wincmux_list_terminals` returns `summary.open`, `summary.working` and `summary.completed` for local workspaces. Unread results belong to the viewer window. |

## Focus windows and agent workflows (0.2.310)

| Task | How it works |
|---|---|
| Keep work visible | Move a pane or group into a separate window and return it without restarting the session. |
| Review files | Search, preview and edit files. Check the Git diff and resolve changes made on disk before saving. |
| Prepare a prompt | Detach the editor, add selected output or code to a draft, and review it before sending. |
| Choose an agent | Launch Claude Code, Codex or Cursor. The built-in Gemini CLI launcher is temporarily disabled. Usage reporting depends on the provider. |
| Find code | Use the [CodeGraph guide in Korean](../bridge/mcp/guide.ko.md#코드-검색) to look up definitions and callers in a CodeGraph-enabled project. |
| Use remote MCP | Grant Claude Code or Codex temporary, pane-scoped access on SSH or Docker. The default grant is read-only. |

## Terminal shortcuts

| Shortcut | Action |
|---|---|
| Ctrl+Alt+Enter | Open the prompt editor |
| Ctrl+Enter | Submit the draft when ready or queue it while the agent is working |
| Ctrl+Alt+Q | Close the focused pane |
| Ctrl+C | Copy selected terminal text or send an interrupt without a selection |
| Ctrl+Shift+C | Copy selected terminal text |
| Ctrl+/ | Show keyboard shortcuts |

## Agent result acknowledgement

A completed result stays marked **완료 · 미확인** until you select its pane with terminal focus or click its status badge while the app has focus. Completion arriving in an already selected pane remains unacknowledged until that action. Background layout refreshes do not acknowledge results. Approval requests stay blocked until the program reports progress or the text detector observes a new submitted turn. Hover over the badge for detection source and reason. Output silence alone does not mean completion.

Programs can explicitly report status with OSC 7501; programs that do not report it continue using text detection. No changes to agent configuration are installed automatically. Live states reset with terminal processes; notifications retain their existing persistence.

## Background work (0.2.0)

Choose **Close window** from the main window's exit dialog to keep local Windows shells and hidden panes running. Open WinCMux again to reconnect. The Windows tray can reopen WinCMux or end local work after confirmation. A core with no screen, terminals, or pending reminders exits after 30 seconds. SSH and Docker terminal connections are managed by their workspace windows.

Approvals and completions still produce Windows notifications without WebView2. Clicking a notification opens its workspace and restores a hidden terminal when needed. Reconnecting does not acknowledge unread results. A disconnected screen blocks input until it reconnects; uncertain writes are not automatically repeated.

The installer and uninstaller refuse to proceed while terminals are alive. Finish the jobs and close their shells, or explicitly end all work, before updating/removing WinCMux. Sleep and network loss do not replace the runtime, but Windows restart/logoff and core crashes end its processes. Resume recorded agent conversations manually after a fresh core starts.
## Team activity and account commands (0.2.177)

Team view shows a short extract from each agent's latest reply. Click the extract to expand the recorded text. A local Claude or Codex row with a conversation ID also offers a desktop action. Remote rows continue the conversation in the originating environment's CLI.

In the account manager's all-accounts view, register a custom agent by giving it an account label and an executable with arguments as a JSON string array. Supply a separate usage command if the agent exposes quota data. The command runs in the selected environment and should print JSON such as `{"windows":[{"name":"weekly","percent":37,"reset":"2026-12-10T12:00:00Z"}]}`. Reset times may also be Unix seconds. Configure credentials through the agent itself. Save distinct entries for accounts with different launch arguments.

MCP clients can call `wincmux_list_terminals` with `{"scope":"all"}` for local and connected remote workspaces, or `{"scope":"remote"}` for SSH and Docker only. Remote panes are read-only in this tool. Without a scope the tool lists local workspaces.
