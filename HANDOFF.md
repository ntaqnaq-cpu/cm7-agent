# HANDOFF: Godot pipeline on the cm7 runner

Written 2026-12-27 by the Godot pipeline task agent.

## What exists

- `runner.js` task `godot_build`: config JSON in, real Godot 4.3 project out, headless Web export,
  published to `docs/godot/<id>/` on GitHub Pages, project zip committed next to it, zip also sent to
  Telegram as a document. A dry run sends nothing.
- `tools/Cairo-Regular.ttf`: the Arabic+Latin font, also embedded base64 inside `runner.js`
  (`GODOT_FONT_B64`) because fetching it from raw.githubusercontent failed inside the runner.
- Example builds: `docs/godot/godot-probe/` (no font, first proof), `docs/godot/godot-probe2/` (current).
- `.github/workflows/agent.yml` installs Godot 4.3 + export templates + Blender 4.2.3 (cached).

## How to change runner.js without a token

There is no GitHub token on this machine: `gh auth login` device flow needs sudo "verify via email",
the code goes to ntaqnaq@gmail.com, and Google demands phone/QR verification. Work through the browser:

1. `tools cloud_browser guidance --url https://github.com` then acquire a lease on a config that is
   signed in (config-b worked).
2. Open `https://github.com/ntaqnaq-cpu/cm7-agent/upload/main`, upload the new `runner.js`
   (`cloud_browser upload-file`, the "Choose your files" button ref works), fill the commit summary,
   click "Commit changes".
3. Verify: `curl -sS https://raw.githubusercontent.com/ntaqnaq-cpu/cm7-agent/main/runner.js | node --check /dev/stdin`.

To dispatch a run: open `.../actions/workflows/agent.yml`, click "Run workflow", fill
`url`, `task=godot_build`, `task_args`, tick `dry_run`, set `job_id`, submit. Read the result from
`docs/godot/<id>/BUILD_LOG.txt` (always committed) instead of digging through the Actions log.
Pages takes about 60-90s after the commit to serve the new files.

## Testing locally (faster than a dispatch)

The workspace box has a Godot 4.3 binary at `/workspace/godot/bin/godot` and the project template at
`/workspace/godot/tpl/`. Loop:

    cd /workspace/godot/bin && ./godot --headless --path /workspace/godot/tpl --import
    GAME_SELFTEST=1 ./godot --headless --path /workspace/godot/tpl --quit-after 2000

`GAME_SELFTEST=1` starts the game, drives it and prints position/speed/lap every half second.
Ignore `Parameter "m" is null` lines: those come from the dummy renderer in headless mode.

After changing the template, regenerate the literals inside runner.js (GODOT_GAME_GD and friends) and
bump `GODOT_FONT_B64` only if the font changes.

## Known gaps

- Arcade prototype: box cars and buildings, no textures, no audio, no drift, rivals ignore collisions.
- Laps count by circling the circuit centre once, so a player can cheat in the middle.
- No assets yet (stage C): Poly Haven / Kenney / OpenGameArt / Blender props plus a CREDITS file.
- No progress message for long builds; the export itself is 3-4s, the npm install is the slow part.
- Android export is out of scope (needs the SDK and store accounts).
- Live runs only from chat 8423325746; tests must use dry_run=true plus a job_id.
