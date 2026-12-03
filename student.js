(() => {
  "use strict";

  const $ = (selector) => document.querySelector(selector);
  const PORTAL_ROLE = "student";
  const STALE_THRESHOLD_MS = 60000;
  const PICKUP_TTL_MS = 6 * 60 * 60 * 1000;

  const DB_KEYS = {
    pickups: "wimb_demo_pickups_v2",
    notices: "wimb_demo_notices_v2",
    session: "wimb_student_session_v2",
    management: "wimb_management_data_v1",
    studentAccounts: "wimb_student_accounts_v1"
  };

  let appData = {};
  let buses = [];
  let routes = [];
  let drivers = [];

  let currentUser = null;
  let selectedRouteId = null;

  let studentMap = null;
  let draftPoint = null;
  let pickupPlacementEnabled = false;

  // Toggle states
  let isMoreOpen = false;
  let isStopsOpen = false;
  let isAllRoutesShown = false;
  let showAllMgmtAlerts = false;
  let showAllDriverAlerts = false;

  // Live bus tracking state
  let trackedBusId = "";
  let liveLocationRef = null;
  let liveLocationHandler = null;
  let latestBusRecord = null;
  let staleCheckTimer = null;
  let pickupExpiryTimer = null;

  // Student live GPS & purple route state
  let studentLivePoint = null;
  let studentGpsWatchId = null;
  let isStudentGpsActive = false;
  let hasFitBusAndStudent = false;

  // Fleet live bus discovery
  const discoveredLiveBuses = {};
  const fleetWatchRefs = new Map();
  let fleetDiscoveryStarted = false;

  function read(key, fallback = []) {
    try {
      const value = JSON.parse(localStorage.getItem(key) || "null");
      return value == null ? fallback : value;
    } catch {
      return fallback;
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

  /* 6-hour & same-day pickup validity */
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

  function getActivePickups() {
    const raw = read(DB_KEYS.pickups, []);
    const list = Array.isArray(raw) ? raw : [];
    const valid = list.filter(isPickupValid);
    if (valid.length !== list.length) {
      write(DB_KEYS.pickups, valid);
    }
    return valid;
  }

  function getSavedPickupForRoute(routeId = selectedRouteId) {
    if (!currentUser || !routeId) return null;
    return getActivePickups().find((pickup) =>
      String(pickup.studentUsername || "").toLowerCase() === String(currentUser.username || "").toLowerCase() &&
      String(pickup.routeId) === String(routeId)
    ) || null;
  }

  function formatPickupCountdown(pickup) {
    if (!pickup) return "";
    const remaining = typeof window.getWIMBPickupRemainingMs === "function"
      ? window.getWIMBPickupRemainingMs(pickup)
      : Math.max(0, PICKUP_TTL_MS - (Date.now() - (Number(pickup.timestamp) || Date.parse(pickup.updatedAt || ""))));
    if (typeof window.formatPickupRemaining === "function") {
      return window.formatPickupRemaining(remaining);
    }
    const mins = Math.max(1, Math.ceil(remaining / 60000));
    const hrs = Math.floor(mins / 60);
    const rem = mins % 60;
    return hrs > 0 ? `${hrs}h ${rem}m` : `${rem}m`;
  }

  function refreshAppData() {
    try {
      const saved = read(DB_KEYS.management, null);
      if (typeof window.WIMBMergeDefaults === "function") {
        appData = window.WIMBMergeDefaults(saved);
      } else if (saved && Array.isArray(saved.routes) && Array.isArray(saved.buses)) {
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

  function getStudentAccounts() {
    const defaults = Array.isArray(window.APP_DATA?.students) && window.APP_DATA.students.length
      ? window.APP_DATA.students
      : [
          { username: "nitin", password: "123", name: "Nitin", routeId: "" },
          { username: "sonu", password: "123", name: "Sonu", routeId: "" },
          { username: "anand", password: "123", name: "Anand", routeId: "" }
        ];

    const saved = read(DB_KEYS.studentAccounts, {});
    const map = {};

    defaults.forEach((stu) => {
      const key = String(stu.username || "").trim().toLowerCase();
      const stored = saved && typeof saved === "object" ? saved[key] : null;
      map[key] = {
        username: key,
        name: stored?.name || stu.name || key,
        password: stored?.password != null ? String(stored.password) : String(stu.password),
        routeId: stored?.routeId || stu.routeId || "",
        role: "student"
      };
    });

    return map;
  }

  function saveStudentAccountPatch(username, patch) {
    const key = String(username || "").trim().toLowerCase();
    if (!key) return;
    const saved = read(DB_KEYS.studentAccounts, {});
    const accounts = getStudentAccounts();
    const base = accounts[key] || { username: key, password: "123", name: key, routeId: "" };
    const nextRecord = {
      ...base,
      ...(saved[key] || {}),
      ...patch,
      username: key
    };
    const nextMap = { ...(saved && typeof saved === "object" ? saved : {}), [key]: nextRecord };
    write(DB_KEYS.studentAccounts, nextMap);
    return nextRecord;
  }

  function routeById(id) {
    return routes.find((route) => String(route.id) === String(id)) || null;
  }

  function getBusForRoute(route) {
    if (!route) return null;
    return buses.find((bus) =>
      String(bus.id) === String(route.assignedBusId) ||
      String(bus.assignedRouteId) === String(route.id)
    ) || null;
  }

  function getRouteDisplayName(route) {
    if (!route) return "Route not available";
    return route.routeName || `${route.startPoint || "Start"} ⇄ ${route.destination || "Destination"}`;
  }

  function getRouteStops(route) {
    return (route?.stops || [])
      .slice()
      .sort((a, b) => Number(a.sequenceOrder || 0) - Number(b.sequenceOrder || 0));
  }

  function getRoutePath(route) {
    return getRouteStops(route)
      .filter((stop) =>
        stop.lat != null &&
        stop.lng != null &&
        Number.isFinite(Number(stop.lat)) &&
        Number.isFinite(Number(stop.lng))
      )
      .map((stop) => [Number(stop.lat), Number(stop.lng)]);
  }

  function getDriverForRoute(route) {
    const bus = getBusForRoute(route);
    if (!bus) return null;
    return drivers.find((driver) => String(driver.id) === String(bus.assignedDriverId)) || null;
  }

  function getDriverName(route) {
    const bus = getBusForRoute(route);
    const driver = getDriverForRoute(route);
    return driver?.name || driver?.driverName || bus?.driverName || "Assigned on portal";
  }

  function getDriverPhone(route) {
    const bus = getBusForRoute(route);
    const driver = getDriverForRoute(route);
    return driver?.phone || driver?.phoneNumber || driver?.contact || bus?.driverPhone || "";
  }

  function populateRouteDropdown() {
    const sel = $("#studentRouteSelect");
    if (!sel) return;
    const prev = selectedRouteId || sel.value || "";
    sel.innerHTML = '<option value="">-- Select a route --</option>';
    routes.forEach((route) => {
      const bus = getBusForRoute(route);
      const opt = document.createElement("option");
      opt.value = route.id;
      opt.textContent = `${route.routeCode || route.id} · ${getRouteDisplayName(route)}${bus ? " (" + bus.busNumber + ")" : ""}`;
      sel.appendChild(opt);
    });
    if (prev && routes.some((r) => String(r.id) === String(prev))) {
      sel.value = prev;
    }
  }

  function renderCurrentRouteManageCard() {
    const box = $("#currentRouteManageCard");
    if (!box) return;
    const route = routeById(selectedRouteId);
    if (!route) {
      box.innerHTML = `
        <div>
          <h3>No Current Route Selected</h3>
          <p>Use Choose Route, search a bus/stop below, or click Show All Routes.</p>
        </div>
      `;
      return;
    }

    const bus = getBusForRoute(route);
    const driverName = getDriverName(route);
    box.innerHTML = `
      <div>
        <span class="compact-label">Active Current Route</span>
        <h3>${esc(route.routeCode || "Route")} · ${esc(getRouteDisplayName(route))}</h3>
        <p>Bus: ${esc(bus?.busNumber || "Not assigned")} · Driver: ${esc(driverName)} · ${esc(route.scheduledStartTime || "--")} – ${esc(route.scheduledArrivalTime || "--")}</p>
      </div>
      <span class="stop-match-badge">${getRouteStops(route).length} stops</span>
    `;
  }

  function searchRoutes(query) {
    const search = query.trim().toLowerCase();
    if (!search) return routes;

    return routes.filter((route) => {
      const bus = getBusForRoute(route);
      const searchableParts = [
        route.routeCode,
        route.routeName,
        route.startPoint,
        route.destination,
        bus?.busNumber,
        bus?.model,
        ...getRouteStops(route).flatMap((stop) => [stop.name, stop.stopName, stop.location, stop.landmark])
      ];
      return searchableParts.filter(Boolean).join(" ").toLowerCase().includes(search);
    });
  }

  function renderRouteResults(query = "") {
    const container = $("#routeResults");
    if (!container) return;

    const q = query.trim().toLowerCase();
    const toggleBtn = $("#toggleAllRoutesBtn");
    if (toggleBtn) {
      toggleBtn.textContent = isAllRoutesShown ? "Hide All Routes" : "Show All Routes";
      toggleBtn.classList.toggle("is-open", isAllRoutesShown);
    }

    if (!q && !isAllRoutesShown) {
      container.classList.add("hidden");
      container.innerHTML = "";
      return;
    }

    container.classList.remove("hidden");
    const matchingRoutes = searchRoutes(q);
    if (!matchingRoutes.length) {
      container.innerHTML =
        '<p class="empty">No matching bus routes found. Try another stop name or bus number.</p>';
      return;
    }

    container.innerHTML = matchingRoutes.map((route) => {
      const bus = getBusForRoute(route);
      const selected = String(route.id) === String(selectedRouteId);
      const matchingStops = q
        ? getRouteStops(route).filter((s) =>
            String(s.name || s.stopName || "").toLowerCase().includes(q) ||
            String(s.landmark || "").toLowerCase().includes(q)
          )
        : [];

      return `
        <article class="route-result${selected ? " selected" : ""}">
          <h3>${esc(route.routeCode || "Bus route")}</h3>
          <p><strong>${esc(getRouteDisplayName(route))}</strong></p>
          <p>Bus: ${esc(bus?.busNumber || "Not assigned")}</p>
          <p>Timings: ${esc(route.scheduledStartTime || "--")} – ${esc(route.scheduledArrivalTime || "--")}</p>
          ${matchingStops.length ? `<span class="stop-match-badge">Stop: ${esc(matchingStops.map((s) => s.name || s.stopName).join(", "))}</span>` : ""}
          <button type="button" data-route-id="${esc(route.id)}">
            ${selected ? "Current Route" : "Select Route"}
          </button>
        </article>
      `;
    }).join("");
  }

  function syncHomeRouteExpanders() {
    const moreBtn = $("#toggleMoreBtn");
    const stopsBtn = $("#toggleStopsBtn");
    const moreBox = $("#routeMoreBox");
    const stopsBox = $("#routeStopsBox");

    if (moreBox) moreBox.classList.toggle("hidden", !isMoreOpen);
    if (stopsBox) stopsBox.classList.toggle("hidden", !isStopsOpen);

    if (moreBtn) {
      moreBtn.textContent = isMoreOpen ? "Hide More" : "Show More";
      moreBtn.classList.toggle("is-open", isMoreOpen);
    }
    if (stopsBtn) {
      stopsBtn.textContent = isStopsOpen ? "Hide Stops" : "Show Stops";
      stopsBtn.classList.toggle("is-open", isStopsOpen);
    }
  }

  function showRouteDetails(routeId, persistRoute = false) {
    const route = routeById(routeId);
    if (!route) return;

    const routeChanged = String(selectedRouteId) !== String(route.id);
    selectedRouteId = route.id;
    if ($("#studentRouteSelect")) $("#studentRouteSelect").value = route.id;

    if (routeChanged) {
      pickupPlacementEnabled = false;
      draftPoint = null;
    }

    if (persistRoute && currentUser) {
      currentUser.routeId = route.id;
      write(DB_KEYS.session, currentUser);
      saveStudentAccountPatch(currentUser.username, { routeId: route.id });
    }

    const bus = getBusForRoute(route);
    const driverName = getDriverName(route);
    const driverPhone = getDriverPhone(route);
    const stops = getRouteStops(route);

    if ($("#currentRouteNameDisplay")) {
      $("#currentRouteNameDisplay").textContent = getRouteDisplayName(route);
    }

    if ($("#routeMoreDetails")) {
      $("#routeMoreDetails").innerHTML = `
        <div class="detail-item">
          <small>Route Code</small>
          <b>${esc(route.routeCode || "--")}</b>
        </div>
        <div class="detail-item">
          <small>Bus Number</small>
          <b>${esc(bus?.busNumber || "Not assigned")}</b>
        </div>
        <div class="detail-item">
          <small>Bus Model</small>
          <b>${esc(bus?.model || "Not available")}</b>
        </div>
        <div class="detail-item">
          <small>Timings</small>
          <b>${esc(route.scheduledStartTime || "--")} – ${esc(route.scheduledArrivalTime || "--")}</b>
        </div>
        <div class="detail-item">
          <small>Driver Name</small>
          <b>${esc(driverName)}</b>
        </div>
        <div class="detail-item">
          <small>Driver Contact</small>
          <b>${driverPhone ? `<a href="tel:${esc(driverPhone.replace(/\s/g, ""))}">${esc(driverPhone)}</a>` : "Not listed"}</b>
        </div>
        <div class="detail-item">
          <small>Distance</small>
          <b>${route.totalDistanceKm != null ? `${esc(route.totalDistanceKm)} km` : "--"}</b>
        </div>
      `;
    }

    if ($("#routeStopsHeading")) {
      $("#routeStopsHeading").textContent = `Stops Between Route (${stops.length})`;
    }
    if ($("#routeStopsList")) {
      $("#routeStopsList").innerHTML = stops.length
        ? stops.map((stop) => `
            <div class="stop-item">
              <div class="stop-item-main">
                <span class="stop-dot"></span>
                <div>
                  <strong>${esc(stop.name || stop.stopName || "Unnamed stop")}</strong>
                  ${stop.landmark ? `<p>${esc(stop.landmark)}</p>` : ""}
                </div>
              </div>
              <span>${esc(stop.scheduledTime || "--")}</span>
            </div>
          `).join("")
        : '<p class="empty">No stops listed for this route.</p>';
    }

    syncHomeRouteExpanders();
    renderCurrentRouteManageCard();
    renderRouteResults($("#routeSearch")?.value || "");
    renderStudentNotices();
    renderManagementAnnouncements();
    updateStudentMap();
    loadPickupForSelectedRoute();

    if (bus && (bus.busNumber || bus.id)) {
      const normalized = normalizeBusId(bus.busNumber || bus.id);
      if ($("#liveBusIdInput")) $("#liveBusIdInput").value = normalized;
      subscribeToLiveBus(normalized);
    }
  }

  function renderManagementAnnouncements() {
    const container = $("#studentManagementNotices");
    if (!container) return;
    const routeId = selectedRouteId;

    const todayStart = new Date(); todayStart.setHours(0, 0, 0, 0);
    const announcements = read(DB_KEYS.notices, [])
      .filter((notice) => {
        const stamp = (Number(notice.timestamp) || Date.parse(notice.date || notice.createdAt || ""));
        if (Number.isFinite(stamp) && stamp < todayStart.getTime()) return false;
        if (notice.source === "student" || notice.source === "driver") return false;
        const audience = String(notice.audience || "both").toLowerCase();
        const audienceMatches = ["both", "student", "students", "all", "everyone"].includes(audience);
        const noticeRoute = notice.routeId == null || notice.routeId === "" ? "all" : String(notice.routeId);
        const routeMatches = noticeRoute === "all" || routeId == null || noticeRoute === String(routeId);
        const isManagement =
          notice.source === "management" ||
          notice.source === "admin" ||
          (!notice.driverName && (!notice.sender || /management|admin/i.test(String(notice.sender))));
        return isManagement && audienceMatches && routeMatches;
      })
      .slice()
      .sort((a, b) => (Number(b.timestamp) || Date.parse(b.date || b.createdAt || 0)) - (Number(a.timestamp) || Date.parse(a.date || a.createdAt || 0)));

    if (!announcements.length) {
      container.innerHTML = '<p class="empty">No management alerts right now.</p>';
      return;
    }

    const visible = showAllMgmtAlerts ? announcements : announcements.slice(0, 1);
    const toggleBtn = announcements.length > 1
      ? `<button type="button" class="btn light show-all-toggle-btn" data-toggle-student-list="mgmt">${
          showAllMgmtAlerts ? "Show Latest Only" : `Show All Messages (${announcements.length})`
        }</button>`
      : "";

    container.innerHTML = `
      <div class="notice-items-wrap${showAllMgmtAlerts ? " is-expanded" : ""}">
        ${visible.map((notice) => `
          <article class="notice">
            <h3>${esc(notice.title || "Management Alert")}</h3>
            <p>${esc(notice.body || notice.message || "")}</p>
            <small>Management · ${esc(notice.createdAt || notice.date || "")}</small>
          </article>
        `).join("")}
      </div>
      ${toggleBtn}
    `;
  }

  function renderStudentNotices() {
    const container = $("#studentNotices");
    if (!container) return;

    if (!selectedRouteId) {
      container.innerHTML = '<p class="empty">Select a route in Manage to view driver alerts.</p>';
      return;
    }

    const todayStart = new Date(); todayStart.setHours(0, 0, 0, 0);
    const notices = read(DB_KEYS.notices, [])
      .filter((notice) => {
        const stamp = (Number(notice.timestamp) || Date.parse(notice.date || notice.createdAt || ""));
        if (Number.isFinite(stamp) && stamp < todayStart.getTime()) return false;
        return (notice.source === "driver" || Boolean(notice.driverName)) &&
          String(notice.routeId) === String(selectedRouteId);
      })
      .slice()
      .sort((a, b) => (Number(b.timestamp) || Date.parse(b.date || b.createdAt || 0)) - (Number(a.timestamp) || Date.parse(a.date || a.createdAt || 0)));

    if (!notices.length) {
      container.innerHTML = '<p class="empty">No driver alerts for this route yet.</p>';
      return;
    }

    const visible = showAllDriverAlerts ? notices : notices.slice(0, 1);
    const toggleBtn = notices.length > 1
      ? `<button type="button" class="btn light show-all-toggle-btn" data-toggle-student-list="driver">${
          showAllDriverAlerts ? "Show Latest Only" : `Show All Messages (${notices.length})`
        }</button>`
      : "";

    container.innerHTML = `
      <div class="notice-items-wrap${showAllDriverAlerts ? " is-expanded" : ""}">
        ${visible.map((notice) => `
          <article class="notice">
            <h3>${esc(notice.title)}</h3>
            <p>${esc(notice.body)}</p>
            <small>${esc(notice.driverName || notice.sender || "Driver")} · ${esc(notice.date || notice.createdAt || "")}</small>
          </article>
        `).join("")}
      </div>
      ${toggleBtn}
    `;
  }

  /* SEND MESSAGE TO DRIVER */
  function handleSendMessageToDriver(event) {
    event.preventDefault();
    if (!currentUser || !selectedRouteId) {
      if ($("#msgDriverFeedback")) {
        $("#msgDriverFeedback").textContent = "Select a route first in Manage.";
        $("#msgDriverFeedback").className = "form-message error";
      }
      return;
    }

    const body = ($("#studentDriverMsg")?.value || "").trim();
    if (!body) return;

    const route = routeById(selectedRouteId);
    const notices = read(DB_KEYS.notices, []);
    notices.push({
      id: "student_msg_" + Date.now(),
      source: "student",
      audience: "driver",
      routeId: selectedRouteId,
      sender: currentUser.username,
      studentName: currentUser.username,
      title: `Message from ${currentUser.username} (${route?.routeCode || "Student"})`,
      body,
      date: new Date().toISOString(),
      createdAt: new Date().toLocaleString()
    });
    write(DB_KEYS.notices, notices);
    window.dispatchEvent(new CustomEvent("wimb:data-updated", { detail: { key: DB_KEYS.notices } }));

    $("#messageDriverForm")?.reset();
    if ($("#msgDriverFeedback")) {
      $("#msgDriverFeedback").textContent = "Message sent to your route driver.";
      $("#msgDriverFeedback").className = "form-message success";
    }
  }

  /* LIVE BUS TRACKER */
  function setTrackerStatus(mode, pillLabel, messageText) {
    const pill = $("#liveBusPill");
    const msg = $("#liveBusMessage");
    if (pill) {
      pill.className = "tracker-pill " + mode;
      pill.textContent = pillLabel;
    }
    if (msg && messageText) msg.textContent = messageText;
  }

  function updateTrackerTelemetry(record, ageMs) {
    const ageEl = $("#liveBusAge");
    const spdEl = $("#liveBusSpeed");

    if (!record) {
      if (ageEl) ageEl.textContent = "--";
      if (spdEl) spdEl.textContent = "--";
      return;
    }

    if (ageEl) {
      ageEl.textContent = typeof window.formatRelativeAge === "function"
        ? window.formatRelativeAge(record.updatedAt)
        : Math.max(0, Math.round(ageMs / 1000)) + "s ago";
    }
    if (spdEl) {
      const sp = Number(record.speed);
      spdEl.textContent = Number.isFinite(sp) && sp >= 0 ? Math.round(sp * 3.6) + " km/h" : "0 km/h";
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
      setTrackerStatus("offline", "No Signal", `Waiting for live GPS signal from bus ${trackedBusId}...`);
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
      setTrackerStatus("offline", "Offline", `Bus ${trackedBusId} is currently offline.`);
    } else if (!isFresh) {
      setTrackerStatus("stale", "Stale Signal", `Last GPS update for ${trackedBusId} was over 1 minute ago.`);
    } else {
      setTrackerStatus("live", "Live GPS", `Tracking bus ${trackedBusId} in real time.`);
    }

    updateTrackerTelemetry({ ...record, updatedAt }, ageMs);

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
          '<div style="font-family:Plus Jakarta Sans,Arial,sans-serif;font-size:12px;line-height:1.5;">' +
          "<strong>Bus " + esc(trackedBusId) + "</strong><br>" +
          "Status: " + (isFresh ? "Live" : activeFlag ? "Stale" : "Offline") + "<br>" +
          "Speed: " + esc(speedKmh) +
          "</div>"
      }], { followFirst: false });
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
      setTrackerStatus("offline", "Offline", "Enter a Bus ID or select a route to track.");
      return;
    }

    detachLiveBusListener();
    trackedBusId = normalized;
    latestBusRecord = null;
    hasFitBusAndStudent = false;
    if ($("#liveBusIdInput")) $("#liveBusIdInput").value = normalized;
    renderActiveBusChips();
    setTrackerStatus("connecting", "Connecting...", `Connecting to live GPS for ${normalized}...`);

    if (window.WIMBLiveSync) {
      const localRec = window.WIMBLiveSync.readBus(normalized);
      if (localRec) applyIncomingBusRecord(localRec);
    }

    if (window.database) {
      if (typeof window.ensureFirebaseAuth === "function") {
        await window.ensureFirebaseAuth();
      }
      liveLocationRef = window.database.ref("liveLocations/" + normalized);
      liveLocationHandler = (snapshot) => {
        const val = snapshot.val();
        if (val) applyIncomingBusRecord(val);
        else if (!latestBusRecord) renderLiveBusOnMap(null);
      };
      liveLocationRef.on("value", liveLocationHandler, () => {});
    }

    staleCheckTimer = setInterval(() => {
      if (latestBusRecord) renderLiveBusOnMap(latestBusRecord);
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
      '<span style="font-size:11px;font-weight:700;color:#d6d3d1;">Active live buses:</span>' +
      active.map(({ id, rec }) => {
        const isSelected = id === trackedBusId;
        const age = window.formatRelativeAge ? window.formatRelativeAge(rec.updatedAt) : "";
        return `<button type="button" class="live-bus-chip${isSelected ? " selected" : ""}" data-live-bus="${esc(id)}">${esc(id)} (${esc(age)})</button>`;
      }).join("");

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
      buses.forEach((bus) => {
        const id = normalizeBusId(bus.busNumber || bus.id);
        if (!id || fleetWatchRefs.has(id)) return;
        const ref = window.database.ref("liveLocations/" + id);
        const handler = (snap) => recordDiscoveredBus(id, snap.val());
        ref.on("value", handler, () => {});
        fleetWatchRefs.set(id, { ref, handler });
      });
    }
  }

  /* STUDENT LIVE MOBILE GPS */
  function updateStudentGpsUi(statusText, active) {
    const btn = $("#toggleStudentGpsBtn");
    const statusEl = $("#studentGpsStatus");
    if (btn) {
      btn.textContent = active ? "🎓 Location Sharing On" : "Start My Live Location";
      btn.classList.toggle("is-active", active);
    }
    if (statusEl && statusText) statusEl.textContent = statusText;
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
    if (studentMap?.setOffRouteGuide) studentMap.setOffRouteGuide(studentLivePoint);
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
    if (isStudentGpsActive) stopStudentGps();
    else startStudentGps();
  }

  /* SINGLE UNIFIED MAP: ROUTE VIEW + OPT-IN PICKUP REQUEST (6H + SAME-DAY) */
  function initMaps() {
    if (!window.WIMBMap) return;

    if (!studentMap && $("#studentMap")) {
      studentMap = window.WIMBMap.create("studentMap", {
        center: { lat: 23.2599, lng: 77.4126 },
        zoom: 12
      });

      studentMap.onClick((point) => {
        if (!pickupPlacementEnabled) return;
        if (!selectedRouteId) {
          showPickupFeedback("Select a route in Manage first.", "error");
          return;
        }
        setDraftPoint(point, false);
      });
    }

    if (selectedRouteId) {
      updateStudentMap();
      loadPickupForSelectedRoute();
    }

    setTimeout(() => studentMap?.resize(), 150);
  }

  function updateStudentMap() {
    if (!studentMap) return;
    const route = routeById(selectedRouteId);
    if (!route) {
      studentMap.clearRoute();
      return;
    }
    studentMap.setRoute(getRouteStops(route), {
      color: "#7c3aed",
      followRoads: true,
      fitBounds: true
    });
    if (studentMap.setOffRouteGuide) studentMap.setOffRouteGuide(studentLivePoint);
  }

  function showPickupFeedback(message, type = "") {
    const el = $("#pickupMessage");
    if (!el) return;
    if (!message) {
      el.textContent = "";
      el.className = "form-message hidden";
      return;
    }
    el.textContent = message;
    el.className = "form-message" + (type ? " " + type : "");
  }

  function syncPickupUi() {
    const saved = getSavedPickupForRoute();
    const addBtn = $("#addPickupPointBtn");
    const savedBadge = $("#pickupSavedBadge");
    const savedActions = $("#pickupSavedActions");
    const editControls = $("#pickupEditControls");
    const myPickupEl = $("#myPickup");
    const resetPinBtn = $("#resetPinBtn");
    const hintText = $("#pickupHintText");

    if (pickupPlacementEnabled) {
      addBtn?.classList.add("hidden");
      savedBadge?.classList.add("hidden");
      savedActions?.classList.add("hidden");
      editControls?.classList.remove("hidden");
      if (hintText) {
        hintText.textContent = draftPoint
          ? "Pin placed. Drag to adjust or click Save Pickup Point."
          : "Tap along your route on the map to place your pickup point.";
      }
      if (resetPinBtn) {
        resetPinBtn.textContent = draftPoint ? "Reset Pin" : "Pin on Route";
      }
      return;
    }

    editControls?.classList.add("hidden");

    if (saved) {
      addBtn?.classList.add("hidden");
      savedBadge?.classList.remove("hidden");
      savedActions?.classList.remove("hidden");
      if (myPickupEl) {
        myPickupEl.textContent = `Pickup Point Active · refreshes in ${formatPickupCountdown(saved)}`;
      }
    } else {
      addBtn?.classList.remove("hidden");
      savedBadge?.classList.add("hidden");
      savedActions?.classList.add("hidden");
    }
  }

  function loadPickupForSelectedRoute() {
    if (!selectedRouteId || !currentUser) return;
    const saved = getSavedPickupForRoute(selectedRouteId);

    if (pickupPlacementEnabled) {
      if (saved && !draftPoint) {
        draftPoint = [Number(saved.lat), Number(saved.lng)];
      }
      studentMap?.setPickups([]);
      if (draftPoint) {
        setDraftPoint({ lat: draftPoint[0], lng: draftPoint[1] }, false);
      } else {
        studentMap?.setDraftMarker(null);
      }
      syncPickupUi();
      return;
    }

    // Normal route view mode: never show a draggable pre-pickup draft pin
    draftPoint = null;
    studentMap?.setDraftMarker(null);

    if (saved) {
      studentMap?.setPickups([{
        ...saved,
        label: "Your Pickup Point",
        studentName: currentUser.name || currentUser.username
      }]);
    } else {
      studentMap?.setPickups([]);
    }

    syncPickupUi();
  }

  function nearestOnSegment(point, a, b) {
    const meanLat = (a[0] + b[0] + point.lat) / 3;
    const xScale = Math.cos((meanLat * Math.PI) / 180);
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
    return { lat: ay + t * dy, lng: (ax + t * dx) / xScale };
  }

  function snapToRoute(point) {
    const route = routeById(selectedRouteId);
    const roadPath = studentMap && typeof studentMap.getRoutePath === "function"
      ? studentMap.getRoutePath()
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
      const dLng = (candidate.lng - point.lng) * Math.cos((point.lat * Math.PI) / 180);
      const distance = dLat * dLat + dLng * dLng;
      if (distance < bestDistance) {
        bestDistance = distance;
        best = candidate;
      }
    }
    return best;
  }

  function setDraftPoint(point, pan = true) {
    if (!studentMap || !selectedRouteId) return;
    const snapped = snapToRoute(point);
    if (!snapped) return;

    draftPoint = [snapped.lat, snapped.lng];
    studentMap.setDraftMarker(snapped, {
      pan,
      label: "Pickup Point",
      snapFn: snapToRoute,
      onChange: (nextPoint) => {
        draftPoint = [nextPoint.lat, nextPoint.lng];
        showPickupFeedback("Pin adjusted. Click Save Pickup Point to confirm.");
        syncPickupUi();
      }
    });

    showPickupFeedback("Pin placed on route. Drag if needed, then click Save Pickup Point.");
    syncPickupUi();
  }

  function enterAddOrEditPickupMode() {
    if (!selectedRouteId || !routeById(selectedRouteId)) {
      showPickupFeedback("Select a route in Manage first.", "error");
      return;
    }
    const existing = getSavedPickupForRoute(selectedRouteId);
    pickupPlacementEnabled = true;
    studentMap?.setPickups([]);

    if (existing) {
      draftPoint = [Number(existing.lat), Number(existing.lng)];
      setDraftPoint({ lat: draftPoint[0], lng: draftPoint[1] }, true);
      showPickupFeedback("Move the pin on the map and click Save Pickup Point.");
    } else {
      draftPoint = null;
      studentMap?.setDraftMarker(null);
      showPickupFeedback("Tap anywhere on your route on the map to place your pickup point.");
    }
    syncPickupUi();
  }

  function cancelPickupMode() {
    pickupPlacementEnabled = false;
    draftPoint = null;
    studentMap?.setDraftMarker(null);
    showPickupFeedback("");
    loadPickupForSelectedRoute();
  }

  function resetPickupPin() {
    if (!selectedRouteId) return;
    const path = getRoutePath(routeById(selectedRouteId));
    if (!path.length) return;
    const point = path[Math.min(1, path.length - 1)];
    setDraftPoint({ lat: point[0], lng: point[1] }, true);
  }

  function savePickup() {
    if (!currentUser || currentUser.role !== "student") return;

    if (!selectedRouteId || !routeById(selectedRouteId)) {
      showPickupFeedback("Select a route first.", "error");
      return;
    }
    if (!draftPoint) {
      showPickupFeedback("Tap on the route on the map to place your pickup point first.", "error");
      return;
    }

    const pickups = getActivePickups();
    const existingIndex = pickups.findIndex((p) =>
      String(p.studentUsername || "").toLowerCase() === String(currentUser.username || "").toLowerCase() &&
      String(p.routeId) === String(selectedRouteId)
    );

    const now = Date.now();
    const pickup = {
      id: `${currentUser.username}-${selectedRouteId}`,
      studentUsername: currentUser.username,
      studentName: currentUser.name || currentUser.username,
      routeId: selectedRouteId,
      label: "Pickup Point",
      landmark: "",
      lat: draftPoint[0],
      lng: draftPoint[1],
      updatedAt: new Date(now).toISOString(),
      timestamp: now
    };

    if (existingIndex >= 0) pickups[existingIndex] = pickup;
    else pickups.push(pickup);

    write(DB_KEYS.pickups, pickups);
    window.dispatchEvent(new CustomEvent("wimb:data-updated", { detail: { key: DB_KEYS.pickups } }));

    pickupPlacementEnabled = false;
    draftPoint = null;
    studentMap?.setDraftMarker(null);
    loadPickupForSelectedRoute();
    showPickupFeedback("Pickup point saved! Valid for 6 hours (today only).", "success");
  }

  function deletePickup() {
    if (!currentUser || !selectedRouteId) return;
    const pickups = getActivePickups().filter((p) => !(
      String(p.studentUsername || "").toLowerCase() === String(currentUser.username || "").toLowerCase() &&
      String(p.routeId) === String(selectedRouteId)
    ));

    write(DB_KEYS.pickups, pickups);
    window.dispatchEvent(new CustomEvent("wimb:data-updated", { detail: { key: DB_KEYS.pickups } }));

    pickupPlacementEnabled = false;
    draftPoint = null;
    studentMap?.setDraftMarker(null);
    studentMap?.setPickups([]);
    syncPickupUi();
    showPickupFeedback("Pickup point deleted.", "success");
  }

  /* UPDATE PASSWORD (STUDENT ONLY - COLLAPSIBLE) */
  function handlePasswordUpdate(event) {
    event.preventDefault();
    if (!currentUser) return;

    const currentInput = $("#currentPassword")?.value || "";
    const newPass = $("#newPassword")?.value || "";
    const confirmPass = $("#confirmPassword")?.value || "";
    const feedback = $("#passwordFeedback");

    const accounts = getStudentAccounts();
    const record = accounts[currentUser.username];
    const actualPassword = record ? record.password : currentUser.password;

    if (currentInput !== actualPassword) {
      if (feedback) {
        feedback.textContent = "Current password is incorrect.";
        feedback.className = "form-message error";
      }
      return;
    }

    if (newPass.length < 3) {
      if (feedback) {
        feedback.textContent = "New password must be at least 3 characters.";
        feedback.className = "form-message error";
      }
      return;
    }

    if (newPass !== confirmPass) {
      if (feedback) {
        feedback.textContent = "New passwords do not match.";
        feedback.className = "form-message error";
      }
      return;
    }

    saveStudentAccountPatch(currentUser.username, { password: newPass });
    currentUser.password = newPass;
    write(DB_KEYS.session, currentUser);

    $("#studentPasswordForm")?.reset();
    if (feedback) {
      feedback.textContent = "Password updated successfully.";
      feedback.className = "form-message success";
    }
  }

  /* LOGIN / LOGOUT WITH SINGLE-ACTIVE-SESSION LOCK */
  async function login(event) {
    event.preventDefault();

    const username = ($("#username")?.value || "").trim().toLowerCase();
    const password = $("#password")?.value || "";
    const errorEl = $("#loginError");
    const submitBtn = $("#loginSubmitBtn");

    const accounts = getStudentAccounts();
    const user = accounts[username];

    if (!user || user.password !== password) {
      if (errorEl) errorEl.textContent = "Invalid student username or password.";
      return;
    }

    if (submitBtn) submitBtn.disabled = true;
    try {
      if (window.WIMBSessionLock) {
        const lock = await window.WIMBSessionLock.acquire(PORTAL_ROLE, username);
        if (!lock.ok) {
          if (errorEl) errorEl.textContent = lock.reason || "Account is already logged in elsewhere.";
          return;
        }
      }

      currentUser = { ...user };
      write(DB_KEYS.session, currentUser);
      if (errorEl) errorEl.textContent = "";
      openApp();
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  }

  function logout() {
    const uname = currentUser?.username;
    detachLiveBusListener();
    stopStudentGps();
    if (pickupExpiryTimer) {
      clearInterval(pickupExpiryTimer);
      pickupExpiryTimer = null;
    }
    trackedBusId = "";
    latestBusRecord = null;
    currentUser = null;
    localStorage.removeItem(DB_KEYS.session);
    if (uname && window.WIMBSessionLock) {
      window.WIMBSessionLock.release(PORTAL_ROLE, uname);
    }
    destroyMaps();

    show($("#appScreen"), false);
    show($("#loginScreen"), true);

    if ($("#password")) $("#password").value = "";
  }

  function destroyMaps() {
    studentMap?.destroy();
    studentMap = null;
    draftPoint = null;
    pickupPlacementEnabled = false;
    selectedRouteId = null;
  }

  function openApp() {
    if (!currentUser) return;

    refreshAppData();
    getActivePickups(); // Prune any expired / previous-day pickups immediately on open
    isMoreOpen = false;
    isStopsOpen = false;
    isAllRoutesShown = false;
    pickupPlacementEnabled = false;

    show($("#loginScreen"), false);
    show($("#appScreen"), true);

    if ($("#userName")) $("#userName").textContent = currentUser.username;

    $("#studentPasswordForm")?.classList.add("hidden");
    $("#togglePasswordBtn")?.classList.remove("is-open");
    $("#messageDriverForm")?.classList.add("hidden");

    populateRouteDropdown();
    renderCurrentRouteManageCard();
    renderRouteResults($("#routeSearch")?.value || "");
    renderManagementAnnouncements();

    const accounts = getStudentAccounts();
    const syncedRouteId = accounts[currentUser.username]?.routeId || currentUser.routeId;
    if (syncedRouteId && routeById(syncedRouteId)) {
      selectedRouteId = syncedRouteId;
    } else if (!selectedRouteId && routes.length) {
      selectedRouteId = routes[0].id;
    }

    if (selectedRouteId && routeById(selectedRouteId)) {
      showRouteDetails(selectedRouteId, false);
    } else if ($("#currentRouteNameDisplay")) {
      $("#currentRouteNameDisplay").textContent = "No route selected";
    }

    if (window.activateStudentPage) {
      window.activateStudentPage("homeSection", false);
    }

    startFleetDiscovery();

    if (pickupExpiryTimer) clearInterval(pickupExpiryTimer);
    pickupExpiryTimer = setInterval(() => {
      if (currentUser?.role === PORTAL_ROLE && selectedRouteId) {
        loadPickupForSelectedRoute();
      }
    }, 30000);

    setTimeout(() => {
      initMaps();
    }, 120);
  }

  /* 2-OPTION TOP NAVIGATION: HOME | MANAGE */
  function setupNavigation() {
    const tabs = [...document.querySelectorAll(".nav-tab[data-section]")];
    const sections = ["homeSection", "manageSection"]
      .map((id) => document.getElementById(id))
      .filter(Boolean);

    const activatePage = (id, updateUrl = true) => {
      const target = sections.find((s) => s.id === id) || sections[0];
      if (!target) return;

      sections.forEach((section) => {
        const active = section === target;
        section.classList.toggle("page-active", active);
        section.style.display = active ? "grid" : "none";
      });

      tabs.forEach((tab) => {
        const active = tab.dataset.section === target.id;
        tab.classList.toggle("active", active);
      });

      if (updateUrl && location.hash !== `#${target.id}`) {
        history.replaceState(null, "", `#${target.id}`);
      }

      window.scrollTo({ top: 0, behavior: "smooth" });
      setTimeout(() => {
        studentMap?.resize();
      }, 180);
    };

    tabs.forEach((tab) => {
      tab.addEventListener("click", () => activatePage(tab.dataset.section));
    });

    activatePage("homeSection", false);
    window.activateStudentPage = activatePage;
  }

  /* EVENT LISTENERS */
  $("#loginForm")?.addEventListener("submit", login);
  $("#logoutBtn")?.addEventListener("click", logout);
  $("#studentPasswordForm")?.addEventListener("submit", handlePasswordUpdate);

  $("#toggleMoreBtn")?.addEventListener("click", () => {
    isMoreOpen = !isMoreOpen;
    syncHomeRouteExpanders();
  });

  $("#toggleStopsBtn")?.addEventListener("click", () => {
    isStopsOpen = !isStopsOpen;
    syncHomeRouteExpanders();
  });

  $("#toggleMsgDriverBtn")?.addEventListener("click", () => {
    const box = $("#messageDriverForm");
    if (!box) return;
    box.classList.toggle("hidden");
    if (!box.classList.contains("hidden")) {
      $("#studentDriverMsg")?.focus();
      if ($("#msgDriverFeedback")) $("#msgDriverFeedback").textContent = "";
    }
  });

  $("#cancelMsgDriverBtn")?.addEventListener("click", () => {
    $("#messageDriverForm")?.classList.add("hidden");
  });

  $("#messageDriverForm")?.addEventListener("submit", handleSendMessageToDriver);

  $("#toggleAllRoutesBtn")?.addEventListener("click", () => {
    isAllRoutesShown = !isAllRoutesShown;
    renderRouteResults($("#routeSearch")?.value || "");
  });

  $("#togglePasswordBtn")?.addEventListener("click", () => {
    const form = $("#studentPasswordForm");
    const btn = $("#togglePasswordBtn");
    if (!form) return;
    const willOpen = form.classList.contains("hidden");
    form.classList.toggle("hidden", !willOpen);
    btn?.classList.toggle("is-open", willOpen);
    if (willOpen) {
      $("#currentPassword")?.focus();
      if ($("#passwordFeedback")) $("#passwordFeedback").textContent = "";
    }
  });

  $("#studentRouteSelect")?.addEventListener("change", (event) => {
    const nextId = event.target.value;
    if (!nextId) return;
    showRouteDetails(nextId, true);
  });

  $("#routeSearch")?.addEventListener("input", (event) => {
    renderRouteResults(event.target.value);
  });

  $("#clearSearch")?.addEventListener("click", () => {
    const searchInput = $("#routeSearch");
    if (searchInput) {
      searchInput.value = "";
      renderRouteResults("");
      searchInput.focus();
    }
  });

  document.addEventListener("click", (event) => {
    const toggleBtn = event.target.closest("[data-toggle-student-list]");
    if (toggleBtn) {
      const kind = toggleBtn.dataset.toggleStudentList;
      if (kind === "mgmt") {
        showAllMgmtAlerts = !showAllMgmtAlerts;
        renderManagementAnnouncements();
      } else if (kind === "driver") {
        showAllDriverAlerts = !showAllDriverAlerts;
        renderStudentNotices();
      }
      return;
    }

    const button = event.target.closest("[data-route-id]");
    if (!button || !$("#routeResults")?.contains(button)) return;
    showRouteDetails(button.dataset.routeId, true);
    window.activateStudentPage?.("homeSection");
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

  $("#addPickupPointBtn")?.addEventListener("click", enterAddOrEditPickupMode);
  $("#editPickupBtn")?.addEventListener("click", enterAddOrEditPickupMode);
  $("#deletePickupBtn")?.addEventListener("click", deletePickup);
  $("#resetPinBtn")?.addEventListener("click", resetPickupPin);
  $("#savePickupBtn")?.addEventListener("click", savePickup);
  $("#cancelPickupBtn")?.addEventListener("click", cancelPickupMode);

  window.addEventListener("wimb:data-updated", (event) => {
    const key = event.detail?.key;
    refreshAppData();
    if (!key || [DB_KEYS.notices, DB_KEYS.pickups, DB_KEYS.management, DB_KEYS.studentAccounts].includes(key)) {
      if (currentUser?.role === PORTAL_ROLE) {
        populateRouteDropdown();
        renderCurrentRouteManageCard();
        renderRouteResults($("#routeSearch")?.value || "");
        if (selectedRouteId) showRouteDetails(selectedRouteId, false);
        renderStudentNotices();
        renderManagementAnnouncements();
      }
    }
  });

  window.addEventListener("storage", (event) => {
    if ([DB_KEYS.notices, DB_KEYS.pickups, DB_KEYS.management, DB_KEYS.studentAccounts].includes(event.key)) {
      window.dispatchEvent(new CustomEvent("wimb:data-updated", { detail: { key: event.key } }));
    }
  });

  const releaseCurrentLock = () => {
    if (currentUser?.username && window.WIMBSessionLock) {
      window.WIMBSessionLock.release(PORTAL_ROLE, currentUser.username);
    }
  };
  window.addEventListener("beforeunload", releaseCurrentLock);
  window.addEventListener("pagehide", releaseCurrentLock);

  async function init() {
    localStorage.removeItem(DB_KEYS.session);
    currentUser = null;
    refreshAppData();
    getActivePickups();
    setupNavigation();
    show($("#appScreen"), false);
    show($("#loginScreen"), true);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
