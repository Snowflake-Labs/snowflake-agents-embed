CLASS zcl_sfagents_gui_js DEFINITION PUBLIC FINAL CREATE PUBLIC.
  PUBLIC SECTION.
    "! The bridge script of the SAP GUI page. Generated from apps/sap/abap/gui/gui.js by scripts/lib/gen_gui_js.py: do not edit.
    CLASS-METHODS source RETURNING VALUE(js) TYPE string.
ENDCLASS.

CLASS zcl_sfagents_gui_js IMPLEMENTATION.
  METHOD source.
    js = js && `/*`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && ` * SAP GUI surface: runs in the HTML viewer's browser control, outside any SAP browser session. It frames <edge>/embed/ and`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && ` * answers the same postMessage bridge as the launchpad plugin (init, getJwt, action). Identity comes from the GUI session`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && ` * token the anonymous ICF service issued for the launch code. Everything that must run under the user's own authorizations`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && ` * (field values, writes) goes back to the user's SAP GUI session as a sapevent and returns through a short-lived mailbox row.`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && ` * The JWT is signed in that same session, so the anonymous service never touches the signing key.`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && ` * Loaded inline after ``var SFA_GUI = {token, edge, so, key}``; the service serves it from zcl_sfagents_gui_js.`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && ` */`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `(function () {`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `  "use strict";`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `  var SRC = "snowflake-agents";`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `  var GUI_KINDS = ["openUrl", "addNote", "updateField", "createDraft"];`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `  var frame = document.getElementById("sfaFrame");`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `  var form = document.getElementById("sfaEvent");`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `  var cached = null;`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `  function randomId() {`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `    var bytes = new Uint8Array(16);`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `    window.crypto.getRandomValues(bytes);`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `    return Array.prototype.map.call(bytes, function (b) { return ("0" + b.toString(16)).slice(-2); }).join("");`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `  }`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `  function icf(route) {`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `    return fetch(route, { credentials: "omit", cache: "no-store", headers: { "X-SfAgents": "1", "X-SfAgents-Gui": SFA_GUI.token, Accept: "application/`.
    js = js && `json" } })`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `      .then(function (res) {`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `        return res.json().catch(function () { return {}; }).then(function (body) {`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `          if (!res.ok) { var err = new Error(body.error || "SAP answered HTTP " + res.status); err.status = res.status; throw err; }`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `          return body;`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `        });`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `      });`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `  }`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `  function config() {`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `    if (cached) { return Promise.resolve(cached); }`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `    return icf("config").then(function (cfg) { cached = cfg; return cfg; });`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `  }`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `  function settings(cfg) {`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `    var kinds = (cfg.settings.writebackKinds || []).filter(function (k) { return GUI_KINDS.indexOf(k) >= 0; });`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `    return {`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `      agentFqn: cfg.settings.agentFqn || undefined,`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `      allowWriteback: !!cfg.settings.allowWriteback && kinds.length > 0,`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `      writebackKinds: kinds,`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `      updatableFields: cfg.settings.updatableFields || [],`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `      createObjects: cfg.settings.createObjects || []`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `    };`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `  }`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `  /** Hand one request to the user's SAP GUI session (ABAP event SAPEVENT) and wait for its answer in the mailbox. */`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `  function viaGui(kind, payload) {`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `    var id = randomId();`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `    form.action = "SAPEVENT:" + kind;`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `    form.elements.id.value = id;`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `    form.elements.d.value = JSON.stringify(payload);`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `    form.submit();`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `    var started = Date.now();`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `    return new Promise(function (resolve, reject) {`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `      (function poll() {`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `        fetch("result?id=" + id, { credentials: "omit", cache: "no-store", headers: { "X-SfAgents": "1", "X-SfAgents-Gui": SFA_GUI.token } })`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `          .then(function (res) {`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `            if (res.status === 200) { return res.json().then(resolve); }`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `            if (res.status !== 404) { return res.json().catch(function () { return {}; }).then(function (b) { reject(new Error(b.error || "SAP answere`.
    js = js && `d HTTP " + res.status)); }); }`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `            if (Date.now() - started > 45000) { return reject(new Error("SAP GUI did not answer: is the ZSFAGENTS_GUI window still open?")); }`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `            window.setTimeout(poll, 400);`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `          }, reject);`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `      })();`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `    });`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `  }`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `  function buildInit() {`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `    return config().then(function (cfg) {`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `      var base = {`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `        user: cfg.user, settings: settings(cfg), surface: "gui", surfaceName: "SAP GUI", system: cfg.system,`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `        app: SFA_GUI.so ? SFA_GUI.so + "-display" : undefined, theme: "light"`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `      };`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `      if (!SFA_GUI.so) { return Object.assign({ context: null }, base); }`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `      if (!SFA_GUI.key) { return Object.assign({ context: { semanticObject: SFA_GUI.so, fields: {} } }, base); }`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `      return viaGui("context", { semanticObject: SFA_GUI.so, key: SFA_GUI.key }).then(function (r) {`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `        return Object.assign({ context: r.ok ? r.data : { semanticObject: SFA_GUI.so, key: SFA_GUI.key, fields: {} } }, base);`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `      }, function () { return Object.assign({ context: { semanticObject: SFA_GUI.so, key: SFA_GUI.key, fields: {} } }, base); });`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `    });`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `  }`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `  function runAction(action) {`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `    var kind = action && action.action;`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `    return config().then(function (cfg) {`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `      var s = settings(cfg);`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `      if (!s.allowWriteback || s.writebackKinds.indexOf(kind) < 0) { throw new Error("This action is turned off on this system"); }`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `      if (kind === "openUrl" && !/^https:\/\//i.test(String(action.url))) { throw new Error("Only https links can be opened"); }`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `      return viaGui("action", action).then(function (r) {`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `        if (!r.ok) { throw new Error(r.error || "SAP refused the action"); }`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `        return r.data;`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `      });`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `    });`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `  }`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `  window.addEventListener("message", function (e) {`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `    if (e.origin !== SFA_GUI.edge || e.source !== frame.contentWindow) { return; }`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `    var m = e.data;`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `    if (!m || typeof m !== "object" || m.src !== SRC || typeof m.id !== "string") { return; }`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `    function reply(ok, data, error) {`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `      var msg = { src: SRC, id: m.id, ok: ok };`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `      if (ok) { msg.data = data; } else { msg.error = error; }`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `      e.source.postMessage(msg, e.origin);`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `    }`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `    function fail(err) { reply(false, undefined, err && err.message ? err.message : "SAP could not complete the request"); }`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `    if (m.type === "init") {`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `      buildInit().then(function (init) { reply(true, init); }, fail);`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `    } else if (m.type === "getJwt") {`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `      viaGui("jwt", {}).then(function (r) {`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `        if (!r.ok) { throw new Error(r.error || "SAP refused to sign in"); }`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `        reply(true, { jwt: r.data.token, expiresIn: r.data.expiresIn });`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `      }).catch(fail);`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `    } else if (m.type === "action") {`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `      runAction(m.action).then(function (r) { reply(true, r); }, fail);`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `    } else {`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `      reply(false, undefined, "Unsupported request");`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `    }`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `  });`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `  window.history.replaceState(null, "", window.location.pathname);`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `  frame.src = SFA_GUI.edge + "/embed/?inst=" + encodeURIComponent(window.location.origin);`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && `})();`.
    js = js && cl_abap_char_utilities=>newline.
    js = js && cl_abap_char_utilities=>newline.
  ENDMETHOD.
ENDCLASS.
