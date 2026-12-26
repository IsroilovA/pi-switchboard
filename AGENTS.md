# Working on Pi Switchboard

A Pi Roam plugin that adds remote Pis to the Mac app's Pi switcher. Read `docs/architecture.md` first.

**Build it as Pi Roam itself is built.** When unsure, look at how Pi's core and its built-in plugins do the same job
(`node_modules/@earendil-works/pi-roam`: `src/`, `plugins/`), and at its rules (`docs/plugins.md`, `names.md`, `data.md`,
`testing.md`, `recipes.md`). Differ only with a reason, and write the reason down where you differ.

## Rules

- **Simple means readable and easy to change**, not fewer lines. No abstraction without a second real use.
- One concept per file, named after it. Start each file with a comment that says what it is for.
- Every export has a one-line doc comment. Other comments give a reason that isn't obvious, never what the code does.
- States and results are tagged unions. No boolean parameters that switch behaviour. Casts need a short reason.
- Check values only where they cross a trust boundary, and name it. A remote Pi, a pasted link and Cloudflare's answers
  are untrusted.
- Only Pi Roam's public API (`@earendil-works/pi-roam/v1…`). Never another plugin's internals.
- What the Mac app expects lives in `mac-app.ts` and `switcher.ts` alone.
- Texts people read live in `messages.ts`: short, plain, sentence case. "That Pi" is the remote one, "this Pi" the local one.
- Contract names and stored data are hard to change once released. Stored values carry no patterns or bounds. A change of
  what the vault keeps (`RemotePiSecret`) raises `SECRET_VERSION` and reads the versions before.

## Secrets

- A sign-in, token, grant, link or pass never reaches state, a log, an error, a page or an agent.
- The page gets a stand-in for its sign-in. Only the gateway knows the real one.
- Keep the security rules in `docs/architecture.md` true. A change to `gateway.ts`, `access.ts` or `remote-pi.ts` needs a
  test of what is refused, not only of what works.

## Checks

```sh
npm run check      # types, formatting, Pi Roam's plugin check
npm test           # server tests
npm run test:page  # settings page tests

# The settings page in a real browser; skipped without these:
PI_ROAM_BROWSER_TESTS=1 CHROMIUM_BIN="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" npm test
```

A fixed bug gets a test that failed before. One test file per source file. Never test against someone's own Pi or server.

Node's test runner waits forever for a server or socket a test left open, also when that test failed, and
`--test-timeout` doesn't end it. So:

- Run tests with `--test-force-exit` (the scripts do), and give every command you run a time limit.
- Close what a test opens in `t.after` or `afterEach`, registered right after opening it, so a failure closes it too.
- A forced exit hides leaks. After a change to what opens connections, run that test once without it, with a time limit.

## Branches

- Work on `dev`. `main` is what people install and get when they update, so it only takes tested releases.
- A release: on `dev`, raise `version` in `plugin.json` and `package.json`, add its entry to `CHANGELOG.md`, run every
  check, try it in the Mac app, then merge `dev` into `main` by a pull request (`main` takes no direct push).
- **Merging a new version publishes it**: `.github/workflows/release.yml` puts it on npm, tags it `v<version>` and makes the
  GitHub release from its changelog entry. Never tag or publish by hand. A merge that keeps the version releases nothing,
  but who installs from Git still gets it.

Don't commit, publish, release or install into a running Pi unless asked.
