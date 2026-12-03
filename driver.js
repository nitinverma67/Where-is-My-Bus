(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const PICKUP_TTL_MS = 6 * 60 * 60 * 1000;

  const DB_KEYS = {
    pickups: "wimb_demo_pickups_v2",
    notices: "wimb_demo_notices_v2",
    session: "wimb_driver_session_v2",
    management: "wimb_management_data_v1"
  };

  let appData = {};
  let buses = [];
  let routes = [];
  let drivers = [];
  let currentUser = null;
  let driverBus = null;
  let driverRoute = null;
  let driverMap = null;

  // Collapsible card states (1 latest by default)
  let showAllPickups = false;
  let showAllSentAlerts = false;
  let showAllIncomingAlerts = false;

  // Live GPS tracking state
  let isTracking = false;
  let watchId = null;
  let usingLowAccuracyFallback = false;
  let activeTrackingBusId = "";
  let disconnectRegistered = false;
  let lastPositionPayload = null;
  let lastCoords = null;
  let lastFirebaseSyncAt = 0;
  let hasFocusedFirstFix = false;
  let syncInFlight = false;
  let syncAgeTimer = null;
  let heartbeatTimer = null;
  let pickupExpiryTimer = null;

  function readStorage(key, fallback = []) {
    try {
      const value = JSON.parse(localStorage.getItem(key) || "null");
      return value ?? fallback;
    } catch {
      return fallback;
    }
  }

  function writeStorage(key, value) {
    localStorage.setItem(key, JSON.stringify(value));
  }

  function escapeHTML(value) {
    return String(value ?? "").replace(/[&<>"']/g, (char) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;"
    })[char]);
  }

  function normalizeBusId(value) {
    if (typeof window.normalizeBusId === "function") {
      return window.normalizeBusId(value);
    }
    return String(value || "").trim().toUpperCase().replace(/\s+/g, "-");
  }

  function isPickupValid(pickup) {
    if (typeof window.isWIMBPickupValid === "function") {
      return window.isWIMBPickupValid(pickup);
    }
    if (!pickup) return false;
    const ts = Number(pickup.timestamp) || Date.parse(pickup.updatedAt || "");
    if (!Number.isFinite(ts) || ts <= 0) return false;
    const now = Date.now();
    if (now - ts >= PICKUP_TTL_MS || ts > now + 60000) return false;
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    return ts >= todayStart.getTime();
  }

  function formatPickupCountdown(pickup) {
    if (!pickup) return "";
    if (typeof window.getWIMBPickupRemainingMs === "function" && typeof window.formatPickupRemaining === "function") {
      return window.formatPickupRemaining(window.getWIMBPickupRemainingMs(pickup));
    }
    const ts = Number(pickup.timestamp) || Date.parse(pickup.updatedAt || "");
    const remMs = Math.max(0, PICKUP_TTL_MS - (Date.now() - ts));
    const totalMins = Math.ceil(remMs / 60000);
    const hrs = Math.floor(totalMins / 60);
    const mins = totalMins % 60;
    return hrs > 0 ? `${hrs}h ${mins}m` : `${Math.max(1, mins)}m`;
  }

  function loadAppData() {
    const managementData = readStorage(DB_KEYS.management, null);
    if (typeof window.WIMBMergeDefaults === "function") {
      appData = window.WIMBMergeDefaults(managementData);
    } else if (
      managementData &&
      Array.isArray(managementData.routes) &&
      Array.isArray(managementData.buses)
    ) {
      appData = managementData;
    } else {
      appData = window.APP_DATA || {};
    }

    buses = Array.isArray(appData.buses) ? appData.buses : [];
    routes = Array.isArray(appData.routes) ? appData.routes : [];
    drivers = Array.isArray(appData.drivers) && appData.drivers.length
      ? appData.drivers
      : (Array.isArray(window.APP_DATA?.drivers) ? window.APP_DATA.drivers : []);
  }

  function getPickups() {
    const value = readStorage(DB_KEYS.pickups, []);
    const list = Array.isArray(value) ? value : [];
    const valid = list.filter(isPickupValid);
    if (valid.length !== list.length) {
      writeStorage(DB_KEYS.pickups, valid);
    }
    return valid;
  }

  function getNotices() {
    const value = readStorage(DB_KEYS.notices, []);
    return Array.isArray(value) ? value : [];
  }

  function routeById(id) {
    return routes.find((route) => String(route.id) === String(id)) || null;
  }

  function getBusForRoute(route) {
    if (!route) return null;
    return buses.find((bus) =>
      String(bus.assignedRouteId) === String(route.id) ||
      String(bus.id) === String(route.assignedBusId)
    ) || null;
  }

  function getDriverForRoute(route) {
    const bus = getBusForRoute(route);
    if (!bus) return null;
    return drivers.find((driver) => String(driver.id) === String(bus.assignedDriverId)) || null;
  }

  function findAssignedRoute() {
    if (!currentUser) return null;

    if (currentUser.routeId) {
      const savedRoute = routeById(currentUser.routeId);
      if (savedRoute) return savedRoute;
    }

    const loggedInUsername = String(currentUser.username || "").trim().toLowerCase();
    const driverRecord = drivers.find((driver) =>
      String(driver.username || "").trim().toLowerCase() === loggedInUsername ||
      String(driver.id || "") === String(currentUser.driverId || "")
    );

    if (driverRecord?.assignedRouteId) {
      const drRoute = routeById(driverRecord.assignedRouteId);
      if (drRoute) return drRoute;
    }

    const driverIds = [currentUser.driverId, driverRecord?.id, currentUser.username].filter(Boolean).map(String);
    const assignedBus = buses.find((bus) =>
      driverIds.includes(String(bus.assignedDriverId || ""))
    );

    if (assignedBus) {
      driverBus = assignedBus;
      return routeById(assignedBus.assignedRouteId) ||
        routes.find((route) => String(route.assignedBusId) === String(assignedBus.id)) ||
        null;
    }

    return null;
  }

  function getRouteStops(route) {
    if (!route || !Array.isArray(route.stops)) return [];
    return [...route.stops].sort((a, b) => Number(a.sequenceOrder || 0) - Number(b.sequenceOrder || 0));
  }

  function getRouteId() {
    return driverRoute ? String(driverRoute.id) : "";
  }

  function getPickupRouteId(pickup) {
    return String(pickup.routeId ?? pickup.route_id ?? "");
  }

  function getMyPickups() {
    if (!driverRoute) return [];
    return getPickups().filter((pickup) => getPickupRouteId(pickup) === getRouteId());
  }

  function getMyDriverNotices() {
    if (!driverRoute || !currentUser) return [];
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    return getNotices().filter((notice) => {
      const noticeStamp = Number(notice.timestamp) || Date.parse(notice.date || notice.createdAt || "");
      if (Number.isFinite(noticeStamp) && noticeStamp < todayStart.getTime()) return false;
      const sameRoute = String(notice.routeId ?? "") === getRouteId();
      const isDriverNotice = notice.source === "driver" || Boolean(notice.driverName);
      return sameRoute && isDriverNotice;
    }).sort((a, b) => (Number(b.timestamp) || Date.parse(b.date || b.createdAt || 0)) - (Number(a.timestamp) || Date.parse(a.date || a.createdAt || 0)));
  }

  function getIncomingAlerts() {
    if (!driverRoute) return [];
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    return getNotices().filter((notice) => {
      const noticeStamp = Number(notice.timestamp) || Date.parse(notice.date || notice.createdAt || "");
      if (Number.isFinite(noticeStamp) && noticeStamp < todayStart.getTime()) return false;
      const noticeRoute = String(notice.routeId ?? "all");
      const isForMyRoute = noticeRoute === "all" || noticeRoute === "" || noticeRoute === getRouteId();
      if (!isForMyRoute) return false;

      if (notice.source === "student" && noticeRoute === getRouteId()) {
        return true;
      }

      const audience = String(notice.audience || "both").toLowerCase();
      const isManagement =
        notice.source === "management" ||
        notice.source === "admin" ||
        (!notice.driverName && notice.source !== "student" && (!notice.sender || /management|admin/i.test(notice.sender)));
      const isForDriver = audience === "both" || audience === "driver" || audience === "drivers";
      return isManagement && isForDriver;
    }).sort((a, b) => (Number(b.timestamp) || Date.parse(b.date || b.createdAt || 0)) - (Number(a.timestamp) || Date.parse(a.date || a.createdAt || 0)));
  }

  function showLogin() {
    $("loginScreen").style.display = "flex";
    $("appScreen").style.display = "none";
  }

  function showApp() {
    $("loginScreen").style.display = "none";
    $("appScreen").style.display = "block";
  }

  function updateRouteDetails() {
    if (!driverRoute) {
      $("headerRouteName").textContent = "Unassigned Route";
      if ($("manageRouteLabel")) $("manageRouteLabel").textContent = currentUser?.username || "driver";
      if ($("liveBusBadge")) $("liveBusBadge").textContent = "--";
      $("busNumber").textContent = "--";
      $("busModel").textContent = "No bus assigned";
      $("routeName").textContent = "Not assigned";
      $("routeCode").textContent = "No route available";
      $("departureTime").textContent = "--";
      $("arrivalTime").textContent = "Arrival: --";
      $("driverRouteTitle").textContent = "No route assigned to this account.";
      $("driverRouteInfo").innerHTML = `
        <div class="route-info-item"><span>Starting Point</span><strong>--</strong></div>
        <div class="route-info-item"><span>Destination</span><strong>--</strong></div>
        <div class="route-info-item"><span>Total Distance</span><strong>--</strong></div>
        <div class="route-info-item"><span>Driver &amp; Contact</span><strong>--</strong></div>
      `;
      return;
    }

    const stops = getRouteStops(driverRoute);
    const computedKm = typeof window.calculateRouteDistanceKm === "function"
      ? window.calculateRouteDistanceKm(stops)
      : 0;
    const displayDistanceKm = computedKm > 0
      ? computedKm
      : (driverRoute.totalDistanceKm || "--");

    driverBus = driverBus || getBusForRoute(driverRoute);
    const busNumber = driverBus?.busNumber || "--";
    const normalizedBus = normalizeBusId(driverBus?.busNumber || driverBus?.id || "");
    const busModel = driverBus?.model || "--";
    const routeName = driverRoute.routeName || `${driverRoute.startPoint || ""} ⇄ ${driverRoute.destination || ""}`;
    const startTime = driverRoute.scheduledStartTime || driverRoute.departureTime || "--";
    const endTime = driverRoute.scheduledArrivalTime || driverRoute.arrivalTime || "--";

    const driverRecord = getDriverForRoute(driverRoute);
    const driverDisplay = driverRecord?.name || driverBus?.driverName || currentUser?.name || "Driver";
    const phone = driverBus?.driverPhone || driverRecord?.phone || "--";

    $("headerRouteName").textContent = routeName;
    if ($("manageRouteLabel")) $("manageRouteLabel").textContent = routeName;
    if ($("liveBusBadge")) $("liveBusBadge").textContent = normalizedBus || "--";

    $("busNumber").textContent = busNumber;
    $("busModel").textContent = busModel;
    $("routeName").textContent = routeName;
    $("routeCode").textContent = driverRoute.routeCode || "Assigned route";
    $("departureTime").textContent = startTime;
    $("arrivalTime").textContent = `Arrival: ${endTime}`;
    $("driverRouteTitle").textContent = `${driverRoute.routeCode || "Route"} · ${routeName}`;

    $("driverRouteInfo").innerHTML = `
      <div class="route-info-item">
        <span>Starting Point</span>
        <strong>${escapeHTML(driverRoute.startPoint || "--")}</strong>
      </div>
      <div class="route-info-item">
        <span>Destination</span>
        <strong>${escapeHTML(driverRoute.destination || "--")}</strong>
      </div>
      <div class="route-info-item">
        <span>Total Distance</span>
        <strong>${escapeHTML(displayDistanceKm)} km</strong>
      </div>
      <div class="route-info-item">
        <span>Driver &amp; Contact</span>
        <strong>${escapeHTML(driverDisplay)} (${escapeHTML(phone)})</strong>
      </div>
    `;
  }

  function formatDate(dateValue) {
    if (!dateValue) return "";
    const date = new Date(dateValue);
    if (Number.isNaN(date.getTime())) return String(dateValue);
    return date.toLocaleString();
  }

  function getPickupName(pickup) {
    return pickup.pickupName || pickup.location || pickup.stopName || pickup.label || "Pickup point";
  }

  function getPickupStudent(pickup) {
    return pickup.studentName || pickup.name || pickup.studentUsername || "Student";
  }

  function renderPickups() {
    const pickups = getMyPickups().slice().reverse();
    $("pickupCount").textContent = pickups.length;
    $("pickupCountLabel").textContent = `${pickups.length} Pickup${pickups.length === 1 ? "" : "s"}`;

    const container = $("driverPickups");
    if (!pickups.length) {
      container.innerHTML = '<div class="empty-state">No student pickup points requested today.</div>';
      return;
    }

    const visible = showAllPickups ? pickups : pickups.slice(0, 1);
    const toggleBtn = pickups.length > 1
      ? `<button type="button" class="secondary-btn show-all-toggle-btn" data-toggle-driver-list="pickups">${
          showAllPickups ? "Show Latest Only" : `Show All Pickups (${pickups.length})`
        }</button>`
      : "";

    container.innerHTML = `
      <div class="list-items-wrap${showAllPickups ? " is-expanded" : ""}">
        ${visible.map((pickup, index) => `
          <article class="pickup-item">
            <div class="pickup-number">${index + 1}</div>
            <div class="pickup-details">
              <strong>${escapeHTML(getPickupName(pickup))}</strong>
              <p>Student: ${escapeHTML(getPickupStudent(pickup))}</p>
              <p>${Number(pickup.lat || 0).toFixed(5)}, ${Number(pickup.lng || 0).toFixed(5)} · refreshes in ${escapeHTML(formatPickupCountdown(pickup))}</p>
            </div>
          </article>
        `).join("")}
      </div>
      ${toggleBtn}
    `;
  }

  function renderNotices() {
    const notices = getMyDriverNotices();
    const container = $("driverNotices");
    if (!notices.length) {
      container.innerHTML = '<div class="empty-state">No alerts sent yet.</div>';
      return;
    }

    const visible = showAllSentAlerts ? notices : notices.slice(0, 1);
    const toggleBtn = notices.length > 1
      ? `<button type="button" class="secondary-btn show-all-toggle-btn" data-toggle-driver-list="sent">${
          showAllSentAlerts ? "Show Latest Only" : `Show All Messages (${notices.length})`
        }</button>`
      : "";

    container.innerHTML = `
      <div class="list-items-wrap${showAllSentAlerts ? " is-expanded" : ""}">
        ${visible.map((notice) => `
          <article class="notice-item">
            <strong>${escapeHTML(notice.title || "Route alert")}</strong>
            <p>${escapeHTML(notice.body || notice.message || "")}</p>
            <small>${escapeHTML(formatDate(notice.date || notice.createdAt))}</small>
          </article>
        `).join("")}
      </div>
      ${toggleBtn}
    `;
  }

  function renderManagementAnnouncements() {
    const notices = getIncomingAlerts();
    const container = $("driverManagementNotices");
    if (!notices.length) {
      container.innerHTML = '<div class="empty-state">No alerts or student messages right now.</div>';
      return;
    }

    const visible = showAllIncomingAlerts ? notices : notices.slice(0, 1);
    const toggleBtn = notices.length > 1
      ? `<button type="button" class="secondary-btn show-all-toggle-btn" data-toggle-driver-list="incoming">${
          showAllIncomingAlerts ? "Show Latest Only" : `Show All Messages (${notices.length})`
        }</button>`
      : "";

    container.innerHTML = `
      <div class="list-items-wrap${showAllIncomingAlerts ? " is-expanded" : ""}">
        ${visible.map((notice) => {
          const isStudent = notice.source === "student";
          const badge = isStudent
            ? `Student · ${notice.studentName || notice.sender || "Student"}`
            : "Management Alert";

          return `
            <article class="announcement-item${isStudent ? " student-msg" : ""}">
              <span class="alert-source-tag">${escapeHTML(badge)}</span>
              <strong>${escapeHTML(notice.title || (isStudent ? "Student Message" : "Management Alert"))}</strong>
              <p>${escapeHTML(notice.body || notice.message || "")}</p>
              <small>${escapeHTML(formatDate(notice.date || notice.createdAt))}</small>
            </article>
          `;
        }).join("")}
      </div>
      ${toggleBtn}
    `;
  }

  function initDriverMap() {
    if (driverMap || !window.WIMBMap) return;
    driverMap = window.WIMBMap.create("driverMap", {
      center: { lat: 23.2599, lng: 77.4126 },
      zoom: 11
    });
  }

  function renderDriverMap() {
    initDriverMap();
    if (!driverMap) return;

    if (!driverRoute) {
      driverMap.clearRoute();
      driverMap.setPickups([]);
      return;
    }

    const stops = getRouteStops(driverRoute);
    driverMap.setRoute(stops, {
      color: "#7c3aed",
      followRoads: true,
      fitBounds: !isTracking
    });
    if (driverMap.setOffRouteGuide) {
      driverMap.setOffRouteGuide(lastPositionPayload ? {
        lat: lastPositionPayload.latitude,
        lng: lastPositionPayload.longitude
      } : null);
    }

    const pickups = getMyPickups().map((p) => ({
      ...p,
      label: getPickupName(p),
      studentName: getPickupStudent(p)
    }));
    driverMap.setPickups(pickups);

    if (lastPositionPayload && isTracking) {
      updateDriverLiveMarker(lastPositionPayload);
    }

    setTimeout(() => driverMap?.resize(), 150);
  }

  function updateDriverLiveMarker(payload, focusZoom = false) {
    if (!driverMap || !payload) return;
    const busLabel = activeTrackingBusId || driverBus?.busNumber || "My Bus";
    const speedKmh = Number.isFinite(Number(payload.speed))
      ? Math.round(Number(payload.speed) * 3.6) + " km/h"
      : "0 km/h";

    if (driverMap.setOffRouteGuide) {
      driverMap.setOffRouteGuide({
        lat: payload.latitude,
        lng: payload.longitude
      });
    }
    driverMap.setBusMarkers([{
      key: busLabel,
      busId: busLabel,
      label: busLabel + " (You)",
      latitude: payload.latitude,
      longitude: payload.longitude,
      isLive: isTracking,
      infoHtml:
        '<div style="font-family:Plus Jakarta Sans,Arial,sans-serif;font-size:12px;line-height:1.5;">' +
        "<strong>" + escapeHTML(busLabel) + "</strong><br>" +
        "Speed: " + escapeHTML(speedKmh) +
        "</div>"
    }], {
      followFirst: isTracking && !focusZoom,
      fitBounds: focusZoom,
      singleZoom: 15
    });
  }

  /* LIVE GPS TRACKING */
  function setGpsUiState(mode, statusText, extraClass = "") {
    const pill = $("gpsStatePill");
    const toggleBtn = $("toggleTrackingBtn");
    const textEl = $("gpsStatusText");

    if (pill) {
      pill.className = "gps-pill " + mode;
      pill.textContent = mode === "live"
        ? "Live Sharing"
        : mode === "acquiring"
          ? "Acquiring GPS..."
          : mode === "error"
            ? "GPS Error"
            : "Offline";
    }

    if (toggleBtn) {
      toggleBtn.textContent = isTracking ? "Stop Sharing Location" : "Start My Live Location";
      toggleBtn.classList.toggle("is-stop", isTracking);
    }

    if ($("gpsShareStatus")) $("gpsShareStatus").textContent = isTracking ? "Sharing live" : (mode === "error" ? "GPS unavailable" : "Not sharing");
    if (textEl && statusText) {
      textEl.textContent = statusText;
      textEl.className = "gps-status-text" + (extraClass ? " " + extraClass : "");
    }
  }

  function updateTelemetryUi(payload, syncedAtMs, syncLabelOverride = "") {
    if ($("gpsCoords") && payload) {
      $("gpsCoords").textContent =
        Number(payload.latitude).toFixed(5) + ", " + Number(payload.longitude).toFixed(5);
    }
    if ($("gpsAccuracy") && payload) {
      $("gpsAccuracy").textContent = "±" + Math.round(Number(payload.accuracy || 0)) + " m";
    }
    if ($("gpsSpeed") && payload) {
      const sp = Number(payload.speed);
      $("gpsSpeed").textContent = Number.isFinite(sp) && sp >= 0 ? Math.round(sp * 3.6) + " km/h" : "0 km/h";
    }
    if ($("gpsLastSync")) {
      if (syncLabelOverride) $("gpsLastSync").textContent = syncLabelOverride;
      else if (!syncedAtMs) $("gpsLastSync").textContent = "Not started";
      else if (typeof window.formatRelativeAge === "function") $("gpsLastSync").textContent = window.formatRelativeAge(syncedAtMs);
      else $("gpsLastSync").textContent = new Date(syncedAtMs).toLocaleTimeString();
    }
  }

  function buildValidatedPayload(busId, coords, activeFlag, useServerTimestamp = false) {
    const payload = {
      busId,
      latitude: Number(coords.latitude),
      longitude: Number(coords.longitude),
      accuracy: Math.max(0, Number(coords.accuracy ?? 0)),
      updatedAt: useServerTimestamp && window.firebase
        ? firebase.database.ServerValue.TIMESTAMP
        : Date.now(),
      isActive: Boolean(activeFlag)
    };
    if (coords.heading != null && Number.isFinite(Number(coords.heading)) && Number(coords.heading) >= 0) {
      payload.heading = Number(coords.heading);
    }
    if (coords.speed != null && Number.isFinite(Number(coords.speed)) && Number(coords.speed) >= 0) {
      payload.speed = Number(coords.speed);
    }
    return payload;
  }

  async function syncCoords(coords, isFromWatch = true) {
    if (!isTracking || !activeTrackingBusId || !coords) return;

    if (isFromWatch) {
      lastCoords = {
        latitude: Number(coords.latitude),
        longitude: Number(coords.longitude),
        accuracy: Number(coords.accuracy ?? 0),
        heading: coords.heading,
        speed: coords.speed
      };
    }

    const payload = buildValidatedPayload(activeTrackingBusId, coords, true, false);
    lastPositionPayload = { ...payload };

    if (window.WIMBLiveSync) {
      window.WIMBLiveSync.writeLocal(activeTrackingBusId, payload);
    }

    if (!lastFirebaseSyncAt) {
      updateTelemetryUi(payload, 0, window.database ? "Live (syncing...)" : "Live (local sync)");
      setGpsUiState("live", `Live GPS active for bus ${activeTrackingBusId}. Students and management can track your bus.`, "success");
    } else {
      updateTelemetryUi(payload, lastFirebaseSyncAt);
    }

    const shouldZoomFirst = !hasFocusedFirstFix;
    hasFocusedFirstFix = true;
    try {
      updateDriverLiveMarker(payload, shouldZoomFirst);
    } catch (mapErr) {
      console.warn("[WIMB Driver Map] Marker update skipped:", mapErr?.message || mapErr);
    }

    if (!window.database) {
      updateTelemetryUi(payload, 0, "Local tab sync only");
      return;
    }

    if (syncInFlight) return;
    syncInFlight = true;

    const withTimeout = window.WIMBLiveSync?.withTimeout || ((p) => p);

    try {
      if (typeof window.ensureFirebaseAuth === "function") {
        await withTimeout(window.ensureFirebaseAuth(), 5000, "Firebase auth timed out");
      }
      if (!isTracking) return;

      const ref = window.database.ref("liveLocations/" + activeTrackingBusId);
      await withTimeout(ref.set(payload), 8000, "Firebase write timed out");

      lastFirebaseSyncAt = Date.now();
      updateTelemetryUi(payload, lastFirebaseSyncAt);
      setGpsUiState("live", `Live GPS active for bus ${activeTrackingBusId}. Students and management can track your bus.`, "success");

      if (!disconnectRegistered) {
        disconnectRegistered = true;
        const offlinePayload = buildValidatedPayload(activeTrackingBusId, coords, false, true);
        ref.onDisconnect().set(offlinePayload).catch(() => { disconnectRegistered = false; });
      }
    } catch (err) {
      console.warn("[WIMB Driver GPS] Firebase sync skipped, using local sync:", err?.message || err);
      updateTelemetryUi(payload, lastFirebaseSyncAt, lastFirebaseSyncAt ? "" : "Live (local sync)");
    } finally {
      syncInFlight = false;
    }
  }

  function publishLiveLocation(position) {
    if (!position || !position.coords) return;
    syncCoords(position.coords, true);
  }

  function startWatchPosition(highAccuracy) {
    if (!navigator.geolocation || !isTracking) return;
    if (watchId !== null) {
      navigator.geolocation.clearWatch(watchId);
      watchId = null;
    }
    watchId = navigator.geolocation.watchPosition(
      publishLiveLocation,
      handleGeolocationError,
      highAccuracy
        ? { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 }
        : { enableHighAccuracy: false, maximumAge: 10000, timeout: 20000 }
    );
  }

  function handleGeolocationError(err) {
    if (!isTracking) return;

    if (err && err.code === 1) {
      stopLiveTracking(true);
      setGpsUiState(
        "error",
        "Location permission denied. Allow location access in your browser/phone settings and tap Start My Live Location again.",
        "error"
      );
      return;
    }

    if (!usingLowAccuracyFallback && err && (err.code === 2 || err.code === 3)) {
      usingLowAccuracyFallback = true;
      startWatchPosition(false);
      if (!lastCoords) {
        setGpsUiState("acquiring", `Acquiring standard GPS/Wi-Fi location for bus ${activeTrackingBusId}...`);
      }
      return;
    }

    if (lastCoords) return;

    let msg = "Unable to access your device GPS location.";
    if (err && err.code === 2) msg = "GPS position unavailable. Turn on Location/GPS on your device.";
    else if (err && err.code === 3) msg = "GPS timed out. Retrying automatically...";
    setGpsUiState("error", msg, "error");
  }

  function startLiveTracking() {
    if (!navigator.geolocation) {
      setGpsUiState("error", "Geolocation is not supported on this browser.", "error");
      return;
    }

    loadAppData();
    driverRoute = driverRoute || findAssignedRoute();
    driverBus = driverBus || getBusForRoute(driverRoute);
    const busId = normalizeBusId(
      driverBus?.busNumber ||
      driverBus?.id ||
      driverRoute?.routeCode ||
      driverRoute?.id ||
      currentUser?.username ||
      ""
    );

    if (!busId) {
      setGpsUiState("error", "No bus or route is assigned to your account yet.", "error");
      return;
    }

    if ($("liveBusBadge") && $("liveBusBadge").textContent === "--") {
      $("liveBusBadge").textContent = busId;
    }

    activeTrackingBusId = busId;
    isTracking = true;
    usingLowAccuracyFallback = false;
    disconnectRegistered = false;
    hasFocusedFirstFix = false;
    lastFirebaseSyncAt = 0;
    lastCoords = null;
    syncInFlight = false;

    setGpsUiState("acquiring", `Acquiring device GPS for bus ${busId}...`);
    window.ensureFirebaseAuth?.();

    navigator.geolocation.getCurrentPosition(
      publishLiveLocation,
      () => {},
      { enableHighAccuracy: false, maximumAge: 60000, timeout: 10000 }
    );

    startWatchPosition(true);

    if (syncAgeTimer) clearInterval(syncAgeTimer);
    syncAgeTimer = setInterval(() => {
      if (lastPositionPayload && lastFirebaseSyncAt) updateTelemetryUi(lastPositionPayload, lastFirebaseSyncAt);
    }, 5000);

    if (heartbeatTimer) clearInterval(heartbeatTimer);
    heartbeatTimer = setInterval(() => {
      if (!isTracking) return;
      if (lastCoords) {
        syncCoords(lastCoords, false);
      } else if (navigator.geolocation) {
        navigator.geolocation.getCurrentPosition(
          publishLiveLocation,
          () => {},
          { enableHighAccuracy: false, maximumAge: 15000, timeout: 10000 }
        );
      }
    }, 10000);
  }

  async function stopLiveTracking(silent = false) {
    if (watchId !== null && navigator.geolocation) {
      navigator.geolocation.clearWatch(watchId);
      watchId = null;
    }
    if (syncAgeTimer) { clearInterval(syncAgeTimer); syncAgeTimer = null; }
    if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null; }

    const busIdToClose = activeTrackingBusId;
    const prevPayload = lastPositionPayload;
    isTracking = false;
    usingLowAccuracyFallback = false;
    activeTrackingBusId = "";
    disconnectRegistered = false;
    syncInFlight = false;

    if (driverMap && busIdToClose) driverMap.setBusMarkers([], {});

    if (busIdToClose && prevPayload) {
      const offlinePayload = buildValidatedPayload(busIdToClose, prevPayload, false, false);
      window.WIMBLiveSync?.writeLocal(busIdToClose, offlinePayload);
      if (window.database) {
        try {
          await window.ensureFirebaseAuth?.();
          const ref = window.database.ref("liveLocations/" + busIdToClose);
          await ref.onDisconnect().cancel().catch(() => {});
          await ref.set(offlinePayload);
        } catch (_) {}
      }
    }

    if (!silent) {
      setGpsUiState(
        "offline",
        busIdToClose ? `Live tracking stopped for bus ${busIdToClose}.` : 'Press "Start My Live Location" to share your device GPS.'
      );
    }
  }

  function toggleLiveTracking() {
    if (isTracking) stopLiveTracking(false);
    else startLiveTracking();
  }

  function renderDriver() {
    loadAppData();
    driverBus = null;
    driverRoute = findAssignedRoute();

    updateRouteDetails();
    renderPickups();
    renderNotices();
    renderManagementAnnouncements();
    renderDriverMap();
  }

  function sendNotice(event) {
    event.preventDefault();
    if (!driverRoute) {
      $("noticeFeedback").textContent = "No route assigned.";
      $("noticeFeedback").className = "form-feedback error";
      return;
    }

    const title = $("noticeTitle").value.trim();
    const body = $("noticeBody").value.trim();
    if (!title || !body) return;

    const driverRecord = getDriverForRoute(driverRoute);
    const senderLabel = driverRecord?.name || currentUser?.name || currentUser?.username || "Driver";

    const notices = getNotices();
    notices.push({
      id: "driver_" + Date.now(),
      source: "driver",
      audience: "student",
      routeId: driverRoute.id,
      sender: senderLabel,
      driverName: senderLabel,
      title,
      body,
      date: new Date().toISOString(),
      createdAt: new Date().toLocaleString()
    });
    writeStorage(DB_KEYS.notices, notices);

    $("noticeForm").reset();
    $("noticeFeedback").textContent = "Alert sent to students on this route.";
    $("noticeFeedback").className = "form-feedback success";

    renderNotices();
    window.dispatchEvent(new Event("wimb:data-updated"));
  }

  async function login(event) {
    event.preventDefault();
    loadAppData();

    const username = ($("username")?.value || "").trim().toLowerCase();
    const password = $("password")?.value || "";
    const submitBtn = $("loginSubmitBtn");

    const driverRecord = drivers.find((driver) =>
      String(driver.username || "").trim().toLowerCase() === username &&
      String(driver.password || "") === password
    );

    if (!driverRecord) {
      $("loginError").textContent = "Invalid route username or password.";
      return;
    }

    if (submitBtn) submitBtn.disabled = true;
    try {
      if (window.WIMBSessionLock) {
        const lock = await window.WIMBSessionLock.acquire("driver", username);
        if (!lock.ok) {
          $("loginError").textContent = lock.reason || "This route account is already logged in elsewhere.";
          return;
        }
      }

      currentUser = {
        username: driverRecord.username,
        name: driverRecord.name || driverRecord.driverName || "Driver",
        driverId: driverRecord.id,
        routeId: driverRecord.routeId || driverRecord.assignedRouteId,
        role: "driver"
      };

      writeStorage(DB_KEYS.session, currentUser);
      $("loginError").textContent = "";

      if (pickupExpiryTimer) clearInterval(pickupExpiryTimer);
      pickupExpiryTimer = setInterval(() => {
        if (currentUser) {
          renderPickups();
          renderDriverMap();
        }
      }, 30000);

      showApp();
      activateDriverPage("homeSection");
      renderDriver();
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  }

  async function logout() {
    const uname = currentUser?.username;
    await stopLiveTracking(true);
    if (pickupExpiryTimer) {
      clearInterval(pickupExpiryTimer);
      pickupExpiryTimer = null;
    }
    localStorage.removeItem(DB_KEYS.session);
    if (uname && window.WIMBSessionLock) {
      window.WIMBSessionLock.release("driver", uname);
    }

    currentUser = null;
    driverRoute = null;
    driverBus = null;
    lastPositionPayload = null;
    lastCoords = null;
    lastFirebaseSyncAt = 0;

    if (driverMap) {
      driverMap.destroy();
      driverMap = null;
    }

    if ($("liveBusBadge")) $("liveBusBadge").textContent = "--";
    setGpsUiState("offline", 'Press "Start My Live Location" to share your device GPS.');
    updateTelemetryUi(null, 0);
    if ($("gpsCoords")) $("gpsCoords").textContent = "--";
    if ($("gpsAccuracy")) $("gpsAccuracy").textContent = "--";
    if ($("gpsSpeed")) $("gpsSpeed").textContent = "--";

    $("loginForm")?.reset();
    showLogin();
  }

  async function restoreSession() {
    localStorage.removeItem(DB_KEYS.session);
    currentUser = null;
    driverRoute = null;
    driverBus = null;
    showLogin();
  }

  function activateDriverPage(sectionId) {
    const sections = ["homeSection", "manageSection"].map((id) => $(id)).filter(Boolean);
    const tabs = [...document.querySelectorAll(".nav-tab[data-section]")];
    const target = sections.find((s) => s.id === sectionId) || sections[0];
    if (!target) return;

    sections.forEach((s) => {
      const active = s === target;
      s.classList.toggle("page-active", active);
      s.style.display = active ? "grid" : "none";
    });
    tabs.forEach((tab) => {
      tab.classList.toggle("active", tab.dataset.section === target.id);
    });

    setTimeout(() => driverMap?.resize(), 180);
  }

  function setupNavigation() {
    document.querySelectorAll(".nav-tab[data-section]").forEach((tab) => {
      tab.addEventListener("click", () => activateDriverPage(tab.dataset.section));
    });
  }

  function setupLiveUpdates() {
    window.addEventListener("storage", (event) => {
      if (!event.key || [DB_KEYS.pickups, DB_KEYS.notices, DB_KEYS.management].includes(event.key)) {
        if (currentUser) renderDriver();
      }
    });

    window.addEventListener("wimb:data-updated", () => {
      if (currentUser) renderDriver();
    });

    const releaseOnExit = () => {
      if (isTracking) stopLiveTracking(true);
      if (currentUser?.username && window.WIMBSessionLock) {
        window.WIMBSessionLock.release("driver", currentUser.username);
      }
    };

    window.addEventListener("beforeunload", releaseOnExit);
    window.addEventListener("pagehide", releaseOnExit);
  }

  function start() {
    loadAppData();
    $("loginForm")?.addEventListener("submit", login);
    $("logoutBtn")?.addEventListener("click", logout);
    $("noticeForm")?.addEventListener("submit", sendNotice);
    $("toggleTrackingBtn")?.addEventListener("click", toggleLiveTracking);

    document.addEventListener("click", (event) => {
      const toggleBtn = event.target.closest("[data-toggle-driver-list]");
      if (!toggleBtn) return;
      const kind = toggleBtn.dataset.toggleDriverList;
      if (kind === "pickups") {
        showAllPickups = !showAllPickups;
        renderPickups();
      } else if (kind === "incoming") {
        showAllIncomingAlerts = !showAllIncomingAlerts;
        renderManagementAnnouncements();
      } else if (kind === "sent") {
        showAllSentAlerts = !showAllSentAlerts;
        renderNotices();
      }
    });

    setupNavigation();
    setupLiveUpdates();
    restoreSession();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();
