(() => {
  "use strict";

  const $ = (selector) => document.querySelector(selector);
  const PORTAL_ROLE = "student";
  const STALE_THRESHOLD_MS = 60000;

  const DB_KEYS = {
    pickups: "wimb_demo_pickups_v2",
    notices: "wimb_demo_notices_v2",
    session: "wimb_demo_session_v2",
    management: "wimb_management_data_v1"
  };

  let appData = {};
  let buses = [];
  let routes = [];
  let drivers = [];

  function refreshAppData() {
    try {
      const saved = JSON.parse(localStorage.getItem(DB_KEYS.management) || "null");
      if (saved && Array.isArray(saved.routes) && Array.isArray(saved.buses)) {
        appData = saved;
      } else {
        appData = window.APP_DATA || {};
      }
    } catch (error) {
      console.error("Could not load management data:", error);
      appData = window.APP_DATA || {};
    }

    buses = Array.isArray(appData.buses) ? appData.buses : [];
    routes = Array.isArray(appData.routes) ? appData.routes : [];
    drivers = Array.isArray(appData.drivers) && appData.drivers.length
      ? appData.drivers
      : (Array.isArray(window.APP_DATA?.drivers) ? window.APP_DATA.drivers : []);
  }

  const demoUsers = {
    student: {
      username: "student",
      password: "student123",
      role: "student",
      name: "Demo Student",
      routeId: null
    }
  };

  let currentUser = null;
  let selectedRouteId = null;

  let studentMap = null;
  let pickupMap = null;
  let draftPoint = null;

  // Live bus tracking subscription state
  let trackedBusId = "";
  let liveLocationRef = null;
  let liveLocationHandler = null;
  let latestBusRecord = null;
  let staleCheckTimer = null;

  // Student live GPS & purple route state
  let studentLivePoint = null;
  let studentGpsWatchId = null;
  let isStudentGpsActive = false;
  let hasFitBusAndStudent = false;

  // Fleet live bus discovery
  const discoveredLiveBuses = {};
  const fleetWatchRefs = new Map();
  let fleetDiscoveryStarted = false;

  function read(key) {
    try {
      const value = JSON.parse(localStorage.getItem(key) || "[]");
      return Array.isArray(value) ? value : [];
    } catch {
      return [];
    }
  }

  function write(key, value) {
    localStorage.setItem(key, JSON.stringify(value));
  }

  function esc(value) {
    return String(value ?? "").replace(/[&<>"']/g, (character) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;"
    })[character]);
  }

  function normalizeBusId(value) {
    if (typeof window.normalizeBusId === "function") {
      return window.normalizeBusId(value);
    }
    return String(value || "").trim().toUpperCase().replace(/\s+/g, "-");
  }

  function show(element, visible) {
    if (element) {
      element.classList.toggle("hidden", !visible);
    }
  }

  function routeById(id) {
    return routes.find(route => String(route.id) === String(id)) || null;
  }

  function getBusForRoute(route) {
    if (!route) return null;

    return buses.find(bus =>
      String(bus.id) === String(route.assignedBusId) ||
      String(bus.assignedRouteId) === String(route.id)
    ) || null;
  }

  function getRouteDisplayName(route) {
    if (!route) return "Route not available";

    return route.routeName ||
      `${route.startPoint || "Start"} ⇄ ${route.destination || "Destination"}`;
  }

  function getRouteStops(route) {
    return (route?.stops || [])
      .slice()
      .sort((a, b) =>
        Number(a.sequenceOrder || 0) - Number(b.sequenceOrder || 0)
      );
  }

  function getRoutePath(route) {
    return getRouteStops(route)
      .filter(stop =>
        stop.lat != null &&
        stop.lng != null &&
        Number.isFinite(Number(stop.lat)) &&
        Number.isFinite(Number(stop.lng))
      )
      .map(stop => [Number(stop.lat), Number(stop.lng)]);
  }

  function getDriverForRoute(route) {
    const bus = getBusForRoute(route);
    if (!bus) return null;

    return drivers.find(driver =>
      String(driver.id) === String(bus.assignedDriverId)
    ) || null;
  }

  function getDriverName(route) {
    const bus = getBusForRoute(route);
    const driver = getDriverForRoute(route);
    return driver?.name || driver?.driverName || bus?.driverName || "Assigned on portal";
  }

  function getDriverPhone(route) {
    const bus = getBusForRoute(route);
    const driver = getDriverForRoute(route);

    return driver?.phone ||
      driver?.phoneNumber ||
      driver?.contact ||
      bus?.driverPhone ||
      "";
  }

  // Search route names, places, stops, landmarks, and bus numbers.
  function searchRoutes(query) {
    const search = query.trim().toLowerCase();
    if (!search) return [];

    return routes.filter(route => {
      const bus = getBusForRoute(route);

      const searchableParts = [
        route.routeCode,
        route.routeName,
        route.startPoint,
        route.destination,
        bus?.busNumber,
        bus?.model,
        ...getRouteStops(route).flatMap(stop => [
          stop.name,
          stop.landmark
        ])
      ];

      const searchableText = searchableParts
        .filter(Boolean)
        .join(" ")
        .toLowerCase();

      return searchableText.includes(search);
    });
  }

  function renderRouteResults(query = "") {
    const container = $("#routeResults");
    if (!container) return;

    if (!query.trim()) {
      container.innerHTML =
        '<p class="empty">Search a place, such as Berasia, Fanda, Sehore, or Bhopal, to find buses serving that area.</p>';
      return;
    }

    const matchingRoutes = searchRoutes(query);

    if (!matchingRoutes.length) {
      container.innerHTML =
        '<p class="empty">No matching buses found. Check the spelling or try a stop name or landmark.</p>';
      return;
    }

    container.innerHTML = matchingRoutes.map(route => {
      const bus = getBusForRoute(route);
      const selected = String(route.id) === String(selectedRouteId);

      return `
        <article class="route-result${selected ? " selected" : ""}">
          <h3>${esc(route.routeCode || "Bus route")}</h3>
          <p>${esc(getRouteDisplayName(route))}</p>
          <p>Bus: ${esc(bus?.busNumber || "Not assigned")}</p>
          <p>Departure: ${esc(route.scheduledStartTime || "Not set")}</p>
          <p>Arrival: ${esc(route.scheduledArrivalTime || "Not set")}</p>
          <button type="button" data-route-id="${esc(route.id)}">
            ${selected ? "Selected bus" : "Select this bus"}
          </button>
        </article>
      `;
    }).join("");
  }

  function showRouteDetails(routeId) {
    const route = routeById(routeId);
    if (!route) return;

    selectedRouteId = route.id;

    const bus = getBusForRoute(route);
    const driverName = getDriverName(route);
    const driverPhone = getDriverPhone(route);
    const stops = getRouteStops(route);
    const details = $("#routeDetails");

    if (details) {
      details.innerHTML = `
        <div class="panel-heading">
          <div>
            <h2>${esc(getRouteDisplayName(route))}</h2>
            <p class="muted">${esc(route.routeCode || "")} · College bus</p>
          </div>
          <span class="pill blue-pill">Selected</span>
        </div>

        <div class="route-details-grid">
          <div class="detail-item">
            <small>Bus number</small>
            <b>${esc(bus?.busNumber || "Not assigned")}</b>
          </div>
          <div class="detail-item">
            <small>Bus model</small>
            <b>${esc(bus?.model || "Not available")}</b>
          </div>
          <div class="detail-item">
            <small>Departure</small>
            <b>${esc(route.scheduledStartTime || "Not set")}</b>
          </div>
          <div class="detail-item">
            <small>Arrival</small>
            <b>${esc(route.scheduledArrivalTime || "Not set")}</b>
          </div>
          <div class="detail-item">
            <small>Driver</small>
            <b>${esc(driverName)}</b>
          </div>
          <div class="detail-item">
            <small>Driver contact</small>
            <b>${
              driverPhone
                ? `<a href="tel:${esc(driverPhone.replace(/\s/g, ""))}">${esc(driverPhone)}</a>`
                : "Not listed"
            }</b>
          </div>
          <div class="detail-item">
            <small>Start point</small>
            <b>${esc(route.startPoint || "Not specified")}</b>
          </div>
          <div class="detail-item">
            <small>Destination</small>
            <b>${esc(route.destination || "Not specified")}</b>
          </div>
          <div class="detail-item">
            <small>Total distance</small>
            <b>${route.totalDistanceKm != null ? `${esc(route.totalDistanceKm)} km` : "Not available"}</b>
          </div>
        </div>

        <h3 class="stops-heading">Bus stops (${stops.length})</h3>
        <div class="stops-list">
          ${stops.length ? stops.map(stop => `
            <div class="stop-item">
              <div class="stop-item-main">
                <span class="stop-dot"></span>
                <div>
                  <strong>${esc(stop.name || "Unnamed stop")}</strong>
                  ${stop.landmark ? `<p>${esc(stop.landmark)}</p>` : ""}
                </div>
              </div>
              <span>${esc(stop.scheduledTime || "Time not set")}</span>
            </div>
          `).join("") : '<p class="empty">No stops available.</p>'}
        </div>
      `;
    }

    if ($("#openLiveMapLink")) {
      $("#openLiveMapLink").classList.remove("hidden");
    }

    renderRouteResults($("#routeSearch")?.value || "");
    renderStudentNotices();
    renderManagementAnnouncements();
    updateStudentMap();
    updatePickupMap();
    loadPickupForSelectedRoute();

    // Auto-connect Live Bus Tracker to the bus assigned to this route
    if (bus && (bus.busNumber || bus.id)) {
      const normalized = normalizeBusId(bus.busNumber || bus.id);
      if ($("#liveBusIdInput")) $("#liveBusIdInput").value = normalized;
      subscribeToLiveBus(normalized);
    }
  }

  function selectStudentRoute(routeId) {
    if (!routeById(routeId)) return;
    showRouteDetails(routeId);
  }

  function renderManagementAnnouncements() {
    const studentContainer = $("#studentManagementNotices");
    const route = routeById(selectedRouteId);
    const routeId = route?.id ?? selectedRouteId;

    const announcements = read(DB_KEYS.notices)
      .filter(notice => {
        const audience = String(notice.audience || "both").toLowerCase();
        const audienceMatches = ["both", "student", "students", "all", "everyone"].includes(audience);
        const noticeRoute = notice.routeId == null || notice.routeId === ""
          ? "all"
          : String(notice.routeId);
        const routeMatches = noticeRoute === "all" || routeId == null || noticeRoute === String(routeId);
        const isManagement = !notice.driverName &&
          (!notice.sender || /management|admin/i.test(String(notice.sender)));
        return isManagement && audienceMatches && routeMatches;
      })
      .slice()
      .reverse();

    const markup = announcements.length
      ? announcements.map(notice => `
          <article class="notice">
            <h3>${esc(notice.title || "Management announcement")}</h3>
            <p>${esc(notice.body || notice.message || "")}</p>
            <small>Management · ${esc(notice.createdAt || notice.date || "")}</small>
          </article>
        `).join("")
      : '<p class="empty">No management announcements available.</p>';

    if (studentContainer) studentContainer.innerHTML = markup;
  }

  function renderStudentNotices() {
    const container = $("#studentNotices");
    if (!container) return;

    if (!selectedRouteId) {
      container.innerHTML = '<p class="empty">Select a bus to view route notices.</p>';
      return;
    }

    const notices = read(DB_KEYS.notices)
      .filter(notice =>
        (String(notice.routeId) === String(selectedRouteId) ||
          notice.routeId === "all") &&
        (!notice.audience ||
          notice.audience === "student" ||
          notice.audience === "both")
      )
      .reverse();

    container.innerHTML = notices.length
      ? notices.map(notice => `
          <article class="notice">
            <h3>${esc(notice.title)}</h3>
            <p>${esc(notice.body)}</p>
            <small>${esc(notice.driverName || notice.sender || "Management")} · ${esc(notice.date || notice.createdAt || "")}</small>
          </article>
        `).join("")
      : '<p class="empty">No notices for this route yet.</p>';
  }

  /* LIVE BUS LOCATION SUBSCRIPTION (FIREBASE RTDB + DUAL-CHANNEL SYNC) */

  function setTrackerStatus(mode, pillLabel, messageText) {
    const pill = $("#liveBusPill");
    const msg = $("#liveBusMessage");
    if (pill) {
      pill.className = "tracker-pill " + mode;
      pill.textContent = pillLabel;
    }
    if (msg && messageText) {
      msg.textContent = messageText;
    }
  }

  function updateTrackerTelemetry(record, ageMs) {
    const ageEl = $("#liveBusAge");
    const accEl = $("#liveBusAccuracy");
    const spdEl = $("#liveBusSpeed");

    if (!record) {
      if (ageEl) ageEl.textContent = "--";
      if (accEl) accEl.textContent = "--";
      if (spdEl) spdEl.textContent = "--";
      return;
    }

    if (ageEl) {
      ageEl.textContent = typeof window.formatRelativeAge === "function"
        ? window.formatRelativeAge(record.updatedAt)
        : Math.max(0, Math.round(ageMs / 1000)) + "s ago";
    }
    if (accEl) {
      accEl.textContent = Number.isFinite(Number(record.accuracy))
        ? "±" + Math.round(Number(record.accuracy)) + " m"
        : "--";
    }
    if (spdEl) {
      const sp = Number(record.speed);
      spdEl.textContent = Number.isFinite(sp) && sp >= 0
        ? Math.round(sp * 3.6) + " km/h"
        : "0 km/h";
    }
  }

  function refreshPurpleBusStudentRoute() {
    const distEl = $("#busStudentDistance");
    if (!studentMap) return;

    const busLat = Number(latestBusRecord?.latitude ?? latestBusRecord?.lat);
    const busLng = Number(latestBusRecord?.longitude ?? latestBusRecord?.lng);
    const hasBusCoords = Number.isFinite(busLat) && Number.isFinite(busLng);
    const hasStudentCoords =
      studentLivePoint &&
      Number.isFinite(Number(studentLivePoint.lat)) &&
      Number.isFinite(Number(studentLivePoint.lng));

    if (!hasBusCoords || !hasStudentCoords) {
      studentMap.clearBusToStudentRoute();
      if (distEl) {
        distEl.textContent = hasStudentCoords
          ? "Track a live bus"
          : hasBusCoords
            ? "Enable My Location"
            : "--";
      }
      return;
    }

    const busPos = { lat: busLat, lng: busLng };
    if (!hasFitBusAndStudent) {
      hasFitBusAndStudent = true;
      studentMap.fitPoints([busPos, studentLivePoint]);
    }

    if (distEl && (distEl.textContent === "--" || distEl.textContent === "Enable My Location" || distEl.textContent === "Track a live bus")) {
      distEl.textContent = "Calculating...";
    }

    studentMap.setBusToStudentRoute(busPos, studentLivePoint, (metrics) => {
      if (!distEl || !metrics) return;
      distEl.textContent = metrics.durationText
        ? `${metrics.distanceText} (${metrics.durationText})`
        : metrics.distanceText;
    });
  }

  function renderLiveBusOnMap(record) {
    if (!trackedBusId) return;

    if (!record) {
      setTrackerStatus(
        "offline",
        "No Signal",
        `Waiting for live GPS signal from bus ${trackedBusId}...`
      );
      updateTrackerTelemetry(null, 0);
      studentMap?.setBusMarkers([], {});
      refreshPurpleBusStudentRoute();
      return;
    }

    const lat = Number(record.latitude ?? record.lat);
    const lng = Number(record.longitude ?? record.lng);
    const updatedAt = Number(record.updatedAt || 0);
    const activeFlag = Boolean(record.isActive ?? record.active);

    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      setTrackerStatus("offline", "Invalid GPS", `Bus ${trackedBusId} has no valid coordinates.`);
      updateTrackerTelemetry(null, 0);
      studentMap?.setBusMarkers([], {});
      refreshPurpleBusStudentRoute();
      return;
    }

    const ageMs = Date.now() - updatedAt;
    const isFresh = activeFlag && updatedAt > 0 && ageMs <= STALE_THRESHOLD_MS;

    if (!activeFlag) {
      setTrackerStatus(
        "offline",
        "Offline",
        `Bus ${trackedBusId} is currently offline (last updated ${window.formatRelativeAge ? window.formatRelativeAge(updatedAt) : "earlier"}).`
      );
    } else if (!isFresh) {
      setTrackerStatus(
        "stale",
        "Stale Signal",
        `Last GPS update for ${trackedBusId} was over 1 minute ago (${window.formatRelativeAge ? window.formatRelativeAge(updatedAt) : "stale"}).`
      );
    } else {
      setTrackerStatus(
        "live",
        "Live GPS",
        `Tracking bus ${trackedBusId} in real time.`
      );
    }

    updateTrackerTelemetry({ ...record, updatedAt }, ageMs);

    const followBus = Boolean($("#followBusToggle")?.checked) && !studentLivePoint;
    const speedKmh = Number.isFinite(Number(record.speed))
      ? Math.round(Number(record.speed) * 3.6) + " km/h"
      : "0 km/h";

    if (studentMap) {
      studentMap.setBusMarkers([{
        key: trackedBusId,
        busId: trackedBusId,
        label: trackedBusId,
        latitude: lat,
        longitude: lng,
        isLive: isFresh,
        infoHtml:
          '<div style="font-family:Inter,Arial,sans-serif;font-size:12px;line-height:1.5;">' +
          "<strong>Bus " + esc(trackedBusId) + "</strong><br>" +
          "Status: " + (isFresh ? "Live" : activeFlag ? "Stale" : "Offline") + "<br>" +
          "Speed: " + esc(speedKmh) + "<br>" +
          "Last update: " + esc(window.formatRelativeAge ? window.formatRelativeAge(updatedAt) : "") +
          "</div>"
      }], { followFirst: followBus });
    }

    refreshPurpleBusStudentRoute();
  }

  function applyIncomingBusRecord(record) {
    if (!record) return;
    const incomingTs = Number(record.updatedAt || 0);
    const currentTs = Number(latestBusRecord?.updatedAt || 0);
    if (!latestBusRecord || incomingTs >= currentTs) {
      latestBusRecord = record;
      renderLiveBusOnMap(latestBusRecord);
    }
  }

  function detachLiveBusListener() {
    if (liveLocationRef && liveLocationHandler) {
      liveLocationRef.off("value", liveLocationHandler);
    }
    liveLocationRef = null;
    liveLocationHandler = null;
    if (staleCheckTimer) {
      clearInterval(staleCheckTimer);
      staleCheckTimer = null;
    }
  }

  async function subscribeToLiveBus(busIdInput) {
    const normalized = normalizeBusId(busIdInput);
    if (!normalized) {
      setTrackerStatus("offline", "Offline", "Enter a Bus ID (e.g. MP-04-HE-1001) to track.");
      return;
    }

    detachLiveBusListener();
    trackedBusId = normalized;
    latestBusRecord = null;
    hasFitBusAndStudent = false;
    if ($("#liveBusIdInput")) $("#liveBusIdInput").value = normalized;
    renderActiveBusChips();
    setTrackerStatus("connecting", "Connecting...", `Connecting to live GPS feed for ${normalized}...`);

    // Check dual-channel local sync immediately
    if (window.WIMBLiveSync) {
      const localRec = window.WIMBLiveSync.readBus(normalized);
      if (localRec) {
        applyIncomingBusRecord(localRec);
      }
    }

    if (window.database) {
      if (typeof window.ensureFirebaseAuth === "function") {
        await window.ensureFirebaseAuth();
      }

      liveLocationRef = window.database.ref("liveLocations/" + normalized);
      liveLocationHandler = (snapshot) => {
        const val = snapshot.val();
        if (val) {
          applyIncomingBusRecord(val);
        } else if (!latestBusRecord) {
          renderLiveBusOnMap(null);
        }
      };

      liveLocationRef.on("value", liveLocationHandler, (err) => {
        console.warn("[WIMB student tracker] Firebase read note:", err?.message || err);
        if (!latestBusRecord) {
          setTrackerStatus("offline", "Read Error", "Could not subscribe to live location: " + (err?.message || ""));
        }
      });
    } else if (!latestBusRecord) {
      setTrackerStatus("offline", "Unavailable", "Firebase Database is not configured.");
    }

    staleCheckTimer = setInterval(() => {
      if (latestBusRecord) {
        renderLiveBusOnMap(latestBusRecord);
      }
    }, 5000);
  }

  function renderActiveBusChips() {
    const box = $("#studentActiveBusChips");
    if (!box) return;

    const now = Date.now();
    const active = Object.entries(discoveredLiveBuses)
      .map(([id, rec]) => ({ id: normalizeBusId(rec?.busId || id), rec }))
      .filter(({ rec }) =>
        rec &&
        Boolean(rec.isActive ?? rec.active) &&
        Number.isFinite(Number(rec.latitude ?? rec.lat)) &&
        Number.isFinite(Number(rec.longitude ?? rec.lng)) &&
        (now - Number(rec.updatedAt || 0)) <= 300000
      );

    if (!active.length) {
      box.classList.add("hidden");
      box.innerHTML = "";
      return;
    }

    box.classList.remove("hidden");
    box.innerHTML =
      '<span style="font-size:11px;font-weight:700;color:#475467;">Active buses:</span>' +
      active.map(({ id, rec }) => {
        const isSelected = id === trackedBusId;
        const age = window.formatRelativeAge ? window.formatRelativeAge(rec.updatedAt) : "";
        return `<button type="button" class="live-bus-chip${isSelected ? " selected" : ""}" data-live-bus="${esc(id)}">🚌 ${esc(id)} (${esc(age)})</button>`;
      }).join("");

    // Auto-connect if student hasn't picked a bus yet and an active live bus appears
    if (!trackedBusId && active.length === 1) {
      subscribeToLiveBus(active[0].id);
    }
  }

  function recordDiscoveredBus(busId, val) {
    const key = normalizeBusId(busId);
    if (!key) return;
    if (!val) {
      delete discoveredLiveBuses[key];
    } else {
      const prevTs = Number(discoveredLiveBuses[key]?.updatedAt || 0);
      const nextTs = Number(val.updatedAt || 0);
      if (!discoveredLiveBuses[key] || nextTs >= prevTs) {
        discoveredLiveBuses[key] = val;
      }
    }
    if (trackedBusId && key === trackedBusId && val) {
      applyIncomingBusRecord(val);
    }
    renderActiveBusChips();
  }

  async function startFleetDiscovery() {
    if (fleetDiscoveryStarted) return;
    fleetDiscoveryStarted = true;

    if (window.WIMBLiveSync) {
      Object.entries(window.WIMBLiveSync.readAll()).forEach(([k, v]) => recordDiscoveredBus(k, v));
      window.WIMBLiveSync.subscribe((all) => {
        Object.entries(all || {}).forEach(([k, v]) => recordDiscoveredBus(k, v));
      });
    }

    if (window.database) {
      if (typeof window.ensureFirebaseAuth === "function") {
        await window.ensureFirebaseAuth();
      }
      buses.forEach(bus => {
        const id = normalizeBusId(bus.busNumber || bus.id);
        if (!id || fleetWatchRefs.has(id)) return;
        const ref = window.database.ref("liveLocations/" + id);
        const handler = (snap) => recordDiscoveredBus(id, snap.val());
        ref.on("value", handler, () => {});
        fleetWatchRefs.set(id, { ref, handler });
      });
    }
  }

  /* STUDENT MOBILE / DEVICE LIVE GPS */

  function updateStudentGpsUi(statusText, active) {
    const btn = $("#toggleStudentGpsBtn");
    const statusEl = $("#studentGpsStatus");
    if (btn) {
      btn.textContent = active ? "📍 My GPS Active" : "📍 Share My Location";
      btn.classList.toggle("is-active", active);
    }
    if (statusEl && statusText) {
      statusEl.textContent = statusText;
    }
  }

  function onStudentGpsSuccess(position) {
    if (!isStudentGpsActive || !position || !position.coords) return;
    const c = position.coords;
    studentLivePoint = {
      lat: Number(c.latitude),
      lng: Number(c.longitude),
      accuracy: Number(c.accuracy ?? 0)
    };

    updateStudentGpsUi("Active (±" + Math.round(studentLivePoint.accuracy) + " m)", true);
    studentMap?.setStudentLocationMarker(studentLivePoint);
    refreshPurpleBusStudentRoute();
  }

  function onStudentGpsError(err) {
    if (err && err.code === 3 && studentLivePoint) return;
    let msg = "GPS unavailable";
    if (err && err.code === 1) msg = "Permission denied";
    else if (err && err.code === 2) msg = "Location off";
    else if (err && err.code === 3) msg = "Timed out";
    updateStudentGpsUi(msg, isStudentGpsActive);
  }

  function startStudentGps() {
    if (!navigator.geolocation) {
      updateStudentGpsUi("Unsupported", false);
      return;
    }
    if (isStudentGpsActive) return;

    isStudentGpsActive = true;
    hasFitBusAndStudent = false;
    updateStudentGpsUi("Acquiring...", true);

    navigator.geolocation.getCurrentPosition(
      onStudentGpsSuccess,
      () => {},
      { enableHighAccuracy: false, maximumAge: 15000, timeout: 8000 }
    );

    studentGpsWatchId = navigator.geolocation.watchPosition(
      onStudentGpsSuccess,
      onStudentGpsError,
      { enableHighAccuracy: true, maximumAge: 3000, timeout: 15000 }
    );
  }

  function stopStudentGps() {
    if (studentGpsWatchId !== null && navigator.geolocation) {
      navigator.geolocation.clearWatch(studentGpsWatchId);
      studentGpsWatchId = null;
    }
    isStudentGpsActive = false;
    studentLivePoint = null;
    hasFitBusAndStudent = false;
    updateStudentGpsUi("Off", false);
    studentMap?.setStudentLocationMarker(null);
    studentMap?.clearBusToStudentRoute();
    refreshPurpleBusStudentRoute();
  }

  function toggleStudentGps() {
    if (isStudentGpsActive) {
      stopStudentGps();
    } else {
      startStudentGps();
    }
  }

  function maybeAutoStartStudentGps() {
    if (isStudentGpsActive || !navigator.permissions || !navigator.permissions.query) return;
    navigator.permissions.query({ name: "geolocation" }).then((status) => {
      if (status && status.state === "granted") {
        startStudentGps();
      }
    }).catch(() => {});
  }

  /* MAPS INITIALIZATION (SEPARATE STUDENT LIVE MAP & PICKUP MAP) */

  function initMaps() {
    if (!window.WIMBMap) return;

    if (!studentMap && $("#studentMap")) {
      studentMap = window.WIMBMap.create("studentMap", {
        center: { lat: 23.2599, lng: 77.4126 },
        zoom: 12
      });
    }

    if (!pickupMap && $("#pickupMap")) {
      pickupMap = window.WIMBMap.create("pickupMap", {
        center: { lat: 23.2599, lng: 77.4126 },
        zoom: 12
      });

      pickupMap.onClick((point) => {
        if (!selectedRouteId) {
          if ($("#pickupMessage")) {
            $("#pickupMessage").textContent = "Search for a place and select a bus first.";
          }
          return;
        }
        setDraftPoint(point, true);
      });
    }

    if (selectedRouteId) {
      updateStudentMap();
      updatePickupMap();
      loadPickupForSelectedRoute();
    }

    setTimeout(() => {
      studentMap?.resize();
      pickupMap?.resize();
    }, 150);
  }

  function updateStudentMap() {
    if (!studentMap) return;
    const route = routeById(selectedRouteId);
    if (!route) {
      studentMap.clearRoute();
      return;
    }

    studentMap.setRoute(getRouteStops(route), {
      color: "#c62828",
      followRoads: true,
      fitBounds: true
    });
  }

  function updatePickupMap() {
    if (!pickupMap) return;
    const route = routeById(selectedRouteId);
    if (!route) {
      pickupMap.clearRoute();
      return;
    }

    pickupMap.setRoute(getRouteStops(route), {
      color: "#2563eb",
      followRoads: true,
      fitBounds: true
    });
  }

  function loadPickupForSelectedRoute() {
    if (!selectedRouteId || !currentUser) return;

    const route = routeById(selectedRouteId);
    if (!getRoutePath(route).length) return;

    const existing = read(DB_KEYS.pickups).find(pickup =>
      pickup.studentUsername === currentUser.username &&
      String(pickup.routeId) === String(selectedRouteId)
    );

    if (existing) {
      draftPoint = [Number(existing.lat), Number(existing.lng)];

      if ($("#pickupLabel")) $("#pickupLabel").value = existing.label || "";
      if ($("#pickupLandmark")) $("#pickupLandmark").value = existing.landmark || "";

      if ($("#myPickup")) {
        $("#myPickup").textContent =
          `Your saved pickup: ${existing.label || "Pickup point"} ` +
          `(${Number(existing.lat).toFixed(5)}, ${Number(existing.lng).toFixed(5)})`;
      }

      setDraftPoint({ lat: draftPoint[0], lng: draftPoint[1] }, false);
    } else {
      draftPoint = null;
      pickupMap?.setDraftMarker(null);

      if ($("#pickupLabel")) $("#pickupLabel").value = "";
      if ($("#pickupLandmark")) $("#pickupLandmark").value = "";

      if ($("#myPickup")) {
        $("#myPickup").textContent = "Click the selected route on the map above to choose your pickup point.";
      }
    }
  }

  function nearestOnSegment(point, a, b) {
    const meanLat = (a[0] + b[0] + point.lat) / 3;
    const xScale = Math.cos(meanLat * Math.PI / 180);

    const px = point.lng * xScale;
    const py = point.lat;
    const ax = a[1] * xScale;
    const ay = a[0];
    const bx = b[1] * xScale;
    const by = b[0];

    const dx = bx - ax;
    const dy = by - ay;
    const denominator = dx * dx + dy * dy;

    const t = denominator
      ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / denominator))
      : 0;

    return {
      lat: ay + t * dy,
      lng: (ax + t * dx) / xScale
    };
  }

  function snapToRoute(point) {
    const route = routeById(selectedRouteId);
    const roadPath = pickupMap && typeof pickupMap.getRoutePath === "function"
      ? pickupMap.getRoutePath()
      : [];
    const path = Array.isArray(roadPath) && roadPath.length >= 2
      ? roadPath
      : getRoutePath(route);

    if (!path.length) return null;
    if (path.length === 1) return { lat: path[0][0], lng: path[0][1] };

    let best = null;
    let bestDistance = Infinity;

    for (let i = 0; i < path.length - 1; i++) {
      const candidate = nearestOnSegment(point, path[i], path[i + 1]);
      const dLat = candidate.lat - point.lat;
      const dLng = (candidate.lng - point.lng) * Math.cos(point.lat * Math.PI / 180);
      const distance = dLat * dLat + dLng * dLng;

      if (distance < bestDistance) {
        bestDistance = distance;
        best = candidate;
      }
    }

    return best;
  }

  function setDraftPoint(point, pan = true) {
    if (!pickupMap || !selectedRouteId) return;

    const snapped = snapToRoute(point);
    if (!snapped) return;

    draftPoint = [snapped.lat, snapped.lng];

    pickupMap.setDraftMarker(snapped, {
      pan: pan,
      label: $("#pickupLabel")?.value.trim() || "Pickup Point",
      snapFn: snapToRoute,
      onChange: (nextPoint) => {
        draftPoint = [nextPoint.lat, nextPoint.lng];
        if ($("#pickupMessage")) {
          $("#pickupMessage").textContent =
            `Pickup pin adjusted to ${nextPoint.lat.toFixed(5)}, ${nextPoint.lng.toFixed(5)} on route. Click Save to submit.`;
        }
      }
    });

    if ($("#pickupMessage")) {
      $("#pickupMessage").textContent =
        `Pickup pin placed at ${snapped.lat.toFixed(5)}, ${snapped.lng.toFixed(5)} on the route. Save to submit it.`;
    }
  }

  function snapPickupToMyGps() {
    if (!selectedRouteId) {
      if ($("#pickupMessage")) {
        $("#pickupMessage").textContent = "Search for a place and select a bus first.";
      }
      return;
    }
    if (!navigator.geolocation) {
      if ($("#pickupMessage")) {
        $("#pickupMessage").textContent = "Geolocation is not supported on this device.";
      }
      return;
    }
    if ($("#pickupMessage")) {
      $("#pickupMessage").textContent = "Getting your GPS location to snap onto the route...";
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setDraftPoint({ lat: pos.coords.latitude, lng: pos.coords.longitude }, true);
      },
      (err) => {
        if ($("#pickupMessage")) {
          $("#pickupMessage").textContent = "Could not acquire GPS (" + (err?.message || "permission denied") + "). Click on the route line instead.";
        }
      },
      { enableHighAccuracy: true, maximumAge: 10000, timeout: 10000 }
    );
  }

  function resetPickupPin() {
    if (!selectedRouteId) {
      if ($("#pickupMessage")) {
        $("#pickupMessage").textContent = "Search for a place and select a bus first.";
      }
      return;
    }

    const path = getRoutePath(routeById(selectedRouteId));
    if (!path.length) return;

    const point = path[Math.min(2, path.length - 1)];
    setDraftPoint({ lat: point[0], lng: point[1] }, true);

    if ($("#pickupMessage")) {
      $("#pickupMessage").textContent =
        "Pin reset to the selected route. Drag it to adjust.";
    }
  }

  function savePickup(event) {
    event.preventDefault();

    if (!currentUser || currentUser.role !== "student") return;

    if (!selectedRouteId || !routeById(selectedRouteId)) {
      if ($("#pickupMessage")) {
        $("#pickupMessage").textContent = "Search for a place and select a bus first.";
      }
      return;
    }

    if (!draftPoint) {
      if ($("#pickupMessage")) {
        $("#pickupMessage").textContent = "Click the map to choose a pickup point first.";
      }
      return;
    }

    const pickups = read(DB_KEYS.pickups);

    const existingIndex = pickups.findIndex(pickup =>
      pickup.studentUsername === currentUser.username &&
      String(pickup.routeId) === String(selectedRouteId)
    );

    const pickup = {
      id: `${currentUser.username}-${selectedRouteId}`,
      studentUsername: currentUser.username,
      studentName: currentUser.name,
      routeId: selectedRouteId,
      label: $("#pickupLabel")?.value.trim() || "My pickup point",
      landmark: $("#pickupLandmark")?.value.trim() || "",
      lat: draftPoint[0],
      lng: draftPoint[1],
      updatedAt: new Date().toLocaleString()
    };

    if (existingIndex >= 0) pickups[existingIndex] = pickup;
    else pickups.push(pickup);

    write(DB_KEYS.pickups, pickups);

    if ($("#pickupMessage")) {
      $("#pickupMessage").textContent = "Pickup point saved for the selected route.";
    }

    if ($("#myPickup")) {
      $("#myPickup").textContent =
        `Your saved pickup: ${pickup.label} ` +
        `(${pickup.lat.toFixed(5)}, ${pickup.lng.toFixed(5)})`;
    }
  }

  /* LOGIN / LOGOUT */

  function login(event) {
    event.preventDefault();

    const username = $("#username")?.value.trim().toLowerCase();
    const password = $("#password")?.value;
    const user = demoUsers[username];

    if (!user || user.password !== password || user.role !== PORTAL_ROLE) {
      if ($("#loginError")) {
        $("#loginError").textContent = "Invalid credentials. Use demo login: student / student123";
      }
      return;
    }

    currentUser = { ...user };
    localStorage.setItem(DB_KEYS.session, JSON.stringify(currentUser));
    if ($("#loginError")) $("#loginError").textContent = "";

    openApp();
  }

  function logout() {
    detachLiveBusListener();
    stopStudentGps();
    trackedBusId = "";
    latestBusRecord = null;
    currentUser = null;
    localStorage.removeItem(DB_KEYS.session);
    destroyMaps();

    show($("#appScreen"), false);
    show($("#loginScreen"), true);

    if ($("#password")) $("#password").value = "";
  }

  function destroyMaps() {
    studentMap?.destroy();
    pickupMap?.destroy();
    studentMap = null;
    pickupMap = null;
    draftPoint = null;
    selectedRouteId = null;
  }

  function openApp() {
    if (!currentUser) return;

    refreshAppData();
    show($("#loginScreen"), false);
    show($("#appScreen"), true);

    if ($("#userName")) $("#userName").textContent = currentUser.name;
    if ($("#userRole")) $("#userRole").textContent = "Student account";
    if ($("#userBadge")) $("#userBadge").textContent = "S";

    selectedRouteId = null;
    if ($("#routeSearch")) $("#routeSearch").value = "";
    renderRouteResults("");
    renderManagementAnnouncements();

    if ($("#routeDetails")) {
      $("#routeDetails").innerHTML = `
        <div class="empty-state">
          <span>⌕</span>
          <b>No route selected</b>
          <small>Search your area in Route Finder and select a bus to get started.</small>
        </div>
      `;
    }

    if ($("#studentNotices")) {
      $("#studentNotices").innerHTML =
        '<p class="empty">Select a bus to view route notices.</p>';
    }

    if (window.activateStudentPage) {
      window.activateStudentPage(location.hash.slice(1) || "homeSection", false);
    }

    startFleetDiscovery();

    setTimeout(() => {
      initMaps();
      maybeAutoStartStudentGps();
    }, 120);
  }

  /* SIDEBAR & SECTION NAVIGATION */

  function setupNavigation() {
    const sidebar = $("#studentSidebar");
    const overlay = $("#sidebarOverlay");
    const toggle = $("#sidebarToggle");
    const closeButton = $("#sidebarClose");

    const openSidebar = () => {
      sidebar?.classList.add("sidebar-open");
      overlay?.classList.add("overlay-visible");
      document.body.classList.add("sidebar-active");
      toggle?.setAttribute("aria-expanded", "true");
    };

    const closeSidebar = () => {
      sidebar?.classList.remove("sidebar-open");
      overlay?.classList.remove("overlay-visible");
      document.body.classList.remove("sidebar-active");
      toggle?.setAttribute("aria-expanded", "false");
    };

    toggle?.addEventListener("click", openSidebar);
    closeButton?.addEventListener("click", closeSidebar);
    overlay?.addEventListener("click", closeSidebar);

    const syncProfile = () => {
      const value = ($("#userName")?.textContent || "Student").trim();
      ["welcomeName", "profileName", "profileNameDetail"].forEach(id => {
        const node = document.getElementById(id);
        if (node) node.textContent = value;
      });
      const avatar = $("#profileAvatar");
      if (avatar) avatar.textContent = value.charAt(0).toUpperCase() || "S";
    };

    const userName = $("#userName");
    if (userName && !userName.dataset.profileObserver) {
      userName.dataset.profileObserver = "1";
      new MutationObserver(syncProfile).observe(userName, {
        childList: true, characterData: true, subtree: true
      });
    }
    syncProfile();

    const links = [...document.querySelectorAll("#studentSidebar .nav-link")];
    const sections = ["homeSection", "liveMapSection", "routeSection", "profileSection"]
      .map(id => document.getElementById(id)).filter(Boolean);

    const activatePage = (id, updateUrl = true) => {
      const target = sections.find(section => section.id === id) || sections[0];
      if (!target) return;

      sections.forEach(section => {
        const active = section === target;
        section.classList.toggle("page-active", active);
        section.style.display = active ? "block" : "none";
        section.setAttribute("aria-hidden", active ? "false" : "true");
      });

      links.forEach(link => {
        const active = link.dataset.section === target.id ||
          link.getAttribute("href") === `#${target.id}`;
        link.classList.toggle("active", active);
        if (active) link.setAttribute("aria-current", "page");
        else link.removeAttribute("aria-current");
      });

      closeSidebar();

      if (updateUrl && location.hash !== `#${target.id}`) {
        history.replaceState(null, "", `#${target.id}`);
      }

      window.scrollTo({ top: 0, behavior: "smooth" });
      setTimeout(() => {
        studentMap?.resize();
        pickupMap?.resize();
      }, 180);
    };

    links.forEach(link => {
      link.addEventListener("click", (event) => {
        event.preventDefault();
        const sectionId = link.dataset.section || link.getAttribute("href")?.slice(1);
        activatePage(sectionId);
      });
    });

    document.querySelectorAll("[data-go-section]").forEach(link => {
      link.addEventListener("click", (event) => {
        event.preventDefault();
        activatePage(link.dataset.goSection);
      });
    });

    $(".brand")?.addEventListener("click", (event) => {
      event.preventDefault();
      activatePage("homeSection");
    });

    $("#sidebarLogoutBtn")?.addEventListener("click", logout);
    $("#profileLogoutBtn")?.addEventListener("click", logout);

    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") closeSidebar();
    });

    window.addEventListener("hashchange", () => {
      activatePage(location.hash.slice(1) || "homeSection", false);
    });

    activatePage(location.hash.slice(1) || "homeSection", false);
    window.activateStudentPage = activatePage;
  }

  /* EVENT LISTENERS */

  $("#loginForm")?.addEventListener("submit", login);
  $("#logoutBtn")?.addEventListener("click", logout);

  $("#routeSearch")?.addEventListener("input", (event) => {
    selectedRouteId = null;
    renderRouteResults(event.target.value);

    if ($("#routeDetails")) {
      $("#routeDetails").innerHTML =
        '<p class="empty">Select a matching bus to see its details and map.</p>';
    }

    renderStudentNotices();
    renderManagementAnnouncements();
    studentMap?.clearRoute();
    pickupMap?.clearRoute();
    pickupMap?.setDraftMarker(null);
    draftPoint = null;
  });

  $("#clearSearch")?.addEventListener("click", () => {
    const searchInput = $("#routeSearch");
    if (searchInput) {
      searchInput.value = "";
      searchInput.dispatchEvent(new Event("input"));
      searchInput.focus();
    }
  });

  document.addEventListener("click", (event) => {
    const button = event.target.closest("[data-route-id]");
    if (!button || !$("#routeResults")?.contains(button)) return;
    selectStudentRoute(button.dataset.routeId);
  });

  $("#trackBusForm")?.addEventListener("submit", (event) => {
    event.preventDefault();
    subscribeToLiveBus($("#liveBusIdInput")?.value || "");
  });

  $("#studentActiveBusChips")?.addEventListener("click", (event) => {
    const btn = event.target.closest("[data-live-bus]");
    if (!btn) return;
    subscribeToLiveBus(btn.dataset.liveBus);
  });

  $("#toggleStudentGpsBtn")?.addEventListener("click", toggleStudentGps);

  $("#recenterBusBtn")?.addEventListener("click", () => {
    if (latestBusRecord) {
      const lat = Number(latestBusRecord.latitude ?? latestBusRecord.lat);
      const lng = Number(latestBusRecord.longitude ?? latestBusRecord.lng);
      if (Number.isFinite(lat) && Number.isFinite(lng)) {
        if (studentLivePoint) {
          studentMap?.fitPoints([{ lat, lng }, studentLivePoint]);
        } else {
          studentMap?.focusPoint(lat, lng, 15);
        }
        return;
      }
    }
    if (studentLivePoint) {
      studentMap?.focusPoint(studentLivePoint.lat, studentLivePoint.lng, 15);
      return;
    }
    if (selectedRouteId) {
      updateStudentMap();
    }
  });

  $("#snapMyGpsBtn")?.addEventListener("click", snapPickupToMyGps);
  $("#resetPinBtn")?.addEventListener("click", resetPickupPin);
  $("#savePickupBtn")?.addEventListener("click", () => {
    $("#pickupForm")?.requestSubmit();
  });
  $("#pickupForm")?.addEventListener("submit", savePickup);

  window.addEventListener("wimb:data-updated", (event) => {
    const key = event.detail?.key;
    refreshAppData();
    if (!key || key === DB_KEYS.notices || key === DB_KEYS.pickups || key === DB_KEYS.management) {
      if (currentUser?.role === "student") {
        renderRouteResults($("#routeSearch")?.value || "");
        if (selectedRouteId) showRouteDetails(selectedRouteId);
        renderStudentNotices();
        renderManagementAnnouncements();
      }
    }
  });

  window.addEventListener("storage", (event) => {
    if ([DB_KEYS.notices, DB_KEYS.pickups, DB_KEYS.management].includes(event.key)) {
      window.dispatchEvent(new CustomEvent("wimb:data-updated", { detail: { key: event.key } }));
    }
  });

  function init() {
    refreshAppData();
    setupNavigation();

    try {
      const saved = JSON.parse(localStorage.getItem(DB_KEYS.session) || "null");
      if (
        saved &&
        demoUsers[saved.username] &&
        saved.role === demoUsers[saved.username].role &&
        saved.role === PORTAL_ROLE
      ) {
        currentUser = { ...demoUsers[saved.username], ...saved };
        openApp();
      }
    } catch {
      // Remain on login screen if session is invalid
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
