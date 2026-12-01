
(function () {
  "use strict";

  var ATTRIBUTION_ID = "gmp_mcp_codeassist_v1_aistudio";
  var quotaBannerShown = false;
  var googleAuthFailed = false;
  var mapsLoadPromise = null;
  var activeGoogleControllers = [];

  function showMapsErrorBanner(customMessage) {
    if (quotaBannerShown) return;
    quotaBannerShown = true;

    window.dispatchEvent(new CustomEvent("gmp-quota-exceeded"));

    var renderBanner = function () {
      if (document.getElementById("gmpQuotaBanner")) return;
      var banner = document.createElement("div");
      banner.id = "gmpQuotaBanner";
      banner.setAttribute("role", "alert");
      banner.style.cssText =
        "position:sticky;top:0;z-index:9999;background:#fff7ed;border-bottom:1px solid #fdba74;" +
        "color:#9a3412;padding:10px 16px;font-size:13px;line-height:1.4;text-align:center;" +
        "box-shadow:0 2px 8px rgba(0,0,0,0.06);font-family:Plus Jakarta Sans,Arial,sans-serif;";
      banner.textContent = customMessage ||
        "Google Maps could not load (check API key referrer restrictions, Maps JavaScript API, or billing). Using fallback map so tracking stays active.";
      document.body.prepend(banner);
    };

    if (document.body) {
      renderBanner();
    } else {
      document.addEventListener("DOMContentLoaded", renderBanner);
    }
  }

  function triggerGoogleFallback(reasonMsg) {
    googleAuthFailed = true;
    showMapsErrorBanner(reasonMsg);
    activeGoogleControllers.slice().forEach(function (entry) {
      if (typeof entry.switchToFallback === "function") {
        entry.switchToFallback();
      }
    });
  }

  // Auth & Quota Error Trap (Google Maps JS API)
  var prevAuthFailure = window.gm_authFailure;
  window.gm_authFailure = function () {
    if (typeof prevAuthFailure === "function") prevAuthFailure();
    triggerGoogleFallback();
  };

  var origConsoleError = console.error;
  console.error = function () {
    origConsoleError.apply(console, arguments);
    var msg = Array.prototype.slice.call(arguments).map(String).join(" ");
    if (
      msg.indexOf("OverQuotaMapError") !== -1 ||
      msg.indexOf("QuotaExceededError") !== -1 ||
      msg.indexOf("RefererNotAllowedMapError") !== -1 ||
      msg.indexOf("ApiNotActivatedMapError") !== -1 ||
      msg.indexOf("BillingNotEnabledMapError") !== -1 ||
      msg.indexOf("InvalidKeyMapError") !== -1
    ) {
      triggerGoogleFallback();
    }
  };

  function getApiKey() {
    var cfg = window.APP_CONFIG || {};
    var key = String(
      cfg.googleMapsApiKey ||
      cfg.VITE_GOOGLE_MAPS_API_KEY ||
      cfg.GOOGLE_MAPS_API_KEY ||
      cfg.apiKey ||
      cfg.mapsApiKey ||
      window.GOOGLE_MAPS_API_KEY ||
      ""
    ).trim();
    if (!key || key === "MY_GOOGLE_MAPS_API_KEY" || key === "YOUR_GOOGLE_MAPS_API_KEY") {
      return "";
    }
    return key;
  }

  function haversineMeters(a, b) {
    if (!a || !b) return 0;
    var lat1 = Number(a.lat);
    var lng1 = Number(a.lng);
    var lat2 = Number(b.lat);
    var lng2 = Number(b.lng);
    if (![lat1, lng1, lat2, lng2].every(Number.isFinite)) return 0;

    var R = 6371000;
    var toRad = Math.PI / 180;
    var dLat = (lat2 - lat1) * toRad;
    var dLng = (lng2 - lng1) * toRad;
    var sinLat = Math.sin(dLat / 2);
    var sinLng = Math.sin(dLng / 2);
    var h = sinLat * sinLat + Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * sinLng * sinLng;
    return 2 * R * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
  }

  function formatDistance(meters) {
    var m = Number(meters);
    if (!Number.isFinite(m) || m < 0) return "--";
    if (m < 1000) return Math.round(m) + " m";
    return (m / 1000).toFixed(2) + " km";
  }

  function formatDurationSeconds(seconds) {
    var s = Number(seconds);
    if (!Number.isFinite(s) || s <= 0) return "";
    var mins = Math.max(1, Math.round(s / 60));
    if (mins < 60) return "~" + mins + " min";
    var hrs = Math.floor(mins / 60);
    var rem = mins % 60;
    return "~" + hrs + "h " + rem + "m";
  }

  function bootstrapGoogleMaps(apiKey) {
    if (mapsLoadPromise) return mapsLoadPromise;

    mapsLoadPromise = new Promise(function (resolve, reject) {
      if (window.google && window.google.maps && typeof window.google.maps.importLibrary === "function") {
        Promise.all([
          window.google.maps.importLibrary("maps"),
          window.google.maps.importLibrary("marker"),
          window.google.maps.importLibrary("routes").catch(function () { return null; })
        ]).then(resolve).catch(reject);
        return;
      }

      /* Official Maps JS dynamic library bootstrap */
      (function (g) {
        var h, a, k, p = "The Google Maps JavaScript API", c = "google", l = "importLibrary",
          q = "__ib__", m = document, b = window;
        b = b[c] || (b[c] = {});
        var d = b.maps || (b.maps = {}), r = new Set(), e = new URLSearchParams(),
          u = function () {
            return h || (h = new Promise(async function (f, n) {
              await (a = m.createElement("script"));
              e.set("libraries", Array.from(r) + "");
              for (k in g) {
                e.set(k.replace(/[A-Z]/g, function (t) { return "_" + t[0].toLowerCase(); }), g[k]);
              }
              e.set("callback", c + ".maps." + q);
              a.src = "https://maps." + c + "apis.com/maps/api/js?" + e;
              d[q] = f;
              a.onerror = function () { h = n(new Error(p + " could not load.")); };
              var nonceEl = m.querySelector("script[nonce]");
              a.nonce = (nonceEl && nonceEl.nonce) || "";
              m.head.append(a);
            }));
          };
        if (!d[l]) {
          d[l] = function (f) {
            var n = Array.prototype.slice.call(arguments, 1);
            r.add(f);
            return u().then(function () { return d[l].apply(d, [f].concat(n)); });
          };
        }
      })({
        key: apiKey,
        v: "weekly"
      });

      Promise.all([
        window.google.maps.importLibrary("maps"),
        window.google.maps.importLibrary("marker"),
        window.google.maps.importLibrary("routes").catch(function () { return null; })
      ]).then(resolve).catch(function (err) {
        mapsLoadPromise = null;
        reject(err);
      });
    });

    return mapsLoadPromise;
  }

  function escapeHtml(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, function (ch) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch];
    });
  }

  function makeStopPinElement(index, color) {
    var el = document.createElement("div");
    el.style.cssText =
      "width:24px;height:24px;border-radius:50%;background:" + (color || "#ea580c") + ";" +
      "color:#ffffff;border:2px solid #ffffff;font:700 11px/20px Inter,Arial,sans-serif;" +
      "text-align:center;box-shadow:0 2px 8px rgba(0,0,0,0.3);cursor:pointer;transform:translateY(50%);";
    el.textContent = String(index + 1);
    return el;
  }

  function makeBusPinElement(label, isLive) {
    var wrap = document.createElement("div");
    wrap.style.cssText =
      "display:flex;flex-direction:column;align-items:center;pointer-events:auto;cursor:pointer;";

    var pill = document.createElement("div");
    pill.style.cssText =
      "display:flex;align-items:center;gap:5px;padding:5px 10px;border-radius:999px;" +
      "background:" + (isLive ? "#168653" : "#64748b") + ";color:#ffffff;" +
      "border:2px solid #ffffff;box-shadow:0 4px 14px rgba(0,0,0,0.35);" +
      "font:700 11px/1.1 Inter,Arial,sans-serif;white-space:nowrap;";

    var dot = document.createElement("span");
    dot.style.cssText =
      "width:8px;height:8px;border-radius:50%;background:" +
      (isLive ? "#86efac" : "#cbd5e1") + ";display:inline-block;";

    var text = document.createElement("span");
    text.textContent = "🚌 " + label;

    pill.appendChild(dot);
    pill.appendChild(text);

    var tip = document.createElement("div");
    tip.style.cssText =
      "width:0;height:0;border-left:6px solid transparent;border-right:6px solid transparent;" +
      "border-top:7px solid " + (isLive ? "#168653" : "#64748b") + ";margin-top:-1px;";

    wrap.appendChild(pill);
    wrap.appendChild(tip);
    return wrap;
  }

  function makePickupPinElement(label) {
    var wrap = document.createElement("div");
    wrap.style.cssText =
      "display:flex;flex-direction:column;align-items:center;cursor:pointer;";
    var badge = document.createElement("div");
    badge.style.cssText =
      "padding:4px 9px;border-radius:999px;background:#c2410c;color:#ffffff;" +
      "border:2px solid #ffffff;box-shadow:0 3px 10px rgba(0,0,0,0.3);" +
      "font:700 11px/1.2 Inter,Arial,sans-serif;white-space:nowrap;";
    badge.textContent = "📍 " + (label || "Pickup");
    var tip = document.createElement("div");
    tip.style.cssText =
      "width:0;height:0;border-left:5px solid transparent;border-right:5px solid transparent;" +
      "border-top:6px solid #c2410c;margin-top:-1px;";
    wrap.appendChild(badge);
    wrap.appendChild(tip);
    return wrap;
  }

  /* Precision pointed pin whose exact bottom target dot sits dead-center on (lat, lng) */
  function makePrecisionDraftPinElement(label) {
    var wrap = document.createElement("div");
    wrap.style.cssText =
      "display:flex;flex-direction:column;align-items:center;cursor:grab;user-select:none;";

    var badge = document.createElement("div");
    badge.style.cssText =
      "padding:4px 10px;border-radius:999px;background:#ea580c;color:#ffffff;" +
      "border:2px solid #ffffff;box-shadow:0 4px 12px rgba(234,88,12,0.4);" +
      "font:800 11px/1.2 Inter,Arial,sans-serif;white-space:nowrap;";
    badge.textContent = label || "Pickup Point";

    var pointer = document.createElement("div");
    pointer.style.cssText =
      "width:0;height:0;border-left:6px solid transparent;border-right:6px solid transparent;" +
      "border-top:9px solid #ea580c;margin-top:-1px;";

    var anchorDot = document.createElement("div");
    anchorDot.style.cssText =
      "width:12px;height:12px;border-radius:50%;background:#ffffff;border:3px solid #ea580c;" +
      "box-shadow:0 0 0 3px rgba(234,88,12,0.28);margin-top:-2px;";

    wrap.appendChild(badge);
    wrap.appendChild(pointer);
    wrap.appendChild(anchorDot);
    return wrap;
  }

  function makeStudentPinElement() {
    var wrap = document.createElement("div");
    wrap.style.cssText =
      "display:flex;flex-direction:column;align-items:center;cursor:pointer;";

    var badge = document.createElement("div");
    badge.style.cssText =
      "padding:4px 10px;border-radius:999px;background:#7c3aed;color:#ffffff;" +
      "border:2px solid #ffffff;box-shadow:0 4px 14px rgba(124,58,237,0.42);" +
      "font:800 11px/1.2 Inter,Arial,sans-serif;white-space:nowrap;";
    badge.textContent = "📍 You (Live)";

    var pointer = document.createElement("div");
    pointer.style.cssText =
      "width:0;height:0;border-left:5px solid transparent;border-right:5px solid transparent;" +
      "border-top:7px solid #7c3aed;margin-top:-1px;";

    var dot = document.createElement("div");
    dot.style.cssText =
      "width:10px;height:10px;border-radius:50%;background:#a78bfa;border:2px solid #ffffff;" +
      "box-shadow:0 0 0 4px rgba(124,58,237,0.28);margin-top:-1px;";

    wrap.appendChild(badge);
    wrap.appendChild(pointer);
    wrap.appendChild(dot);
    return wrap;
  }

  function createGoogleController(container, opts) {
    var state = {
      type: "google",
      fallback: null,
      destroyed: false,
      map: null,
      mapsLib: null,
      markerLib: null,
      routesLib: null,
      directionsService: null,
      infoWindow: null,
      routePolyline: null,
      routeRoadPath: [],
      stopMarkers: [],
      pickupMarkers: [],
      busMarkers: new Map(),
      studentMarker: null,
      studentInfoHtml: "",
      busToStudentPolyline: null,
      busToStudentToken: 0,
      lastRouteReq: null,
      draftMarker: null,
      draftOptions: {},
      clickCallbacks: [],
      routeToken: 0,
      readyCallbacks: [],
      savedRouteArgs: null,
      savedPickups: null,
      savedDraftArgs: null,
      savedBusArgs: null,
      savedStudentPoint: null,
      savedBusStudentArgs: null
    };

    var initCenter = opts.center || { lat: 23.2599, lng: 77.4126 };
    var initZoom = opts.zoom || 12;

    function switchToFallback() {
      if (state.destroyed || state.fallback) return;
      state.readyCallbacks = [];
      state.map = null;
      container.innerHTML = "";
      var fb = createLeafletFallback(container, { ...opts, suppressHint: true });
      state.fallback = fb;
      state.clickCallbacks.forEach(function (cb) { fb.onClick(cb); });
      if (state.savedRouteArgs) fb.setRoute(state.savedRouteArgs[0], state.savedRouteArgs[1]);
      if (state.savedPickups) fb.setPickups(state.savedPickups);
      if (state.savedDraftArgs) fb.setDraftMarker(state.savedDraftArgs[0], state.savedDraftArgs[1]);
      if (state.savedBusArgs) fb.setBusMarkers(state.savedBusArgs[0], state.savedBusArgs[1]);
      if (state.savedStudentPoint) fb.setStudentLocationMarker(state.savedStudentPoint);
      if (state.savedBusStudentArgs) {
        fb.setBusToStudentRoute(state.savedBusStudentArgs[0], state.savedBusStudentArgs[1], state.savedBusStudentArgs[2]);
      }
      fb.resize();
    }

    var controllerEntry = { switchToFallback: switchToFallback };
    activeGoogleControllers.push(controllerEntry);

    var readyPromise = bootstrapGoogleMaps(opts.apiKey).then(function (libs) {
      if (googleAuthFailed || state.destroyed || state.fallback) {
        switchToFallback();
        return state;
      }
      var mapsLib = libs[0];
      var markerLib = libs[1];
      var routesLib = libs[2];
      state.mapsLib = mapsLib;
      state.markerLib = markerLib;
      state.routesLib = routesLib;

      container.innerHTML = "";
      state.map = new mapsLib.Map(container, {
        center: initCenter,
        zoom: initZoom,
        mapId: "DEMO_MAP_ID",
        internalUsageAttributionIds: [ATTRIBUTION_ID],
        gestureHandling: opts.gestureHandling || "greedy",
        mapTypeControl: false,
        streetViewControl: false,
        fullscreenControl: true
      });

      state.infoWindow = new mapsLib.InfoWindow({ maxWidth: 280 });

      state.map.addListener("click", function (event) {
        if (!event || !event.latLng) return;
        var latLng = { lat: event.latLng.lat(), lng: event.latLng.lng() };
        state.clickCallbacks.forEach(function (cb) { cb(latLng); });
      });

      state.readyCallbacks.forEach(function (fn) { fn(); });
      state.readyCallbacks = [];
      return state;
    }).catch(function (err) {
      console.warn("[WIMB Map] Google Maps failed to initialize, activating fallback map:", err && err.message ? err.message : err);
      triggerGoogleFallback();
      return state;
    });

    function whenReady(fn) {
      if (state.fallback || state.destroyed) return;
      if (state.map) {
        fn();
      } else {
        state.readyCallbacks.push(fn);
      }
    }

    function openInfo(anchor, html) {
      if (!state.infoWindow || !state.map) return;
      state.infoWindow.setContent(html);
      state.infoWindow.open({ map: state.map, anchor: anchor, shouldFocus: false });
    }

    function drawPurpleLine(gPath) {
      if (state.busToStudentPolyline) {
        state.busToStudentPolyline.setMap(null);
        state.busToStudentPolyline = null;
      }
      if (!gPath || gPath.length < 2 || !state.map) return;
      state.busToStudentPolyline = new state.mapsLib.Polyline({
        path: gPath,
        geodesic: true,
        strokeColor: "#7c3aed",
        strokeOpacity: 0.94,
        strokeWeight: 5,
        zIndex: 85,
        map: state.map
      });
    }

    var controller = {
      ready: readyPromise,

      onClick: function (cb) {
        if (typeof cb === "function") {
          state.clickCallbacks.push(cb);
          if (state.fallback) state.fallback.onClick(cb);
        }
      },

      getRoutePath: function () {
        if (state.fallback) return state.fallback.getRoutePath();
        return state.routeRoadPath || [];
      },

      clearRoute: function () {
        state.savedRouteArgs = null;
        if (state.fallback) { state.fallback.clearRoute(); return; }
        state.routeToken++;
        state.routeRoadPath = [];
        whenReady(function () {
          if (state.routePolyline) {
            state.routePolyline.setMap(null);
            state.routePolyline = null;
          }
          state.stopMarkers.forEach(function (m) { m.map = null; });
          state.stopMarkers = [];
        });
      },

      setRoute: function (stops, routeOptions) {
        state.savedRouteArgs = [stops, routeOptions];
        if (state.fallback) { state.fallback.setRoute(stops, routeOptions); return; }
        routeOptions = routeOptions || {};
        var myToken = ++state.routeToken;
        var validStopsImmediate = (stops || []).filter(function (s) {
          return Number.isFinite(Number(s.lat)) && Number.isFinite(Number(s.lng));
        });
        state.routeRoadPath = validStopsImmediate.map(function (s) {
          return [Number(s.lat), Number(s.lng)];
        });

        whenReady(async function () {
          if (state.routePolyline) {
            state.routePolyline.setMap(null);
            state.routePolyline = null;
          }
          state.stopMarkers.forEach(function (m) { m.map = null; });
          state.stopMarkers = [];

          var validStops = validStopsImmediate;
          if (!validStops.length) return;

          var rawPath = validStops.map(function (s) {
            return [Number(s.lat), Number(s.lng)];
          });

          var pathToDraw = rawPath;
          if (typeof window.WIMBRoadRoute === "function" && routeOptions.followRoads !== false) {
            pathToDraw = await window.WIMBRoadRoute(rawPath);
            if (myToken !== state.routeToken) return;
          }

          state.routeRoadPath = pathToDraw;

          var gPath = pathToDraw.map(function (p) {
            return { lat: Number(p[0]), lng: Number(p[1]) };
          });

          state.routePolyline = new state.mapsLib.Polyline({
            path: gPath,
            geodesic: true,
            strokeColor: routeOptions.color || "#ea580c",
            strokeOpacity: 0.9,
            strokeWeight: 5,
            zIndex: 20,
            map: state.map
          });

          validStops.forEach(function (stop, idx) {
            var pos = { lat: Number(stop.lat), lng: Number(stop.lng) };
            var marker = new state.markerLib.AdvancedMarkerElement({
              map: state.map,
              position: pos,
              title: stop.name || "Stop " + (idx + 1)
            });
            marker.append(makeStopPinElement(idx, routeOptions.color || "#ea580c"));
            marker.addListener("click", function () {
              openInfo(
                marker,
                '<div style="font-family:Inter,Arial,sans-serif;font-size:12px;line-height:1.5;">' +
                "<strong>" + escapeHtml(stop.name || stop.landmark || "Bus Stop") + "</strong><br>" +
                "Stop " + (idx + 1) +
                (stop.landmark ? "<br>" + escapeHtml(stop.landmark) : "") +
                (stop.scheduledTime ? "<br>Time: " + escapeHtml(stop.scheduledTime) : "") +
                "</div>"
              );
            });
            state.stopMarkers.push(marker);
          });

          if (routeOptions.fitBounds !== false) {
            var bounds = new state.mapsLib.LatLngBounds();
            gPath.forEach(function (pt) { bounds.extend(pt); });
            state.map.fitBounds(bounds, 35);
          }
        });
      },

      setPickups: function (pickups) {
        state.savedPickups = pickups;
        if (state.fallback) { state.fallback.setPickups(pickups); return; }
        whenReady(function () {
          state.pickupMarkers.forEach(function (m) { m.map = null; });
          state.pickupMarkers = [];

          (pickups || []).forEach(function (p) {
            var lat = Number(p.lat != null ? p.lat : p.latitude);
            var lng = Number(p.lng != null ? p.lng : p.longitude);
            if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;

            var marker = new state.markerLib.AdvancedMarkerElement({
              map: state.map,
              position: { lat: lat, lng: lng },
              title: p.label || p.pickupName || "Pickup"
            });
            marker.append(makePickupPinElement(p.studentName || p.label || "Pickup"));
            marker.addListener("click", function () {
              openInfo(
                marker,
                '<div style="font-family:Inter,Arial,sans-serif;font-size:12px;line-height:1.5;">' +
                "<strong>" + escapeHtml(p.label || p.pickupName || "Pickup Point") + "</strong><br>" +
                "Student: " + escapeHtml(p.studentName || "Student") +
                (p.landmark ? "<br>Landmark: " + escapeHtml(p.landmark) : "") +
                "<br><small>" + lat.toFixed(5) + ", " + lng.toFixed(5) + "</small>" +
                "</div>"
              );
            });
            state.pickupMarkers.push(marker);
          });
        });
      },

      setDraftMarker: function (point, options) {
        state.savedDraftArgs = point ? [point, options] : null;
        if (state.fallback) { state.fallback.setDraftMarker(point, options); return; }
        options = options || {};
        state.draftOptions = options;
        whenReady(function () {
          if (!point) {
            if (state.draftMarker) {
              state.draftMarker.map = null;
              state.draftMarker = null;
            }
            return;
          }

          var pos = { lat: Number(point.lat), lng: Number(point.lng) };
          if (!state.draftMarker) {
            state.draftMarker = new state.markerLib.AdvancedMarkerElement({
              map: state.map,
              position: pos,
              gmpDraggable: true,
              title: "Your Pickup Point",
              zIndex: 950
            });
            state.draftMarker.append(makePrecisionDraftPinElement(options.label || "Pickup Point"));

            /* Snap cleanly on dragend so the pin never jitters while dragging */
            state.draftMarker.addListener("dragend", function () {
              var p = state.draftMarker.position;
              if (!p) return;
              var cur = {
                lat: typeof p.lat === "function" ? p.lat() : Number(p.lat),
                lng: typeof p.lng === "function" ? p.lng() : Number(p.lng)
              };
              var optsRef = state.draftOptions || {};
              var snapped = typeof optsRef.snapFn === "function" ? optsRef.snapFn(cur) : cur;
              if (snapped) {
                state.draftMarker.position = snapped;
                if (typeof optsRef.onChange === "function") optsRef.onChange(snapped);
              }
            });
          } else {
            state.draftMarker.map = state.map;
            state.draftMarker.position = pos;
          }

          if (options.pan !== false) {
            state.map.panTo(pos);
          }
        });
      },

      setBusMarkers: function (items, options) {
        state.savedBusArgs = [items, options];
        if (state.fallback) { state.fallback.setBusMarkers(items, options); return; }
        options = options || {};
        whenReady(function () {
          var keepKeys = new Set();
          var bounds = new state.mapsLib.LatLngBounds();
          var count = 0;

          (items || []).forEach(function (item) {
            var lat = Number(item.latitude);
            var lng = Number(item.longitude);
            if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;

            var key = String(item.key || item.busId);
            keepKeys.add(key);
            var pos = { lat: lat, lng: lng };
            bounds.extend(pos);
            count++;

            var existing = state.busMarkers.get(key);
            if (existing) {
              existing.marker.position = pos;
              var pill = existing.badge.firstChild;
              var tip = existing.badge.lastChild;
              if (pill) {
                pill.style.background = item.isLive ? "#168653" : "#64748b";
                if (pill.firstChild) {
                  pill.firstChild.style.background = item.isLive ? "#86efac" : "#cbd5e1";
                }
              }
              if (tip) {
                tip.style.borderTopColor = item.isLive ? "#168653" : "#64748b";
              }
              existing.infoHtml = item.infoHtml || "";
            } else {
              var badge = makeBusPinElement(item.label || item.busId, item.isLive);
              var marker = new state.markerLib.AdvancedMarkerElement({
                map: state.map,
                position: pos,
                title: item.label || item.busId,
                zIndex: 900
              });
              marker.append(badge);
              var record = { marker: marker, badge: badge, infoHtml: item.infoHtml || "" };
              marker.addListener("click", function () {
                if (record.infoHtml) openInfo(marker, record.infoHtml);
              });
              state.busMarkers.set(key, record);
            }
          });

          state.busMarkers.forEach(function (rec, key) {
            if (!keepKeys.has(key)) {
              rec.marker.map = null;
              state.busMarkers.delete(key);
            }
          });

          if (options.fitBounds && count > 0) {
            if (count === 1) {
              var only = items[0];
              state.map.setCenter({ lat: Number(only.latitude), lng: Number(only.longitude) });
              state.map.setZoom(options.singleZoom || 15);
            } else {
              state.map.fitBounds(bounds, 40);
            }
          } else if (options.followFirst && count > 0) {
            state.map.panTo({ lat: Number(items[0].latitude), lng: Number(items[0].longitude) });
          }
        });
      },

      setStudentLocationMarker: function (point) {
        state.savedStudentPoint = point || null;
        if (state.fallback) { state.fallback.setStudentLocationMarker(point); return; }
        whenReady(function () {
          if (!point || !Number.isFinite(Number(point.lat)) || !Number.isFinite(Number(point.lng))) {
            if (state.studentMarker) {
              state.studentMarker.map = null;
              state.studentMarker = null;
            }
            return;
          }
          var pos = { lat: Number(point.lat), lng: Number(point.lng) };
          var accText = Number.isFinite(Number(point.accuracy))
            ? "±" + Math.round(Number(point.accuracy)) + " m"
            : "--";
          state.studentInfoHtml =
            '<div style="font-family:Inter,Arial,sans-serif;font-size:12px;line-height:1.5;">' +
            "<strong>Your Live GPS Location</strong><br>" +
            "Accuracy: " + escapeHtml(accText) + "<br>" +
            "<small>" + pos.lat.toFixed(5) + ", " + pos.lng.toFixed(5) + "</small>" +
            "</div>";

          if (!state.studentMarker) {
            state.studentMarker = new state.markerLib.AdvancedMarkerElement({
              map: state.map,
              position: pos,
              title: "Your Live Location",
              zIndex: 920
            });
            state.studentMarker.append(makeStudentPinElement());
            state.studentMarker.addListener("click", function () {
              openInfo(state.studentMarker, state.studentInfoHtml);
            });
          } else {
            state.studentMarker.map = state.map;
            state.studentMarker.position = pos;
          }
        });
      },

      clearBusToStudentRoute: function () {
        state.savedBusStudentArgs = null;
        if (state.fallback) { state.fallback.clearBusToStudentRoute(); return; }
        state.busToStudentToken++;
        state.lastRouteReq = null;
        whenReady(function () {
          if (state.busToStudentPolyline) {
            state.busToStudentPolyline.setMap(null);
            state.busToStudentPolyline = null;
          }
        });
      },

      setBusToStudentRoute: function (busPoint, studentPoint, onMetrics) {
        state.savedBusStudentArgs = busPoint && studentPoint ? [busPoint, studentPoint, onMetrics] : null;
        if (state.fallback) { state.fallback.setBusToStudentRoute(busPoint, studentPoint, onMetrics); return; }
        if (!busPoint || !studentPoint) {
          controller.clearBusToStudentRoute();
          return;
        }
        var bLat = Number(busPoint.lat != null ? busPoint.lat : busPoint.latitude);
        var bLng = Number(busPoint.lng != null ? busPoint.lng : busPoint.longitude);
        var sLat = Number(studentPoint.lat != null ? studentPoint.lat : studentPoint.latitude);
        var sLng = Number(studentPoint.lng != null ? studentPoint.lng : studentPoint.longitude);
        if (![bLat, bLng, sLat, sLng].every(Number.isFinite)) {
          controller.clearBusToStudentRoute();
          return;
        }

        var origin = { lat: bLat, lng: bLng };
        var dest = { lat: sLat, lng: sLng };
        var directMeters = haversineMeters(origin, dest);
        var myToken = ++state.busToStudentToken;

        whenReady(async function () {
          if (myToken !== state.busToStudentToken) return;

          // Throttle Google Directions API calls cleanly unless positions shifted > 35m or > 12s
          var now = Date.now();
          if (state.lastRouteReq && state.lastRouteReq.gPath) {
            var movedBus = haversineMeters(origin, state.lastRouteReq.origin);
            var movedStu = haversineMeters(dest, state.lastRouteReq.dest);
            if (movedBus < 35 && movedStu < 35 && (now - state.lastRouteReq.ts) < 12000) {
              drawPurpleLine(state.lastRouteReq.gPath);
              if (typeof onMetrics === "function" && state.lastRouteReq.metrics) {
                onMetrics(state.lastRouteReq.metrics);
              }
              return;
            }
          }

          // Try modern Google Maps Route.computeRoutes() first
          if (state.routesLib && state.routesLib.Route && typeof state.routesLib.Route.computeRoutes === "function") {
            try {
              var routeRes = await state.routesLib.Route.computeRoutes({
                origin: origin,
                destination: dest,
                travelMode: "DRIVING",
                fields: ["path", "distanceMeters", "durationMillis"],
                internalUsageAttributionIds: [ATTRIBUTION_ID]
              });

              if (myToken !== state.busToStudentToken) return;
              var computed = routeRes && routeRes.routes && routeRes.routes[0];
              if (computed) {
                var rawCoords = Array.isArray(computed.path) ? computed.path : [];
                var gPath = rawCoords.map(function (pt) {
                  return {
                    lat: typeof pt.lat === "function" ? pt.lat() : Number(pt.lat),
                    lng: typeof pt.lng === "function" ? pt.lng() : Number(pt.lng)
                  };
                }).filter(function (pt) {
                  return Number.isFinite(pt.lat) && Number.isFinite(pt.lng);
                });
                if (gPath.length < 2) gPath = [origin, dest];

                var distM = Number(computed.distanceMeters || 0) || directMeters;
                var durSec = Number(computed.durationMillis || 0) / 1000;

                drawPurpleLine(gPath);
                var metrics = {
                  distanceMeters: distM,
                  distanceText: formatDistance(distM),
                  durationText: formatDurationSeconds(durSec),
                  source: "google"
                };
                state.lastRouteReq = { origin: origin, dest: dest, ts: now, gPath: gPath, metrics: metrics };
                if (typeof onMetrics === "function") onMetrics(metrics);
                return;
              }
            } catch (dirErr) {
              console.warn("[WIMB map] Routes library unavailable, using road fallback:", dirErr && dirErr.message ? dirErr.message : dirErr);
            }
          }

          // Fallback to OSRM road route if Google Directions API isn't enabled on the key
          var fallbackPath = [origin, dest];
          var fallbackDist = directMeters;
          var fallbackDuration = "";
          if (typeof window.WIMBRoadRouteWithMetrics === "function") {
            var osrm = await window.WIMBRoadRouteWithMetrics([[bLat, bLng], [sLat, sLng]]);
            if (myToken !== state.busToStudentToken) return;
            if (osrm && Array.isArray(osrm.path) && osrm.path.length >= 2) {
              fallbackPath = osrm.path.map(function (p) { return { lat: p[0], lng: p[1] }; });
            }
            if (osrm && osrm.distanceMeters > 0) {
              fallbackDist = osrm.distanceMeters;
            }
            if (osrm && osrm.durationSeconds > 0) {
              fallbackDuration = formatDurationSeconds(osrm.durationSeconds);
            }
          }

          drawPurpleLine(fallbackPath);
          var fbMetrics = {
            distanceMeters: fallbackDist,
            distanceText: formatDistance(fallbackDist),
            durationText: fallbackDuration,
            source: "road"
          };
          state.lastRouteReq = { origin: origin, dest: dest, ts: now, gPath: fallbackPath, metrics: fbMetrics };
          if (typeof onMetrics === "function") onMetrics(fbMetrics);
        });
      },

      fitPoints: function (points) {
        if (state.fallback) { state.fallback.fitPoints(points); return; }
        whenReady(function () {
          var valid = (points || []).filter(function (p) {
            return p && Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lng));
          });
          if (!valid.length) return;
          if (valid.length === 1) {
            state.map.panTo({ lat: Number(valid[0].lat), lng: Number(valid[0].lng) });
            state.map.setZoom(15);
            return;
          }
          var bounds = new state.mapsLib.LatLngBounds();
          valid.forEach(function (p) {
            bounds.extend({ lat: Number(p.lat), lng: Number(p.lng) });
          });
          state.map.fitBounds(bounds, 55);
        });
      },

      focusPoint: function (lat, lng, zoom) {
        if (state.fallback) { state.fallback.focusPoint(lat, lng, zoom); return; }
        whenReady(function () {
          if (!Number.isFinite(Number(lat)) || !Number.isFinite(Number(lng))) return;
          state.map.panTo({ lat: Number(lat), lng: Number(lng) });
          if (zoom) state.map.setZoom(zoom);
        });
      },

      openBusInfo: function (key) {
        if (state.fallback) { state.fallback.openBusInfo(key); return; }
        whenReady(function () {
          var rec = state.busMarkers.get(String(key));
          if (rec && rec.infoHtml) {
            state.map.panTo(rec.marker.position);
            state.map.setZoom(15);
            openInfo(rec.marker, rec.infoHtml);
          }
        });
      },

      resize: function () {
        if (state.fallback) { state.fallback.resize(); return; }
        whenReady(function () {
          if (window.google && window.google.maps && window.google.maps.event) {
            window.google.maps.event.trigger(state.map, "resize");
          }
        });
      },

      destroy: function () {
        state.destroyed = true;
        var idx = activeGoogleControllers.indexOf(controllerEntry);
        if (idx >= 0) activeGoogleControllers.splice(idx, 1);
        if (state.fallback) {
          state.fallback.destroy();
          state.fallback = null;
          return;
        }
        state.stopMarkers.forEach(function (m) { m.map = null; });
        state.pickupMarkers.forEach(function (m) { m.map = null; });
        state.busMarkers.forEach(function (r) { r.marker.map = null; });
        if (state.studentMarker) state.studentMarker.map = null;
        if (state.busToStudentPolyline) state.busToStudentPolyline.setMap(null);
        if (state.draftMarker) state.draftMarker.map = null;
        if (state.routePolyline) state.routePolyline.setMap(null);
        state.map = null;
      }
    };

    return controller;
  }

  /* Fallback Leaflet controller ONLY when no Google Maps key is configured */
  function createLeafletFallback(container, opts) {
    if (!window.L) {
      container.innerHTML =
        '<div style="padding:24px;text-align:center;color:#64748b;font-size:13px;">' +
        "Add your Google Maps API key in <code>config.js</code> to load the live map." +
        "</div>";
      return {
        ready: Promise.resolve(),
        onClick: function () {},
        getRoutePath: function () { return []; },
        clearRoute: function () {},
        setRoute: function () {},
        setPickups: function () {},
        setDraftMarker: function () {},
        setBusMarkers: function () {},
        setStudentLocationMarker: function () {},
        clearBusToStudentRoute: function () {},
        setBusToStudentRoute: function () {},
        fitPoints: function () {},
        focusPoint: function () {},
        openBusInfo: function () {},
        resize: function () {},
        destroy: function () {}
      };
    }

    console.info(
      "[WIMB Map] Google Maps API key is empty in config.js. Showing fallback Leaflet map."
    );

    var center = opts.center || { lat: 23.2599, lng: 77.4126 };
    var map = window.L.map(container).setView([center.lat, center.lng], opts.zoom || 12);
    window.L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: "&copy; OpenStreetMap contributors"
    }).addTo(map);

    if (!opts.suppressHint) {
      if (getComputedStyle(container).position === "static") {
        container.style.position = "relative";
      }
      var hintBadge = document.createElement("div");
      hintBadge.style.cssText =
        "position:absolute;top:10px;right:10px;z-index:800;max-width:320px;" +
        "background:rgba(255,251,235,0.97);color:#78350f;border:1px solid #fde68a;" +
        "border-radius:8px;padding:8px 11px;font:600 11px/1.45 Inter,Arial,sans-serif;" +
        "box-shadow:0 2px 8px rgba(0,0,0,0.12);pointer-events:auto;";
      var originHint = window.location && window.location.origin ? window.location.origin : "http://127.0.0.1:5500";
      hintBadge.innerHTML =
        "Fallback map active: <code>config.js</code> has no API key loaded at <code>" +
        escapeHtml(originHint) +
        "</code>. Put your key in root <code>config.js</code> (and hard-refresh Ctrl+Shift+R) for Live Server, or in <code>.env</code> for <code>npm run dev</code>.";
      container.appendChild(hintBadge);
    }

    var routeLayer = window.L.layerGroup().addTo(map);
    var pickupLayer = window.L.layerGroup().addTo(map);
    var purpleLayer = window.L.layerGroup().addTo(map);
    var busMarkers = new Map();
    var studentMarker = null;
    var draftMarker = null;
    var draftOptions = {};
    var routeToken = 0;
    var busToStudentToken = 0;
    var routeRoadPath = [];

    return {
      ready: Promise.resolve(),
      onClick: function (cb) {
        map.on("click", function (e) { cb({ lat: e.latlng.lat, lng: e.latlng.lng }); });
      },
      getRoutePath: function () {
        return routeRoadPath || [];
      },
      clearRoute: function () {
        routeToken++;
        routeRoadPath = [];
        routeLayer.clearLayers();
      },
      setRoute: async function (stops, routeOptions) {
        routeOptions = routeOptions || {};
        var myToken = ++routeToken;
        routeLayer.clearLayers();
        var validStops = (stops || []).filter(function (s) {
          return Number.isFinite(Number(s.lat)) && Number.isFinite(Number(s.lng));
        });
        if (!validStops.length) {
          routeRoadPath = [];
          return;
        }
        var rawPath = validStops.map(function (s) { return [Number(s.lat), Number(s.lng)]; });
        routeRoadPath = rawPath;
        var pathToDraw = rawPath;
        if (typeof window.WIMBRoadRoute === "function" && routeOptions.followRoads !== false) {
          pathToDraw = await window.WIMBRoadRoute(rawPath);
          if (myToken !== routeToken) return;
        }
        routeRoadPath = pathToDraw;
        var line = window.L.polyline(pathToDraw, {
          color: routeOptions.color || "#ea580c",
          weight: 5,
          opacity: 0.9
        }).addTo(routeLayer);
        validStops.forEach(function (stop, idx) {
          window.L.circleMarker([Number(stop.lat), Number(stop.lng)], {
            radius: 6,
            color: "#ffffff",
            weight: 2,
            fillColor: routeOptions.color || "#ea580c",
            fillOpacity: 1
          })
            .bindPopup("<strong>" + escapeHtml(stop.name || "Stop") + "</strong><br>Stop " + (idx + 1))
            .addTo(routeLayer);
        });
        if (routeOptions.fitBounds !== false) {
          map.fitBounds(line.getBounds(), { padding: [25, 25] });
        }
      },
      setPickups: function (pickups) {
        pickupLayer.clearLayers();
        (pickups || []).forEach(function (p) {
          var lat = Number(p.lat != null ? p.lat : p.latitude);
          var lng = Number(p.lng != null ? p.lng : p.longitude);
          if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
          window.L.circleMarker([lat, lng], {
            radius: 8,
            color: "#ffffff",
            weight: 2,
            fillColor: "#2563eb",
            fillOpacity: 1
          })
            .bindPopup("<strong>" + escapeHtml(p.label || "Pickup") + "</strong><br>" + escapeHtml(p.studentName || ""))
            .addTo(pickupLayer);
        });
      },
      setDraftMarker: function (point, options) {
        draftOptions = options || {};
        if (!point) {
          if (draftMarker) { map.removeLayer(draftMarker); draftMarker = null; }
          return;
        }
        var ll = [Number(point.lat), Number(point.lng)];
        if (!draftMarker) {
          var icon = window.L.divIcon({
            className: "",
            html: makePrecisionDraftPinElement(draftOptions.label || "Pickup Point").outerHTML,
            iconSize: [120, 44],
            iconAnchor: [60, 42]
          });
          draftMarker = window.L.marker(ll, { draggable: true, icon: icon }).addTo(map);
          draftMarker.on("dragend", function (e) {
            var cur = e.target.getLatLng();
            var s = typeof draftOptions.snapFn === "function" ? draftOptions.snapFn(cur) : cur;
            if (s) {
              e.target.setLatLng(s);
              if (typeof draftOptions.onChange === "function") draftOptions.onChange(s);
            }
          });
        } else {
          draftMarker.setLatLng(ll);
        }
        if (draftOptions.pan !== false) map.panTo(ll);
      },
      setBusMarkers: function (items, options) {
        options = options || {};
        var keep = new Set();
        var pts = [];
        (items || []).forEach(function (item) {
          var lat = Number(item.latitude);
          var lng = Number(item.longitude);
          if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
          var key = String(item.key || item.busId);
          keep.add(key);
          pts.push([lat, lng]);
          var m = busMarkers.get(key);
          if (!m) {
            m = window.L.marker([lat, lng]).addTo(map);
            busMarkers.set(key, m);
          } else {
            m.setLatLng([lat, lng]);
          }
          if (item.infoHtml) m.bindPopup(item.infoHtml);
        });
        busMarkers.forEach(function (m, key) {
          if (!keep.has(key)) { map.removeLayer(m); busMarkers.delete(key); }
        });
        if (options.fitBounds && pts.length) {
          if (pts.length === 1) map.setView(pts[0], options.singleZoom || 15);
          else map.fitBounds(window.L.latLngBounds(pts), { padding: [30, 30] });
        } else if (options.followFirst && pts.length) {
          map.panTo(pts[0]);
        }
      },
      setStudentLocationMarker: function (point) {
        if (!point || !Number.isFinite(Number(point.lat)) || !Number.isFinite(Number(point.lng))) {
          if (studentMarker) { map.removeLayer(studentMarker); studentMarker = null; }
          return;
        }
        var ll = [Number(point.lat), Number(point.lng)];
        if (!studentMarker) {
          studentMarker = window.L.circleMarker(ll, {
            radius: 9,
            color: "#ffffff",
            weight: 3,
            fillColor: "#7c3aed",
            fillOpacity: 1
          }).bindPopup("<strong>Your Live Location</strong>").addTo(map);
        } else {
          studentMarker.setLatLng(ll);
        }
      },
      clearBusToStudentRoute: function () {
        busToStudentToken++;
        purpleLayer.clearLayers();
      },
      setBusToStudentRoute: async function (busPoint, studentPoint, onMetrics) {
        if (!busPoint || !studentPoint) {
          busToStudentToken++;
          purpleLayer.clearLayers();
          return;
        }
        var bLat = Number(busPoint.lat != null ? busPoint.lat : busPoint.latitude);
        var bLng = Number(busPoint.lng != null ? busPoint.lng : busPoint.longitude);
        var sLat = Number(studentPoint.lat != null ? studentPoint.lat : studentPoint.latitude);
        var sLng = Number(studentPoint.lng != null ? studentPoint.lng : studentPoint.longitude);
        if (![bLat, bLng, sLat, sLng].every(Number.isFinite)) return;

        var myToken = ++busToStudentToken;
        var direct = haversineMeters({ lat: bLat, lng: bLng }, { lat: sLat, lng: sLng });
        var path = [[bLat, bLng], [sLat, sLng]];
        var dist = direct;
        var dur = "";

        if (typeof window.WIMBRoadRouteWithMetrics === "function") {
          var res = await window.WIMBRoadRouteWithMetrics(path);
          if (myToken !== busToStudentToken) return;
          if (res && Array.isArray(res.path) && res.path.length >= 2) path = res.path;
          if (res && res.distanceMeters > 0) dist = res.distanceMeters;
          if (res && res.durationSeconds > 0) dur = formatDurationSeconds(res.durationSeconds);
        }

        purpleLayer.clearLayers();
        window.L.polyline(path, {
          color: "#7c3aed",
          weight: 5,
          opacity: 0.94
        }).addTo(purpleLayer);

        if (typeof onMetrics === "function") {
          onMetrics({
            distanceMeters: dist,
            distanceText: formatDistance(dist),
            durationText: dur,
            source: "road"
          });
        }
      },
      fitPoints: function (points) {
        var valid = (points || []).filter(function (p) {
          return p && Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lng));
        }).map(function (p) { return [Number(p.lat), Number(p.lng)]; });
        if (!valid.length) return;
        if (valid.length === 1) map.setView(valid[0], 15);
        else map.fitBounds(window.L.latLngBounds(valid), { padding: [45, 45] });
      },
      focusPoint: function (lat, lng, zoom) {
        map.setView([Number(lat), Number(lng)], zoom || 15);
      },
      openBusInfo: function (key) {
        var m = busMarkers.get(String(key));
        if (m) {
          map.setView(m.getLatLng(), 15);
          m.openPopup();
        }
      },
      resize: function () { setTimeout(function () { map.invalidateSize(); }, 100); },
      destroy: function () { map.remove(); }
    };
  }

  window.WIMBMap = {
    create: function (elementOrId, options) {
      var el = typeof elementOrId === "string"
        ? document.getElementById(elementOrId)
        : elementOrId;
      if (!el) return null;

      var opts = options || {};
      var apiKey = getApiKey();

      if (apiKey && !googleAuthFailed) {
        opts.apiKey = apiKey;
        return createGoogleController(el, opts);
      }
      return createLeafletFallback(el, { ...opts, suppressHint: googleAuthFailed });
    },
    isGoogleMapsActive: function () {
      return Boolean(getApiKey());
    },
    haversineMeters: haversineMeters,
    formatDistance: formatDistance
  };
})();
