# Kiro Approval Chime 1.1
Install from VSIX and reload the trusted local Kiro window on macOS. Starts automatically. Run Approval Chime: Status to check the log path and detection count. Enable and Disable apply to this workspace. Choose Sound, Preview Sound and Restore Default Sound share one clip across workspaces.

This version reads newly appended lines in the current window's Kiro Logs.log locally every 400 ms. It plays the sound on acp.tool_approval.request, including nested requests. It sends nothing, saves no log data and never answers prompts. Requires info logging and the Kiro 1.7.43 log format. Updates may change that format. Earlier requests are skipped.

If you enabled 1.0, remove the old generated .kiro/hooks/approval-chime.json to prevent duplicate playback. This version writes no hooks.
