# WinCMux feature guide

[Getting started](../README.md) · [한국어](features.kr.md) · [0.2.323 update notes (Korean)](releases/0.2.323.md)

This guide describes WinCMux 0.2.323. For installation and first launch, see [Quick start](../README.md#quick-start).

| I want to | Go to |
| --- | --- |
| Watch a build log on another monitor | [Windows and terminals](#windows-and-terminals) |
| Ask an agent about a selected error | [Prompts and sending](#prompts-and-sending) |
| Give a remote agent MCP access | [Start with MCP on SSH and Docker](#start-with-mcp-on-ssh-and-docker) |
| Catch up on what happened while I was away | [Quick requests and built-in skills](#quick-requests-and-built-in-skills) |
| Find a terminal waiting for approval | [Team view and notifications](#team-view-and-notifications) |
| Review changed code and unsaved files | [Files and Git](#files-and-git) |
| Work on a server or in a container, or switch accounts | [Environments and accounts](#environments-and-accounts) |
| Find where a function is defined and called | [CodeGraph and MCP](#codegraph-and-mcp) |
| Keep work running or update WinCMux | [Closing and updating](#closing-and-updating) |

## Windows and terminals

Open a project folder as a workspace and split the terminal. For example, run a development server on the left and tests on the right. Group related terminals and pin the workspaces you use most.

- **Move selected terminal to new window** moves one running terminal into its own window. **Move group to new window** moves every terminal in the group.
- Returning a terminal to its original workspace keeps the session running.
- To move only the message editor, choose **Move to floating input**. Set the default in **Settings → Terminal → Input position**: **Below terminal**, **Floating input**, **Open as dialog**, or **Hide input**.

## Prompts and sending

1. Drag across the failing test output in the terminal, or select the relevant code in the file viewer.
2. Choose **Add selection to an agent draft** and pick a running agent in the same workspace.
3. The selection and its source details are appended to that agent’s draft. Existing text and attachments stay, and **nothing is sent automatically**.
4. Add what you want, such as “Find the conditions that cause this error. Don’t edit files.” Review the draft and press **Ctrl+Enter**.

When there are two or more targets, a search box appears above the list.

- Search by **terminal name, group, agent, or number**. With several words, only items containing all of them remain. Typing a list number shows only that item.
- Use the Up and Down arrows to move through the list, and Home or End to jump to either end. If exactly one result remains, press Enter in the search box to choose it.
- **Esc** clears the search. With an empty search, Esc closes the dialog.
- If the target closed or cannot accept input, nothing is added to its draft. You can still choose **Copy** to keep the selected text.

| Situation | What happens |
| --- | --- |
| Agent is working | **Ctrl+Enter** places the request in that terminal’s queue. |
| Regular shell | **Ctrl+Enter** runs the command immediately. To review it first, choose **Input options → Insert only**. |
| Send later | In **Schedule followup**, send after the current task or after a specified time. |
| Attach images | Paste into the editor, then crop, compress, or draw from the thumbnail. [Image storage and removal](../README.md#send-images) |

### Common shortcuts

| Shortcut | Action |
| --- | --- |
| Ctrl+Enter | Send the draft, or queue it while the agent is working |
| Ctrl+Alt+Enter | Open the terminal input |
| Ctrl+C | Copy the selection, or send an interrupt when nothing is selected |
| Ctrl+Shift+C | Copy selected text |
| Ctrl+Shift+V | Preview a clipboard image before pasting it into the terminal |
| Ctrl+F | Search the current file in the file viewer |
| Ctrl+Alt+P / Ctrl+Alt+Q | Move / close the focused pane |
| Ctrl+/ | Show all keyboard shortcuts |

## Quick requests and built-in skills

In a Claude Code, Codex, or Cursor editor, open **Input options** and choose **Quick request**. It sends a request to the current conversation without installing anything. It uses agent quota and does not collect other terminals’ conversations. Quick requests are not sent to a regular shell.

| Request | Use it when you want to |
| --- | --- |
| Task summary | See what the current conversation finished and what remains |
| Review progress | Compare the results so far with the original request |
| Prepare handoff | Write down progress and next steps for another session |
| Assess impact | Check the callers and environments a change affects |
| Verify work | Separate expected behavior from what was actually checked |
| Quick code search | Find where a symbol is defined or called in the project |

| Button | Result |
| --- | --- |
| Add to draft | Appends the instructions to your current draft. Edit them, then send them with your draft and attachments. In command mode, switch to message mode first. |
| Send request | Sends only the instructions as a separate request. Your draft and attachments stay as they are. |
| Send when ready | Appears while the agent is working. Queues the request, which covers the conversation up to when it runs. |

Verify work and Quick code search may run commands, subject to the CLI’s permission settings. If delivery is uncertain, choose **Check receipt** before sending again.

To reuse a request as a command, open **Workspace skills → Built-in skills**, pick an agent, and choose **Register shortcut**. Registration writes files into the project, and other environments sharing the folder can see them. Restart the agent if the command does not appear. [Full text of the six instructions](builtin-skills/README.md)

## Team view and notifications

In **Compact panes**, switch between cards and a table. **Needs attention** filters the list to blocked or failed work. In **Scheduled alerts**, use **Apply settings** for automatic detection and **Register alert** to schedule an individual alert.

- Use **All tasks** to follow progress and **Workspace cards** to browse terminals and groups by project. [Team view and display density](../README.md#team-view)
- With the app focused, select the terminal or click its status badge to acknowledge a completed result. Reopening the window alone does not mark it read.
- When approval is needed, open the original terminal from the notification and respond there. A pause in output does not mean the task finished. Hover over the status badge to see why WinCMux chose that status. [Agent hooks](agent-hooks.md)

## Files and Git

Open **File viewer** to preview code, Markdown, and images. The **Git** tab separates staged changes, working-tree changes, and untracked files. If a file changes on disk while you edit it, compare the latest file with your draft before saving.

Use **Agent Assets** to find project instructions and configuration files and save allowlisted files. To reuse images and long text, open **Input Assets** from the paperclip icon in the editor.

## Environments and accounts

| Environment | What to check |
| --- | --- |
| Windows | Open a local project folder and sign in to each CLI you plan to use. |
| SSH | Connect with an OpenSSH alias or a server address. The CLI and attached files must be reachable on the server. |
| Docker | Select a running Linux container and folder. Keep important work in persistent storage. |
| Docker over SSH | Connect over SSH first, then select a container on the server. The remote user needs Docker access. |

[Connections and resuming conversations](../README.md#ssh-and-docker) · [Account selection and usage (Korean)](account-selection/account-selection.md)

- Register named Claude Code, Codex, and Cursor profiles and set a workspace default. Usage windows and reset times vary by tool.
- Cursor usage was verified with a mock CLI and may not appear if a remote CLI formats its screen differently. The built-in Gemini CLI launcher has been disabled since 0.2.310 and remains disabled in 0.2.323.
- Register other agents in the all-accounts view. See [Custom agent accounts](#custom-agent-accounts).

## CodeGraph and MCP

Open **Settings → Management tools → CodeGraph**, or the CodeGraph button on a workspace, to check the environment and workspace path and prepare the index. After searching for a symbol, choose **Recheck status → Latest search by client** to see when each agent searched.

In an MCP client, use `wincmux_mode` in the order groups → tools → describe → run. `codegraph_lookup` in the `code_search` group returns definitions, callers, and impact. MCP never installs or enables CodeGraph. On SSH and Docker, you can grant [temporary pane-scoped access](#start-with-mcp-on-ssh-and-docker).

### Start with MCP on SSH and Docker

The **MCP** button in an SSH or Docker workspace starts Claude Code or Codex with temporary access scoped to that pane. Access is read-only by default and ends when the agent exits or the environment disconnects. This is a preview for trusted single-user Linux hosts with Python 3.8 or later.

If MCP cannot start, a notification explains why and what to do next.

| Message | What to do |
| --- | --- |
| No connection or open folder | Connect or open a folder, then select MCP again. |
| No running terminal, or it is still starting | Open a terminal with **+**, or wait until it is ready. |
| Container stopped or terminal connection lost | Start the container and open a terminal with **+**. Over SSH, disconnect and reconnect if it does not open. |
| Neither Claude Code nor Codex is available | Install and sign in to a CLI in that environment. |

Approval from **Allow once and start** covers only the connection, folder, group, and source terminal at that moment. If any of them changes after the dialog opens, the source terminal closes, or the chosen agent becomes unavailable, MCP does not start. Check the current target and select MCP again to approve it anew. Each approval starts one session. After MCP ends, start a new session to allow access again.

[CodeGraph setup (Korean)](code-search-candidates.ko.md) · [MCP examples and remote access (Korean)](../bridge/mcp/guide.ko.md) · [MCP tool reference](../bridge/mcp/README.md)

## Closing and updating

**Close window** keeps local shells and development servers running. Reopen WinCMux to reconnect. Input is blocked while the screen is disconnected. If you are unsure whether something was sent, check the terminal’s last output before sending it again.

Before updating:

- Save your files and choose **Fully quit**. The installer and uninstaller do not proceed while terminals are running.
- When opening an older database, WinCMux saves a `wincmux.pre-v27-*.bak` backup beside it before migrating to schema v27. To roll back, use a backup compatible with the older app.
- The installer is unsigned. If a matching `.sha256` file is available, compare it with the output of `Get-FileHash -Algorithm SHA256`.
- SSH and Docker connections belong to their workspace windows. Windows restart or sign-out ends running processes. Reopen conversations from history.

## Advanced reference

### Capabilities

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

### Team view details

| View | What it shows |
|---|---|
| All tasks | Current activity and latest replies across workspaces, with workspace tags and links to the source pane. |
| Workspace cards | Open terminal count, working sessions, current completions and unread results. Filter by tool or status to see matching workspaces and their matching task counts. Expand a group for its members. |
| Remote team view | Jump to the original pane in a connected SSH, Docker or Docker-over-SSH window. Return to team view to see its latest result. |
| Completed task history | Earlier completed turns, including prior results from the same pane. |

Team view shows a short extract from each agent's latest reply. Click the extract to expand the recorded text. A local Claude or Codex row with a conversation ID also offers a desktop action. Remote rows continue the conversation in the originating environment's CLI.

### Agent result acknowledgement

A completed result stays marked **완료 · 미확인** until you select its pane with terminal focus or click its status badge while the app has focus. Completion arriving in an already selected pane remains unacknowledged until that action. Background layout refreshes do not acknowledge results. Approval requests stay blocked until the program reports progress or the text detector observes a new submitted turn. Hover over the badge for detection source and reason. Output silence alone does not mean completion.

Programs can explicitly report status with OSC 7501; programs that do not report it continue using text detection. No changes to agent configuration are installed automatically. Live states reset with terminal processes; notifications retain their existing persistence.

### Background work

Choose **Close window** from the main window's exit dialog to keep local Windows shells and hidden panes running. Open WinCMux again to reconnect. The Windows tray can reopen WinCMux or end local work after confirmation. A core with no screen, terminals, or pending reminders exits after 30 seconds. SSH and Docker terminal connections are managed by their workspace windows.

Approvals and completions still produce Windows notifications without WebView2. Clicking a notification opens its workspace and restores a hidden terminal when needed. Reconnecting does not acknowledge unread results. A disconnected screen blocks input until it reconnects; uncertain writes are not automatically repeated.

The installer and uninstaller refuse to proceed while terminals are alive. Finish the jobs and close their shells, or explicitly end all work, before updating or removing WinCMux. Sleep and network loss do not replace the runtime, but Windows restart/logoff and core crashes end its processes. Resume recorded agent conversations manually after a fresh core starts.

### Custom agent accounts

In the account manager's all-accounts view, register a custom agent by giving it an account label and an executable with arguments as a JSON string array. Supply a separate usage command if the agent exposes quota data. The command runs in the selected environment and should print JSON such as `{"windows":[{"name":"weekly","percent":37,"reset":"2026-12-10T12:00:00Z"}]}`. Reset times may also be Unix seconds. Configure credentials through the agent itself. Save distinct entries for accounts with different launch arguments.

### MCP terminal inventory

MCP clients can call `wincmux_list_terminals` with `{"scope":"all"}` for local and connected remote workspaces, or `{"scope":"remote"}` for SSH and Docker only. Remote panes are read-only in this tool. Without a scope the tool lists local workspaces. Local workspaces include `summary.open`, `summary.working` and `summary.completed`; unread results belong to the viewer window. Each pane also reports its detached `window_id` and `window_number`.
