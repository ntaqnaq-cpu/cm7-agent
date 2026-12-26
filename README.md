# cm7-agent

A GitHub Actions web agent. One dispatch opens one page with Playwright (Chromium) and runs one task, then reports back to Telegram as a text message (and optionally a screenshot).

## Inputs (workflow_dispatch)

| input | meaning |
| --- | --- |
| `url` | page to open |
| `task` | one of the task names below (default `summarise`) |
| `instruction` | free text shown in the message, so the chat says why the run happened |
| `task_args` | JSON arguments for the task |
| `session` | name of a repository secret holding a base64 Playwright storageState (e.g. `SESSION_EXAMPLE`); empty means no saved login |
| `send_image` | `true` sends a full-page screenshot as a photo; default `false` sends text only |
| `watch` | re-check the page every `interval` seconds, `max_checks` times, and send only when the text changes |
| `dry_run` | do everything except send to Telegram; the verdict is only logged (use this for tests) |
| `allow_live` / `allowLive` | set only by the worker's Telegram update handler: the run answers a request the user just made, so it may send during quiet hours |
| `force_live` | manual override for a live send during quiet hours |
| `cred_fetch_url` / `cred_run_token` | login task only: one-time credential endpoint and its run token |

## Quiet hours

Between 23:00 and 09:00 Europe/Istanbul the runner refuses any run that would send to Telegram unless `dry_run=true`, `allow_live`/`allowLive` (set by the Telegram update handler when the run answers a request the user just made) or `force_live` is set. The refusal is logged, nothing runs and nothing is sent, so tests and stray dispatches cannot wake him, while a reply to something he asked for at 3am still arrives.

## Task names

`summarise`, `extract_links`, `extract_table`, `extract_text`, `screenshot`, `check_price`, `search_in_site`, `fill_form`, `click_sequence`, `wait_and_read`, `download_file`, `login`, `clip`, `image`, `imageweb`

`task_args` examples:

```json
{"selector": "#main"}                                             // extract_text, check_price
{"limit": 30}                                                     // extract_links
{"index": 0}                                                      // extract_table
{"query": "iphone 15", "input_selector": "#search", "submit_selector": "#go"}
{"fields": [{"selector": "#email", "value": "a@b.c"}], "submit_selector": "#save"}
{"selectors": ["#tab-2", "button.download"]}
{"selector": ".price", "timeout_ms": 30000}
{"selector": "a[download]"}
```

Every task reads the live page with CSS selectors or `page.evaluate`; nothing is hardcoded per site.

## login (private repo only)

`task: login` signs in with one set of credentials, used for that run only:

- Preferred: the worker passes `cred_fetch_url` and `cred_run_token`. The runner POSTs to that URL (no body, headers `X-Run-Token: <cred_run_token>` and `X-Runner-Key: <RUNNER_FETCH_KEY secret>`) before opening the browser, once. The second header is a repo secret, so a leaked run record (URL plus run token) cannot redeem a credential without it. `200` returns `{"site","username","password"}`; the values go straight into the masker and are never logged or written anywhere. `401` = wrong run token (not consumed), `410` = link used or older than 10 minutes, `404` = no stored account, `405` = wrong method; each gets its own Arabic message and the run stops.
- The response must name the site the credential was stored for. The runner compares it with the host of `url` (www-insensitive, subdomains allowed) and refuses with "🔒 بيانات الدخول محفوظة لموقع آخر" if they differ or if no site comes back. A credential is never used on a host it was not stored for.
- Fallback: repository secrets `CRED_<SITE>_USER` / `CRED_<SITE>_PASS`, named by `cred_site: TIKTOK`.

It fills the identifier and password fields (common selectors first, then the site's own ids), submits once, waits, and reports one of `✅ تم الدخول`, `🔒 كابتشا`, `🔒 رمز تحقق مطلوب`, `❌ بيانات غلط`, or `❌ نتيجة غير معروفة` with the visible text and the final URL. It never tries a second password, retries the same submit at most once, and never attempts a captcha.

The double key is what makes this safe on a public repository: the run record exposes the URL and the run token, but never the repo secret, and the endpoint requires both. Passwords themselves never enter a dispatch input.

Every credential value, fetched or from a secret or echoed back by the page, is masked in every message, caption and log line (first 4 and last 4 characters, marked محجوب).

A login does not survive the run: the browser is thrown away. For day-to-day use, log in once by hand, capture the session and store it as `SESSION_<SITE>` (below), so later runs start logged in without credentials at all.

## clip (Agnes video)

`task: clip` with `{"prompt":"..."}` (or an `instruction`) asks Agnes for a 5 second 720P video and sends it to Telegram:

- `POST https://apihub.agnes-ai.com/v1/videos` with `Authorization: Bearer <AGNES_API_KEY secret>` and `{"model":"agnes-video-2.5-flash","prompt":...,"mode":"text","seconds":"5","size":"720P","aspect_ratio":"16:9"}`;
- the job id is read from `video_id`, `id`, `data.video_id`, `data.id`, in that order;
- it polls `GET /agnesapi?video_id=<id>&model_name=agnes-video-2.5-flash` every 2 seconds for up to 45 seconds, reading `status`/`state`/`data.status` and finishing when a `url` appears at the top level, in `data.url` or in `result.url`;
- the mp4 is downloaded and sent with `sendVideo`;
- `429` (Cloudflare 1015 from datacenter IPs) retries once, `503 video_queue_full` waits 4 seconds and retries once, `401` reports a bad key;
- any failure falls back to a four-scene image album with Arabic captions and a one-line note, rendered locally with the same browser.

Without an `AGNES_API_KEY` secret the task says so and sends the album instead. `{"album_test":true}` forces the album path.

## image (Pollinations)

`task: image` with `{"prompt":"..."}` fetches `https://image.pollinations.ai/prompt/<encoded>?width=1024&height=1024&nologo=true&model=turbo&seed=<random>`, checks the response is really a JPEG or PNG (not HTML, not a 402), saves it and sends it with `sendPhoto` and the caption (default `🖼️ <prompt>`). A non-image answer logs the status, content type and the first line of the body, and the chat gets a short Arabic failure line.

## imageweb (a real image site, driven in the browser)

`task: imageweb` with `{"prompt":"...","site":"deepai"}` opens a free image generator, types the prompt, submits, waits for a new image to appear (anything already on the page is ignored), reads the bytes in-page, converts webp to png with ffmpeg when needed, and sends it with `sendPhoto`. `timeout_ms` defaults to 240000.

Sites that were tested and do not work headlessly: perchance.org and craiyon.com both sit behind a Cloudflare challenge (Turnstile / "Attention Required"), bing.com/create and ideogram/playground need an account. deepai.org works without a login.

## Sessions (keeping a login between runs)

A run always starts a fresh browser. To act inside a logged-in account, store a Playwright `storageState` as a repository secret:

1. On a machine with Node, capture the state once, after logging in yourself:
   ```bash
   npx playwright open https://example.com --save-storage=state.json
   # log in in the window that opens, then close the browser
   base64 -w0 state.json        # macOS: base64 -i state.json
   ```
2. GitHub -> the repo -> Settings -> Secrets and variables -> Actions -> New repository secret.
   Name: `SESSION_<SITE>` (e.g. `SESSION_EXAMPLE`), value: the base64 string from step 1.
3. Dispatch with `session: SESSION_<SITE>`.

The runner loads that state before navigating. If the page shows a login wall, the run stops and the chat gets "الجلسة انتهت" with the current URL; it never tries to guess or brute-force a login. Re-capture the state the same way when it expires.

## Secrets

Anything that looks like a key, token, password or long random string is masked before it leaves the runner (first 4 and last 4 characters, marked محجوب), and the message says how many values were withheld. Values are never written to disk or to the Actions log.

Do not put passwords in `task_args`: dispatch inputs are part of the public event payload of a public repository. Use a session secret instead.

A runner cannot write into the owner's vault: it has no vault credentials, and storing any in the repo would hand them to every workflow run. Extracted values therefore stay masked; if a real value is needed, fetch it on the page where it is shown.
