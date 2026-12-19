/* ==========================================================================
   Mini Market Dalas, C.A. — Main Controller, BCV Rate Sync & Router
   ========================================================================== */
window.App = window.App || {};

App.currentView = null;

App.VIEW_META = {
  dashboard: {
    title: "Panel Administrativo",
    subtitle: "Resumen de ventas, pedidos y operación diaria · Mini Market Dalas, C.A.",
  },
  quotes: {
    title: "Cotizaciones",
    subtitle: "Genera presupuestos en USD y Bs. sin descontar inventario y pásalos a pedido con un clic",
  },
  catalog: {
    title: "Nuevo Pedido / Nota de Entrega",
    subtitle: "Registra comprador y método de pago (IVA 16% solo en Bs.), selecciona mercancía y emite el documento",
  },
  inventory: {
    title: "Productos Disponibles / Inventario",
    subtitle: "Gestión de catálogo de repostería y confitería, existencias disponibles y valorización USD/Bs.",
  },
  integration: {
    title: "Reportes y Exportación",
    subtitle: "Descarga tus registros de ventas en Excel o CSV para contabilidad",
  },
};

App.syncBcvRate = async function (forceRefresh = false, showToast = false) {
  try {
    const qs = forceRefresh ? "?refresh=true" : "";
    const res = await App.api.request(`/api/v1/exchange-rate${qs}`, { skipAuthRedirect: true });
    if (res.json && res.json.data) {
      App.bcv.set(res.json.data);
      if (App.quotesModule) App.quotesModule.onRateUpdated();
      if (App.catalogModule) App.catalogModule.onRateUpdated();
      if (App.inventoryModule) App.inventoryModule.onRateUpdated();
      if (showToast) {
        App.toast(`Tasa BCV actualizada: ${App.fmt.bs(App.bcv.rate)} / USD`, "success");
      }
    }
  } catch {
    // Keep existing cached rate silently
  }
};

App.navigate = async function (viewName) {
  const user = App.storage.getUser();
  if (!user) return;

  if (user.role !== "admin" && viewName !== "quotes" && viewName !== "catalog" && viewName !== "inventory") {
    viewName = "catalog";
  }

  this.currentView = viewName;

  ["dashboard", "quotes", "catalog", "inventory", "integration"].forEach((v) => {
    const sec = document.getElementById(`view-${v}`);
    const nav = document.getElementById(`nav-${v}`);
    if (sec) sec.classList.toggle("hidden", v !== viewName);
    if (nav) nav.classList.toggle("active", v === viewName);
  });

  const meta = this.VIEW_META[viewName] || this.VIEW_META.dashboard;
  document.getElementById("topbar-title").textContent = meta.title;
  document.getElementById("topbar-subtitle").textContent = meta.subtitle;

  const quickBtn = document.getElementById("btn-quick-new-order");
  if (quickBtn) {
    quickBtn.classList.toggle("hidden", viewName === "catalog");
  }

  try {
    if (viewName === "dashboard") await App.dashboardModule.load();
    if (viewName === "quotes") await App.quotesModule.load();
    if (viewName === "catalog") await App.catalogModule.load();
    if (viewName === "inventory") await App.inventoryModule.load();
    if (viewName === "integration") await App.integrationModule.load();
  } catch (err) {
    App.toast(err.message, "error");
  }
};

App.enterWorkspace = function (user) {
  document.getElementById("login-view").classList.add("hidden");
  document.getElementById("app-shell").classList.remove("hidden");

  const initials =
    (user.name || "MD")
      .split(/\s+/)
      .filter((w) => w.length > 1)
      .slice(0, 2)
      .map((w) => w[0].toUpperCase())
      .join("") || "MD";
  document.getElementById("user-avatar").textContent = initials;
  document.getElementById("user-name").textContent = user.name;
  document.getElementById("user-role").textContent =
    user.role === "admin" ? "Administrador · Dalas" : "Caja / Ventas · Dalas";

  const isAdmin = user.role === "admin";
  document.getElementById("nav-dashboard").classList.toggle("hidden", !isAdmin);
  document.getElementById("nav-integration").classList.toggle("hidden", !isAdmin);
  document.getElementById("live-indicator").classList.toggle("hidden", !isAdmin);
  document.getElementById("bcv-manual-section").classList.toggle("hidden", !isAdmin);

  App.syncBcvRate(false, false);

  if (App.inventoryModule) {
    App.inventoryModule.refreshBadge();
  }
  if (App.quotesModule) {
    App.quotesModule.refreshBadge();
  }

  if (isAdmin) {
    App.realtime.connect(
      (order) => App.dashboardModule.onRealtimeOrderCreated(order),
      (order) => App.dashboardModule.onRealtimeOrderUpdated(order),
      (payload) => {
        if (App.inventoryModule) App.inventoryModule.onRealtimeStockChanged(payload);
        if (App.catalogModule) App.catalogModule.onRealtimeStockChanged();
        if (App.quotesModule) App.quotesModule.onRealtimeStockChanged();
      },
      (rateData) => {
        App.bcv.set(rateData);
        if (App.quotesModule) App.quotesModule.onRateUpdated();
        if (App.catalogModule) App.catalogModule.onRateUpdated();
        if (App.inventoryModule) App.inventoryModule.onRateUpdated();
        App.toast(`Nueva tasa BCV recibida: ${App.fmt.bs(rateData.rate)} / USD`, "info");
      }
    );
    App.navigate("dashboard");
  } else {
    App.navigate("catalog");
  }
};

App.sessionGuard = {
  AWAY_TIMEOUT_MS: 30000,
  STORAGE_KEY: "dalas_away_since",
  timerId: null,
  initialized: false,

  _clearTimer() {
    if (this.timerId) {
      clearTimeout(this.timerId);
      this.timerId = null;
    }
  },

  markAway() {
    if (!App.storage.getToken()) return;
    if (!localStorage.getItem(this.STORAGE_KEY)) {
      localStorage.setItem(this.STORAGE_KEY, String(Date.now()));
    }
    this._clearTimer();
    this.timerId = setTimeout(() => {
      this.expireIfNeeded(true);
    }, this.AWAY_TIMEOUT_MS);
  },

  hasExpiredAway() {
    const raw = localStorage.getItem(this.STORAGE_KEY);
    if (!raw) return false;
    const awaySince = Number(raw);
    if (!awaySince || Number.isNaN(awaySince)) return false;
    return Date.now() - awaySince >= this.AWAY_TIMEOUT_MS;
  },

  expireIfNeeded(showNotice = true) {
    if (!App.storage.getToken()) {
      this._clearTimer();
      localStorage.removeItem(this.STORAGE_KEY);
      return false;
    }
    if (this.hasExpiredAway()) {
      this._clearTimer();
      App.logout();
      if (showNotice) {
        App.toast("Sesión cerrada automáticamente por seguridad (30s fuera de la página).", "info");
      }
      return true;
    }
    return false;
  },

  onReturn() {
    this._clearTimer();
    if (!App.storage.getToken()) {
      localStorage.removeItem(this.STORAGE_KEY);
      return;
    }
    if (!this.expireIfNeeded(true)) {
      localStorage.removeItem(this.STORAGE_KEY);
    }
  },

  init() {
    if (this.initialized) return;
    this.initialized = true;

    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") {
        this.markAway();
      } else {
        this.onReturn();
      }
    });

    const recordLeave = () => {
      if (App.storage.getToken() && !localStorage.getItem(this.STORAGE_KEY)) {
        localStorage.setItem(this.STORAGE_KEY, String(Date.now()));
      }
    };
    window.addEventListener("pagehide", recordLeave);
    window.addEventListener("beforeunload", recordLeave);
    window.addEventListener("pageshow", () => this.onReturn());
  },
};

App.logout = function () {
  if (App.sessionGuard) App.sessionGuard._clearTimer();
  App.realtime.disconnect();
  App.storage.clear();
  if (App.catalogModule && App.catalogModule.initialized) {
    App.catalogModule.startNewOrder();
  }
  if (App.quotesModule && App.quotesModule.initialized) {
    App.quotesModule.startNewQuote({ silent: true });
  }
  document.getElementById("app-shell").classList.add("hidden");
  document.getElementById("login-view").classList.remove("hidden");
};

document.addEventListener("DOMContentLoaded", async () => {
  // Fetch initial BCV rate
  App.syncBcvRate(false, false);
  App.sessionGuard.init();

  App.authModule.init((user) => {
    App.enterWorkspace(user);
    App.toast(`Bienvenido, ${user.name}.`, "success");
  });

  // Sidebar navigation (resets completed order back to Step 1 on Nuevo Pedido)
  document.querySelectorAll(".nav-item[data-view]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = btn.dataset.view;
      if (target === "catalog" && App.catalogModule && App.catalogModule.confirmedOrder) {
        App.catalogModule.startNewOrder();
      }
      App.navigate(target);
    });
  });

  document.getElementById("btn-quick-new-order").addEventListener("click", () => {
    if (App.catalogModule && App.catalogModule.confirmedOrder) {
      App.catalogModule.startNewOrder();
    }
    App.navigate("catalog");
  });

  // BCV topbar pill & modal controls
  const bcvModal = document.getElementById("bcv-modal-backdrop");
  document.getElementById("btn-open-bcv-modal").addEventListener("click", () => {
    App.bcv.renderIndicator();
    bcvModal.classList.remove("hidden");
  });
  document.getElementById("btn-close-bcv-modal").addEventListener("click", () => bcvModal.classList.add("hidden"));
  bcvModal.addEventListener("click", (e) => {
    if (e.target.id === "bcv-modal-backdrop") bcvModal.classList.add("hidden");
  });
  document.getElementById("btn-refresh-bcv").addEventListener("click", () => App.syncBcvRate(true, true));
  document.getElementById("btn-bcv-sync-now").addEventListener("click", () => App.syncBcvRate(true, true));

  document.getElementById("bcv-manual-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const val = Number(document.getElementById("bcv-manual-input").value);
    if (!val || val <= 0) {
      App.toast("Ingresa una tasa BCV válida mayor a cero.", "error");
      return;
    }
    try {
      const res = await App.api.patch("/api/v1/exchange-rate", { rate: val });
      App.bcv.set(res.data);
      if (App.quotesModule) App.quotesModule.onRateUpdated();
      if (App.catalogModule) App.catalogModule.onRateUpdated();
      if (App.inventoryModule) App.inventoryModule.onRateUpdated();
      document.getElementById("bcv-manual-input").value = "";
      App.toast(`Tasa manual aplicada: ${App.fmt.bs(App.bcv.rate)} / USD`, "success");
    } catch (err) {
      App.toast(err.message, "error");
    }
  });

  document.getElementById("btn-bcv-auto-mode").addEventListener("click", async () => {
    try {
      const res = await App.api.patch("/api/v1/exchange-rate", { mode: "auto" });
      App.bcv.set(res.data);
      if (App.quotesModule) App.quotesModule.onRateUpdated();
      if (App.catalogModule) App.catalogModule.onRateUpdated();
      if (App.inventoryModule) App.inventoryModule.onRateUpdated();
      App.toast(`Sincronización automática BCV restaurada: ${App.fmt.bs(App.bcv.rate)}`, "success");
    } catch (err) {
      App.toast(err.message, "error");
    }
  });

  const handleLogout = () => {
    App.logout();
    App.toast("Sesión cerrada correctamente.");
  };
  document.getElementById("btn-logout").addEventListener("click", handleLogout);
  const mobileLogoutBtn = document.getElementById("btn-mobile-logout");
  if (mobileLogoutBtn) mobileLogoutBtn.addEventListener("click", handleLogout);

  // Restore existing session (unless away / tab closed for >= 30 seconds)
  const token = App.storage.getToken();
  if (token) {
    if (App.sessionGuard.hasExpiredAway()) {
      App.storage.clear();
      App.toast("Por seguridad, inicia sesión nuevamente (pasaron más de 30 segundos fuera de la página).", "info");
    } else {
      localStorage.removeItem(App.sessionGuard.STORAGE_KEY);
      try {
        const res = await App.api.request("/api/v1/auth/me", { skipAuthRedirect: true });
        const user = res.json.data.user;
        if (res.json.data.api_key_preview) {
          localStorage.setItem("dalas_api_key", res.json.data.api_key_preview);
        }
        App.enterWorkspace(user);
      } catch {
        App.storage.clear();
      }
    }
  }
});
