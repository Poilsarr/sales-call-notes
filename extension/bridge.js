/**
 * Gauge Extension - Web Bridge Content Script
 * Runs on https://www.havegauge.in/* and the supported local dev origins.
 *
 * Facilitates zero-friction auth synchronization between the web app
 * (Clerk session) and the Chrome Extension background service worker.
 */

(function () {
  "use strict";

  function handleSyncPayload(detail) {
    if (!detail) return;
    try {
      if (typeof chrome !== "undefined" && chrome.runtime?.sendMessage) {
        chrome.runtime.sendMessage({
          type: "AUTH_SYNC",
          apiKey: detail.apiKey,
          plan: detail.plan,
          user: detail.user,
          appOrigin: window.location.origin,
        });
      }
    } catch (e) {
      // Extension context invalidated or not loaded
    }
  }

  // Listen for custom events dispatched by the web app (e.g. /extension/connect)
  window.addEventListener("gauge:extension-sync", function (event) {
    handleSyncPayload(event.detail);
  });

  // Also listen for postMessage cross-world dispatches
  window.addEventListener("message", function (event) {
    if (event.data && event.data.type === "gauge:extension-sync") {
      handleSyncPayload(event.data);
    }
  });

  // A page can only request captions for its own signed-in account and URL.
  var snapshotPending = false;
  window.addEventListener("message", async function (event) {
    if (event.source !== window || event.origin !== window.location.origin ||
        event.data?.type !== "gauge:extension-live-request" || snapshotPending) return;

    var url = new URL(window.location.href);
    var sessionId = url.searchParams.get("liveSessionId");
    if (url.pathname !== "/app/record" || url.searchParams.get("source") !== "extension" ||
        !sessionId || sessionId !== event.data.sessionId || typeof chrome === "undefined" ||
        !chrome.runtime?.sendMessage) return;

    snapshotPending = true;
    var snapshot = { state: "unavailable" };
    try {
      var response = await fetch("/api/v1/keys/exchange", { cache: "no-store" });
      var session = response.ok ? await response.json() : null;
      if (session?.authenticated === true && typeof session.user?.id === "string" && session.user.id) {
        snapshot = await new Promise(function (resolve) {
          chrome.runtime.sendMessage({
            type: "GET_EXTENSION_LIVE_SNAPSHOT",
            sessionId: sessionId,
            userId: session.user.id,
          }, function (result) {
            void chrome.runtime.lastError;
            resolve(result || { state: "unavailable" });
          });
        });
      }
    } catch (e) {
      // Navigation or sign-out may invalidate the extension or web session.
    } finally {
      snapshotPending = false;
      if (window.location.href === url.href) {
        window.postMessage({
          type: "gauge:extension-live-snapshot",
          sessionId: sessionId,
          snapshot: snapshot,
        }, url.origin);
      }
    }
  });

  // Check stored auth token in localStorage if available
  try {
    var saved = localStorage.getItem("gauge_extension_auth");
    if (saved) {
      var parsed = JSON.parse(saved);
      if (parsed && typeof chrome !== "undefined" && chrome.runtime?.sendMessage) {
        chrome.runtime.sendMessage({
          type: "AUTH_SYNC",
          apiKey: parsed.apiKey,
          plan: parsed.plan,
          user: parsed.user,
          appOrigin: window.location.origin,
        });
      }
    }
  } catch (e) {}

  // Proactively check session via same-origin GET
  if (typeof chrome !== "undefined" && chrome.runtime?.sendMessage) {
    fetch("/api/v1/keys/exchange", { method: "GET" })
      .then(function (res) {
        if (!res.ok) return null;
        return res.json();
      })
      .then(function (data) {
        if (data && data.authenticated && data.user) {
          // Immediately sync current plan tier and user profile to extension
          chrome.runtime.sendMessage({
            type: "AUTH_SYNC",
            plan: data.plan || "free",
            user: data.user,
            appOrigin: window.location.origin,
          });

          // Also request key mint so offscreen/background has credentials
          fetch("/api/v1/keys/exchange", { method: "POST" })
            .then(function (r) {
              return r.ok ? r.json() : null;
            })
            .then(function (keyData) {
              if (keyData && keyData.raw) {
                chrome.runtime.sendMessage({
                  type: "AUTH_SYNC",
                  apiKey: keyData.raw,
                  plan: keyData.plan || data.plan || "free",
                  user: keyData.user || data.user,
                  appOrigin: window.location.origin,
                });
              }
            })
            .catch(function () {});
        }
      })
      .catch(function () {});
  }
})();
