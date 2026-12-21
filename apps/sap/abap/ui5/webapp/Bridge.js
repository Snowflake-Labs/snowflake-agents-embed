/*
 * Host side of the Snowflake Agents postMessage bridge. One module, shared by every SAP surface (launchpad plugin, object
 * page section, Work Zone card, GUI page). It frames the edge-served SPA and answers its requests:
 *   init     the object in view, the user, the effective settings
 *   getJwt   a short-lived JWT signed by the ABAP service, minted for the logged-on SAP user only
 *   action   navigation runs in the shell; writes go to the ABAP service, which enforces the user's authorizations
 * Messages are accepted only from the edge origin and the iframe's own window; nothing is posted with targetOrigin "*".
 */
sap.ui.define([], function () {
	"use strict";

	var SRC = "snowflake-agents";
	var WRITE_KINDS = ["addNote", "updateField", "createDraft"];
	var NAV_KINDS = ["openApp", "openUrl", "setFilter"];

	function randomId() {
		var bytes = new Uint8Array(16);
		window.crypto.getRandomValues(bytes);
		return Array.prototype.map.call(bytes, function (b) { return ("0" + b.toString(16)).slice(-2); }).join("");
	}

	/**
	 * @param {object} opts
	 * @param {HTMLIFrameElement} opts.frame        the iframe that loads <edge>/embed/
	 * @param {string} opts.edgeOrigin              origin of the edge, the only peer that is listened to
	 * @param {string} opts.icfBase                 e.g. /sap/bc/zsfagents
	 * @param {function():Promise<object>} opts.getContext  resolves {surface, surfaceName, app, theme, context:{semanticObject,key}|null}
	 * @param {object} opts.navigation              {navigate(target, params), openUrl(url)}
	 * @param {string[]} [opts.allowedKinds]        the plugin or section configuration (layer 3)
	 * @param {object} [opts.staticConfig]          no ICF service on this surface (Work Zone): use this config, skip ICF context reads
	 * @param {function():Promise<{token:string,expiresIn:number}>} [opts.getToken]  replaces the ICF /jwt call (Work Zone handoff)
	 */
	function Bridge(opts) {
		this.opts = opts;
		this._config = null;
		this._onMessage = this._handle.bind(this);
		window.addEventListener("message", this._onMessage);
	}

	Bridge.prototype.destroy = function () {
		window.removeEventListener("message", this._onMessage);
	};

	Bridge.prototype._icf = function (route, init) {
		var headers = Object.assign({ "X-SfAgents": "1", Accept: "application/json" }, (init && init.headers) || {});
		return fetch(this.opts.icfBase + "/" + route, Object.assign({ credentials: "same-origin", cache: "no-store" }, init, { headers: headers }))
			.then(function (res) {
				return res.json().catch(function () { return {}; }).then(function (body) {
					if (!res.ok) { throw new Error(body.error || "SAP answered HTTP " + res.status); }
					return body;
				});
			});
	};

	Bridge.prototype.config = function () {
		var self = this;
		if (self._config) { return Promise.resolve(self._config); }
		if (self.opts.staticConfig) { self._config = self.opts.staticConfig; return Promise.resolve(self._config); }
		return self._icf("config").then(function (cfg) { self._config = cfg; return cfg; });
	};

	/** Settings the SPA may rely on: the ABAP side (ZSFAGENTS_CFG) intersected with this surface's configuration. */
	Bridge.prototype._settings = function (cfg) {
		var author = this.opts.allowedKinds;
		var kinds = (cfg.settings.writebackKinds || []).filter(function (k) { return !author || author.indexOf(k) >= 0; });
		return {
			agentFqn: cfg.settings.agentFqn || undefined,
			allowWriteback: !!cfg.settings.allowWriteback && kinds.length > 0,
			writebackKinds: kinds,
			updatableFields: cfg.settings.updatableFields || [],
			createObjects: cfg.settings.createObjects || []
		};
	};

	Bridge.prototype.buildInit = function () {
		var self = this;
		return Promise.all([self.config(), self.opts.getContext()]).then(function (r) {
			var cfg = r[0];
			var where = r[1] || {};
			var base = {
				user: cfg.user,
				settings: self._settings(cfg),
				surface: where.surface,
				surfaceName: where.surfaceName,
				system: cfg.system,
				app: where.app,
				theme: where.theme
			};
			var ref = where.context;
			if (!ref || !ref.semanticObject) { return Object.assign({ context: null }, base); }
			if (!ref.key || self.opts.staticConfig) { return Object.assign({ context: { semanticObject: ref.semanticObject, key: ref.key, fields: {} } }, base); }
			// Field values come from the allowlisted CDS view under the user's own authorizations; a refusal just means no fields.
			return self._icf("context", {
				method: "POST",
				headers: { "Content-Type": "application/json", "X-CSRF-Token": cfg.csrf },
				body: JSON.stringify({ semanticObject: ref.semanticObject, key: ref.key })
			}).then(function (ctx) { return Object.assign({ context: ctx }, base); },
				function () { return Object.assign({ context: { semanticObject: ref.semanticObject, key: ref.key, fields: {} } }, base); });
		});
	};

	/** Tell the SPA the user moved to another app or object (the panel outlives one app). */
	Bridge.prototype.pushContext = function () {
		var self = this;
		return self.buildInit().then(function (init) {
			var win = self.opts.frame.contentWindow;
			if (win) { win.postMessage({ src: SRC, v: 1, type: "contextChanged", data: init }, self.opts.edgeOrigin); }
		}).catch(function () { /* the next init will retry */ });
	};

	Bridge.prototype._action = function (action) {
		var self = this;
		var kind = action && action.action;
		return self.config().then(function (cfg) {
			var settings = self._settings(cfg);
			if (!settings.allowWriteback || settings.writebackKinds.indexOf(kind) < 0) {
				throw new Error("This action is turned off on this system");
			}
			if (NAV_KINDS.indexOf(kind) >= 0) { return self._navigate(action); }
			if (WRITE_KINDS.indexOf(kind) < 0) { throw new Error("Unsupported action"); }
			return self._icf("action", {
				method: "POST",
				headers: { "Content-Type": "application/json", "X-CSRF-Token": cfg.csrf, "X-SfAgents-Request": randomId() },
				body: JSON.stringify(action)
			});
		});
	};

	Bridge.prototype._navigate = function (action) {
		var nav = this.opts.navigation;
		if (action.action === "openUrl") {
			if (!/^https:\/\//i.test(String(action.url))) { throw new Error("Only https links can be opened"); }
			nav.openUrl(action.url);
			return Promise.resolve({ summary: "Opened the link." });
		}
		var params = action.action === "setFilter" ? action.filters : action.params;
		return nav.navigate({ semanticObject: action.semanticObject, action: action.launchAction || "display" }, params || {})
			.then(function () { return { summary: "Opened " + action.semanticObject + "." }; });
	};

	Bridge.prototype._handle = function (e) {
		var frame = this.opts.frame;
		if (e.origin !== this.opts.edgeOrigin || e.source !== frame.contentWindow) { return; }
		var m = e.data;
		if (!m || typeof m !== "object" || m.src !== SRC || typeof m.id !== "string") { return; }
		var reply = function (ok, data, error) {
			var msg = { src: SRC, id: m.id, ok: ok };
			if (ok) { msg.data = data; } else { msg.error = error; }
			e.source.postMessage(msg, e.origin);
		};
		var fail = function (err) { reply(false, undefined, err && err.message ? err.message : "SAP could not complete the request"); };
		if (m.type === "init") {
			this.buildInit().then(function (init) { reply(true, init); }, fail);
		} else if (m.type === "getJwt") {
			(this.opts.getToken ? this.opts.getToken() : this._icf("jwt").then(function (r) { return { token: r.token, expiresIn: r.expiresIn }; }))
				.then(function (r) { reply(true, { jwt: r.token, expiresIn: r.expiresIn }); }, fail);
		} else if (m.type === "action") {
			this._action(m.action).then(function (r) { reply(true, r); }, fail);
		} else {
			reply(false, undefined, "Unsupported request");
		}
	};

	return Bridge;
});
