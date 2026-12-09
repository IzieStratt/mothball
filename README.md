# ate-the-records

keeps a big slack findable. a bot that archives dead channels, and a page that lists the ones worth joining: https://vs.izie.top/atetherecords

## USAGE
three little things, all dry runs until you say `--apply`:

- `node reaper.mjs --team T…` renames dead channels `zzz-<name>` and archives them (nothing gets deleted)
- `node lifecycle.mjs --team T…` dms a channel's creator a month in. react :yesyes: to keep it, :no-no: or silence and it gets the same `zzz-` + archive
- `node index/build.mjs` rebuilds the page

```sh
SLACK_TOKEN=xoxb-… node reaper.mjs --team T0123456            # look first
SLACK_TOKEN=xoxb-… node reaper.mjs --team T0123456 --apply
```

## who made dis?
https://izie.top did. the check-in idea is jolly sahil's, from the #eps-conduit thread

## reaper
- **dead** = no real messages in 18 months (`--months N`). joins/leaves don't count
- **barely used** (under 10 messages on under 3 days) gets archived like the rest. it only gets deleted with `--allow-delete`
- skips `#general`, and anything newer than the window unless you pass `--include-new`
- a failed rename skips that channel, it never gets archived under its old name
- bots can only read channels they're in, so dry runs skip those. `--join` lets a dry run join and look, `--apply` always joins (and leaves again if the channel is alive)

| flag | default | what |
| --- | --- | --- |
| `--apply` | off | actually do it |
| `--months N` | `18` | how long quiet counts as dead |
| `--only <prefix>` | none | only channels starting with this |
| `--include-new` | off | also look at channels inside the window |
| `--join` | off | join channels so a dry run can read them |
| `--allow-delete` | off | delete barely-used ones instead |

deleting calls `admin.conversations.delete`, so set `SLACK_ADMIN_TOKEN` to an org admin's user token (`admin.conversations:write`). the bot token still does the reading. `--team` is needed for org-level tokens on enterprise grid.

## creator check-in
`lifecycle.mjs` finds channels 30-44 days old (so it never touches the old backlog, that's the reaper's job) and dms the creator. no server needed: it reads their reaction on the dm next run, so just run it daily.

- `:yesyes:` keeps it. `:no-no:`, or no answer for 7 days (`--grace N`), archives it. plain ✅ and ❌ work too, and `--yes-emoji` / `--no-emoji` swap the pair. if someone adds both, the no wins
- if they never answer but the channel had 20+ real messages in 14 days it stays (`--keep-active 0` turns that off)
- state lives in `lifecycle-state.json`
- needs `im:write`, `im:history`, `reactions:read` (they're in `manifest.json`, reinstall the app to pick them up)
- tested against a mock api (`node --test test/`), not run live yet

## setup
1. create the app from `manifest.json` (`slack install`, or api.slack.com → from manifest)
2. copy the bot token (`xoxb-…`) from oauth & permissions
3. set env vars:
   - `SLACK_TOKEN`: the bot token
   - `SLACK_ADMIN_TOKEN`: only for `--allow-delete`
4. dry run, then `--apply`

## the index
a plain static page. grouped by how people actually use the slack: find a ysws, stick to its channel, drift into personal channels later.

- **running programs** come from the hack club events api (`hackclub.com/api/v1/events`), same as hackclub.com/programs, so ended ones drop off on their own. the page refetches them on load, the build bakes in a snapshot for no-js
- **links** are `hackclub.slack.com/app_redirect?channel=NAME`. no ids needed, you just have to be signed in
- **search** is multi-word, ranked, forgives small typos, and covers every public channel with 10+ members. `/` focuses it, `Enter` opens the top hit, `?q=` makes a link to a search
- **where people are talking** is weekly human message counts per channel

| command | what |
| --- | --- |
| `node index/build.mjs` | rebuild `index/index.html` |
| `SLACK_TOKEN=… node index/build.mjs --refresh` | also rebuild `all-channels.json` |
| `SLACK_TOKEN=… node index/activity.mjs` | refresh `activity.json` (top 400 channels + every program channel) |

`index/channels.json` has the few hand-written sections. counts are rough: they show where people are, not whether it's any good.

## license
MIT
