(() => {
  "use strict";

  const STALE_THRESHOLD_MS = 60000;

  let mapController = null;
  let lastLocations = {};
  let rootListenerAttached = false;
  let knownVisibleKeys = new Set();
  const perBusRefs = new Map();

  function escapeHtml(value) {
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

  function getAppData() {
    try {
      const saved = JSON.parse(localStorage.getItem("wimb_management_data_v1") || "null");
      if (typeof window.WIMBMergeDefaults === "function") {
        return window.WIMBMergeDefaults(saved);
      }
      if (saved && Array.isArray(saved.buses)) return saved;
    } catch {
      // Fallback to APP_DATA
    }
    return window.APP_DATA || {};
  }

  function findBusMetadata(busKey) {
    const appData = getAppData();
    const buses = Array.isArray(appData.buses) ? appData.buses : [];
    const routes = Array.isArray(appData.routes) ? appData.routes : [];
    const drivers = Array.isArray(appData.drivers) ? appData.drivers : [];

    const normalizedKey = normalizeBusId(busKey);
    const bus = buses.find(b =>
      normalizeBusId(b.busNumber) === normalizedKey ||
      normalizeBusId(b.id) === normalizedKey ||
      String(b.assignedRouteId) === String(busKey)
    ) || null;

    const route = bus
      ? routes.find(r => String(r.id) === String(bus.assignedRouteId) || String(r.assignedBusId) === String(bus.id))
      : routes.find(r => String(r.id) === String(busKey));

    const driver = bus
      ? drivers.find(d => String(d.id) === String(bus.assignedDriverId))
      : null;

    return { bus, route, driver };
  }

  function mergeLocationRecord(key, incoming) {
    if (!incoming) return false;
    const norm = normalizeBusId(incoming.busId || key);
    if (!norm) return false;

    const existing = lastLocations[norm];
    const incomingTs = Number(incoming.updatedAt || 0);
    const existingTs = Number(existing?.updatedAt || 0);

    if (!existing || incomingTs >= existingTs) {
      lastLocations[norm] = incoming;
      return true;
    }
    return false;
  }

  function ensureMap() {
    const element = document.getElementById("managementMap");
    if (!element || mapController || !window.WIMBMap) return;

    mapController = window.WIMBMap.create(element, {
      center: { lat: 23.2599, lng: 77.4126 },
      zoom: 11
    });

    if (Object.keys(lastLocations).length) {
      render(true);
    }
  }

  function buildActiveItems(locations) {
    const now = Date.now();
    const activeItems = [];

    Object.entries(locations || {}).forEach(([key, item]) => {
      if (!item) return;
      const lat = Number(item.latitude ?? item.lat);
      const lng = Number(item.longitude ?? item.lng);
      const activeFlag = Boolean(item.isActive ?? item.active);
      const updatedAt = Number(item.updatedAt || 0);

      if (!activeFlag || !Number.isFinite(lat) || !Number.isFinite(lng)) return;

      const ageMs = now - updatedAt;
      const isFresh = updatedAt > 0 && ageMs <= STALE_THRESHOLD_MS;
      // Show active buses that have reported recently (within 5 minutes) with live vs stale indicator
      if (updatedAt > 0 && ageMs > 300000) return;

      const busId = normalizeBusId(item.busId || key);
      const { bus, route, driver } = findBusMetadata(busId);
      const label = bus?.busNumber || busId;
      const driverName = driver?.name || bus?.driverName || item.driverName || "Driver";
      const routeLabel = route ? `${route.routeCode || ""} · ${route.routeName || ""}` : "Unassigned route";
      const speedKmh = Number.isFinite(Number(item.speed))
        ? Math.round(Number(item.speed) * 3.6) + " km/h"
        : "0 km/h";
      const ageText = typeof window.formatRelativeAge === "function"
        ? window.formatRelativeAge(updatedAt)
        : Math.max(0, Math.round(ageMs / 1000)) + "s ago";

      activeItems.push({
        key: busId,
        busId: busId,
        label: label,
        latitude: lat,
        longitude: lng,
        isLive: isFresh,
        ageText: ageText,
        infoHtml:
          '<div style="font-family:Inter,Arial,sans-serif;font-size:12px;line-height:1.55;">' +
          "<strong>" + escapeHtml(label) + "</strong> (" + (isFresh ? "Live" : "Stale") + ")<br>" +
          "Route: " + escapeHtml(routeLabel) + "<br>" +
          "Driver: " + escapeHtml(driverName) + "<br>" +
          "Speed: " + escapeHtml(speedKmh) +
          (Number.isFinite(Number(item.accuracy)) ? " · ±" + Math.round(Number(item.accuracy)) + " m" : "") + "<br>" +
          "Updated: " + escapeHtml(ageText) +
          "</div>"
      });
    });

    return activeItems;
  }

  function renderFleetBar(items) {
    const pill = document.getElementById("liveFleetPill");
    const status = document.getElementById("liveFleetStatus");
    const chips = document.getElementById("liveBusChips");

    const liveCount = items.filter(i => i.isLive).length;
    if (pill) {
      pill.textContent = `${liveCount} Live Bus${liveCount === 1 ? "" : "es"}`;
      pill.className = "fleet-pill" + (liveCount > 0 ? " live" : "");
    }

    if (status) {
      status.textContent = items.length
        ? `${items.length} bus${items.length === 1 ? "" : "es"} visible on map (click a bus to inspect)`
        : "No drivers are currently broadcasting live GPS. Drivers can start tracking from the Driver Portal.";
    }

    if (chips) {
      chips.innerHTML = items.map(item => `
        <button type="button" class="fleet-chip${item.isLive ? "" : " stale"}" data-focus-bus="${escapeHtml(item.key)}">
          <span class="dot"></span>
          ${escapeHtml(item.label)} (${escapeHtml(item.ageText)})
        </button>
      `).join("");
    }
  }

  function render(fitNow = false) {
    const items = buildActiveItems(lastLocations);
    const hasNewBus = items.some((item) => !knownVisibleKeys.has(item.key));
    knownVisibleKeys = new Set(items.map((item) => item.key));

    renderFleetBar(items);
    if (!mapController) return;
    mapController.setBusMarkers(items, {
      fitBounds: fitNow || hasNewBus,
      singleZoom: 14
    });
  }

  function attachPerBusListeners() {
    if (!window.database) return;
    const appData = getAppData();
    const buses = Array.isArray(appData.buses) ? appData.buses : [];

    buses.forEach(bus => {
      const busId = normalizeBusId(bus.busNumber || bus.id);
      if (!busId || perBusRefs.has(busId)) return;

      const ref = window.database.ref("liveLocations/" + busId);
      const handler = (snapshot) => {
        const val = snapshot.val();
        if (val) {
          mergeLocationRecord(busId, val);
        } else if (lastLocations[busId] && !window.WIMBLiveSync?.readBus(busId)?.isActive) {
          delete lastLocations[busId];
        }
        render(false);
      };
      ref.on("value", handler, () => {});
      perBusRefs.set(busId, { ref, handler });
    });
  }

  async function connect() {
    if (rootListenerAttached) return;
    rootListenerAttached = true;

    // Seed from dual-channel local sync immediately
    if (window.WIMBLiveSync) {
      const localAll = window.WIMBLiveSync.readAll();
      Object.entries(localAll).forEach(([k, v]) => mergeLocationRecord(k, v));
      window.WIMBLiveSync.subscribe((all) => {
        Object.entries(all || {}).forEach(([k, v]) => mergeLocationRecord(k, v));
        render(false);
      });
    }

    if (window.database) {
      if (typeof window.ensureFirebaseAuth === "function") {
        await window.ensureFirebaseAuth();
      }

      // Attach per-bus listeners proactively (database.rules.json scopes .read to $busId)
      attachPerBusListeners();

      // Also attach root listener in case rules allow root reads for custom Bus IDs
      const liveRef = window.database.ref("liveLocations");
      liveRef.on("value", (snapshot) => {
        const val = snapshot.val() || {};
        Object.entries(val).forEach(([k, v]) => mergeLocationRecord(k, v));
        render(false);
      }, () => {
        // Expected when rules only allow per-bus $busId reads; per-bus listeners are already attached.
      });
    }

    // Periodically refresh stale indicators every 5 seconds
    setInterval(() => {
      if (Object.keys(lastLocations).length) {
        render(false);
      }
    }, 5000);
  }

  function refresh(fitNow = false) {
    const page = document.getElementById("homePage");
    if (!page || !page.classList.contains("active-page")) return;
    ensureMap();
    if (mapController) {
      setTimeout(() => {
        mapController.resize();
        render(fitNow);
      }, 150);
    }
  }

  document.addEventListener("DOMContentLoaded", () => {
    connect();

    const app = document.getElementById("managementApp");
    if (app) {
      new MutationObserver(() => {
        if (!app.classList.contains("hidden")) {
          attachPerBusListeners();
          refresh(true);
        }
      }).observe(app, {
        attributes: true,
        attributeFilter: ["class"]
      });
    }

    window.addEventListener("wimb:management-page", (event) => {
      if (event.detail?.pageId === "homePage") {
        refresh(true);
      }
    });

    window.addEventListener("wimb:data-updated", () => {
      attachPerBusListeners();
      render(false);
    });

    window.addEventListener("storage", (event) => {
      if (event.key === "wimb_management_data_v1") {
        attachPerBusListeners();
        render(false);
      }
    });

    document.getElementById("fitAllBusesBtn")?.addEventListener("click", () => {
      render(true);
    });

    document.getElementById("liveBusChips")?.addEventListener("click", (event) => {
      const btn = event.target.closest("[data-focus-bus]");
      if (!btn || !mapController) return;
      mapController.openBusInfo(btn.dataset.focusBus);
    });

    window.addEventListener("resize", () => mapController?.resize());
  });
})();
