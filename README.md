# channel-reaper
Dry-run by default. `SLACK_TOKEN=<token> node reaper.mjs --team T... [--apply]`

- No real messages in 18 months (`--months N`) => rename to `zzz-<name>` and archive.
- Barely used (<10 msgs and <3 active days) => renamed `zzz-<name>` and archived. Deleted only with `--allow-delete`.
- Flags: `--apply`, `--only <prefix>`, `--include-new`, `--months N`, `--join`, `--allow-delete`.
- The bot can only read channels it is a member of. Dry runs don't join anything (those channels show as skipped); pass `--join` to let a dry run join and read them. `--apply` always joins, and leaves again if a channel turns out to be active.
- If a rename fails, that channel is skipped rather than archived under its old name.
- Tested live in a sandbox workspace: rename to `zzz-<name>` + archive works; `--allow-delete` also tested: it calls `admin.conversations.delete`, so set `SLACK_ADMIN_TOKEN` to an org admin user token (scope `admin.conversations:write`); the bot token does the reading.
- Token scopes: channels:read, channels:history, channels:manage (+ admin.conversations:write for delete). App manifest: `manifest.json`.

# index/ — The Singular Index of Slack
Live at https://vs.izie.top/atetherecords

A plain static page of channels, grouped by how people actually use Slack (YSWS first, then personal/community, then a few global ones).

- `channels.json` is the list; `template.html` is the page; `node index/build.mjs` writes `index/index.html`.
- `SLACK_TOKEN=... node index/build.mjs --refresh` re-resolves channel IDs and member counts (read-only `conversations.list`) and drops archived/renamed channels.
- Member counts are only a rough proxy for activity.
