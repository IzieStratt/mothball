# channel-reaper
Dry-run by default. `SLACK_TOKEN=<token> node reaper.mjs --team T... [--apply]`

- No real messages in 18 months (`--months N`) => rename to `zzz-<name>` and archive.
- Barely used (<10 msgs and <3 active days) => renamed `zzz-<name>` and archived. Deleted only with `--allow-delete`.
- Flags: `--only <prefix>`, `--include-new`, `--apply`.
- Token scopes: channels:read, channels:history, channels:manage (+ admin.conversations:write for delete). App manifest: `manifest.json`.

# index/ — The Singular Index of Slack
A plain static page of channels, grouped by how people actually use Slack (YSWS first, then personal/community, then a few global ones).

- `channels.json` is the list; `template.html` is the page; `node index/build.mjs` writes `index/index.html`.
- `SLACK_TOKEN=... node index/build.mjs --refresh` re-resolves channel IDs and member counts (read-only `conversations.list`) and drops archived/renamed channels.
- Member counts are only a rough proxy for activity.
