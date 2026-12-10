# todo

## ideas
- **live strip at the top of the page** (counts only, never message text). "312 messages in the last hour" and the few busiest channels right now, linked. the thread suggested a firesky-style stream, but public channels are only public to members and a lot of them are teenagers, so no message text on an open website. needs a small always-on listener (like music-stalker) that watches message events and pushes counts to the worker (a durable object, same as vibetime). a bot only sees channels it's in, so cover the few hundred busiest ones, not all 36k. `#library` already shows the most active channels in slack, link it
- **nemo**: the only nemo api route i can confirm is `GET /api/v1/channels/{channel}/managers/{user}` -> `{is_manager}` (what `publicize` uses, bearer `nemo_live_` key, channel manager scope). i found no analytics route: the `/channels` analytics page is login-only and unauthenticated probes 404 even on the route that exists, so that proves nothing. two uses if we get a key:
  - activity: ask the nemo owner if there's a read endpoint for per-channel message counts / top channels. if there is, swap it in for `index/activity.mjs` and drop the own history counting
  - managers: built (`nemo.mjs`), untested against the real api. the `/managers` list route is a guess, only `/managers/{user}` is confirmed. needs a key to try
- show something for `elsewhere` results besides a bare name and member count, and a few near matches when there are only one or two hits

## to do before it's really live
- make an app-level token for the app (`xapp-…`, `connections:write`) and run `lifecycle.mjs serve` (the app is already reinstalled with `im:write`, socket mode and interactivity)
- run the creator check-in for real once (dm, both buttons, bring it back) and see if the bot can unarchive on its own or needs `SLACK_ADMIN_TOKEN`
- real hca login test, signed in on a fresh browser
- schedule `index/activity.mjs` and `index/build.mjs --refresh` plus a redeploy so the page doesn't go stale
- `all-channels.json` was committed to this public repo before it moved behind the login. it's untracked now but still in the history. rewrite the history if that matters

## policy stuff from the thread (not mine to build)
- idv, limits on new channels, a personal channel profile field
- if the creator cant be dm'd (left, deactivated, or a bot) the archive notice never goes out, so nobody gets a bring-it-back button. the channel message still says who archived it. maybe fall back to the managers, or post a restore button in #general-ish admin channel
