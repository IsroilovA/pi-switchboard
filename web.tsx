// The remote Pis on the page: their kind's title, icon and Settings part. They have no view: a press opens the
// Settings, and the Pis themselves open from the Mac app's switcher.

import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { ComputerIcon, thingPage } from "@earendil-works/pi-roam/v1/web";
import { RemotePisKind } from "./contract.ts";
import { messages } from "./messages.ts";
import { RemotePisSettings, SETTINGS_READ } from "./remote-pis-settings.tsx";

export default defineFacet((_host, self) => {
	thingPage(self, RemotePisKind, {
		title: messages.message("kindTitle"),
		icon: ComputerIcon,
		views: [],
		configuration: true,
		settings: { component: RemotePisSettings, read: SETTINGS_READ },
	});
	self.contribute(Translations, messages.translations);
});
