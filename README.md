# WinCMux

![WinCMux — a Windows mascot and two AI agents at a terminal](assets/readme/wincmux.png)

**[Download for Windows x64](https://github.com/sungreong/wincmux/releases/latest)** · [Feature guide](docs/features.md) · [한국어](README.kr.md) · [Changelog](CHANGELOG.md) · [Windows builds](https://github.com/sungreong/wincmux/actions/workflows/windows-ci.yml)

WinCMux brings **terminals and coding agents into one Windows app**. Work on your PC, an SSH server, or a Docker container. Open Team view to see which tasks finished and which terminals need your input.

| I want to | Start here |
| --- | --- |
| Run agents, servers, and tests side by side | [Quick start](#quick-start) · [Windows and terminals](docs/features.md#windows-and-terminals) |
| Ask an agent about selected output or code | [Send a message](#send-a-message) |
| Catch up, review, or hand off work in one click | [Quick requests](docs/features.md#quick-requests-and-built-in-skills) |
| See which tasks finished or need approval | [Team view](#team-view) |
| Show an agent a screenshot | [Send images](#send-images) |
| Work on an SSH server or in Docker | [SSH and Docker](#ssh-and-docker) · [Accounts](docs/features.md#environments-and-accounts) |
| Review files, Git changes, or code callers | [Files and Git](#files-and-git) · [MCP and CodeGraph](#mcp) |
| Update without losing work | [Closing and updating](#closing-and-updating) |

Every feature, shortcut, and update note is in the **[feature guide](docs/features.md)**. Building from source? See [Development](#development).

## Quick start

1. Download and run the Windows x64 `-setup.exe` from the [latest public release](https://github.com/sungreong/wincmux/releases/latest). If you already use WinCMux, check the [update instructions](docs/features.md#closing-and-updating) first.
2. Choose **Add workspace** in the sidebar and select a project folder. Start PowerShell, Codex CLI, Claude Code, or Cursor in an empty pane.
3. Split the terminal. Try running a development server on the left and tests on the right. Each pane keeps its own session and draft.

![Atlas Web with a development server on the left and test results on the right](assets/readme/terminal-en.png)

*The split terminal above shows a sample project in 0.2.294.*

### Choose a launch tool

In 0.2.323, a spacious empty pane shows tool names alongside their icons. Select a tool to start it or use the adjacent arrow to choose an account. **Manage list** lets you reorder tools and change the default. Narrow split panes use icons to save space.

![An empty pane with tool and account choices, folder and Git shortcuts](assets/readme/launcher-en.png)

The desktop app runs without Node.js. Install and sign in to each agent CLI in the environment where you plan to use it. Open **Settings** to switch between English and Korean or adjust the terminal font size.

### Work across windows

- Choose **Move selected terminal to new window** to keep a running terminal visible on another monitor. Use **Move group to new window** to take the whole group with you.
- For longer prompts, choose **Move to floating input** in the message editor. Your draft stays with the pane when you dock the editor again.
- Select terminal output or code in the file viewer and add it to an agent’s draft. With several agents running, search the list by name, group, agent, or number. Existing text and attachments stay in place, and nothing is sent until you send it. [Selection details](docs/features.md#prompts-and-sending)

### Send a message

| Goal | Action |
| --- | --- |
| Send now or queue the next request | Press **Ctrl+Enter** in the editor. If the agent is busy, the message waits in that pane’s queue. |
| Edit the message in the terminal first | Choose **Insert only**, review the text, then press Enter. |
| Schedule a follow-up | Choose to send after the current task or when the agent is ready after a specified time. |
| Get a summary, review, or handoff | Open **Input options → Quick request**. |
| Return to a completed task or approval request | Open the bell in the toolbar or click the Windows notification. |

**Quick request example:** back from a meeting, choose **Task summary → Send request** in a Claude Code, Codex, or Cursor pane. The agent lists finished work and open decisions, and your half-written draft stays untouched. **Add to draft** instead appends the instructions so you can edit them first. [All six requests](docs/features.md#quick-requests-and-built-in-skills)

In a regular shell, **Ctrl+Enter** submits the command immediately. When agent hooks are connected, their completion signals take priority. [How WinCMux detects readiness](docs/agent-hooks.md)

## Team view

Use **All tasks** to scan work across projects. Choose **Workspace cards** and open a project to see its terminals by group.

![Team view with an API review waiting for input, a web task in progress, and completed tests](assets/readme/team-en.png)

The **one-, two-, and three-line icons** beside the tabs control how much each row shows. WinCMux remembers your selection.

| View | What you see |
| --- | --- |
| Brief | Terminal name and status on one line |
| Summary | A second line with the latest activity or reply |
| Detailed | Request, reply, tool, timestamps, and controls for history and messages |

![The same workspace switching from Brief to Summary to Detailed view](assets/readme/team-views-en.gif)

In Brief and Summary views, click a terminal name to open its activity and messages. Use the terminal icon on the right to jump back to the session. [Static screenshot of Summary view](assets/readme/summary-en.png)

## Send images

1. In the agent’s message editor, use **Attach images** to select one or more files, or paste a screenshot with **Ctrl+V**.
2. Click a thumbnail in the docked or floating editor and choose **Crop**, **Compress**, or **Draw on image**. **Save copy** replaces the attachment with your edit and keeps the original.
3. Add a question and press **Ctrl+Enter**. For example, “Which edge cases are missing from the tests I highlighted?”

![An annotated test report with a rectangle, arrow, and label in the image editor](assets/readme/markup-en.png)

**The × on a thumbnail detaches the image.** To remove the saved workspace copy, choose **Delete file** in the preview. Open **Input Assets** from the paperclip icon to reuse saved images and long text snippets.

<details>
<summary>Storage, file limits, batch compression, and shortcuts</summary>

- Attach PNG, JPEG, WebP, or GIF files up to 20 MiB each. WinCMux saves images under `.wincmux/input-assets/images/` in the target workspace with a date and time prefix. Long text goes in `.wincmux/input-assets/snippets/`.
- The CLI receives a path on the SSH server or inside the container and must be able to read the image. Removing a container also removes files outside persistent storage.
- In the **terminal itself**, Ctrl+V saves a clipboard image and inserts its path. **Ctrl+Shift+V** opens a preview first. If you edit there, **Apply** keeps the change pending until you save.
- Choose **Compress → All attachments** to resize several files together. Pick the original dimensions or scale both sides to 1/2, 1/3, 1/4, or 1/8. Choose WebP (90%, 80%, or 65%) or PNG. Halving both sides reduces pixel count by about 75%. Token usage depends on the model.
- Drag to draw with the pen, highlighter, shapes, or arrow. Click to place check marks, numbers, or text. Undo with Ctrl+Z and redo with Ctrl+Y. Edited copies are still images.

</details>

## SSH and Docker

| Where you work | How to open the project |
| --- | --- |
| Windows PC | Open a project folder in a local workspace. |
| SSH server | Choose **Remote SSH**. Select a Windows OpenSSH alias or enter the host, user, and port. Verify a new server’s fingerprint with its administrator before trusting it. |
| Local container | Choose **Local Docker**, select a running Linux container, then open its project folder. |
| Container on an SSH server | Connect over SSH, choose **Attach to Docker container**, then select the container and folder. The remote user needs Docker access and the container needs `sh`. |

<details>
<summary>Save a connection, install a CLI, or resume a conversation</summary>

- SSH aliases come from `%USERPROFILE%\.ssh\config`. Test a manual connection before saving it to Windows SSH. Save the project folder to reopen it on your next connection.
- Choose **+ Claude Code** or **+ Codex**. If the CLI is missing, review the installation command. **Install in shell** runs it on the selected server or in the selected container.
- Open conversation history to resume a saved conversation. Remote history discovery requires Python 3 in that environment.
- Press **Ctrl+Alt+P** to move a pane or **Ctrl+Alt+Q** to close it. Closing a Docker tab opened over SSH ends its attached terminals and leaves the container and SSH connection running.

</details>

## Files and Git

Open **File viewer** beside your terminal to search files and preview code, Markdown, and images. Use **Ctrl+F** to search the current file. The **Git** tab separates staged, unstaged, and untracked files.

<details>
<summary>See a TypeScript file beside a running server</summary>

![The file tree and routes.ts source code alongside the development server](assets/readme/files-en.png)

Use **Agent Assets** to find project instructions and configuration files and save changes to editable files.

</details>

## MCP

Use [wincmux_mode](bridge/mcp/README.md) to discover groups → tools → describe → run, then verify the result. Use refresh after changes. The table below lists compatible tool names.

Open **MCP** in the toolbar and copy the registration command into your MCP client’s setup. The local MCP server requires Node.js and a running WinCMux instance.

In projects with CodeGraph enabled, use `codegraph_lookup` in the `code_search` group to find definitions and callers. On SSH and Docker, you can grant Claude Code or Codex temporary MCP access for a single pane. [Start with MCP and troubleshooting](docs/features.md#start-with-mcp-on-ssh-and-docker) · [Remote MCP guide in Korean](bridge/mcp/guide.ko.md)

| Goal | Tool and arguments |
| --- | --- |
| List tools or see image upload examples | `wincmux_help({})` · `wincmux_help({"tool":"upload_images"})` |
| Read a skill by name | `wincmux_help({"skill_name":"demo"})` |
| Find local, SSH, and Docker terminals | `wincmux_list_terminals({"scope":"all"})` |
| Target a specific terminal | Pass `workspace_id`, `pane_id`, and `session_id` from the same terminal to `wincmux_upload_images`. |

The default action, `save`, stores the files. Use `insert` to enter the paths and a question or `submit` to queue delivery to a supported agent. General session controls and window capture are local. [MCP setup and tool reference](bridge/mcp/README.md)

## Closing and updating

- **Close window** keeps local shells, agents, and development servers running in the background. Reopen WinCMux to reconnect.
- **Fully quit** stops local terminals and their child processes. Save your work and fully quit before updating or uninstalling.
- SSH and Docker sessions belong to their workspace windows. Running processes do not survive a reboot or sign-out.
- WinCMux 0.2.323 uses database schema v27 and backs up older databases before migration. [Update checklist](docs/features.md#closing-and-updating)

## Development

On Windows, install Node.js 20 or later, Rust with the MSVC toolchain and rustfmt, Visual Studio C++ Build Tools, and WebView2.

```powershell
npm ci
npm run dev
```

Stop the development server. To match CI, run `where.exe node` and check that the system installation of Node.js 20 comes before any copy bundled with an agent.

```powershell
npm run lint
npm test
npm run test:mcp
npm run package:win
npm run test:ui
npm run test:runtime
npm run test:lifecycle
```

Find versioned installers, SHA-256 checksums, and `latest.json` in `artifacts/installers/`. The local database lives at `%APPDATA%\WinCMux-Tauri\wincmux.db`.

[Architecture](docs/architecture.md) · [Feature guide](docs/features.md) · [JSON-RPC](bridge/README.md) · [UI guide](UI-GUIDE.md) · [Background execution tests](docs/background-core-evaluation.md) · [Performance](docs/evaluation.md) · [References](docs/references.md)

[![A Windows mascot and two agents coding together in WinCMux. Click for a still image.](assets/readme/mascots.gif)](assets/readme/mascots.png)
