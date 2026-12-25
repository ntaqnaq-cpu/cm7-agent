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

## Task names

`summarise`, `extract_links`, `extract_table`, `extract_text`, `screenshot`, `check_price`, `search_in_site`, `fill_form`, `click_sequence`, `wait_and_read`, `download_file`, `login`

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

`task: login` signs in with either the dispatch inputs `cred_user` / `cred_pass`, or the repository secrets `CRED_<SITE>_USER` / `CRED_<SITE>_PASS` named by `cred_site: TIKTOK`. Dispatch inputs win when both are present, so the bot can pass one user's credentials for one run without storing them in the repo:

- it fills the identifier and password fields (common selectors first, then the site's own ids), submits once, waits, and reports one of: `✅ تم الدخول`, `🔒 كابتشا`, `🔒 رمز تحقق مطلوب`, `❌ بيانات غلط`, or `❌ نتيجة غير معروفة` with the visible error text and the final URL;
- it never tries a second password, and retries the same submit at most once;
- it refuses to run outside `ntaqnaq-cpu/cm7-agent-private`, because dispatch inputs and logs of the public repo are public;
- the credential values are masked everywhere: every message, caption and log line passes through a masker that knows the values literally (dispatch inputs and repo secrets alike), on top of the pattern-based masking.

Credentials in dispatch inputs are only safe on the private repo: on a public repository the event payload is public. The login task refuses to run there at all, and you should never send credentials to it.

A login does not survive the run: the browser is thrown away. For day-to-day use, log in once by hand, capture the session and store it as `SESSION_<SITE>` (below), so later runs start logged in without credentials at all.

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
