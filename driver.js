(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);

  const DB_KEYS = {
    pickups: "wimb_demo_pickups_v2",
    notices: "wimb_demo_notices_v2",
    session: "wimb_demo_session_v2",
    management: "wimb_management_data_v1"
  };

  const DEMO_DRIVER = {
    username: "driver",
    password: "driver123",
    name: "Rajesh Sharma",
    role: "driver",
    driverId: "drv-1"
  };

  let appData = {};
  let buses = [];
  let routes = [];
  let drivers = [];
  let currentUser = null;
  let driverBus = null;
  let driverRoute = null;
  let driverMap = null;

  // Live GPS tracking state
  let isTracking = false;
  let watchId = null;
  let activeTrackingBusId = "";
  let disconnectRegistered = false;
  let lastPositionPayload = null;
  let lastCoords = null;
  let lastFirebaseSyncAt = 0;
  let hasFocusedFirstFix = false;
  let syncInFlight = false;
  let syncAgeTimer = null;
  let heartbeatTimer = null;

  function readStorage(key, fallback = []) {
    try {
      const value = JSON.parse(localStorage.getItem(key));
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

  function loadAppData() {
    const managementData = readStorage(DB_KEYS.management, null);

    if (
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
    return Array.isArray(value) ? value : [];
  }

  function getNotices() {
    const value = readStorage(DB_KEYS.notices, []);
    return Array.isArray(value) ? value : [];
  }

  function routeById(id) {
    return routes.find(route => String(route.id) === String(id));
  }

  function getBusForRoute(route) {
    if (!route) return null;

    return buses.find(bus =>
      String(bus.assignedRouteId) === String(route.id) ||
      String(bus.id) === String(route.assignedBusId)
    ) || null;
  }

  function getDriverForRoute(route) {
    const bus = getBusForRoute(route);
    if (!bus) return null;

    return drivers.find(driver =>
      String(driver.id) === String(bus.assignedDriverId)
    ) || null;
  }

  function findAssignedRoute() {
    if (!currentUser) return null;

    if (currentUser.routeId) {
      const savedRoute = routeById(currentUser.routeId);
      if (savedRoute) return savedRoute;
    }

    const loggedInName = String(currentUser.name || "").trim().toLowerCase();
    const loggedInUsername = String(currentUser.username || "").trim().toLowerCase();
    const driverRecord = drivers.find(driver =>
      String(driver.username || "").trim().toLowerCase() === loggedInUsername ||
      String(driver.id || "") === String(currentUser.driverId || "") ||
      String(driver.name || driver.driverName || "").trim().toLowerCase() === loggedInName
    );

    const driverIds = [
      currentUser.driverId,
      driverRecord?.id,
      currentUser.username,
      currentUser.name,
      driverRecord?.name,
      driverRecord?.driverName
    ].filter(Boolean).map(String);

    let assignedBus = buses.find(bus =>
      driverIds.includes(String(bus.assignedDriverId || "")) ||
      String(bus.driverName || "").trim().toLowerCase() === loggedInName ||
      (driverRecord && String(bus.assignedDriverId || "") === String(driverRecord.id || ""))
    );

    if (!assignedBus && buses.length === 1 &&
        !buses[0].assignedDriverId && !buses[0].driverName) {
      assignedBus = buses[0];
    }

    if (assignedBus) {
      driverBus = assignedBus;

      const assignedRoute = routeById(assignedBus.assignedRouteId);
      if (assignedRoute) return assignedRoute;

      const routeUsingBus = routes.find(route =>
        String(route.assignedBusId) === String(assignedBus.id)
      );

      if (routeUsingBus) return routeUsingBus;
    }

    const directRoute = routes.find(route =>
      driverIds.includes(String(route.assignedDriverId || ""))
    );

    if (directRoute) return directRoute;

    return null;
  }

  function getRouteStops(route) {
    if (!route || !Array.isArray(route.stops)) return [];

    return [...route.stops].sort((a, b) =>
      Number(a.sequenceOrder || 0) - Number(b.sequenceOrder || 0)
    );
  }

  function getRouteId() {
    return driverRoute ? String(driverRoute.id) : "";
  }

  function getPickupRouteId(pickup) {
    return String(pickup.routeId ?? pickup.route_id ?? "");
  }

  function getMyPickups() {
    if (!driverRoute) return [];

    return getPickups().filter(pickup =>
      getPickupRouteId(pickup) === getRouteId()
    );
  }

  function getMyDriverNotices() {
    if (!driverRoute || !currentUser) return [];

    return getNotices().filter(notice => {
      const sameRoute = String(notice.routeId ?? "") === getRouteId();

      const sender = String(notice.driverName || notice.sender || "").toLowerCase();
      const isMine =
        notice.source === "driver" ||
        sender === currentUser.name.toLowerCase();

      return sameRoute && isMine;
    }).sort((a, b) =>
      new Date(b.date || b.createdAt || 0) -
      new Date(a.date || a.createdAt || 0)
    );
  }

  function getManagementNotices() {
    if (!driverRoute) return [];

    return getNotices().filter(notice => {
      const audience = String(notice.audience || "both").toLowerCase();

      const isManagement =
        notice.source === "management" ||
        notice.source === "admin" ||
        (!notice.driverName &&
          (!notice.sender || /management|admin/i.test(notice.sender)));

      const isForDriver =
        audience === "both" ||
        audience === "driver" ||
        audience === "drivers";

      const noticeRoute = String(notice.routeId ?? "all");
      const isForMyRoute =
        noticeRoute === "all" ||
        noticeRoute === "" ||
        noticeRoute === getRouteId();

      return isManagement && isForDriver && isForMyRoute;
    }).sort((a, b) =>
      new Date(b.date || b.createdAt || 0) -
      new Date(a.date || a.createdAt || 0)
    );
  }

  function showLogin() {
    $("loginScreen").style.display = "flex";
    $("appScreen").style.display = "none";
  }

  function showApp() {
    $("loginScreen").style.display = "none";
    $("appScreen").style.display = "block";
  }

  function setStatus(message, type = "") {
    const element = $("routeStatus");
    element.textContent = message;
    element.className = "status-message";
    if (type) element.classList.add(type);
  }

  function updateUserDetails() {
    const name = currentUser?.name || "Driver";
    const initial = name.charAt(0).toUpperCase();

    $("userName").textContent = name;
    $("welcomeName").textContent = name;
    $("sidebarName").textContent = name;

    $("sidebarAvatar").textContent = initial;
    $("topbarAvatar").textContent = initial;
    $("userRole").textContent = "Bus Driver";
  }

  function updateRouteDetails() {
    if (!driverRoute) {
      $("busNumber").textContent = "--";
      $("busModel").textContent = "No bus assigned";
      $("routeName").textContent = "Not assigned";
      $("routeCode").textContent = "No route available";
      $("departureTime").textContent = "--";
      $("arrivalTime").textContent = "Arrival: --";
      $("driverRouteTitle").textContent = "No route assigned to your account.";

      $("driverRouteInfo").innerHTML = `
        <div class="route-info-item">
          <span>Starting Point</span><strong>--</strong>
        </div>
        <div class="route-info-item">
          <span>Destination</span><strong>--</strong>
        </div>
        <div class="route-info-item">
          <span>Total Distance</span><strong>--</strong>
        </div>
        <div class="route-info-item">
          <span>Driver Contact</span><strong>--</strong>
        </div>
      `;

      setStatus(
        "No route is assigned to this driver. Ask management to assign a bus and route.",
        "error"
      );

      return;
    }

    driverBus = driverBus || getBusForRoute(driverRoute);

    const busNumber = driverBus?.busNumber || "--";
    const busModel = driverBus?.model || "--";
    const routeName =
      driverRoute.routeName ||
      `${driverRoute.startPoint || ""} - ${driverRoute.destination || ""}`;

    const startTime =
      driverRoute.scheduledStartTime ||
      driverRoute.departureTime || "--";

    const endTime =
      driverRoute.scheduledArrivalTime ||
      driverRoute.arrivalTime || "--";

    const driverRecord = getDriverForRoute(driverRoute);
    const phone =
      driverBus?.driverPhone ||
      driverBus?.phone ||
      driverRecord?.phone ||
      "--";

    $("busNumber").textContent = busNumber;
    $("busModel").textContent = busModel;
    $("routeName").textContent = routeName;
    $("routeCode").textContent = driverRoute.routeCode || "Assigned route";
    $("departureTime").textContent = startTime;
    $("arrivalTime").textContent = `Arrival: ${endTime}`;

    $("driverRouteTitle").textContent = routeName;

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
        <strong>${escapeHTML(driverRoute.totalDistanceKm || "--")} km</strong>
      </div>
      <div class="route-info-item">
        <span>Driver Contact</span>
        <strong>${escapeHTML(phone)}</strong>
      </div>
    `;

    // Pre-fill Bus ID input if empty and not currently tracking
    const busIdInput = $("liveBusIdInput");
    if (busIdInput && !isTracking && !busIdInput.value.trim()) {
      busIdInput.value = normalizeBusId(driverBus?.busNumber || driverBus?.id || "");
    }

    setStatus("Your assigned route is loaded.", "success");
  }

  function formatDate(dateValue) {
    if (!dateValue) return "Date not available";
    const date = new Date(dateValue);
    if (Number.isNaN(date.getTime())) return String(dateValue);
    return date.toLocaleString();
  }

  function getPickupName(pickup) {
    return pickup.pickupName ||
      pickup.location ||
      pickup.stopName ||
      pickup.label ||
      pickup.landmark ||
      pickup.address ||
      "Pickup location";
  }

  function getPickupStudent(pickup) {
    return pickup.studentName ||
      pickup.name ||
      pickup.student ||
      "Student";
  }

  function renderPickups() {
    const pickups = getMyPickups();

    $("pickupCount").textContent = pickups.length;
    $("pickupCountLabel").textContent =
      `${pickups.length} Pickup${pickups.length === 1 ? "" : "s"}`;

    const container = $("driverPickups");

    if (!pickups.length) {
      container.innerHTML = `
        <div class="empty-state">
          No student pickup points are available for your route.
        </div>
      `;
      return;
    }

    container.innerHTML = pickups.map((pickup, index) => `
      <article class="pickup-item">
        <div class="pickup-number">${index + 1}</div>
        <div class="pickup-details">
          <strong>${escapeHTML(getPickupName(pickup))}</strong>
          <p>Student: ${escapeHTML(getPickupStudent(pickup))}</p>
          <p>${escapeHTML(pickup.landmark || pickup.phone || pickup.studentPhone || "Contact not available")}</p>
        </div>
      </article>
    `).join("");
  }

  function renderNotices() {
    const notices = getMyDriverNotices();
    const container = $("driverNotices");

    if (!notices.length) {
      container.innerHTML = `
        <div class="empty-state">You have not sent any notices yet.</div>
      `;
      return;
    }

    container.innerHTML = notices.map(notice => `
      <article class="notice-item">
        <strong>${escapeHTML(notice.title || "Route notice")}</strong>
        <p>${escapeHTML(notice.body || notice.message || "")}</p>
        <small>${escapeHTML(formatDate(notice.date || notice.createdAt))}</small>
      </article>
    `).join("");
  }

  function renderManagementAnnouncements() {
    const notices = getManagementNotices();
    const container = $("driverManagementNotices");

    if (!notices.length) {
      container.innerHTML = `
        <div class="empty-state">No management announcements available.</div>
      `;
      return;
    }

    container.innerHTML = notices.map(notice => `
      <article class="announcement-item">
        <strong>${escapeHTML(notice.title || "Management Announcement")}</strong>
        <p>${escapeHTML(notice.body || notice.message || "")}</p>
        <small>${escapeHTML(formatDate(notice.date || notice.createdAt))}</small>
      </article>
    `).join("");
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
      color: "#c62828",
      followRoads: true,
      fitBounds: !isTracking
    });

    const pickups = getMyPickups().map(p => ({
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

    driverMap.setBusMarkers([{
      key: busLabel,
      busId: busLabel,
      label: busLabel + " (You)",
      latitude: payload.latitude,
      longitude: payload.longitude,
      isLive: isTracking,
      infoHtml:
        '<div style="font-family:Inter,Arial,sans-serif;font-size:12px;line-height:1.5;">' +
        "<strong>" + escapeHTML(busLabel) + "</strong><br>" +
        "Driver: " + escapeHTML(currentUser?.name || "Driver") + "<br>" +
        "Speed: " + escapeHTML(speedKmh) + "<br>" +
        "Accuracy: ±" + Math.round(Number(payload.accuracy || 0)) + " m" +
        "</div>"
    }], {
      followFirst: isTracking && !focusZoom,
      fitBounds: focusZoom,
      singleZoom: 15
    });
  }

  /* LIVE GPS TRACKING & FIREBASE SYNC */

  function setGpsUiState(mode, statusText, extraClass = "") {
    const pill = $("gpsStatePill");
    const badgePill = $("liveBadgePill");
    const badgeText = $("liveBadgeText");
    const toggleBtn = $("toggleTrackingBtn");
    const busIdInput = $("liveBusIdInput");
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

    if (badgePill && badgeText) {
      badgePill.classList.toggle("is-live", mode === "live");
      badgeText.textContent = mode === "live"
        ? "Broadcasting Live"
        : mode === "acquiring"
          ? "Starting GPS..."
          : "GPS Offline";
    }

    if (toggleBtn) {
      toggleBtn.textContent = isTracking ? "Stop Live Tracking" : "Start Live Tracking";
      toggleBtn.classList.toggle("is-stop", isTracking);
    }

    if (busIdInput) {
      busIdInput.disabled = isTracking;
    }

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
      $("gpsSpeed").textContent = Number.isFinite(sp) && sp >= 0
        ? Math.round(sp * 3.6) + " km/h"
        : "0 km/h";
    }
    if ($("gpsLastSync")) {
      if (syncLabelOverride) {
        $("gpsLastSync").textContent = syncLabelOverride;
      } else if (!syncedAtMs) {
        $("gpsLastSync").textContent = "Not started";
      } else if (typeof window.formatRelativeAge === "function") {
        $("gpsLastSync").textContent = window.formatRelativeAge(syncedAtMs);
      } else {
        $("gpsLastSync").textContent = new Date(syncedAtMs).toLocaleTimeString();
      }
    }
  }

  function buildValidatedPayload(busId, coords, activeFlag, useServerTimestamp = false) {
    const payload = {
      busId: busId,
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

    // 1. Immediately show live GPS coordinates & bus marker on Driver Map
    const shouldZoomFirst = !hasFocusedFirstFix;
    hasFocusedFirstFix = true;
    updateDriverLiveMarker(payload, shouldZoomFirst);

    // 2. Mirror immediately to local/tab live sync so same-browser Student & Management update right away
    if (window.WIMBLiveSync) {
      window.WIMBLiveSync.writeLocal(activeTrackingBusId, payload);
    }

    if (!lastFirebaseSyncAt) {
      updateTelemetryUi(payload, 0, "Syncing to Firebase...");
      setGpsUiState(
        "live",
        `GPS fix acquired for bus ${activeTrackingBusId}. Syncing live location to Firebase...`,
        "success"
      );
    } else {
      updateTelemetryUi(payload, lastFirebaseSyncAt);
    }

    if (!window.database) {
      updateTelemetryUi(payload, 0, "Local tab sync only");
      return;
    }

    if (syncInFlight) return;
    syncInFlight = true;

    const withTimeout = window.WIMBLiveSync && window.WIMBLiveSync.withTimeout
      ? window.WIMBLiveSync.withTimeout
      : (p) => p;

    try {
      if (typeof window.ensureFirebaseAuth === "function") {
        await withTimeout(window.ensureFirebaseAuth(), 5000, "Firebase auth timed out");
      }
      if (!isTracking) return;

      const ref = window.database.ref("liveLocations/" + activeTrackingBusId);
      await withTimeout(ref.set(payload), 8000, "Firebase write timed out");

      lastFirebaseSyncAt = Date.now();
      updateTelemetryUi(payload, lastFirebaseSyncAt);
      setGpsUiState(
        "live",
        `Live GPS active for bus ${activeTrackingBusId}. Students and management can see your location in real time.`,
        "success"
      );

      if (!disconnectRegistered) {
        disconnectRegistered = true;
        const offlinePayload = buildValidatedPayload(activeTrackingBusId, coords, false, true);
        ref.onDisconnect().set(offlinePayload).catch(() => {
          disconnectRegistered = false;
        });
      }
    } catch (error) {
      console.warn("[WIMB driver GPS] Firebase write issue:", error);
      const errMsg = String(error?.message || "");
      const authHint = window.firebaseAuthError && /operation-not-allowed|admin-restricted|permission/i.test(window.firebaseAuthError + " " + errMsg)
        ? "Enable Anonymous Sign-In in Firebase Authentication Console so all devices receive live updates."
        : (errMsg || "Check network & Firebase rules; retrying automatically.");

      updateTelemetryUi(
        payload,
        lastFirebaseSyncAt,
        lastFirebaseSyncAt ? "" : "Local sync (Firebase retrying)"
      );
      setGpsUiState(
        "live",
        `GPS active for ${activeTrackingBusId} (same-browser live). Firebase sync pending: ${authHint}`,
        ""
      );
    } finally {
      syncInFlight = false;
    }
  }

  function publishLiveLocation(position) {
    if (!position || !position.coords) return;
    syncCoords(position.coords, true);
  }

  function handleGeolocationError(err) {
    // Ignore transient timeout if we already have a GPS fix
    if (err && err.code === 3 && lastCoords) {
      return;
    }
    let msg = "Unable to access GPS location.";
    if (err && err.code === 1) {
      msg = "Location permission denied. Please allow GPS access in your browser settings.";
    } else if (err && err.code === 2) {
      msg = "GPS position unavailable. Make sure location services are enabled on your device.";
    } else if (err && err.code === 3) {
      msg = "GPS request timed out. Retrying signal...";
    }
    setGpsUiState("error", msg, "error");
  }

  function startLiveTracking() {
    if (!navigator.geolocation) {
      setGpsUiState("error", "Geolocation is not supported by this browser.", "error");
      return;
    }

    const inputEl = $("liveBusIdInput");
    const rawBusId = (inputEl && inputEl.value) || driverBus?.busNumber || driverBus?.id || "";
    const busId = normalizeBusId(rawBusId);

    if (!busId) {
      setGpsUiState("error", "Enter a valid Bus ID (e.g. MP-04-HE-1001) before starting tracking.", "error");
      inputEl?.focus();
      return;
    }

    if (inputEl) inputEl.value = busId;

    activeTrackingBusId = busId;
    isTracking = true;
    disconnectRegistered = false;
    hasFocusedFirstFix = false;
    lastFirebaseSyncAt = 0;
    lastCoords = null;
    syncInFlight = false;

    setGpsUiState("acquiring", `Acquiring GPS fix for bus ${busId}...`);

    if (typeof window.ensureFirebaseAuth === "function") {
      window.ensureFirebaseAuth();
    }

    // Immediate quick fix (helpful for laptops using Wi-Fi geolocation)
    navigator.geolocation.getCurrentPosition(
      publishLiveLocation,
      () => {},
      {
        enableHighAccuracy: false,
        maximumAge: 15000,
        timeout: 8000
      }
    );

    watchId = navigator.geolocation.watchPosition(
      publishLiveLocation,
      handleGeolocationError,
      {
        enableHighAccuracy: true,
        maximumAge: 3000,
        timeout: 15000
      }
    );

    if (syncAgeTimer) clearInterval(syncAgeTimer);
    syncAgeTimer = setInterval(() => {
      if (lastPositionPayload && lastFirebaseSyncAt) {
        updateTelemetryUi(lastPositionPayload, lastFirebaseSyncAt);
      }
    }, 5000);

    // Keep stationary laptop/driver GPS live (avoids 60s stale timeout & retries transient Firebase errors)
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    heartbeatTimer = setInterval(() => {
      if (isTracking && lastCoords) {
        syncCoords(lastCoords, false);
      }
    }, 10000);
  }

  async function stopLiveTracking(silent = false) {
    if (watchId !== null && navigator.geolocation) {
      navigator.geolocation.clearWatch(watchId);
      watchId = null;
    }

    if (syncAgeTimer) {
      clearInterval(syncAgeTimer);
      syncAgeTimer = null;
    }

    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }

    const busIdToClose = activeTrackingBusId;
    const prevPayload = lastPositionPayload;
    isTracking = false;
    activeTrackingBusId = "";
    disconnectRegistered = false;
    syncInFlight = false;

    if (driverMap && busIdToClose) {
      driverMap.setBusMarkers([], {});
    }

    if (busIdToClose && prevPayload) {
      const offlinePayload = buildValidatedPayload(busIdToClose, prevPayload, false, false);
      if (window.WIMBLiveSync) {
        window.WIMBLiveSync.writeLocal(busIdToClose, offlinePayload);
      }
      if (window.database) {
        try {
          if (typeof window.ensureFirebaseAuth === "function") {
            await window.ensureFirebaseAuth();
          }
          const ref = window.database.ref("liveLocations/" + busIdToClose);
          await ref.onDisconnect().cancel().catch(() => {});
          await ref.set(offlinePayload);
        } catch (err) {
          console.warn("[WIMB driver GPS] Could not mark offline:", err?.message || err);
        }
      }
    }

    if (!silent) {
      setGpsUiState(
        "offline",
        busIdToClose
          ? `Live tracking stopped for bus ${busIdToClose}.`
          : 'Press "Start Live Tracking" to share your real-time GPS position.'
      );
    }
  }

  function toggleLiveTracking() {
    if (isTracking) {
      stopLiveTracking(false);
    } else {
      startLiveTracking();
    }
  }

  function renderDriver() {
    loadAppData();

    driverBus = null;
    driverRoute = findAssignedRoute();

    updateUserDetails();
    updateRouteDetails();
    renderPickups();
    renderNotices();
    renderManagementAnnouncements();
    renderDriverMap();
  }

  function sendNotice(event) {
    event.preventDefault();

    if (!driverRoute) {
      $("noticeFeedback").textContent =
        "You cannot send a notice because no route is assigned.";
      $("noticeFeedback").className = "form-feedback error";
      return;
    }

    const title = $("noticeTitle").value.trim();
    const body = $("noticeBody").value.trim();

    if (!title || !body) return;

    const notices = getNotices();

    const newNotice = {
      id: "driver_" + Date.now(),
      source: "driver",
      audience: "student",
      routeId: driverRoute.id,
      sender: currentUser.name,
      driverName: currentUser.name,
      title,
      body,
      date: new Date().toISOString(),
      createdAt: new Date().toISOString()
    };

    notices.push(newNotice);
    writeStorage(DB_KEYS.notices, notices);

    $("noticeForm").reset();

    $("noticeFeedback").textContent =
      "Notice sent successfully to students on your route.";
    $("noticeFeedback").className = "form-feedback success";

    renderNotices();
    window.dispatchEvent(new Event("wimb:data-updated"));
  }

  function login(event) {
    event.preventDefault();

    const username = $("username").value.trim();
    const password = $("password").value;

    const driverRecord = drivers.find(driver =>
      String(driver.username || "").toLowerCase() === username.toLowerCase() &&
      String(driver.password || "") === password
    );

    if (
      username === DEMO_DRIVER.username &&
      password === DEMO_DRIVER.password
    ) {
      currentUser = {
        username: DEMO_DRIVER.username,
        name: DEMO_DRIVER.name,
        driverId: driverRecord?.id || DEMO_DRIVER.driverId,
        routeId: driverRecord?.assignedRouteId || "",
        role: "driver"
      };
    } else if (driverRecord) {
      currentUser = {
        username: driverRecord.username,
        name: driverRecord.name || driverRecord.driverName || "Driver",
        driverId: driverRecord.id,
        routeId: driverRecord.routeId || driverRecord.assignedRouteId,
        role: "driver"
      };
    } else {
      $("loginError").textContent = "Invalid username or password.";
      return;
    }

    writeStorage(DB_KEYS.session, currentUser);
    $("loginError").textContent = "";

    showApp();
    renderDriver();
  }

  async function logout() {
    await stopLiveTracking(true);
    localStorage.removeItem(DB_KEYS.session);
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

    if ($("liveBusIdInput")) $("liveBusIdInput").value = "";
    setGpsUiState("offline", 'Press "Start Live Tracking" to share your real-time GPS position.');
    updateTelemetryUi(null, 0);
    if ($("gpsCoords")) $("gpsCoords").textContent = "--";
    if ($("gpsAccuracy")) $("gpsAccuracy").textContent = "--";
    if ($("gpsSpeed")) $("gpsSpeed").textContent = "--";

    $("loginForm").reset();
    showLogin();
  }

  function restoreSession() {
    const session = readStorage(DB_KEYS.session, null);

    if (!session || session.role !== "driver") {
      showLogin();
      return;
    }

    currentUser = session;
    showApp();
    renderDriver();
  }

  function setupNavigation() {
    const menuToggle = $("menuToggle");
    const sidebar = $("sidebar");
    const backdrop = $("sidebarBackdrop");

    const closeDrawer = () => {
      sidebar?.classList.remove("open");
      backdrop?.classList.remove("open");
    };

    menuToggle?.addEventListener("click", () => {
      const next = !sidebar.classList.contains("open");
      sidebar.classList.toggle("open", next);
      backdrop?.classList.toggle("open", next);
    });

    backdrop?.addEventListener("click", closeDrawer);

    document.querySelectorAll(".nav-link").forEach(link => {
      link.addEventListener("click", () => {
        document.querySelectorAll(".nav-link").forEach(item =>
          item.classList.remove("active")
        );

        link.classList.add("active");
        closeDrawer();
      });
    });

    document.addEventListener("click", event => {
      if (
        window.innerWidth <= 760 &&
        sidebar.classList.contains("open") &&
        !sidebar.contains(event.target) &&
        !menuToggle.contains(event.target)
      ) {
        closeDrawer();
      }
    });
  }

  function setupLiveUpdates() {
    window.addEventListener("storage", event => {
      if (
        !event.key ||
        [
          DB_KEYS.pickups,
          DB_KEYS.notices,
          DB_KEYS.management
        ].includes(event.key)
      ) {
        if (currentUser) renderDriver();
      }
    });

    window.addEventListener("wimb:data-updated", () => {
      if (currentUser) renderDriver();
    });

    window.addEventListener("beforeunload", () => {
      if (isTracking) {
        stopLiveTracking(true);
      }
    });
  }

  function start() {
    loadAppData();

    $("loginForm")?.addEventListener("submit", login);
    $("logoutBtn")?.addEventListener("click", logout);
    $("noticeForm")?.addEventListener("submit", sendNotice);
    $("toggleTrackingBtn")?.addEventListener("click", toggleLiveTracking);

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
