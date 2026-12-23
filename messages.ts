// The plugin's texts people read: its kind, its Settings part, its sign-in's questions and refusals.

import { switchboardPlugin } from "./plugin.ts";

/** The plugin's texts, by key. */
export const messages = switchboardPlugin.messages({
	en: {
		kindTitle: "Pi Switchboard",
		tickManage: "Manage remote Pis",
		ownerOnly: "Only an owner of this Pi can manage its remote Pis.",
		// The Settings part.
		help: "These Pis show in the Pi switcher of the Mac app. While this plugin is on, Pis from Radius don't show there.",
		remotePis: "Remote Pis",
		none: "None yet.",
		addHelp:
			"To add a Pi, get a link from it: on that Pi, open Your settings → Sign-ins and security → Sign in another device. An invite link works too.",
		add: "Add a Pi",
		checking: "Checking…",
		online: "Online",
		offline: "Not reachable",
		signedOut: "Signed out",
		approvalNeeded: "Needs your approval at Cloudflare",
		browserOnly: "Cloudflare lets in browsers only. Its owner can turn on Managed OAuth there.",
		signInAgain: "Sign in again",
		approve: "Approve",
		cloudflare: "Cloudflare",
		signedIn: (name: string) => `You're signed in to “${name}”.`,
		name: "Name",
		rename: (name: string) => `Rename ${name}`,
		save: "Save",
		cancel: "Cancel",
		remove: (name: string) => `Remove ${name}`,
		removeTitle: (name: string) => `Remove “${name}”?`,
		removeText: "It leaves the switcher and its sign-in here is deleted. Nothing on that Pi is deleted.",
		removeAct: "Remove",
		removed: (name: string) => `“${name}” was removed.`,
		stillSignedIn: (name: string) =>
			`“${name}” was removed here, but couldn't be told. On that Pi, end the sign-in under Your settings → Sign-ins and security.`,
		tooMany: "Remove a Pi before adding another.",
		// Signing in: its questions, its steps and why it failed.
		methodLink: "Paste a link",
		askLink: "Link from the other Pi",
		askName: (address: string) => `What should people on ${address} call you?`,
		connecting: (address: string) => `Connecting to ${address}…`,
		waitingApproval: (host: string) => `Approve at ${host}, then come back here.`,
		signInFailed: "Something went wrong on this Pi while signing in. Try again.",
		openSettings: "Sign in from Pi Switchboard's settings.",
		notLink: "That isn't a sign-in or invite link from a Pi.",
		noSecret: "That's only an address. Paste the whole link, with everything after the #.",
		notHttps: "The link must start with https://.",
		otherPi: (address: string) => `That link is for another Pi. Paste one from ${address}.`,
		linkRefused: "That Pi didn't accept the link. It may be used up or expired: make a new one.",
		unreachable: "That Pi can't be reached. Check that it's running and online.",
		accessBrowserOnly:
			"Cloudflare protects that Pi and lets in browsers only. Its owner can turn on Managed OAuth in the Cloudflare Access application, with localhost and loopback clients allowed.",
		accessRefused: "Cloudflare didn't approve it. Use an email address that Pi's owner has allowed.",
		accessExpired: "It wasn't approved in time. Start again.",
		accessFailed: "Cloudflare's sign-in didn't work. Try again in a moment.",
		notListed: "That Pi isn't on the list any more.",
	},
});
