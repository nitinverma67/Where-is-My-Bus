(function () {
  "use strict";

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

  function escapeHtml(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, function (ch) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch];
    });
  }

  function makePrecisionDraftPinElement(label) {
    var wrap = document.createElement("div");
    wrap.style.cssText =
      "display:flex;flex-direction:column;align-items:center;cursor:grab;user-select:none;";

    var badge = document.createElement("div");
    badge.style.cssText =
      "padding:4px 10px;border-radius:999px;background:#ea580c;color:#ffffff;" +
      "border:2px solid #ffffff;box-shadow:0 4px 12px rgba(234,88,12,0.4);" +
      "font:800 11px/1.2 Plus Jakarta Sans,Arial,sans-serif;white-space:nowrap;";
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

  function createLeafletController(container, opts) {
    if (!window.L) {
      container.innerHTML =
        '<div style="padding:24px;text-align:center;color:#64748b;font-size:13px;">' +
        "Map library unavailable." +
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
        setOffRouteGuide: function () {},
        fitPoints: function () {},
        focusPoint: function () {},
        openBusInfo: function () {},
        resize: function () {},
        destroy: function () {}
      };
    }

    var center = opts.center || { lat: 23.2599, lng: 77.4126 };
    var map = window.L.map(container).setView([center.lat, center.lng], opts.zoom || 12);

    window.L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap contributors</a>'
    }).addTo(map);

    var routeLayer = window.L.layerGroup().addTo(map);
    var pickupLayer = window.L.layerGroup().addTo(map);
    var purpleLayer = window.L.layerGroup().addTo(map);
    var offRouteLayer = window.L.layerGroup().addTo(map);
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
          color: routeOptions.color || "#7c3aed",
          weight: 5,
          opacity: 0.9
        }).addTo(routeLayer);
        validStops.forEach(function (stop, idx) {
          window.L.circleMarker([Number(stop.lat), Number(stop.lng)], {
            radius: 6,
            color: "#ffffff",
            weight: 2,
            fillColor: routeOptions.color || "#7c3aed",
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
          var pickupIcon = window.L.divIcon({
            className: "wimb-pickup-emoji-marker",
            html: '<span aria-label="Student pickup" style="display:grid;place-items:center;width:34px;height:34px;border-radius:50%;background:#2563eb;border:2px solid #ffffff;box-shadow:0 2px 8px rgba(0,0,0,.25);font-size:20px;">🎓</span>',
            iconSize: [34, 34],
            iconAnchor: [17, 17]
          });
          window.L.marker([lat, lng], { icon: pickupIcon })
            .bindPopup("<strong>🎓 " + escapeHtml(p.label || "Pickup Point") + "</strong><br>" + escapeHtml(p.studentName || ""))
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
            var busIcon = window.L.divIcon({
              className: "wimb-bus-emoji-marker",
              html: '<span aria-label="Bus" style="display:grid;place-items:center;width:38px;height:38px;border-radius:50%;background:#ffffff;border:2px solid #168653;box-shadow:0 2px 8px rgba(0,0,0,.28);font-size:23px;">🚌</span>',
              iconSize: [38, 38],
              iconAnchor: [19, 19]
            });
            m = window.L.marker([lat, lng], { icon: busIcon }).addTo(map);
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
          var studentIcon = window.L.divIcon({
            className: "wimb-student-emoji-marker",
            html: '<span aria-label="Student" style="display:grid;place-items:center;width:36px;height:36px;border-radius:50%;background:#7c3aed;border:2px solid #ffffff;box-shadow:0 2px 8px rgba(0,0,0,.3);font-size:21px;">🎓</span>',
            iconSize: [36, 36],
            iconAnchor: [18, 18]
          });
          studentMarker = window.L.marker(ll, { icon: studentIcon })
            .bindPopup("<strong>🎓 Your Live Location</strong>").addTo(map);
        } else {
          studentMarker.setLatLng(ll);
        }
      },
      clearBusToStudentRoute: function () {
        busToStudentToken++;
        purpleLayer.clearLayers();
      },
      setOffRouteGuide: async function (point) {
        offRouteLayer.clearLayers();
        if (!point || routeRoadPath.length < 2) return;
        var start = { lat: Number(point.lat), lng: Number(point.lng) };
        if (!Number.isFinite(start.lat) || !Number.isFinite(start.lng)) return;
        var nearest = null, nearestDistance = Infinity;
        routeRoadPath.forEach(function (coord) {
          var candidate = { lat: Number(coord[0]), lng: Number(coord[1]) };
          var distance = haversineMeters(start, candidate);
          if (distance < nearestDistance) { nearestDistance = distance; nearest = candidate; }
        });
        if (!nearest || nearestDistance < 80) return;
        var path = [[start.lat, start.lng], [nearest.lat, nearest.lng]];
        if (typeof window.WIMBRoadRoute === "function") {
          try { path = await window.WIMBRoadRoute(path); } catch (_) {}
        }
        if (Array.isArray(path) && path.length > 1) {
          window.L.polyline(path, { color: "#facc15", weight: 6, opacity: 0.98, dashArray: "10 7" }).addTo(offRouteLayer);
        }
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
      return createLeafletController(el, options || {});
    },

    isGoogleMapsActive: function () {
      return false;
    },

    haversineMeters: haversineMeters,
    formatDistance: formatDistance
  };
})();
