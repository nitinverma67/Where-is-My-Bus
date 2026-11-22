(function () {
  "use strict";

  var firebaseConfig = {
    apiKey: "AIzaSyD2S-t3Pw2_s-MchYp0Lf8emeHQKaqnqzM",
    authDomain: "where-is-my-project-01.firebaseapp.com",
    databaseURL: "https://where-is-my-project-01-default-rtdb.firebaseio.com",
    projectId: "where-is-my-project-01",
    storageBucket: "where-is-my-project-01.firebasestorage.app",
    messagingSenderId: "633017050169",
    appId: "1:633017050169:web:e9cd3a8dbf21f7752cd9e8",
    measurementId: "G-XYVM8NE6JY"
  };

  if (!window.firebase) {
    console.error("[WIMB Firebase] Firebase SDK is not loaded.");
  } else {
    if (!firebase.apps || !firebase.apps.length) {
      firebase.initializeApp(firebaseConfig);
    }
    window.database = firebase.database();
    window.firebaseAuth = typeof firebase.auth === "function" ? firebase.auth() : null;
  }

  var authPromise = null;
  window.firebaseAuthError = "";

  window.ensureFirebaseAuth = function () {
    if (!window.firebaseAuth) {
      return Promise.resolve(null);
    }
    if (window.firebaseAuth.currentUser) {
      window.firebaseAuthError = "";
      return Promise.resolve(window.firebaseAuth.currentUser);
    }
    if (authPromise) {
      return authPromise;
    }

    authPromise = new Promise(function (resolve) {
      var settled = false;
      var finish = function (user) {
        if (!settled) {
          settled = true;
          resolve(user || null);
        }
      };

      var unsubscribe = window.firebaseAuth.onAuthStateChanged(function (user) {
        if (user) {
          window.firebaseAuthError = "";
          if (typeof unsubscribe === "function") unsubscribe();
          finish(user);
        }
      });

      window.firebaseAuth.signInAnonymously().then(function (cred) {
        window.firebaseAuthError = "";
        if (typeof unsubscribe === "function") unsubscribe();
        finish(cred && cred.user ? cred.user : window.firebaseAuth.currentUser);
      }).catch(function (error) {
        if (typeof unsubscribe === "function") unsubscribe();
        var msg = error && error.message ? error.message : String(error || "Auth unavailable");
        window.firebaseAuthError = msg;
        console.warn("[WIMB Auth] Anonymous sign-in unavailable:", msg);
        finish(null);
      });

      setTimeout(function () {
        finish(window.firebaseAuth.currentUser || null);
      }, 4000);
    });

    return authPromise;
  };

  window.normalizeBusId = function (value) {
    return String(value || "")
      .trim()
      .toUpperCase()
      .replace(/\s+/g, "-");
  };

  window.formatRelativeAge = function (timestampMs) {
    var ms = Number(timestampMs);
    if (!Number.isFinite(ms) || ms <= 0) return "No signal";
    var diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
    if (diffSec < 5) return "Just now";
    if (diffSec < 60) return diffSec + "s ago";
    var diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return diffMin + "m ago";
    var diffHr = Math.floor(diffMin / 60);
    return diffHr + "h ago";
  };

  /* Dual-channel live location sync (localStorage + BroadcastChannel alongside Firebase RTDB)
     so same-browser tabs update instantaneously and never silently stall. */
  var LIVE_STORAGE_KEY = "wimb_live_locations_v1";
  var liveChannel = typeof BroadcastChannel === "function"
    ? new BroadcastChannel("wimb_live_locations")
    : null;

  function readLocalLiveMap() {
    try {
      var parsed = JSON.parse(localStorage.getItem(LIVE_STORAGE_KEY) || "{}");
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch (_) {
      return {};
    }
  }

  window.WIMBLiveSync = {
    readAll: readLocalLiveMap,

    readBus: function (busId) {
      var key = window.normalizeBusId(busId);
      if (!key) return null;
      var all = readLocalLiveMap();
      return all[key] || null;
    },

    writeLocal: function (busId, payload) {
      var key = window.normalizeBusId(busId);
      if (!key || !payload) return;
      var all = readLocalLiveMap();
      all[key] = payload;
      try {
        localStorage.setItem(LIVE_STORAGE_KEY, JSON.stringify(all));
      } catch (_) {
        // Ignore storage quota errors
      }
      if (liveChannel) {
        try {
          liveChannel.postMessage({ busId: key, payload: payload, all: all });
        } catch (_) {
          // Ignore channel post errors
        }
      }
    },

    subscribe: function (callback) {
      if (typeof callback !== "function") return function () {};
      var onStorage = function (event) {
        if (!event || event.key === LIVE_STORAGE_KEY) {
          callback(readLocalLiveMap());
        }
      };
      var onMessage = function (event) {
        if (event && event.data && event.data.all) {
          callback(event.data.all);
        } else {
          callback(readLocalLiveMap());
        }
      };
      window.addEventListener("storage", onStorage);
      if (liveChannel) {
        liveChannel.addEventListener("message", onMessage);
      }
      return function () {
        window.removeEventListener("storage", onStorage);
        if (liveChannel) {
          liveChannel.removeEventListener("message", onMessage);
        }
      };
    },

    withTimeout: function (promise, timeoutMs, timeoutLabel) {
      return new Promise(function (resolve, reject) {
        var settled = false;
        var timer = setTimeout(function () {
          if (!settled) {
            settled = true;
            reject(new Error(timeoutLabel || "Firebase sync timed out"));
          }
        }, timeoutMs || 8000);

        Promise.resolve(promise).then(function (val) {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            resolve(val);
          }
        }).catch(function (err) {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            reject(err);
          }
        });
      });
    }
  };

  if (window.firebaseAuth) {
    window.ensureFirebaseAuth();
  }
})();
