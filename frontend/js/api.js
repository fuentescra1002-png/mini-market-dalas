/* ==========================================================================
   Mini Market Dalas, C.A. — API Client, BCV Rate Helper, Formatters & SSE
   ========================================================================== */
window.App = window.App || {};

App.bcv = {
  rate: 60.0,
  source: "Consultando BCV...",
  mode: "auto",
  updated_at: null,
  live: false,
  set(data) {
    if (!data || !Number(data.rate)) return;
    this.rate = Number(data.rate);
    this.source = data.source || "BCV Oficial";
    this.mode = data.mode || "auto";
    this.updated_at = data.updated_at || null;
    this.live = Boolean(data.live);
    this.renderIndicator();
  },
  renderIndicator() {
    const valEl = document.getElementById("topbar-bcv-value");
    if (valEl) {
      valEl.textContent = `${App.fmt.bs(this.rate)} / $`;
    }
    const modalRate = document.getElementById("bcv-modal-rate-val");
    if (modalRate) {
      const rateExact =
        "Bs. " +
        Number(this.rate || 0).toLocaleString("es-VE", {
          minimumFractionDigits: 4,
          maximumFractionDigits: 4,
        });
      modalRate.textContent = `${rateExact} por 1 USD`;
      document.getElementById("bcv-modal-source").textContent = `Fuente: ${this.source}`;
      document.getElementById("bcv-modal-updated").textContent = `Última actualización: ${App.fmt.dateTime(this.updated_at)}`;
      const autoBtn = document.getElementById("btn-bcv-auto-mode");
      if (autoBtn) autoBtn.classList.toggle("hidden", this.mode !== "manual");
    }
  },
};

App.PAYMENT_RULES = {
  "Pago Móvil": { currency: "VES", taxRate: 0.16, chip: "Bs. · +16% IVA", isBs: true },
  "Punto de Venta": { currency: "VES", taxRate: 0.16, chip: "Bs. · +16% IVA", isBs: true },
  "Efectivo (Bs.)": { currency: "VES", taxRate: 0.16, chip: "Bs. · +16% IVA", isBs: true },
  "Efectivo (USD)": { currency: "USD", taxRate: 0.0, chip: "USD · Sin IVA (0%)", isBs: false },
};

App.storage = {
  getToken() {
    return localStorage.getItem("dalas_token");
  },
  setSession(token, user, apiKey) {
    localStorage.setItem("dalas_token", token);
    localStorage.setItem("dalas_user", JSON.stringify(user));
    if (apiKey) localStorage.setItem("dalas_api_key", apiKey);
    localStorage.removeItem("dalas_away_since");
  },
  getUser() {
    try {
      return JSON.parse(localStorage.getItem("dalas_user") || "null");
    } catch {
      return null;
    }
  },
  getApiKey() {
    return localStorage.getItem("dalas_api_key") || "";
  },
  clear() {
    localStorage.removeItem("dalas_token");
    localStorage.removeItem("dalas_user");
    localStorage.removeItem("dalas_api_key");
    localStorage.removeItem("dalas_away_since");
  },
};

App.fmt = {
  money(amount) {
    const n = Number(amount || 0);
    return "$" + n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  },
  bs(amount) {
    const n = Number(amount || 0);
    return "Bs. " + n.toLocaleString("es-VE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  },
  usdToBs(usdAmount, customRate) {
    const rate = Number(customRate || App.bcv.rate || 0);
    return this.bs(Number(usdAmount || 0) * rate);
  },
  dateTime(iso) {
    if (!iso) return "—";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString("es-VE", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  },
  esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  },
};

App.toast = function (message, type = "info") {
  const container = document.getElementById("toast-container");
  if (!container) return;
  const el = document.createElement("div");
  el.className = `toast toast-${type}`;
  el.innerHTML = `<span>${App.fmt.esc(message)}</span>`;
  container.appendChild(el);
  setTimeout(() => {
    el.style.opacity = "0";
    el.style.transform = "translateY(8px)";
    el.style.transition = "all 0.2s ease";
    setTimeout(() => el.remove(), 220);
  }, 4200);
};

App.api = {
  async request(path, options = {}) {
    const headers = Object.assign({ "Content-Type": "application/json" }, options.headers || {});
    const token = App.storage.getToken();
    if (token && !headers["Authorization"] && !headers["X-API-Key"]) {
      headers["Authorization"] = `Bearer ${token}`;
    }

    const start = performance.now();
    const res = await fetch(path, {
      method: options.method || "GET",
      headers,
      body: options.body ? JSON.stringify(options.body) : undefined,
    });
    const elapsedMs = Math.round(performance.now() - start);
    const json = await res.json().catch(() => ({ status: "error", error: { message: "Respuesta no JSON" } }));

    if (!res.ok) {
      if (res.status === 401 && !options.skipAuthRedirect) {
        App.logout && App.logout();
      }
      const msg = (json.error && json.error.message) || `Error HTTP ${res.status}`;
      const err = new Error(msg);
      err.status = res.status;
      err.payload = json;
      err.elapsedMs = elapsedMs;
      throw err;
    }

    return { json, status: res.status, elapsedMs };
  },

  async get(path) {
    const { json } = await this.request(path);
    return json;
  },

  async post(path, body, options = {}) {
    const { json } = await this.request(path, { method: "POST", body, ...options });
    return json;
  },

  async patch(path, body) {
    const { json } = await this.request(path, { method: "PATCH", body });
    return json;
  },

  async del(path) {
    const { json } = await this.request(path, { method: "DELETE" });
    return json;
  },

  downloadExport(format, filters = {}) {
    const params = new URLSearchParams();
    if (filters.status) params.set("status", filters.status);
    if (filters.date_from) params.set("date_from", filters.date_from);
    if (filters.date_to) params.set("date_to", filters.date_to);
    if (filters.search) params.set("search", filters.search);
    const token = App.storage.getToken();
    if (token) params.set("token", token);
    window.location.href = `/api/v1/export/${format}?${params.toString()}`;
    App.toast(`Descargando archivo ${format.toUpperCase()}...`, "success");
  },
};

App.realtime = {
  es: null,
  connect(onOrderCreated, onOrderUpdated, onInventoryUpdated, onRateUpdated) {
    this.disconnect();
    const token = App.storage.getToken();
    if (!token) return;
    const es = new EventSource(`/api/v1/stream/orders?token=${encodeURIComponent(token)}`);
    const badge = document.getElementById("live-indicator");

    es.addEventListener("connected", () => {
      if (badge) badge.style.opacity = "1";
    });
    es.addEventListener("order.created", (e) => {
      try {
        onOrderCreated && onOrderCreated(JSON.parse(e.data));
      } catch {}
    });
    es.addEventListener("order.updated", (e) => {
      try {
        onOrderUpdated && onOrderUpdated(JSON.parse(e.data));
      } catch {}
    });
    es.addEventListener("inventory.updated", (e) => {
      try {
        onInventoryUpdated && onInventoryUpdated(JSON.parse(e.data));
      } catch {}
    });
    es.addEventListener("rate.updated", (e) => {
      try {
        onRateUpdated && onRateUpdated(JSON.parse(e.data));
      } catch {}
    });
    es.onerror = () => {
      if (badge) badge.style.opacity = "0.55";
    };
    this.es = es;
  },
  disconnect() {
    if (this.es) {
      this.es.close();
      this.es = null;
    }
  },
};
