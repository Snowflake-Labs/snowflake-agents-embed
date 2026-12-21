/*
 * A docked panel that frames the edge-served chat. Built with the DOM API and CSSOM only, so it runs under the launchpad's
 * strict Content-Security-Policy (no inline style attributes, no inline scripts). The iframe loads <edge>/embed/?inst=<this origin>.
 */
sap.ui.define([], function () {
	"use strict";

	function Panel(opts) {
		this.opts = opts; // {edgeOrigin, title, iconUrl, onOpen}
		this.root = document.createElement("div");
		this.root.className = "sfaPanel";
		this.root.setAttribute("role", "complementary");
		this.root.setAttribute("aria-label", opts.title);

		var header = document.createElement("div");
		header.className = "sfaPanelHeader";
		var icon = document.createElement("img");
		icon.src = opts.iconUrl;
		icon.alt = "";
		var title = document.createElement("span");
		title.className = "sfaPanelTitle";
		title.textContent = opts.title;
		var close = document.createElement("button");
		close.className = "sfaPanelClose";
		close.type = "button";
		close.setAttribute("aria-label", "Close");
		close.textContent = "×";
		close.addEventListener("click", this.close.bind(this));
		header.append(icon, title, close);

		this.frame = document.createElement("iframe");
		this.frame.title = opts.title;
		this.frame.setAttribute("allow", "clipboard-write");
		this.frame.setAttribute("referrerpolicy", "no-referrer");
		this.root.append(header, this.frame);
		document.body.appendChild(this.root);
		this._loaded = false;
	}

	/** The frame loads on first open, so users who never open the panel cost the edge nothing. */
	Panel.prototype.open = function () {
		if (!this._loaded) {
			this.frame.src = this.opts.edgeOrigin + "/embed/?inst=" + encodeURIComponent(window.location.origin);
			this._loaded = true;
		}
		this.root.classList.add("sfaPanelOpen");
		if (this.opts.onOpen) { this.opts.onOpen(); }
	};

	Panel.prototype.close = function () { this.root.classList.remove("sfaPanelOpen"); };
	Panel.prototype.toggle = function () { return this.isOpen() ? this.close() : this.open(); };
	Panel.prototype.isOpen = function () { return this.root.classList.contains("sfaPanelOpen"); };
	Panel.prototype.destroy = function () { this.root.remove(); };

	return Panel;
});
