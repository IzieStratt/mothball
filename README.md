# mothball

keeps a big slack findable. a bot that archives dead channels, and a page that lists the ones worth joining: https://vs.izie.top/mothball

## USAGE
three little things, all dry runs until you say `--apply`:

- `node mothball.mjs --team T…` renames dead channels `zzz-<name>` and archives them (nothing gets deleted)
- `node lifecycle.mjs --team T…` dms a channel's creator a month in with two buttons. keep it, or archive it (same `zzz-`). no answer in a week and it gets archived
- `node index/build.mjs` rebuilds the page

```sh
SLACK_TOKEN=xoxb-… node mothball.mjs --team T0123456            # look first
SLACK_TOKEN=xoxb-… node mothball.mjs --team T0123456 --apply
```

## who made dis?
https://izie.top did. the check-in idea is jolly sahil's, from the #eps-conduit thread

## mothball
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
| `--notify` | off | dm each creator that it got archived, with a bring-it-back button (the `serve` listener answers it, state in `lifecycle-state.json`) |

deleting calls `admin.conversations.delete`, so set `SLACK_ADMIN_TOKEN` to an org admin's user token (`admin.conversations:write`). the bot token still does the reading. `--team` is needed for org-level tokens on enterprise grid.

## creator check-in
`lifecycle.mjs` finds channels 30-44 days old (so it never touches the old backlog, thats mothball's job) and posts in the channel itself, pinging the creator and the channel managers, with two buttons: `:yesyes: keep it` and `:no-no: archive it`. when someone presses one the message is edited to say who did it. posting restrictions dont stop a bot, so it posts there either way. only if the post fails does it group-dm the creator and managers instead.

- keep leaves it alone. archive renames it `zzz-<name>` and archives it right away. no click for 7 days (`--grace N`) does the same
- the creator or a channel manager can press them. managers come from nemo (`NEMO_API_URL` + `NEMO_API_KEY`, a `nemo_live_` key from nemo.hackclub.com/settings/keys, see `nemo.mjs`). no nemo and its just the creator. if the rename fails it leaves the channel alone
- every archive notice has a `:neocat: bring it back` button. the creator or a manager presses it, the channel is announced as back (with who did it), and its unarchived with its old name, no admin needed. the bot tries `conversations.unarchive` first and falls back to `admin.conversations.unarchive` if `SLACK_ADMIN_TOKEN` is set for the listener (slack may not let a bot do it alone)
- if they never answer but the channel had 20+ real messages in 14 days it stays (`--keep-active 0` turns that off)
- state lives in `lifecycle-state.json`
- buttons need a listener: `SLACK_TOKEN=xoxb-… SLACK_APP_TOKEN=xapp-… node lifecycle.mjs serve`. it uses socket mode (no deps, no public url) and does a pass every hour. if you dont want a listener, run `node lifecycle.mjs --apply` daily from cron and the unanswered ones still get archived, people just cant press anything
- needs `im:write` and socket mode + interactivity (all in `manifest.json`, reinstall the app to pick them up) and an app-level token (`xapp-…`, `connections:write`)
- tested against a mock api (`node --test test/`), not run live yet

## setup
1. create the app from `manifest.json` (`slack install`, or api.slack.com → from manifest)
2. copy the bot token (`xoxb-…`) from oauth & permissions
3. set env vars:
   - `SLACK_TOKEN`: the bot token
   - `SLACK_APP_TOKEN`: app-level token (`xapp-…`, `connections:write`), only for `lifecycle.mjs serve`
   - `SLACK_ADMIN_TOKEN`: for `--allow-delete` and unarchiving when the bot cant
   - `NEMO_API_URL` + `NEMO_API_KEY`: optional, finds channel managers
4. dry run, then `--apply`

## the index
a plain static page. grouped by how people actually use the slack: find a ysws, stick to its channel, drift into personal channels later.

- **running programs** come from the hack club events api (`hackclub.com/api/v1/events`), same as hackclub.com/programs, so ended ones drop off on their own. the page refetches them on load, the build bakes in a snapshot for no-js
- **links** are `hackclub.slack.com/app_redirect?channel=NAME`. no ids needed, you just have to be signed in
- **search** is multi-word, ranked, forgives small typos. `/` focuses it, `Enter` opens the top hit, `?q=` makes a link to a search. searching every public channel (10+ members) needs a hack club auth login: that list isnt in this repo and isnt a public file, the vs.izie.top worker only hands it to someone signed in (see `personal-site/src/mothball`)
- **where people are talking** is weekly human message counts per channel

| command | what |
| --- | --- |
| `node index/build.mjs` | rebuild `index/index.html` |
| `SLACK_TOKEN=… node index/build.mjs --refresh` | also rebuild `all-channels.json` (gitignored, it goes in the worker not the repo) |
| `SLACK_TOKEN=… node index/activity.mjs` | refresh `activity.json` (top 400 channels + every program channel) |

`index/channels.json` has the few hand-written sections. counts are rough: they show where people are, not whether it's any good.

## license
MIT
