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
  var lastSyncedJson = {};
  var refs = {};

  function parse(value) {
    try {
      return JSON.parse(value);
    } catch (_) {
      return value;
    }
  }

  function normalizeRemoteValue(val, key) {
    if (Array.isArray(val)) {
      var filtered = val.filter(function (item) {
        return item !== null && item !== undefined;
      });
      if (key === "wimb_demo_pickups_v2" && typeof window.isWIMBPickupValid === "function") {
        filtered = filtered.filter(function (item) {
          return window.isWIMBPickupValid(item);
        });
      }
      return filtered;
    }
    return val;
  }

  function attachSync() {
    Object.keys(keyPaths).forEach(function (key) {
      var path = keyPaths[key];
      var ref = window.database.ref(path);
      refs[key] = ref;

      ref.on("value", function (snapshot) {
        var raw = snapshot.val();
        if (raw === null || raw === undefined) return;

        var remote = normalizeRemoteValue(raw, key);
        var remoteText = JSON.stringify(remote);
        var local = localStorage.getItem(key);

        var normalizedLocalText = "";
        if (local !== null) {
          try {
            normalizedLocalText = JSON.stringify(normalizeRemoteValue(JSON.parse(local), key));
          } catch (_) {
            normalizedLocalText = local;
          }
        }

        if (normalizedLocalText !== remoteText && lastSyncedJson[key] !== remoteText) {
          lastSyncedJson[key] = remoteText;
          applyingRemote = true;
          try {
            originalSetItem.call(localStorage, key, remoteText);
          } finally {
            applyingRemote = false;
          }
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
    var strVal = String(value);
    originalSetItem.call(this, key, strVal);

    if (applyingRemote || !Object.prototype.hasOwnProperty.call(keyPaths, key)) return;

    var parsed = parse(strVal);
    var normalized = normalizeRemoteValue(parsed, key);
    var serialized = JSON.stringify(normalized);

    if (lastSyncedJson[key] === serialized) return;
    lastSyncedJson[key] = serialized;

    var ref = refs[key] || window.database.ref(keyPaths[key]);
    if (!ref) return;

    var write = function () {
      return ref.set(normalized).catch(function (error) {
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
          var normalized = normalizeRemoteValue(value, key);
          lastSyncedJson[key] = JSON.stringify(normalized);
          return ref.set(normalized);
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
