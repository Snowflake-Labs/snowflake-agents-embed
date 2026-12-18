/*
 * Work Zone UI Integration Card (component card): the agent chat inside a page. Navigation only; the sign-in handoff comes
 * from the approuter route edge/session/xsuaa, exactly as for the plugin.
 */
sap.ui.define(["sap/ui/core/UIComponent", "./ChatSection"], function (UIComponent, ChatSection) {
	"use strict";

	return UIComponent.extend("sfagents.workzone.card.Component", {
		metadata: { manifest: "json" },

		createContent: function () {
			return new ChatSection({
				edgeOrigin: this.getManifestEntry("/sap.ui5/config/edgeOrigin"),
				tokenUrl: sap.ui.require.toUrl("sfagents/workzone/card/" + this.getManifestEntry("/sap.ui5/config/tokenPath")),
				allowedKinds: "openApp,openUrl,setFilter"
			});
		}
	});
});
