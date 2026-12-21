/*
 * The header button, shared by the launchpad plugin and the Work Zone plugin. UI5 1.13x renders the header as a web component
 * shellbar that takes only registered icon names, so there the logo stays in the panel and the button uses a stock icon;
 * older shells accept the logo image directly.
 */
sap.ui.define([], function () {
	"use strict";

	var STOCK_ICON = "sap-icon://ai";

	/** The shellbar renders our item as <ui5-shellbar-item tooltip=title> a moment after it is created, so poll briefly. */
	function useStockIcon(title, triesLeft) {
		var tags = document.querySelectorAll("[tooltip]");
		for (var i = 0; i < tags.length; i++) {
			if (/^UI5-SHELLBAR-ITEM/i.test(tags[i].tagName) && tags[i].getAttribute("tooltip") === title) {
				var id = tags[i].id;
				sap.ui.require(["sap/ui/core/Element"], function (Element) {
					var control = Element.getElementById(id);
					if (control && control.setIcon) { control.setIcon(STOCK_ICON); }
				});
				return;
			}
		}
		if (triesLeft > 0) { window.setTimeout(function () { useStockIcon(title, triesLeft - 1); }, 250); }
	}

	return {
		/** @param {{iconUrl:string,title:string,press:function}} opts */
		add: function (opts) {
			return sap.ushell.Container.getServiceAsync("Extension").then(function (extension) {
				return extension.createHeaderItem({
					icon: opts.iconUrl,
					tooltip: opts.title,
					ariaLabel: opts.title,
					press: opts.press
				}, { position: "end" });
			}).then(function (item) {
				item.showForAllApps();
				item.showOnHome();
				useStockIcon(opts.title, 40);
				return item;
			});
		}
	};
});
