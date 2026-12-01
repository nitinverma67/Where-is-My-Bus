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
        authPromise = null;
        var msg = error && error.message ? error.message : String(error || "Auth unavailable");
        window.firebaseAuthError = msg;
        console.warn("[WIMB Auth] Anonymous sign-in fallback:", msg);
        finish(window.firebaseAuth.currentUser || null);
      });

      setTimeout(function () {
        if (!window.firebaseAuth.currentUser) {
          authPromise = null;
        }
        finish(window.firebaseAuth.currentUser || null);
      }, 4000);
    });

    return authPromise;
  };

  window.normalizeBusId = function (value) {
    return String(value || "")
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9-]+/g, "-")
      .replace(/-+/g, "-")
      .replace(/^-|-$/g, "");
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

  /* Route Distance Calculation Function (Stops / Waypoints / Road Path -> km) */
  window.calculateRouteDistanceKm = function (pointsOrStops) {
    if (!Array.isArray(pointsOrStops) || pointsOrStops.length < 2) return 0;

    var toRad = Math.PI / 180;
    var earthRadiusKm = 6371;
    var totalKm = 0;
    var prev = null;

    for (var i = 0; i < pointsOrStops.length; i++) {
      var item = pointsOrStops[i];
      var lat = Array.isArray(item)
        ? Number(item[0])
        : Number(item && (item.lat != null ? item.lat : item.latitude));
      var lng = Array.isArray(item)
        ? Number(item[1])
        : Number(item && (item.lng != null ? item.lng : item.longitude));

      if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;

      if (prev) {
        var dLat = (lat - prev.lat) * toRad;
        var dLng = (lng - prev.lng) * toRad;
        var a =
          Math.sin(dLat / 2) * Math.sin(dLat / 2) +
          Math.cos(prev.lat * toRad) *
            Math.cos(lat * toRad) *
            Math.sin(dLng / 2) *
            Math.sin(dLng / 2);
        var c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
        totalKm += earthRadiusKm * c;
      }
      prev = { lat: lat, lng: lng };
    }

    return Math.round(totalKm * 100) / 100;
  };

  /* Dual-channel live location sync (localStorage + BroadcastChannel + Firebase RTDB) */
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
      all[key] = Object.assign({}, payload, { busId: key });
      try {
        localStorage.setItem(LIVE_STORAGE_KEY, JSON.stringify(all));
      } catch (_) {}
      if (liveChannel) {
        try {
          liveChannel.postMessage({ busId: key, payload: all[key], all: all });
        } catch (_) {}
      }
    },

    subscribe: function (callback) {
      if (typeof callback !== "function") return function () {};
      var onStorage = function (event) {
        if (!event || !event.key || event.key === LIVE_STORAGE_KEY) {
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

  /* Single Active Login Lock */
  var LOCK_STORAGE_KEY = "wimb_session_locks_v1";
  var TAB_ID_KEY = "wimb_tab_session_id_v1";
  var LOCK_TTL_MS = 90000;
  var HEARTBEAT_MS = 20000;
  var lockChannel = typeof BroadcastChannel === "function"
    ? new BroadcastChannel("wimb_session_locks")
    : null;
  var heartbeatTimers = {};

  function getTabSessionId() {
    try {
      var existing = sessionStorage.getItem(TAB_ID_KEY);
      if (existing) return existing;
      var created = "tab-" + Date.now() + "-" + Math.random().toString(36).slice(2, 10);
      sessionStorage.setItem(TAB_ID_KEY, created);
      return created;
    } catch (_) {
      return "tab-" + Date.now() + "-" + Math.random().toString(36).slice(2, 10);
    }
  }

  function makeLockKey(role, username) {
    var r = String(role || "user").trim().toLowerCase().replace(/[^a-z0-9_-]/g, "");
    var u = String(username || "").trim().toLowerCase().replace(/[^a-z0-9_-]/g, "_");
    return r + "__" + u;
  }

  function readLocalLocks() {
    try {
      var raw = JSON.parse(localStorage.getItem(LOCK_STORAGE_KEY) || "{}");
      return raw && typeof raw === "object" ? raw : {};
    } catch (_) {
      return {};
    }
  }

  function writeLocalLocks(locks) {
    try {
      localStorage.setItem(LOCK_STORAGE_KEY, JSON.stringify(locks));
    } catch (_) {}
    if (lockChannel) {
      try {
        lockChannel.postMessage({ locks: locks });
      } catch (_) {}
    }
  }

  function isLockActiveByOther(record, myTabId) {
    if (!record || !record.isActive) return false;
    var age = Date.now() - Number(record.lastSeenAt || 0);
    if (!Number.isFinite(age) || age > LOCK_TTL_MS) return false;
    return record.sessionId && record.sessionId !== myTabId;
  }

  window.WIMBSessionLock = {
    getTabId: getTabSessionId,

    acquire: async function (role, username) {
      var key = makeLockKey(role, username);
      var myTabId = getTabSessionId();
      var locks = readLocalLocks();
      var localExisting = locks[key];

      if (isLockActiveByOther(localExisting, myTabId)) {
        return {
          ok: false,
          reason: "This account is already logged in on another tab or browser. Log out there first."
        };
      }

      if (window.database) {
        try {
          if (typeof window.ensureFirebaseAuth === "function") {
            await window.WIMBLiveSync.withTimeout(window.ensureFirebaseAuth(), 2500, "Auth timeout");
          }
          var ref = window.database.ref("activeSessions/" + key);
          var snap = await window.WIMBLiveSync.withTimeout(ref.once("value"), 2500, "Lock read timeout");
          var remoteExisting = snap && typeof snap.val === "function" ? snap.val() : null;
          if (isLockActiveByOther(remoteExisting, myTabId)) {
            return {
              ok: false,
              reason: "This account is currently active on another device or browser. Log out there first."
            };
          }
        } catch (_) {}
      }

      var payload = {
        key: key,
        role: String(role || "").toLowerCase(),
        username: String(username || "").toLowerCase(),
        sessionId: myTabId,
        isActive: true,
        startedAt: Date.now(),
        lastSeenAt: Date.now()
      };

      locks = readLocalLocks();
      locks[key] = payload;
      writeLocalLocks(locks);

      if (window.database) {
        try {
          var writeRef = window.database.ref("activeSessions/" + key);
          writeRef.onDisconnect().remove().catch(function () {});
          writeRef.set(payload).catch(function () {});
        } catch (_) {}
      }

      if (heartbeatTimers[key]) {
        clearInterval(heartbeatTimers[key]);
      }
      heartbeatTimers[key] = setInterval(function () {
        var cur = readLocalLocks();
        if (!cur[key] || cur[key].sessionId !== myTabId) return;
        cur[key].lastSeenAt = Date.now();
        writeLocalLocks(cur);
        if (window.database) {
          try {
            window.database.ref("activeSessions/" + key + "/lastSeenAt").set(Date.now()).catch(function () {});
          } catch (_) {}
        }
      }, HEARTBEAT_MS);

      return { ok: true, sessionId: myTabId };
    },

    release: function (role, username) {
      if (!username) return;
      var key = makeLockKey(role, username);
      var myTabId = getTabSessionId();

      if (heartbeatTimers[key]) {
        clearInterval(heartbeatTimers[key]);
        delete heartbeatTimers[key];
      }

      var locks = readLocalLocks();
      if (locks[key] && locks[key].sessionId === myTabId) {
        delete locks[key];
        writeLocalLocks(locks);
      }

      if (window.database) {
        try {
          var ref = window.database.ref("activeSessions/" + key);
          ref.onDisconnect().cancel().catch(function () {});
          ref.remove().catch(function () {});
        } catch (_) {}
      }
    }
  };

  if (window.firebaseAuth) {
    window.ensureFirebaseAuth();
  }
})();