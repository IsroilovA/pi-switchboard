# Pi Switchboard: architecture

Pi Switchboard is a Pi Roam plugin that adds remote Pis to the Pi switcher of the Pi Roam Mac app. You install it on
your own Pi. The Pis you connect to stay standard: they need no plugin and no change.

> **Status: built and tested outside the Mac app.** The app itself has not opened a Pi through it yet. "What we know" says
> what was tested and what is still open.

## The problem

The Mac app's switcher lists only the Pis on this Mac and the Pis of a Radius account. A Pi on your own server, at your
own address, can only be opened in a browser. We want it in the same window as your local Pi, without a Radius account.

Not a goal: merging several Pis into one sidebar. Each Pi keeps its own projects, chats and settings, and you switch
between them.

## Overview

```text
Pi app (Mac)
  │  1. "Which Pis are there?"  "Open this one."     (local socket)
  ▼
Your Pi + Switchboard
  ├─ Saved Pis ........ names, addresses, encrypted sign-ins
  ├─ Switcher link .... answers the app
  └─ Local gateway .... one private address per remote Pi
        │  2. the app loads the remote Pi's page through here
        ▼
   Cloudflare Access (optional: checks the person's email)
        ▼
   Tunnel or HTTPS proxy
        ▼
   Remote Pi (standard Pi Roam)
```

Chats, agents and files stay on the remote Pi. Your own Pi only passes the traffic, so it must be running while you use
a remote one. It already is whenever the Mac app is open.

## Parts

Built as Pi Roam's own plugins are: Chord objects for what is shared, plain classes for one connection each.

| Files | Job |
| --- | --- |
| `contract.ts`, `server.ts`, `owner.ts` | The one thing in Global that lists the remote Pis, and its owner-only methods |
| `remote-pis-settings.tsx`, `remote-pi-sign-in.tsx`, `rename-sheet.tsx`, `web.tsx` | Its settings page |
| `store.ts`, `credential.ts` | The list, and each Pi's secret in Pi's vault |
| `remote-pis.ts` | All connections: checks them, lists them, opens and removes them |
| `pi-connection.ts` | One Pi's connection: its secret, its gateway, how it stands, renewing its access |
| `sign-in-flow.ts` | Signing in, run by Pi Roam's own Auth plugin |
| `links.ts`, `remote-pi.ts`, `access.ts`, `bounded-json.ts` | Reading a link, asking a remote Pi, Cloudflare's approval, bounded answers |
| `gateway.ts` and `gateway-*.ts` | The local gateway: who gets in, what is rewritten, HTTP, WebSockets, the remote side |
| `mac-app.ts`, `switcher.ts` | Everything that depends on the Mac app |

Two seams matter:

- **`mac-app.ts` and `switcher.ts`** hold all that is known of the app. If Pi Roam opens a Pi at an address by itself, they
  go. The gateway keeps what a browser needs.
- **A connection reaches an origin.** An SSH tunnel or a Tailscale address is one too, so either can be added in front of
  `pi-connection.ts`. There is no layer for it yet: nothing needs it.

A remote Pi has its own id. One address can be listed twice, for two people's sign-ins there.

## Flows

### Adding a Pi

1. The person presses **Add a Pi** and pastes a link:
   - a **Sign in another device** link, for a Pi they already use; or
   - an **invite link**, for a Pi someone shares with them (it also asks what to call them).
2. The link gives the address and a one-time secret. An address alone is not enough: it does not prove who they are.
3. Switchboard redeems the link there. If Cloudflare Access answers instead, the person approves first (below), and the
   link is redeemed after that.
4. The sign-in goes to the vault, and the Pi to the list.

The sign-in runs as an attempt of Pi Roam's Auth plugin, as a model provider's does: one at a time, with its questions,
its cancel and its time limit. A sign-in made but not kept (cancelled at that moment, or the list full) is ended on the
remote Pi, as best it can be. An attempt that finished but was never kept, as when the page closed right then, may leave
one there.

The remote Pi treats this as one more signed-in device. It shows in the person's sign-ins there and can be ended there.

### Approving through Cloudflare Access

Used only when the remote Pi sits behind Cloudflare Access with **Managed OAuth** turned on.

1. Read Cloudflare's OAuth details at the Pi's address, and register as a public client. All its addresses must belong to
   one server.
2. Open Cloudflare's own page in the browser. The person enters their email and code there, never in Switchboard.
3. Cloudflare returns to a temporary address on this computer (authorization code with PKCE).
4. Keep the access and refresh tokens. Renew quietly until the approval period ends, then ask the person again.

A refresh token may work once. So one renewal runs at a time, and a reload of the plugin waits for it. If the whole Pi stops
or crashes in the moment between Cloudflare's answer and the save, the person approves once more: Pi Roam ends every store
at once, so nothing can be written then.

### Opening a Pi from the switcher

1. The app runs `radius-pis`; Switchboard answers with the listed Pis.
2. The person picks one. The app runs `radius-open`; Switchboard returns a pass that works once, within a minute.
3. The app exchanges the pass at that Pi's gateway for a cookie, then loads the page from the gateway.
4. The app asks the gateway to sign the page in. The page gets a stand-in, good at this gateway alone.
5. The gateway accepts only requests with the cookie. It swaps the stand-in for the real sign-in, adds Cloudflare's token,
   and forwards the request to the remote Pi.
6. The app renews the cookie while the page is open. A cookie lasts 12 hours.

Each remote Pi has a port of its own, kept across restarts while it is free, so pages cannot read each other's stored data
and an open page reconnects after this Pi restarts.

Cloudflare's token travels in `cf-access-token`. `Authorization` stays free for the remote Pi's own sign-in.

### How a Pi stands

Each Pi is asked once a minute, when the switcher asks, and when Cloudflare turns a request away. The check finds
the status: online, not reachable, signed out, needs an approval, or behind a Cloudflare that lets in browsers only. A Pi in
any status is asked again, so one that recovers comes back by itself. Only a renewal Cloudflare refuses says so without
waiting for a check, for the requests that wait on it.

## Security rules

1. Sign-ins and tokens are encrypted in Pi's vault and never appear in logs, chats, errors, state or agent tools.
2. The gateway listens on this computer only. It refuses another `Host` or `Origin`, requests from other sites, and requests
   without its cookie. The cookie holds for one port.
3. A pass from `radius-open` is random, works once and ends within a minute.
4. A remote Pi must use HTTPS with a valid certificate. Plain HTTP is taken on this computer alone, as for a tunnel: whoever
   runs a program there could then pose as that Pi while it is down.
5. Redirects are never followed with credentials attached.
6. What a remote Pi, a link or Cloudflare answers is untrusted: bounded in size, checked, and never able to stop this Pi.
7. Only an owner of this Pi can add, rename or remove remote Pis. Agents get no tool for them, and people below Admin don't
   see them.
8. Programs running as the owner's own user are trusted, as Pi Roam trusts them: they can ask this Pi for a pass.
   So can an agent that runs commands on this computer as the owner.
9. Removing a Pi closes its gateway, deletes its secret and tries to end the sign-in on the remote Pi.

The remote Pi still decides what each person may open. Switchboard never widens a role.

## What we know

Tested with Pi Roam 1.11.0. The plugin also takes 1.10.0, whose code is the same.

- **`npm test` and `npm run test:page`:** each part alone, the whole server facet on a real Pi Roam server, and the settings
  page. Remote Pis and Cloudflare are stand-ins there.
- **Two throwaway Pis and Chrome, taking the app's steps:** adding by link, opening, removing. An open page came back after
  this Pi restarted, and a remote Pi that stopped came back by itself.
- **An earlier version** opened a real Pi behind Cloudflare Access and a tunnel, signed in, with its live connection open.

Read in the Mac app's code, not yet tried in the app: that `radius-open` may return `http://127.0.0.1`, and how it exchanges
the pass and signs in (`mac-app.ts`).

Still to prove:

- [ ] The Mac app shows, opens and restores a listed Pi.
- [ ] This version against real Cloudflare Access, approved from the settings page.
- [ ] Cloudflare gives an approval for one address alone. We ask for it (`resource`); a hostile Pi naming someone else's
      Cloudflare team should get nothing usable. Two Access applications would show it.
- [ ] Terminals, widgets and file uploads through the gateway in daily use.

## What it relies on

None of this is a public contract. After an update, compare it with the code that was read (`earendil-works/pi` at `ee5eb9e`,
2026-12-23).

- **The Mac app:** all in `mac-app.ts`, which names the Swift files.
- **Any remote Pi:** `/_pi-roam/signed-in` and `/_pi-roam/sign-out`, the sign-in and invite links with their answers, a
  sign-in written `<id>.<secret>`, and the WebSocket subprotocol that carries it.
- **Cloudflare Access:** Managed OAuth is documented. That its token is taken in `cf-access-token` was tested, not read.

## Known limits

- **Mac app only.** We found no matching switcher support in the Windows app.
- **It takes over the switcher's Radius section.** Radius Pis do not show alongside saved Pis.
- **The app's commands are internal.** An app update could break the switcher link. The remote Pis still open in a
  browser.
- **Upload limits apply**, such as 100 MB per request on Cloudflare's Free plan.

## Alternatives we rejected

| Option | Why not |
| --- | --- |
| Radius | Works, but depends on a hosted service that is free only during the alpha |
| A plugin on both Pis | More to install, and the remote Pi's owner would have to change their setup |
| Showing the remote Pi inside a local page | Pi and Cloudflare both forbid being framed, for good reason |
| A separate Mac app | A second app to maintain, when the official one already has a switcher |
| `cloudflared` on each Mac | An extra install; Managed OAuth does the same job |
| A shared Cloudflare service token | A secret to pass around, and it does not check each person |
| Our own Cloudflare login form | Undocumented, fragile, and teaches people to type codes into the wrong place |

## Later

- SSH and Tailscale connections
- Lists of Pis that update themselves
- Tidier: a renewal that survives the whole Pi stopping at that moment
- The Windows app
- Native support: [earendil-works/pi#13445](https://github.com/earendil-works/pi/issues/13445) asks for opening a Pi at
  an address in the Mac app. If it ships, the switcher link should use it.
