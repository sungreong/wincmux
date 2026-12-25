---
name: wincmux-mode
description: Use WinCMux MCP to discover available tool groups, check live workspace and window ownership, operate terminals and verify results from Codex, Claude or Cursor.
---

# WinCMux MCP

Use `wincmux_mode` for every operation. The group is explicit per request. Never infer it from a previous agent or pane. Read the live registry, since the user can disable a group or a tool while a client is connected.

1. Send `{"mode":"groups"}`. Select an enabled group with available tools.
2. Send `{"mode":"tools","group":"windows"}` for the chosen group. Check `enabled` and `read_only`.
3. Send `{"mode":"describe","group":"windows","tool":"list_windows"}`. Check required arguments, defaults and effects.
4. Send `{"mode":"run","group":"windows","tool":"list_windows","arguments":{}}`. Put tool inputs inside `arguments`, including any inner `mode`.
5. Verify the result with a fresh read. On a settings change, reconnect, stale ID or partial failure, use `{"mode":"refresh"}`, then repeat discovery for the affected group. Check actual state before retrying a write. Never bypass a disabled tool or silently repeat input.

Inside a newly approved WinCMux pane on SSH, local Docker or Docker over SSH running Claude Code or Codex with the temporary `wincmux-session-<id>` server, use only its wincmux_mode. Discover groups → tools → describe → run. The preview defaults to status, help and list_terminals, subject to settings. Pass empty arguments. Do not supply scope, local paths or target IDs. Check status for the current agent and environment flags. Both ssh and docker are true for Docker over SSH. The returned pane value is a session alias. Stop when the connection or grant ends. Never switch to the desktop server to bypass a restriction.

Only when the user requests a new shell and the panel has a one-time grant, discover terminals → start_terminal with groups, tools, describe. Run once with empty arguments to open a shell beside the agent in the same active group and folder. Never supply commands or targets. Refresh and discover system → status to check shell_start. A created result confirms the pane. If unconfirmed or interrupted, inspect the workspace and never retry automatically. The shell receives no MCP grant.

From the Windows desktop server, for local, SSH or Docker targets, discover `terminals` and run `list_terminals` with `{"scope":"all"}`. Match workspace_id, pane_id and session_id from the same row. Use window_id from list_windows for detached sessions. Recheck after moving, closing or reconnecting. A window number or title is for display only.

Create with mode empty, new, pane or group. For pane, supply both pane_id and session_id and the correct group_name. Move only within one workspace. Close returns panes by default. For close_windows pass the reviewed window_ids and workspace_id and verify each result. Closing a terminal ends its process and needs explicit intent. Do not send commands, prompts or file content to a discovery operation.

Use terminal_input for immediate input only. For a busy agent use queue_followup as appropriate. Treat remote inventory as read-only. Keep credentials and terminal text out of logs. If the entry is unavailable, report the server version and request a client reconnect after the update.
