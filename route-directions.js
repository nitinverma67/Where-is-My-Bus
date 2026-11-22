/* Road-following route geometry shared by all portals.
   Uses the public OSRM routing service; the original stop coordinates remain
   untouched in data.js and Firebase. Results are cached for this page session. */
(function () {
  "use strict";

  var cache = new Map();

  function fetchOsrm(latLngPath) {
    if (!Array.isArray(latLngPath) || latLngPath.length < 2) {
      return Promise.resolve({ path: latLngPath || [], distanceMeters: 0, durationSeconds: 0 });
    }

    var key = latLngPath
      .map(function (p) {
        return Number(p[0]).toFixed(5) + "," + Number(p[1]).toFixed(5);
      })
      .join(";");

    if (cache.has(key)) {
      return cache.get(key);
    }

    var coordinates = latLngPath
      .map(function (p) {
        return Number(p[1]) + "," + Number(p[0]);
      })
      .join(";");

    var request = fetch(
      "https://router.project-osrm.org/route/v1/driving/" +
        coordinates +
        "?overview=full&geometries=geojson&steps=false"
    )
      .then(function (response) {
        if (!response.ok) {
          throw new Error("Routing service returned " + response.status);
        }
        return response.json();
      })
      .then(function (data) {
        var route = data && data.routes && data.routes[0];
        var points = route && route.geometry && route.geometry.coordinates;

        if (!Array.isArray(points) || !points.length) {
          throw new Error("No road route found");
        }
        return {
          path: points.map(function (coord) {
            return [coord[1], coord[0]];
          }),
          distanceMeters: Number(route.distance || 0),
          durationSeconds: Number(route.duration || 0)
        };
      })
      .catch(function (error) {
        cache.delete(key);
        throw error;
      });

    cache.set(key, request);
    return request;
  }

  window.WIMBRoadRoute = async function (latLngPath) {
    try {
      var res = await fetchOsrm(latLngPath);
      return res.path;
    } catch (error) {
      console.warn(
        "[WIMB map] Road routing unavailable; displaying the direct stop path.",
        error
      );
      return latLngPath || [];
    }
  };

  window.WIMBRoadRouteWithMetrics = async function (latLngPath) {
    try {
      return await fetchOsrm(latLngPath);
    } catch (_) {
      return { path: latLngPath || [], distanceMeters: 0, durationSeconds: 0 };
    }
  };
})();
