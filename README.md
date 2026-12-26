# Pi Switchboard

> **Early version.** It works in the Mac app, but few people have used it yet.

Open your other Pis from the Pi switcher of the [Pi Roam](https://pi.dev/roam) Mac app: a Pi on your own server, or one a
friend shares with you. No Radius account needed.

You install it on your own Pi only. The Pis you connect to stay as they are.

## Install

```sh
pi-roam plugin install git:github.com/IsroilovA/pi-roam-switchboard
```

Or use **Add plugin** on your Pi's Plugins page. If you copy the folder into Pi's plugins folder instead, keep its name
`pi-roam-switchboard`: the name decides whether it answers the app before Radius does. Then open **Global → Settings → Pi Switchboard**.

## Add a Pi

1. Get a link from the other Pi:
   - **Your own Pi:** open it, then **Your settings → Sign-ins and security → Sign in another device**. Copy the link.
   - **A friend's Pi:** ask for an invite link.
2. In Pi Switchboard, choose **Add a Pi**, paste the link and choose **Continue**.
3. If Cloudflare protects that Pi, open its page when asked and approve with your email.

The Pi now shows in the Mac app's switcher, under **Remote Pis**.

Any Pi Roam works, with or without Cloudflare, at an `https://` address that your Mac can reach. The Pi on this Mac, where
you install the plugin, needs Pi Roam 1.10.0 or newer.

## If that Pi is behind Cloudflare Access

Skip this if it isn't.

In the Access application's **Advanced settings**, once:

- turn on **Managed OAuth**
- turn on **Allow localhost clients** and **Allow loopback clients**
- set **Grant session duration** to how long people stay approved

People you share the Pi with need their email in your Access policy, and an invite link.

## Good to know

- Only an owner of your Pi can manage the Pis listed here. Agents get no tool for them, but an agent that runs commands on
  your Mac as you could open one, as any program of yours could.
- Sign-ins are encrypted in your Pi's vault. The page in the app never gets them.
- Removing a Pi also ends its sign-in over there, when that Pi can be reached.
- The switcher's Radius section makes room for your Pis while this plugin is on: Pis from Radius and **Sign In to Radius…**
  don't show there. Radius itself still works, under **Global → Settings → Radius**. With the Radius plugin also on, Pi
  logs a harmless conflict.
- It answers commands the Mac app meant for Radius. An app update may break the switcher until the plugin is updated; your
  Pis still open in a browser.

How it works: [docs/architecture.md](docs/architecture.md).

This is a community plugin. It is not made or supported by Earendil, Cloudflare or Radius.

## Develop

```sh
npm install --ignore-scripts
npm run check
npm test
npm run test:page
```

## License

[MIT](LICENSE)
