(() => {
  "use strict";

  const $ = (selector) => document.querySelector(selector);

  const KEYS = {
    data: "wimb_management_data_v1",
    notices: "wimb_demo_notices_v2",
    session: "wimb_management_session_v1"
  };

  function getLoginCredentials() {
    const def = window.APP_DATA?.management || {};
    return {
      username: String(def.username || "management").trim(),
      password: String(def.password || "Management123"),
      name: String(def.name || "Fleet Operations")
    };
  }

  let data = loadSavedData();
  let routes = data.routes;
  let buses = data.buses;
  let drivers = data.drivers;
  let notices = loadNotices();
  let selectedRouteId = "";
  let selectedDriverId = "";
  let showAllOverviewRoutes = false;
  let showAllNotices = false;

  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function loadSavedData() {
    try {
      const saved = localStorage.getItem(KEYS.data);
      const parsed = saved ? JSON.parse(saved) : null;
      if (typeof window.WIMBMergeDefaults === "function") {
        return window.WIMBMergeDefaults(parsed);
      }
      if (parsed && Array.isArray(parsed.routes) && Array.isArray(parsed.buses)) {
        return {
          routes: parsed.routes,
          buses: parsed.buses,
          drivers: Array.isArray(parsed.drivers) && parsed.drivers.length
            ? parsed.drivers
            : clone(window.APP_DATA?.drivers || [])
        };
      }
    } catch (error) {
      console.error("Could not load saved management data:", error);
    }

    return {
      routes: clone(window.APP_DATA?.routes || []),
      buses: clone(window.APP_DATA?.buses || []),
      drivers: clone(window.APP_DATA?.drivers || [])
    };
  }

  function loadNotices() {
    try {
      const saved = JSON.parse(localStorage.getItem(KEYS.notices) || "[]");
      return Array.isArray(saved) ? saved : [];
    } catch {
      return [];
    }
  }

  function saveData() {
    data = { routes, buses, drivers };
    try {
      localStorage.setItem(KEYS.data, JSON.stringify(data));
      window.dispatchEvent(new CustomEvent("wimb:data-updated", { detail: { key: KEYS.data } }));
      return true;
    } catch (error) {
      console.error("Could not save data:", error);
      return false;
    }
  }

  function saveNotices() {
    try {
      localStorage.setItem(KEYS.notices, JSON.stringify(notices));
      window.dispatchEvent(new CustomEvent("wimb:data-updated", { detail: { key: KEYS.notices } }));
      return true;
    } catch (error) {
      console.error("Could not save alerts:", error);
      return false;
    }
  }

  function text(value) {
    return String(value ?? "");
  }

  function escapeHTML(value) {
    return text(value).replace(/[&<>"']/g, (character) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;"
    })[character]);
  }

  function makeId(prefix) {
    return prefix + "-" + Date.now() + "-" + Math.random().toString(36).slice(2, 7);
  }

  function getRoute(id) {
    return routes.find((route) => text(route.id) === text(id)) || null;
  }

  function getBus(id) {
    return buses.find((bus) => text(bus.id) === text(id)) || null;
  }

  function getDriver(id) {
    return drivers.find((driver) => text(driver.id) === text(id)) || null;
  }

  function getBusForRoute(route) {
    if (!route) return null;
    return buses.find((bus) =>
      text(bus.id) === text(route.assignedBusId) ||
      text(bus.assignedRouteId) === text(route.id)
    ) || null;
  }

  function getDriverForRoute(route) {
    const bus = getBusForRoute(route);
    if (!bus) return null;
    return getDriver(bus.assignedDriverId) ||
      drivers.find((driver) =>
        text(driver.assignedBusId) === text(bus.id) ||
        text(driver.assignedRouteId) === text(route.id)
      ) || null;
  }

  function getStopName(stop) {
    return text(stop.name || stop.stopName || stop.location);
  }

  function setVisible(element, visible) {
    if (element) element.classList.toggle("hidden", !visible);
  }

  function fillSelect(select, items, placeholder, getId, getLabel) {
    if (!select) return;
    const oldValue = select.value;
    select.innerHTML = "";

    const option = document.createElement("option");
    option.value = "";
    option.textContent = placeholder;
    select.appendChild(option);

    items.forEach((item) => {
      const itemOption = document.createElement("option");
      itemOption.value = text(getId(item));
      itemOption.textContent = text(getLabel(item));
      select.appendChild(itemOption);
    });

    if (items.some((item) => text(getId(item)) === oldValue)) {
      select.value = oldValue;
    }
  }

  function routeLabel(route) {
    return `${route.routeCode || route.id || "Route"} - ${
      route.routeName || `${route.startPoint || ""} to ${route.destination || ""}`
    }`;
  }

  function busLabel(bus) {
    return `${bus.busNumber || bus.id || "Bus"}${bus.model ? " - " + bus.model : ""}`;
  }

  function driverLabel(driver) {
    return `${driver.name || driver.username || "Driver"}${driver.phone ? " (" + driver.phone + ")" : ""}`;
  }

  function showFeedback(element, message) {
    if (!element) return;
    element.textContent = message;
    setVisible(element, true);
  }

  function renderStats() {
    if ($("#routeCount")) $("#routeCount").textContent = routes.length;
    if ($("#busCount")) $("#busCount").textContent = buses.length;
    if ($("#driverCount")) $("#driverCount").textContent = drivers.length;
  }

  function renderSelectors() {
    fillSelect($("#routeSelector"), routes, "Select a route", (route) => route.id, routeLabel);
    fillSelect($("#assignedBus"), buses, "No bus assigned", (bus) => bus.id, busLabel);
    fillSelect($("#driverSelector"), drivers, "Select a driver", (d) => d.id, driverLabel);
    fillSelect($("#noticeRoute"), routes, "All routes", (route) => route.id, routeLabel);

    const allOption = $("#noticeRoute")?.querySelector('option[value=""]');
    if (allOption) allOption.value = "all";
  }

  function renderAll() {
    renderStats();
    renderSelectors();
    renderRouteList();
    renderNoticeList();
  }

  /* HOME PAGE: READ-ONLY ROUTE LIST (1 ITEM + SHOW ALL TOGGLE) */
  function renderRouteList() {
    const container = $("#routeList");
    if (!container) return;

    if (!routes.length) {
      container.innerHTML = '<p class="muted">No routes are available.</p>';
      return;
    }

    const visible = showAllOverviewRoutes ? routes : routes.slice(0, 1);
    const toggleBtn = routes.length > 1
      ? `<button type="button" class="secondary-btn show-all-toggle-btn" data-toggle-mgmt-list="routes">${
          showAllOverviewRoutes ? "Show First Only" : `Show All Routes (${routes.length})`
        }</button>`
      : "";

    container.innerHTML = `
      <div class="overview-items-wrap${showAllOverviewRoutes ? " is-expanded" : ""}">
        ${visible.map((route) => {
          const bus = getBusForRoute(route);
          const driver = getDriverForRoute(route);
          const stops = Array.isArray(route.stops) ? route.stops : [];

          return `
            <article class="route-card">
              <h3>${escapeHTML(route.routeCode || route.id)}: ${escapeHTML(route.routeName || "Unnamed route")}</h3>
              <p><strong>Bus:</strong> ${escapeHTML(bus ? bus.busNumber : "Not assigned")} · <strong>Driver:</strong> ${escapeHTML(driver?.name || bus?.driverName || "--")}</p>
              <p><strong>Timings:</strong> ${escapeHTML(route.scheduledStartTime || "--")} – ${escapeHTML(route.scheduledArrivalTime || "--")} · <strong>Stops:</strong> ${stops.length}</p>
            </article>
          `;
        }).join("")}
      </div>
      ${toggleBtn}
    `;
  }

  function renderNoticeList() {
    const container = $("#noticeList");
    if (!container) return;

    if (!notices.length) {
      container.innerHTML = '<p class="muted">No alerts have been published yet.</p>';
      return;
    }

    const ordered = notices.slice().reverse();
    const visible = showAllNotices ? ordered : ordered.slice(0, 1);
    const toggleBtn = ordered.length > 1
      ? `<button type="button" class="secondary-btn show-all-toggle-btn" data-toggle-mgmt-list="notices">${
          showAllNotices ? "Show Latest Only" : `Show All Messages (${ordered.length})`
        }</button>`
      : "";

    container.innerHTML = `
      <div class="overview-items-wrap${showAllNotices ? " is-expanded" : ""}">
        ${visible.map((notice) => {
          const audience = {
            both: "Students & drivers",
            student: "Students only",
            driver: "Drivers only"
          }[notice.audience] || notice.audience || "All users";

          const route = notice.routeId && notice.routeId !== "all" ? getRoute(notice.routeId) : null;

          return `
            <article class="notice-card">
              <h3>${escapeHTML(notice.title)}</h3>
              <p>${escapeHTML(notice.body)}</p>
              <p class="muted">${escapeHTML(audience)} · ${escapeHTML(route ? routeLabel(route) : "All routes")}</p>
              <p class="muted">${escapeHTML(notice.createdAt || notice.date || "")}</p>
            </article>
          `;
        }).join("")}
      </div>
      ${toggleBtn}
    `;
  }

  /* MANAGE PAGE: SUMMARY + STEP-BY-STEP EDITOR */
  function renderRouteSummary(route) {
    if (!route) {
      setVisible($("#routeSummaryCard"), false);
      setVisible($("#routeEditor"), false);
      return;
    }

    const bus = getBusForRoute(route);
    const driver = getDriverForRoute(route);
    const stops = Array.isArray(route.stops) ? route.stops : [];

    $("#summaryRouteTitle").textContent = route.routeName || "Unnamed route";
    $("#summaryRouteSub").textContent = `${route.routeCode || route.id} · ${route.startPoint || "--"} to ${route.destination || "--"}`;

    $("#routeSummaryDetails").innerHTML = `
      <div class="summary-item">
        <small>Driver Name</small>
        <b>${escapeHTML(driver?.name || bus?.driverName || "Not assigned")}</b>
      </div>
      <div class="summary-item">
        <small>Driver Phone</small>
        <b>${escapeHTML(driver?.phone || bus?.driverPhone || "--")}</b>
      </div>
      <div class="summary-item">
        <small>Bus Number</small>
        <b>${escapeHTML(bus?.busNumber || "Not assigned")}</b>
      </div>
      <div class="summary-item">
        <small>Timings</small>
        <b>${escapeHTML(route.scheduledStartTime || "--")} – ${escapeHTML(route.scheduledArrivalTime || "--")}</b>
      </div>
      <div class="summary-item">
        <small>Stops</small>
        <b>${stops.length} stops</b>
      </div>
      <div class="summary-item">
        <small>Distance</small>
        <b>${route.totalDistanceKm != null ? escapeHTML(route.totalDistanceKm) + " km" : "--"}</b>
      </div>
    `;

    setVisible($("#routeSummaryCard"), true);
  }

  function renderCurrentDriverList() {
    const container = $("#currentDriverList");
    if (!container) return;

    if (!drivers.length) {
      container.innerHTML = '<p class="muted">No drivers registered yet.</p>';
      return;
    }

    container.innerHTML = drivers.map((drv) => {
      const assignedRoute = getRoute(drv.assignedRouteId);
      const selected = text(drv.id) === text(selectedDriverId);
      return `
        <button type="button" class="driver-option-card${selected ? " selected" : ""}" data-pick-driver="${escapeHTML(drv.id)}">
          <strong>${escapeHTML(drv.name || drv.username || "Driver")}</strong>
          <small>${escapeHTML(drv.phone || "No phone")}${assignedRoute ? " · " + escapeHTML(assignedRoute.routeCode || assignedRoute.startPoint) : ""}</small>
        </button>
      `;
    }).join("");
  }

  function fillBusFields(busId) {
    const bus = getBus(busId);
    if ($("#busNumber")) $("#busNumber").value = text(bus?.busNumber);
    if ($("#busModel")) $("#busModel").value = text(bus?.model);
    if ($("#busCapacity")) $("#busCapacity").value = bus?.capacity ?? "";
    if ($("#busStatus")) $("#busStatus").value = text(bus?.status || "on_route");
  }

  function renderStopsEditor(route) {
    const container = $("#stopsEditor");
    const stops = (Array.isArray(route.stops) ? route.stops : [])
      .slice()
      .sort((a, b) => Number(a.sequenceOrder || 0) - Number(b.sequenceOrder || 0));

    if (!stops.length) {
      container.innerHTML = '<p class="muted">No stops added yet. Click "+ Add Stop".</p>';
      return;
    }

    container.innerHTML = stops.map((stop, index) => `
      <div class="stop-row-editor" data-stop-index="${index}">
        <div class="field">
          <label>Order</label>
          <input data-stop-field="sequenceOrder" type="number" min="1" value="${escapeHTML(stop.sequenceOrder ?? index + 1)}" required>
        </div>

        <div class="field">
          <label>Stop Name</label>
          <input data-stop-field="name" value="${escapeHTML(getStopName(stop))}" required>
        </div>

        <div class="field">
          <label>Scheduled Time</label>
          <input data-stop-field="scheduledTime" value="${escapeHTML(stop.scheduledTime || stop.time || "")}" placeholder="07:10 AM">
        </div>

        <button type="button" class="danger-btn" data-remove-stop="${index}">Delete</button>
      </div>
    `).join("");
  }

  function readStopsFromEditor() {
    const cards = [...$("#stopsEditor").querySelectorAll(".stop-row-editor")];
    const existingStops = (getRoute(selectedRouteId)?.stops || [])
      .slice()
      .sort((a, b) => Number(a.sequenceOrder || 0) - Number(b.sequenceOrder || 0));

    return cards.map((card, index) => {
      const oldStop = existingStops[index] || {};
      const getValue = (field) => card.querySelector(`[data-stop-field="${field}"]`)?.value.trim() ?? "";

      return {
        ...oldStop,
        id: oldStop.id || makeId("stop"),
        name: getValue("name"),
        scheduledTime: getValue("scheduledTime"),
        sequenceOrder: Number(getValue("sequenceOrder")) || index + 1
      };
    }).sort((a, b) => a.sequenceOrder - b.sequenceOrder);
  }

  function populateRouteEditor(route) {
    if (!route) return;

    $("#routeCode").value = text(route.routeCode);
    $("#routeName").value = text(route.routeName);
    $("#startPoint").value = text(route.startPoint);
    $("#destination").value = text(route.destination);
    $("#departureTime").value = text(route.scheduledStartTime || route.departureTime);
    $("#arrivalTime").value = text(route.scheduledArrivalTime || route.arrivalTime);
    $("#distanceKm").value = route.totalDistanceKm ?? route.distanceKm ?? "";

    const assignedBus = getBusForRoute(route);
    $("#assignedBus").value = assignedBus ? text(assignedBus.id) : "";
    fillBusFields(assignedBus ? assignedBus.id : "");

    const driver = getDriverForRoute(route);
    selectedDriverId = driver ? text(driver.id) : "";
    if ($("#driverSelector")) $("#driverSelector").value = selectedDriverId;
    renderCurrentDriverList();
    renderStopsEditor(route);
  }

  function selectRoute(routeId, keepEditorOpen = false) {
    const route = getRoute(routeId);
    if (!route) {
      selectedRouteId = "";
      renderRouteSummary(null);
      return;
    }

    selectedRouteId = text(route.id);
    if ($("#routeSelector")) $("#routeSelector").value = selectedRouteId;

    renderRouteSummary(route);
    populateRouteEditor(route);

    if (!keepEditorOpen) {
      setVisible($("#routeEditor"), false);
      $("#toggleEditRouteBtn").textContent = "Edit Route";
    }
    setVisible($("#routeFeedback"), false);
  }

  function activateEditorTab(tabId) {
    document.querySelectorAll(".editor-tab[data-editor-tab]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.editorTab === tabId);
    });
    document.querySelectorAll(".editor-tab-panel").forEach((panel) => {
      panel.classList.toggle("active", panel.id === tabId);
    });
  }

  function createAndAssignDriver() {
    const name = $("#newDriverName").value.trim();
    const phone = $("#newDriverPhone").value.trim();
    const username = $("#newDriverUsername").value.trim().toLowerCase();
    const password = $("#newDriverPassword").value;

    if (!name) {
      showFeedback($("#routeFeedback"), "Enter the new driver's name.");
      return;
    }

    const newDrv = {
      id: makeId("drv"),
      username: username || name.toLowerCase().replace(/\s+/g, ""),
      password: password || "driver123",
      name,
      phone,
      assignedBusId: $("#assignedBus").value || "",
      assignedRouteId: selectedRouteId || ""
    };

    drivers.push(newDrv);
    selectedDriverId = newDrv.id;

    // Reset and close Add Driver box
    $("#newDriverName").value = "";
    $("#newDriverPhone").value = "";
    $("#newDriverUsername").value = "";
    $("#newDriverPassword").value = "";
    setVisible($("#addDriverFormBox"), false);

    renderSelectors();
    $("#driverSelector").value = selectedDriverId;
    renderCurrentDriverList();
    showFeedback($("#routeFeedback"), `Driver "${name}" added. Click "Save Route Changes" to persist assignment.`);
  }

  function saveRouteChanges(event) {
    event.preventDefault();

    const route = getRoute(selectedRouteId);
    if (!route) return;

    const assignedBusId = $("#assignedBus").value;

    route.routeCode = $("#routeCode").value.trim();
    route.routeName = $("#routeName").value.trim();
    route.startPoint = $("#startPoint").value.trim();
    route.destination = $("#destination").value.trim();
    route.scheduledStartTime = $("#departureTime").value.trim();
    route.scheduledArrivalTime = $("#arrivalTime").value.trim();

    const distance = $("#distanceKm").value;
    route.totalDistanceKm = distance === "" ? null : Number(distance);
    route.stops = readStopsFromEditor();
    route.assignedBusId = assignedBusId || "";
    if (route.departureTime !== undefined) route.departureTime = route.scheduledStartTime;
    if (route.arrivalTime !== undefined) route.arrivalTime = route.scheduledArrivalTime;

    buses.forEach((b) => {
      if (text(b.assignedRouteId) === text(route.id) && text(b.id) !== text(assignedBusId)) {
        b.assignedRouteId = "";
      }
    });

    const bus = getBus(assignedBusId);
    const chosenDriver = getDriver(selectedDriverId || $("#driverSelector")?.value);

    if (bus) {
      bus.assignedRouteId = route.id;
      bus.busNumber = $("#busNumber").value.trim() || bus.busNumber;
      bus.model = $("#busModel").value.trim();
      bus.capacity = $("#busCapacity").value === "" ? null : Number($("#busCapacity").value);
      bus.status = $("#busStatus").value || "on_route";

      if (chosenDriver) {
        chosenDriver.assignedBusId = bus.id;
        chosenDriver.assignedRouteId = route.id;
        bus.assignedDriverId = chosenDriver.id;
        bus.driverName = chosenDriver.name;
        bus.driverPhone = chosenDriver.phone || "";
      }
    }

    if (saveData()) {
      renderAll();
      selectRoute(route.id, true);
      showFeedback($("#routeFeedback"), "Route, driver, bus, timing, and stops saved and synced.");
    } else {
      showFeedback($("#routeFeedback"), "Could not save changes.");
    }
  }

  function addStop() {
    const route = getRoute(selectedRouteId);
    if (!route) return;

    const stops = readStopsFromEditor();
    stops.push({
      id: makeId("stop"),
      name: "",
      scheduledTime: "",
      sequenceOrder: stops.length + 1
    });

    route.stops = stops;
    renderStopsEditor(route);
  }

  function removeStop(index) {
    const route = getRoute(selectedRouteId);
    if (!route) return;

    const stops = readStopsFromEditor();
    stops.splice(index, 1);
    stops.forEach((stop, i) => { stop.sequenceOrder = i + 1; });

    route.stops = stops;
    renderStopsEditor(route);
  }

  function publishNotice(event) {
    event.preventDefault();

    const title = $("#noticeTitle").value.trim();
    const body = $("#noticeBody").value.trim();
    const audience = $("#noticeAudience").value;
    const routeId = $("#noticeRoute").value || "all";

    if (!title || !body) {
      showFeedback($("#noticeFeedback"), "Enter an alert title and message.");
      return;
    }

    notices.push({
      id: makeId("notice"),
      source: "management",
      title,
      body,
      audience,
      routeId,
      createdAt: new Date().toLocaleString()
    });

    if (!saveNotices()) {
      notices.pop();
      showFeedback($("#noticeFeedback"), "Could not save alert.");
      return;
    }

    $("#noticeForm").reset();
    $("#noticeRoute").value = "all";
    showFeedback($("#noticeFeedback"), "Alert sent and synced to portals.");
    renderNoticeList();
  }

  async function login(event) {
    event.preventDefault();

    const creds = getLoginCredentials();
    const username = $("#managerUsername").value.trim().toLowerCase();
    const password = $("#managerPassword").value;
    const submitBtn = $("#loginSubmitBtn");

    if (username !== creds.username.toLowerCase() || password !== creds.password) {
      $("#loginError").textContent = "Invalid management username or password.";
      return;
    }

    if (submitBtn) submitBtn.disabled = true;
    try {
      if (window.WIMBSessionLock) {
        const lock = await window.WIMBSessionLock.acquire("management", creds.username.toLowerCase());
        if (!lock.ok) {
          $("#loginError").textContent = lock.reason || "Management account is already active elsewhere.";
          return;
        }
      }

      localStorage.setItem(KEYS.session, JSON.stringify({
        username: creds.username.toLowerCase(),
        name: creds.name
      }));

      openManagement();
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  }

  function openManagement() {
    setVisible($("#loginScreen"), false);
    setVisible($("#managementApp"), true);
    $("#loginError").textContent = "";

    renderAll();

    if (routes.length && !selectedRouteId) {
      selectRoute(routes[0].id, false);
    }
  }

  function logout() {
    const creds = getLoginCredentials();
    localStorage.removeItem(KEYS.session);
    if (window.WIMBSessionLock) {
      window.WIMBSessionLock.release("management", creds.username.toLowerCase());
    }

    setVisible($("#managementApp"), false);
    setVisible($("#loginScreen"), true);
    $("#loginForm")?.reset();
  }

 async function restoreSession() {
  localStorage.removeItem(KEYS.session);

  setVisible($("#managementApp"), false);
  setVisible($("#loginScreen"), true);
}

  function wireEvents() {
    $("#loginForm")?.addEventListener("submit", login);
    $("#logoutBtn")?.addEventListener("click", logout);

    $("#routeSelector")?.addEventListener("change", (event) => {
      selectRoute(event.target.value, false);
    });

    $("#toggleEditRouteBtn")?.addEventListener("click", () => {
      const editor = $("#routeEditor");
      const open = editor.classList.contains("hidden");
      setVisible(editor, open);
      $("#toggleEditRouteBtn").textContent = open ? "Close Editor" : "Edit Route";
      if (open) activateEditorTab("driverTab");
    });

    document.querySelectorAll(".editor-tab[data-editor-tab]").forEach((btn) => {
      btn.addEventListener("click", () => activateEditorTab(btn.dataset.editorTab));
    });

    $("#driverSelector")?.addEventListener("change", (event) => {
      selectedDriverId = event.target.value;
      renderCurrentDriverList();
    });

    $("#currentDriverList")?.addEventListener("click", (event) => {
      const btn = event.target.closest("[data-pick-driver]");
      if (!btn) return;
      selectedDriverId = btn.dataset.pickDriver;
      if ($("#driverSelector")) $("#driverSelector").value = selectedDriverId;
      renderCurrentDriverList();
    });

    $("#toggleAddDriverBtn")?.addEventListener("click", () => {
      const box = $("#addDriverFormBox");
      setVisible(box, box.classList.contains("hidden"));
    });
    $("#cancelNewDriverBtn")?.addEventListener("click", () => setVisible($("#addDriverFormBox"), false));
    $("#saveNewDriverBtn")?.addEventListener("click", createAndAssignDriver);

    $("#assignedBus")?.addEventListener("change", (event) => fillBusFields(event.target.value));
    $("#routeForm")?.addEventListener("submit", saveRouteChanges);
    $("#addStopBtn")?.addEventListener("click", addStop);

    $("#stopsEditor")?.addEventListener("click", (event) => {
      const button = event.target.closest("[data-remove-stop]");
      if (!button) return;
      removeStop(Number(button.dataset.removeStop));
    });

    $("#noticeForm")?.addEventListener("submit", publishNotice);

    document.addEventListener("click", (event) => {
      const toggleBtn = event.target.closest("[data-toggle-mgmt-list]");
      if (!toggleBtn) return;
      const kind = toggleBtn.dataset.toggleMgmtList;
      if (kind === "routes") {
        showAllOverviewRoutes = !showAllOverviewRoutes;
        renderRouteList();
      } else if (kind === "notices") {
        showAllNotices = !showAllNotices;
        renderNoticeList();
      }
    });

    const releaseOnExit = () => {
      const creds = getLoginCredentials();
      if (localStorage.getItem(KEYS.session) && window.WIMBSessionLock) {
        window.WIMBSessionLock.release("management", creds.username.toLowerCase());
      }
    };
    window.addEventListener("beforeunload", releaseOnExit);
    window.addEventListener("pagehide", releaseOnExit);
  }

  window.addEventListener("wimb:data-updated", (event) => {
    const key = event.detail?.key;
    if (!key || key === KEYS.data) {
      const refreshed = loadSavedData();
      routes = refreshed.routes;
      buses = refreshed.buses;
      drivers = refreshed.drivers;
      data = refreshed;
      renderAll();
      if (selectedRouteId) selectRoute(selectedRouteId, !$("#routeEditor")?.classList.contains("hidden"));
    }
    if (!key || key === KEYS.notices) {
      notices = loadNotices();
      renderNoticeList();
    }
  });

  function initialize() {
    wireEvents();
    restoreSession();
  }

  initialize();

  if (window.WIMBCloud && window.database) {
    window.WIMBCloud.seed("wimb_management_data_v1", {
      routes,
      buses,
      drivers
    });
    if (notices.length) {
      window.WIMBCloud.seed("wimb_demo_notices_v2", notices);
    }
  }
})();
function renderManagementMap(busesList, routesList, liveLocationsMap, mapInstance) {
  if (!mapInstance) return;

  var routeMap = new Map();
  (routesList || []).forEach(function (r) {
    if (r && r.id != null) routeMap.set(String(r.id), r);
  });

  // 1) Deduplicate buses so every bus is represented at most once (1 bus = 1 icon)
  var uniqueBuses = new Map();

  (busesList || []).forEach(function (bus) {
    if (!bus) return;
    var canonicalKey = window.normalizeBusId(bus.busNumber || bus.id);
    if (!canonicalKey) return;

    var assignedRoute =
      (bus.assignedRouteId && routeMap.get(String(bus.assignedRouteId))) ||
      (routesList || []).find(function (r) {
        return String(r.assignedBusId || "") === String(bus.id || "");
      }) ||
      null;

    var liveEntry =
      (liveLocationsMap && liveLocationsMap[canonicalKey]) ||
      (window.WIMBLiveSync && window.WIMBLiveSync.readBus(canonicalKey)) ||
      null;

    var isLive = Boolean(liveEntry && liveEntry.isActive);
    var lat = isLive && Number.isFinite(Number(liveEntry.latitude))
      ? Number(liveEntry.latitude)
      : Number(bus.currentLat);
    var lng = isLive && Number.isFinite(Number(liveEntry.longitude))
      ? Number(liveEntry.longitude)
      : Number(bus.currentLng);

    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;

    var routeDistanceKm = assignedRoute
      ? (typeof window.calculateRouteDistanceKm === "function" && Array.isArray(assignedRoute.stops) && assignedRoute.stops.length >= 2
          ? window.calculateRouteDistanceKm(assignedRoute.stops)
          : (assignedRoute.totalDistanceKm || 0))
      : 0;

    uniqueBuses.set(canonicalKey, {
      key: canonicalKey,
      busId: canonicalKey,
      label: bus.busNumber || canonicalKey,
      latitude: lat,
      longitude: lng,
      isLive: isLive,
      route: assignedRoute,
      routeDistanceKm: routeDistanceKm,
      infoHtml:
        '<div style="font-family:Plus Jakarta Sans,Arial,sans-serif;font-size:12px;line-height:1.5;">' +
        "<strong>" + String(bus.busNumber || canonicalKey) + "</strong><br>" +
        "Route: " + (assignedRoute ? (assignedRoute.routeName || assignedRoute.routeCode) : "No Route Assigned") + "<br>" +
        "Distance: " + (routeDistanceKm > 0 ? routeDistanceKm + " km" : "N/A") + "<br>" +
        "Status: " + (isLive ? "Live Tracking" : (bus.status || "Offline")) +
        "</div>"
    });
  });

  // Also include any active live bus not already in busesList as a single icon
  Object.keys(liveLocationsMap || {}).forEach(function (rawKey) {
    var canonicalKey = window.normalizeBusId(rawKey);
    var entry = liveLocationsMap[rawKey];
    if (!canonicalKey || uniqueBuses.has(canonicalKey) || !entry) return;
    if (!Number.isFinite(Number(entry.latitude)) || !Number.isFinite(Number(entry.longitude))) return;

    uniqueBuses.set(canonicalKey, {
      key: canonicalKey,
      busId: canonicalKey,
      label: canonicalKey,
      latitude: Number(entry.latitude),
      longitude: Number(entry.longitude),
      isLive: Boolean(entry.isActive),
      route: null,
      routeDistanceKm: 0,
      infoHtml:
        '<div style="font-family:Plus Jakarta Sans,Arial,sans-serif;font-size:12px;line-height:1.5;">' +
        "<strong>" + canonicalKey + "</strong><br>" +
        "Route: No Route Assigned<br>" +
        "Status: " + (entry.isActive ? "Live Tracking" : "Offline") +
        "</div>"
    });
  });

  // Render strictly 1 marker per unique bus
  mapInstance.setBusMarkers(Array.from(uniqueBuses.values()), {
    fitBounds: true,
    singleZoom: 14
  });
}