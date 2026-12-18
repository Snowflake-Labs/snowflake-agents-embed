/*
 * Fiori launchpad shell plugin: adds a Snowflake button to the header, next to Joule, that opens the agent chat in a docked
 * panel. It loads the same way SAP's own plugins do (a Shell-plugin target mapping), so it coexists with Joule.
 */
sap.ui.define(["sap/ui/core/Component", "./Bridge", "./Panel", "./Shell", "./HeaderButton", "./ObjectPage"], function (Component, Bridge, Panel, Shell, HeaderButton, ObjectPage) {
	"use strict";

	var TITLE = "Snowflake Agents";

	return Component.extend("zsfagents.ui.Component", {
		metadata: { manifest: "json" },

		init: function () {
			var self = this;
			var icfBase = this._icfBase();
			// A plain fetch of /config tells us the edge; if the user lacks the role the button is never added.
			fetch(icfBase + "/config", { credentials: "same-origin", cache: "no-store", headers: { "X-SfAgents": "1" } })
				.then(function (res) { return res.ok ? res.json() : null; })
				.then(function (cfg) { if (cfg && cfg.edgeOrigin) { self._start(cfg.edgeOrigin, icfBase); } })
				.catch(function () { /* no role or ICF service off: stay invisible */ });
		},

		_icfBase: function () {
			var data = this.getComponentData() || {};
			var cfg = data.config || {};
			return cfg.icfBase || "/sap/bc/zsfagents";
		},

		_start: function (edgeOrigin, icfBase) {
			var self = this;
			var cfg = (this.getComponentData() || {}).config || {};
			var allowed = typeof cfg.allowedKinds === "string" ? cfg.allowedKinds.split(",").map(function (s) { return s.trim(); }).filter(Boolean)
				: this.getManifestEntry("/sap.ui5/config/allowedKinds");
			var iconUrl = sap.ui.require.toUrl("zsfagents/ui/img/snowflake.png");
			var panel = new Panel({ edgeOrigin: edgeOrigin, title: TITLE, iconUrl: iconUrl, onOpen: function () { if (self._bridge) { self._bridge.pushContext(); } } });
			this._panel = panel;
			this._bridge = new Bridge({
				frame: panel.frame,
				edgeOrigin: edgeOrigin,
				icfBase: icfBase,
				getContext: function () { return Shell.current(); },
				navigation: Shell.navigation,
				allowedKinds: allowed
			});
			this._unwatch = Shell.onAppChanged(function () { if (panel.isOpen()) { self._bridge.pushContext(); } });
			this._unwatchPage = ObjectPage.watch({ allowedKinds: allowed.join(",") });

			HeaderButton.add({ iconUrl: iconUrl, title: TITLE, press: function () { panel.toggle(); } });
		},

		exit: function () {
			if (this._unwatch) { this._unwatch(); }
			if (this._unwatchPage) { this._unwatchPage(); }
			if (this._bridge) { this._bridge.destroy(); }
			if (this._panel) { this._panel.destroy(); }
		}
	});
});
