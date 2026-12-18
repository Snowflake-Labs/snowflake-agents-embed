/*
 * Puts ChatSection on the object the user has open.
 *
 * Fiori elements: a sap.uxap.ObjectPageSection on the page layout (created in that window's UI5
 * core, because the app often runs in an iframe).
 *
 * SalesOrder-display on S/4 is SAP GUI for HTML (VA03), which has no object-page layout: the
 * plugin splits the launchpad app canvas and docks the chat under the GUI.
 */
sap.ui.define(["./Shell", "./section/ChatSection"], function (Shell, ChatSection) {
	"use strict";

	var TITLE = "Snowflake Agents";
	var SECTION_ID = "zsfagentsObjectPageSection";
	var HOST_ID = "sfaObjectPageHost";
	var MAX_TRIES = 120;
	var RETRY_MS = 250;
	var DISPLAY_OBJECTS = { SalesOrder: true };

	function docs() {
		var out = [document];
		var iframes = document.querySelectorAll("iframe");
		for (var i = 0; i < iframes.length; i++) {
			try {
				if (iframes[i].contentDocument) { out.push(iframes[i].contentDocument); }
			} catch (e) { /* cross-origin */ }
		}
		return out;
	}

	function findUxap() {
		var list = docs();
		for (var i = 0; i < list.length; i++) {
			var el = list[i].querySelector(".sapUxAPObjectPageLayout");
			if (el && list[i].defaultView) {
				return { el: el, win: list[i].defaultView };
			}
		}
		return null;
	}

	function findAppIframe() {
		return document.getElementById("__container1-iframe")
			|| document.querySelector(".sapUshellApplicationContainer iframe, .sapUShellApplicationContainer iframe")
			|| document.querySelector("iframe[id$='-iframe']");
	}

	function loadUxap(win) {
		return new Promise(function (resolve, reject) {
			var sapUi = win.sap && win.sap.ui;
			if (!sapUi || typeof sapUi.require !== "function") {
				reject(new Error("no sap.ui"));
				return;
			}
			if (sapUi.loader && typeof sapUi.loader.config === "function") {
				sapUi.loader.config({ paths: { "zsfagents/ui": "/sap/bc/ui5_ui5/sap/zsfagents_ui" } });
			}
			sapUi.require(
				["sap/uxap/ObjectPageSection", "sap/uxap/ObjectPageSubSection", "sap/ui/core/Element", "zsfagents/ui/section/ChatSection"],
				function (ObjectPageSection, ObjectPageSubSection, Element, Section) {
					resolve({
						ObjectPageSection: ObjectPageSection,
						ObjectPageSubSection: ObjectPageSubSection,
						Element: Element,
						ChatSection: Section,
						win: win
					});
				},
				reject
			);
		});
	}

	function layoutOf(found, Element) {
		if (typeof Element.closestTo === "function") {
			return Element.closestTo(found.el);
		}
		return typeof Element.getElementById === "function" ? Element.getElementById(found.el.id) : null;
	}

	function clearTimer(state) {
		if (state.timer) {
			clearTimeout(state.timer);
			state.timer = null;
		}
	}

	function detach(state) {
		clearTimer(state);
		state.tries = 0;
		if (state.section && !state.section.bIsDestroyed) {
			try { state.section.destroy(); } catch (e) { /* host page already tore the layout down */ }
		}
		if (state.chat && !state.chat.bIsDestroyed) {
			try { state.chat.destroy(); } catch (e) { /* */ }
		}
		state.section = null;
		state.chat = null;
		var host = document.getElementById(HOST_ID);
		if (host && host.parentNode) {
			var canvas = host.parentNode;
			canvas.classList.remove("sfaAppCanvasSplit");
			host.parentNode.removeChild(host);
		}
		state.iframe = null;
	}

	function attachFiori(state, mods, layout, semanticObject, key, allowedKinds) {
		var existing = typeof mods.Element.getElementById === "function"
			? mods.Element.getElementById(SECTION_ID)
			: null;
		if (existing && existing.getParent() === layout && state.chat) {
			state.chat.setSemanticObject(semanticObject);
			state.chat.setKey(key || "");
			return true;
		}
		if (existing) {
			try { existing.destroy(); } catch (e) { /* replaced */ }
		}
		var chat = new mods.ChatSection({
			semanticObject: semanticObject,
			key: key || "",
			allowedKinds: allowedKinds
		});
		var section = new mods.ObjectPageSection({
			id: SECTION_ID,
			title: TITLE,
			titleUppercase: false,
			subSections: [
				new mods.ObjectPageSubSection({
					title: TITLE,
					blocks: [chat]
				})
			]
		});
		var sections = typeof layout.getSections === "function" ? layout.getSections() : [];
		var at = sections.length ? 1 : 0;
		if (typeof layout.insertSection === "function") {
			layout.insertSection(section, Math.min(at, sections.length));
		} else if (typeof layout.addSection === "function") {
			layout.addSection(section);
		} else {
			chat.destroy();
			section.destroy();
			return false;
		}
		state.section = section;
		state.chat = chat;
		return true;
	}

	function attachGui(state, semanticObject, key, allowedKinds) {
		var iframe = findAppIframe();
		if (!iframe || !iframe.parentNode) { return false; }
		var ready = false;
		try {
			ready = !!(iframe.contentDocument && (iframe.contentDocument.body || iframe.contentDocument.title));
		} catch (e) {
			ready = iframe.offsetHeight > 0;
		}
		if (!ready) { return false; }

		var canvas = iframe.parentNode;
		var host = document.getElementById(HOST_ID);
		if (!host) {
			host = document.createElement("div");
			host.id = HOST_ID;
			host.className = "sfaAppSection";
			var title = document.createElement("div");
			title.className = "sfaAppSectionTitle";
			title.textContent = TITLE;
			var mount = document.createElement("div");
			mount.id = HOST_ID + "Mount";
			mount.className = "sfaAppSectionMount";
			host.appendChild(title);
			host.appendChild(mount);
			canvas.classList.add("sfaAppCanvasSplit");
			state.iframe = iframe;
			canvas.insertBefore(host, iframe);
		}
		if (state.chat) {
			state.chat.setSemanticObject(semanticObject);
			state.chat.setKey(key || "");
			return true;
		}
		var chat = new ChatSection({
			semanticObject: semanticObject,
			key: key || "",
			allowedKinds: allowedKinds
		});
		chat.placeAt(HOST_ID + "Mount");
		state.chat = chat;
		return true;
	}

	function attach(state, semanticObject, key, allowedKinds) {
		clearTimer(state);
		var uxap = findUxap();
		if (uxap) {
			loadUxap(uxap.win).then(function (mods) {
				var layout = layoutOf(uxap, mods.Element);
				if (layout) { attachFiori(state, mods, layout, semanticObject, key, allowedKinds); }
			});
			return;
		}
		if (attachGui(state, semanticObject, key, allowedKinds)) { return; }
		state.tries = (state.tries || 0) + 1;
		if (state.tries > MAX_TRIES) { return; }
		state.timer = setTimeout(function () {
			attach(state, semanticObject, key, allowedKinds);
		}, RETRY_MS);
	}

	return {
		watch: function (opts) {
			var allowedKinds = (opts && opts.allowedKinds) || "openApp,openUrl,setFilter";
			var state = {};

			function sync() {
				var intent = Shell.parseIntent(window.location.hash);
				var onPage = intent
					&& intent.action === "display"
					&& DISPLAY_OBJECTS[intent.semanticObject];
				if (!onPage) {
					detach(state);
					return;
				}
				var key = Shell.parseKey(window.location.hash, intent.semanticObject);
				attach(state, intent.semanticObject, key, allowedKinds);
			}

			sync();
			return Shell.onAppChanged(sync);
		}
	};
});
