/*
 * Object page section: a control that frames the edge-served chat inside a Fiori elements section and tells it which object
 * the page shows. The page binds `key`; the same Bridge as the launchpad plugin answers the SPA, so context, JWT and
 * write-back behave the same. Built with the DOM API only (no inline styles) to run under a strict CSP.
 */
sap.ui.define(["sap/ui/core/Control", "../Bridge", "../Shell"], function (Control, Bridge, Shell) {
	"use strict";

	return Control.extend("zsfagents.ui.section.ChatSection", {
		metadata: {
			properties: {
				semanticObject: { type: "string", defaultValue: "" },
				key: { type: "string", defaultValue: "" },
				edgeOrigin: { type: "string", defaultValue: "" },
				icfBase: { type: "string", defaultValue: "/sap/bc/zsfagents" },
				allowedKinds: { type: "string", defaultValue: "openApp,openUrl,setFilter" },
				// Work Zone: no ICF service; the handoff comes from this URL (POST, answered by the edge) and the settings are fixed.
				tokenUrl: { type: "string", defaultValue: "" }
			}
		},

		renderer: {
			apiVersion: 2,
			render: function (rm, control) {
				rm.openStart("div", control).class("sfaSection").openEnd().close("div");
			}
		},

		onAfterRendering: function () {
			var self = this;
			var host = this.getDomRef();
			if (!host || host.firstChild) { return; }
			// Without a configured edge the section stays empty: the config call below fills it in from the ABAP settings.
			var icfBase = this.getIcfBase();
			var start = function (edgeOrigin) {
				var frame = document.createElement("iframe");
				frame.title = "Snowflake Agents";
				frame.className = "sfaSectionFrame";
				frame.setAttribute("allow", "clipboard-write");
				frame.setAttribute("referrerpolicy", "no-referrer");
				frame.src = edgeOrigin + "/embed/?inst=" + encodeURIComponent(window.location.origin);
				host.appendChild(frame);
				var workzone = !!self.getTokenUrl();
				var kinds = self.getAllowedKinds().split(",").map(function (s) { return s.trim(); }).filter(Boolean);
				self._bridge = new Bridge({
					frame: frame,
					edgeOrigin: edgeOrigin,
					icfBase: icfBase,
					getContext: function () {
						var key = self.getKey();
						return Promise.resolve({
							surface: "object-page",
							surfaceName: "Fiori object page",
							theme: Shell.theme(),
							context: self.getSemanticObject() && key ? { semanticObject: self.getSemanticObject(), key: key } : null
						});
					},
					navigation: Shell.navigation,
					allowedKinds: kinds,
					staticConfig: workzone ? {
						user: {}, system: "SAP Build Work Zone",
						settings: { allowWriteback: true, writebackKinds: ["openApp", "openUrl", "setFilter"], updatableFields: [], createObjects: [] }
					} : undefined,
					getToken: workzone ? function () {
						return fetch(self.getTokenUrl(), { method: "POST", credentials: "same-origin", cache: "no-store" })
							.then(function (res) { return res.json().then(function (b) { if (!res.ok) { throw new Error(b.error || "Sign-in failed (HTTP " + res.status + ")"); } return { token: b.handoff, expiresIn: b.expiresIn }; }); });
					} : undefined
				});
			};
			if (this.getEdgeOrigin()) { start(this.getEdgeOrigin()); return; }
			if (this.getTokenUrl()) { return; }
			fetch(icfBase + "/config", { credentials: "same-origin", cache: "no-store", headers: { "X-SfAgents": "1" } })
				.then(function (res) { return res.ok ? res.json() : null; })
				.then(function (cfg) { if (cfg && cfg.edgeOrigin) { start(cfg.edgeOrigin); } })
				.catch(function () { /* no role or ICF service off: the section stays empty */ });
		},

		setSemanticObject: function (value) {
			this.setProperty("semanticObject", value, true);
			if (this._bridge) { this._bridge.pushContext(); }
			return this;
		},

		setKey: function (value) {
			this.setProperty("key", value, true);
			if (this._bridge) { this._bridge.pushContext(); }
			return this;
		},

		exit: function () {
			if (this._bridge) { this._bridge.destroy(); }
		}
	});
});
