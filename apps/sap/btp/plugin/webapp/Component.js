/*
 * SAP Build Work Zone shell plugin: the same header button and panel as the launchpad plugin, with two differences. There is no
 * ICF service on this surface, so the bridge uses fixed settings (navigation only) and takes its sign-in from the approuter:
 * POST edge/session/xsuaa carries the user's XSUAA token to the edge, which answers with a 60 s handoff.
 */
sap.ui.define(["sap/ui/core/Component", "./Bridge", "./Panel", "./Shell", "./HeaderButton"], function (Component, Bridge, Panel, Shell, HeaderButton) {
	"use strict";

	var TITLE = "Snowflake Agents";
	var NAVIGATION_ONLY = ["openApp", "openUrl", "setFilter"];

	return Component.extend("sfagents.workzone.plugin.Component", {
		metadata: { manifest: "json" },

		init: function () {
			var self = this;
			var edgeOrigin = this.getManifestEntry("/sap.ui5/config/edgeOrigin");
			var tokenUrl = sap.ui.require.toUrl("sfagents/workzone/plugin/" + this.getManifestEntry("/sap.ui5/config/tokenPath"));
			var iconUrl = sap.ui.require.toUrl("sfagents/workzone/plugin/img/snowflake.png");
			var panel = new Panel({ edgeOrigin: edgeOrigin, title: TITLE, iconUrl: iconUrl, onOpen: function () { if (self._bridge) { self._bridge.pushContext(); } } });
			this._panel = panel;
			this._bridge = new Bridge({
				frame: panel.frame,
				edgeOrigin: edgeOrigin,
				getContext: function () { return Shell.current(); },
				navigation: Shell.navigation,
				allowedKinds: NAVIGATION_ONLY,
				staticConfig: {
					user: {},
					system: "SAP Build Work Zone",
					settings: { allowWriteback: true, writebackKinds: NAVIGATION_ONLY, updatableFields: [], createObjects: [] }
				},
				getToken: function () {
					return fetch(tokenUrl, { method: "POST", credentials: "same-origin", cache: "no-store" }).then(function (res) {
						return res.json().catch(function () { return {}; }).then(function (body) {
							if (!res.ok) { throw new Error(body.error || "Sign-in failed (HTTP " + res.status + ")"); }
							return { token: body.handoff, expiresIn: body.expiresIn };
						});
					});
				}
			});
			this._unwatch = Shell.onAppChanged(function () { if (panel.isOpen()) { self._bridge.pushContext(); } });
			HeaderButton.add({ iconUrl: iconUrl, title: TITLE, press: function () { panel.toggle(); } });
		},

		exit: function () {
			if (this._unwatch) { this._unwatch(); }
			if (this._bridge) { this._bridge.destroy(); }
			if (this._panel) { this._panel.destroy(); }
		}
	});
});
