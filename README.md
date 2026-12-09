# ate-the-records

Two small tools for keeping a big Slack findable: a bot that archives dead channels, and a plain page that lists the ones worth joining. Live at https://vs.izie.top/atetherecords.

## channel reaper

`reaper.mjs` finds public channels with no real messages in 18 months and renames them `zzz-<name>`, then archives them. It is a dry run unless you pass `--apply`.

- **Dead**: no real messages in the window. Joins, leaves and other system messages don't count.
- **Barely used**: fewer than 10 messages on fewer than 3 days. These are archived like the rest; they are only deleted with `--allow-delete`.
- **Skipped**: `#general`, and anything created inside the window (unless `--include-new`).
- **Failed renames** skip that channel instead of archiving it under its old name.
- **Joining**: a bot can only read channels it is in. Dry runs join nothing (those channels show as skipped); `--join` lets a dry run join and read them. `--apply` always joins, and leaves again if the channel turns out to be active.

### Setup

1. Create the app with `slack install` (the manifest is `manifest.json`), or paste it into api.slack.com → Create New App → From manifest.
2. Copy the bot token (`xoxb-*`) from OAuth & Permissions.
3. Run a dry run first:

   ```sh
   SLACK_TOKEN=xoxb-... node reaper.mjs --team T0123456
   ```

4. Apply it:

   ```sh
   SLACK_TOKEN=xoxb-... node reaper.mjs --team T0123456 --apply
   ```

`--team` is required for org-level tokens on Enterprise Grid.

### Flags

| Flag | Default | Purpose |
| --- | --- | --- |
| `--apply` | off | actually rename and archive |
| `--months N` | `18` | how long a channel must be quiet |
| `--only <prefix>` | none | only touch channels whose name starts with this |
| `--include-new` | off | also consider channels created inside the window |
| `--join` | off | join channels during a dry run so they can be read |
| `--allow-delete` | off | delete barely-used channels instead of archiving |

Deleting calls `admin.conversations.delete`, so set `SLACK_ADMIN_TOKEN` to an org admin user token with `admin.conversations:write`. The bot token still does the reading.

## the index

`index/` builds a static page of channels grouped by how people actually use the Slack: find a YSWS, stick to its channel, drift into personal and community channels. No JavaScript except a filter box.

- `channels.json` is the list, `template.html` is the page.
- `node index/build.mjs` writes `index/index.html`.
- `SLACK_TOKEN=... node index/build.mjs --refresh` re-resolves channel IDs and member counts with read-only `conversations.list`, and drops channels that were archived or renamed.

Member counts are only a rough stand-in for where people talk.

## license

MIT
