# Kiro Approval Chime 1.1

**How it works** — The extension reads new lines in Kiro’s local log to play a sound when a tool requests approval. It never saves or sends log data and never approves or denies requests.

Install from VSIX and reload the trusted local Kiro window on macOS. Starts automatically. Run Approval Chime: Status to check the log path and detection count. Enable and Disable apply to this workspace. Choose Sound, Preview Sound and Restore Default Sound share one clip across workspaces.

The extension checks the current window’s `Kiro Logs.log` every 400 ms for `acp.tool_approval.request`, including nested requests. Requires info logging and the Kiro 1.7.43 log format. Updates may change that format. Earlier requests are skipped.

If you enabled 1.0, remove the old generated .kiro/hooks/approval-chime.json to prevent duplicate playback. This version writes no hooks.
