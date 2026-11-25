(function () {
  "use strict";

  if (!window.firebase || !window.database) {
    console.error("[WIMB sync] Firebase is not initialized.");
    return;
  }

  var keyPaths = {
    wimb_management_data_v1: "shared/managementData",
    wimb_demo_notices_v2: "shared/notices",
    wimb_demo_pickups_v2: "shared/pickups",
    wimb_student_accounts_v1: "shared/studentAccounts"
  };

  var originalSetItem = Storage.prototype.setItem;
  var applyingRemote = false;
  var refs = {};

  function parse(value) {
    try {
      return JSON.parse(value);
    } catch (_) {
      return value;
    }
  }

  function attachSync() {
    Object.keys(keyPaths).forEach(function (key) {
      var path = keyPaths[key];
      var ref = window.database.ref(path);
      refs[key] = ref;

      ref.on("value", function (snapshot) {
        var remote = snapshot.val();
        var local = localStorage.getItem(key);
        if (remote === null) return;

        var remoteText = JSON.stringify(remote);
        if (local !== remoteText) {
          applyingRemote = true;
          originalSetItem.call(localStorage, key, remoteText);
          applyingRemote = false;
          window.dispatchEvent(new CustomEvent("wimb:data-updated", {
            detail: { key: key, path: path }
          }));
        }
      }, function (error) {
        console.warn("[WIMB sync] Read skipped for " + path + ":", error && error.message ? error.message : error);
      });
    });
  }

  Storage.prototype.setItem = function (key, value) {
    originalSetItem.call(this, key, value);
    if (applyingRemote || !Object.prototype.hasOwnProperty.call(keyPaths, key)) return;
    var ref = refs[key] || window.database.ref(keyPaths[key]);
    if (!ref) return;
    var payload = parse(String(value));
    var write = function () {
      return ref.set(payload).catch(function (error) {
        console.warn("[WIMB sync] Write failed for " + key + ":", error && error.message ? error.message : error);
      });
    };
    if (typeof window.ensureFirebaseAuth === "function") {
      window.ensureFirebaseAuth().then(write);
    } else {
      write();
    }
  };

  window.WIMBCloud = {
    seed: function (key, value) {
      var path = keyPaths[key];
      if (!path) return Promise.resolve();
      var ready = typeof window.ensureFirebaseAuth === "function"
        ? window.ensureFirebaseAuth()
        : Promise.resolve();

      return ready.then(function () {
        var ref = refs[key] || window.database.ref(path);
        return ref.once("value").then(function (snapshot) {
          if (snapshot.exists()) return;
          return ref.set(value);
        });
      }).catch(function (error) {
        console.warn("[WIMB sync] Initial seed skipped for " + key + ":", error && error.message ? error.message : error);
      });
    }
  };

  if (typeof window.ensureFirebaseAuth === "function") {
    window.ensureFirebaseAuth().then(attachSync);
  } else {
    attachSync();
  }
})();
