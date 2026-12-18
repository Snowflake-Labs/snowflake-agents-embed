/*
 * SAP GUI surface: runs in the HTML viewer's browser control, outside any SAP browser session. It frames <edge>/embed/ and
 * answers the same postMessage bridge as the launchpad plugin (init, getJwt, action). Identity comes from the GUI session
 * token the anonymous ICF service issued for the launch code. Everything that must run under the user's own authorizations
 * (field values, writes) goes back to the user's SAP GUI session as a sapevent and returns through a short-lived mailbox row.
 * The JWT is signed in that same session, so the anonymous service never touches the signing key.
 * Loaded inline after `var SFA_GUI = {token, edge, so, key}`; the service serves it from zcl_sfagents_gui_js.
 */
(function () {
	"use strict";
	var SRC = "snowflake-agents";
	var GUI_KINDS = ["openUrl", "addNote", "updateField", "createDraft"];
	var frame = document.getElementById("sfaFrame");
	var form = document.getElementById("sfaEvent");
	var cached = null;

	function randomId() {
		var bytes = new Uint8Array(16);
		window.crypto.getRandomValues(bytes);
		return Array.prototype.map.call(bytes, function (b) { return ("0" + b.toString(16)).slice(-2); }).join("");
	}

	function icf(route) {
		return fetch(route, { credentials: "omit", cache: "no-store", headers: { "X-SfAgents": "1", "X-SfAgents-Gui": SFA_GUI.token, Accept: "application/json" } })
			.then(function (res) {
				return res.json().catch(function () { return {}; }).then(function (body) {
					if (!res.ok) { var err = new Error(body.error || "SAP answered HTTP " + res.status); err.status = res.status; throw err; }
					return body;
				});
			});
	}

	function config() {
		if (cached) { return Promise.resolve(cached); }
		return icf("config").then(function (cfg) { cached = cfg; return cfg; });
	}

	function settings(cfg) {
		var kinds = (cfg.settings.writebackKinds || []).filter(function (k) { return GUI_KINDS.indexOf(k) >= 0; });
		return {
			agentFqn: cfg.settings.agentFqn || undefined,
			allowWriteback: !!cfg.settings.allowWriteback && kinds.length > 0,
			writebackKinds: kinds,
			updatableFields: cfg.settings.updatableFields || [],
			createObjects: cfg.settings.createObjects || []
		};
	}

	/** Hand one request to the user's SAP GUI session (ABAP event SAPEVENT) and wait for its answer in the mailbox. */
	function viaGui(kind, payload) {
		var id = randomId();
		form.action = "SAPEVENT:" + kind;
		form.elements.id.value = id;
		form.elements.d.value = JSON.stringify(payload);
		form.submit();
		var started = Date.now();
		return new Promise(function (resolve, reject) {
			(function poll() {
				fetch("result?id=" + id, { credentials: "omit", cache: "no-store", headers: { "X-SfAgents": "1", "X-SfAgents-Gui": SFA_GUI.token } })
					.then(function (res) {
						if (res.status === 200) { return res.json().then(resolve); }
						if (res.status !== 404) { return res.json().catch(function () { return {}; }).then(function (b) { reject(new Error(b.error || "SAP answered HTTP " + res.status)); }); }
						if (Date.now() - started > 45000) { return reject(new Error("SAP GUI did not answer: is the ZSFAGENTS_GUI window still open?")); }
						window.setTimeout(poll, 400);
					}, reject);
			})();
		});
	}

	function buildInit() {
		return config().then(function (cfg) {
			var base = {
				user: cfg.user, settings: settings(cfg), surface: "gui", surfaceName: "SAP GUI", system: cfg.system,
				app: SFA_GUI.so ? SFA_GUI.so + "-display" : undefined, theme: "light"
			};
			if (!SFA_GUI.so) { return Object.assign({ context: null }, base); }
			if (!SFA_GUI.key) { return Object.assign({ context: { semanticObject: SFA_GUI.so, fields: {} } }, base); }
			return viaGui("context", { semanticObject: SFA_GUI.so, key: SFA_GUI.key }).then(function (r) {
				return Object.assign({ context: r.ok ? r.data : { semanticObject: SFA_GUI.so, key: SFA_GUI.key, fields: {} } }, base);
			}, function () { return Object.assign({ context: { semanticObject: SFA_GUI.so, key: SFA_GUI.key, fields: {} } }, base); });
		});
	}

	function runAction(action) {
		var kind = action && action.action;
		return config().then(function (cfg) {
			var s = settings(cfg);
			if (!s.allowWriteback || s.writebackKinds.indexOf(kind) < 0) { throw new Error("This action is turned off on this system"); }
			if (kind === "openUrl" && !/^https:\/\//i.test(String(action.url))) { throw new Error("Only https links can be opened"); }
			return viaGui("action", action).then(function (r) {
				if (!r.ok) { throw new Error(r.error || "SAP refused the action"); }
				return r.data;
			});
		});
	}

	window.addEventListener("message", function (e) {
		if (e.origin !== SFA_GUI.edge || e.source !== frame.contentWindow) { return; }
		var m = e.data;
		if (!m || typeof m !== "object" || m.src !== SRC || typeof m.id !== "string") { return; }
		function reply(ok, data, error) {
			var msg = { src: SRC, id: m.id, ok: ok };
			if (ok) { msg.data = data; } else { msg.error = error; }
			e.source.postMessage(msg, e.origin);
		}
		function fail(err) { reply(false, undefined, err && err.message ? err.message : "SAP could not complete the request"); }
		if (m.type === "init") {
			buildInit().then(function (init) { reply(true, init); }, fail);
		} else if (m.type === "getJwt") {
			viaGui("jwt", {}).then(function (r) {
				if (!r.ok) { throw new Error(r.error || "SAP refused to sign in"); }
				reply(true, { jwt: r.data.token, expiresIn: r.data.expiresIn });
			}).catch(fail);
		} else if (m.type === "action") {
			runAction(m.action).then(function (r) { reply(true, r); }, fail);
		} else {
			reply(false, undefined, "Unsupported request");
		}
	});

	window.history.replaceState(null, "", window.location.pathname);
	frame.src = SFA_GUI.edge + "/embed/?inst=" + encodeURIComponent(window.location.origin);
})();
