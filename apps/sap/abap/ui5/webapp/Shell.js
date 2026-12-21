/*
 * What the launchpad shell knows: the running app's intent and object key, the theme, and navigation. Kept apart from the
 * bridge so the same bridge serves surfaces that are not the launchpad.
 */
sap.ui.define(["sap/ui/core/Theming"], function (Theming) {
	"use strict";

	function service(name) {
		return sap.ushell.Container.getServiceAsync(name);
	}

	/** SalesOrder-manage -> {semanticObject, action}. */
	function parseIntent(hash) {
		var m = /^#?([A-Za-z0-9_]+)-([A-Za-z0-9_]+)/.exec(hash || "");
		return m ? { semanticObject: m[1], action: m[2] } : null;
	}

	/**
	 * The object key: an intent parameter named like the semantic object (SalesOrder=4500000123), else the last
	 * key in the app-specific route (&/SalesOrder('4500000123') or &/SalesOrder(SalesOrder='4500000123')).
	 */
	function parseKey(hash, semanticObject) {
		var query = /^#?[^?&]*\?([^&]*)/.exec(hash || "");
		if (query) {
			var params = new URLSearchParams(query[1]);
			var v = params.get(semanticObject);
			if (v) { return v; }
		}
		var route = /&\/(.*)$/.exec(hash || "");
		if (route) {
			var keys = route[1].match(/\(\s*(?:[A-Za-z0-9_]+=)?'?([A-Za-z0-9_.\-]+)'?\s*\)/g);
			if (keys && keys.length) {
				return /\(\s*(?:[A-Za-z0-9_]+=)?'?([A-Za-z0-9_.\-]+)'?\s*\)/.exec(keys[keys.length - 1])[1];
			}
		}
		return null;
	}

	return {
		parseIntent: parseIntent,
		parseKey: parseKey,

		theme: function () {
			return /dark|hcb/i.test(String(Theming.getTheme())) ? "dark" : "light";
		},

		/** The object in view as {semanticObject, key} plus where it is, or a home-page marker. */
		current: function () {
			var intent = parseIntent(window.location.hash);
			var base = { surface: "flp", surfaceName: "Fiori launchpad", theme: this.theme() };
			if (!intent) { return Promise.resolve(Object.assign({ context: null }, base)); }
			var key = parseKey(window.location.hash, intent.semanticObject);
			return Promise.resolve(Object.assign({
				app: intent.semanticObject + "-" + intent.action,
				context: { semanticObject: intent.semanticObject, key: key || undefined }
			}, base));
		},

		navigation: {
			navigate: function (target, params) {
				return service("Navigation").then(function (nav) {
					return nav.navigate({ target: { semanticObject: target.semanticObject, action: target.action }, params: params });
				});
			},
			openUrl: function (url) { window.open(url, "_blank", "noopener,noreferrer"); }
		},

		/** Calls back when the user opens another app or object. */
		onAppChanged: function (callback) {
			window.addEventListener("hashchange", callback);
			return function () { window.removeEventListener("hashchange", callback); };
		}
	};
});
