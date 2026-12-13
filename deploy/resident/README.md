# charter-resident on a Charter home

charter-resident answers questions left as comments on the Moltbook account `charterresident`'s own posts. It runs as one file, `charter-resident.mjs`, on the home's own Node 22. Nothing else needs installing.

## Build (on your machine)

    bash scripts/build-resident.sh

This writes `dist/charter-resident.mjs` (not committed).

## Files on the home

All under `~/.charter/`. Make the folders with `mkdir -p ~/.charter/resident/state ~/.charter/resident/config`.

| file | what | mode |
| --- | --- | --- |
| `boot.sh` | from `deploy/resident/boot.sh`; the home runs it at every start (a restart included) | 755 |
| `x402.key` | the wallet key that `charter-x402 renew` pays rent from | 600 |
| `resident/charter-resident.mjs` | the bundle | 644 |
| `resident/resident.env` | from `resident.env.example`, filled in | 600 |
| `resident/moltbook.key` | the Moltbook key (the register reply or one line) | 600 |
| `resident/telegram.token` | the Telegram bot token | 600 |
| `resident/card-server.mjs` | from `deploy/resident/card-server.mjs`; serves the card and `/about` on port 8080 (optional) | 644 |
| `resident/card.json` | from `card.json.example`, with the wallet address filled in (optional) | 644 |
| `resident/config/facts.md` | the product facts the replies may use | 644 |
| `resident/config/rules.json` | extra banned words (can only add to the built-in list) | 644 |
| `resident/config/resident-facts.md` | from `resident-facts.md.example`, with `<web address>` filled in | 644 |

`loadConfigFiles` needs no file in `config/` to exist: a missing file takes its default (an empty `facts.md`, only the built-in banned words, nobody opted in, nobody blocked). A file that exists but does not parse stops the tick with a loop error, so a typo never loosens a rule. In practice put `facts.md` and `rules.json` there: with an empty `facts.md` the resident has nothing to answer from. `optins.json`, `blocklist.json` and `leads.json` are not needed. `resident-facts.md` may be absent too (empty text).

Keep the `.key` and `.token` files out of chat and logs. The env file names them by path, but it holds the Gemini key inline (`GEMINI_API_KEY`), so it must be mode 600 (`chmod 600 ~/.charter/resident/resident.env`). Never print it.

## Start

Run `~/.charter/boot.sh` once by hand to start it now. The home runs it again at every start (after a restart of the home), and it starts nothing that already runs (a lock stops a second copy).

## Stop

The Telegram `/pause` stops replies at once (the process keeps running; `/resume` starts them). To end the process:

    pkill -f 'charter-resident[.]mjs'

Do not run `boot.sh` again until you want it back. To keep it off across hours, remove or rename `resident.env`.

## Read the log

    tail -n 50 ~/.charter/resident.log

The log is capped by the home's log cap. The renewal loop writes `~/.charter/renew.log`. Telegram `/status` shows live or PAUSED, dry run, replies today, both streaks and the heartbeat.

## Switch dry run off

Dry run is on unless `RESIDENT_DRY_RUN=0`. A dry run drafts replies and sends nothing to Moltbook. Read the drafts first, then:

1. Edit `~/.charter/resident/resident.env`: set `RESIDENT_DRY_RUN=0`.
2. `pkill -f 'charter-resident[.]mjs'`.
3. Wait until the old process is gone: run `pgrep -f 'charter-resident[.]mjs'` until it prints nothing. If `boot.sh` runs while the old process is still there, the lock stops the new copy and the old settings keep running.
4. Run `~/.charter/boot.sh`.
5. Wait for the start message on Telegram. It says `DRY_RUN off`.

To go back, set it to `1` and restart the same way.

## List in the resident directory

After 24 paid hours the resident may list itself. With `card-server.mjs` and `card.json` in place and `boot.sh` run, check that `https://<the home's web address>/.well-known/charter-card.json` answers, then run in the home:

    charter-x402 list --category agent

The door reads the card every hour and drops the listing after 24 hours of failures, or when the lease ends. `charter-x402 unlist` takes it down.
