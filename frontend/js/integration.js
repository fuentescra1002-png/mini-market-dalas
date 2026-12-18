/* ==========================================================================
   Reportes, Exportación Excel/CSV y Consola API REST
   ========================================================================== */
window.App = window.App || {};

App.integrationModule = {
  initialized: false,
  apiKey: "",

  endpoints: [
    { method: "GET", path: "/api/v1/exchange-rate", summary: "Tasa oficial BCV USD/Bs. vigente" },
    { method: "GET", path: "/api/v1/inventory", summary: "Productos disponibles (stock > 0) y KPIs USD/Bs." },
    { method: "GET", path: "/api/v1/orders", summary: "Listar pedidos con totales USD/Bs. y método de pago" },
    { method: "GET", path: "/api/v1/metrics", summary: "Indicadores financieros y operativos" },
    { method: "GET", path: "/api/v1/health", summary: "Estado del servicio y conexión de base de datos" },
  ],

  async load() {
    if (!this.initialized) {
      this._bindEvents();
      this._renderEndpoints();
      this.initialized = true;
    }
    const res = await App.api.get("/api/v1/integrations/webhooks");
    this.apiKey = res.data.api_key || App.storage.getApiKey();
    document.getElementById("erp-api-key").textContent = this.apiKey;
    await this.testEndpoint(this.endpoints[0], 0);
  },

  _bindEvents() {
    document.getElementById("btn-copy-apikey").addEventListener("click", () => {
      navigator.clipboard.writeText(this.apiKey);
      App.toast("API Key copiada al portapapeles.", "success");
    });

    document.getElementById("btn-copy-curl").addEventListener("click", () => {
      const cmd = document.getElementById("console-curl-cmd").textContent;
      navigator.clipboard.writeText(cmd);
      App.toast("Comando cURL copiado.", "success");
    });

    document.getElementById("btn-int-xlsx").addEventListener("click", () => App.api.downloadExport("xlsx"));
    document.getElementById("btn-int-csv").addEventListener("click", () => App.api.downloadExport("csv"));
  },

  _renderEndpoints() {
    const list = document.getElementById("api-endpoints-list");
    list.innerHTML = this.endpoints
      .map(
        (ep, idx) => `
        <div class="endpoint-row" data-ep-row="${idx}">
          <div class="endpoint-left">
            <span class="method-badge method-${ep.method}">${ep.method}</span>
            <div style="min-width:0;">
              <div class="endpoint-path">${App.fmt.esc(ep.path)}</div>
              <div class="endpoint-summary">${App.fmt.esc(ep.summary)}</div>
            </div>
          </div>
          <button class="btn btn-secondary btn-xs" data-ep-idx="${idx}">Probar</button>
        </div>`
      )
      .join("");

    list.querySelectorAll("[data-ep-idx]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = Number(btn.dataset.epIdx);
        const ep = this.endpoints[idx];
        if (ep) this.testEndpoint(ep, idx);
      });
    });
  },

  async testEndpoint(ep, activeIdx = 0) {
    document.querySelectorAll("[data-ep-row]").forEach((row) => {
      row.classList.toggle("is-active", Number(row.dataset.epRow) === activeIdx);
    });
    const origin = window.location.origin;
    document.getElementById("console-curl-cmd").textContent = `curl -H "X-API-Key: ${this.apiKey}" "${origin}${ep.path}"`;
    document.getElementById("console-endpoint-label").textContent = `${ep.method} ${ep.path}`;
    const statusEl = document.getElementById("console-status-label");
    statusEl.textContent = "Consultando...";
    statusEl.className = "console-status-pill";

    try {
      const { json, status, elapsedMs } = await App.api.request(ep.path, {
        headers: { "X-API-Key": this.apiKey },
      });
      statusEl.textContent = `HTTP ${status} · ${elapsedMs} ms`;
      statusEl.className = "console-status-pill is-ok";
      document.getElementById("console-json-output").textContent = JSON.stringify(json, null, 2);
    } catch (err) {
      statusEl.textContent = `HTTP ${err.status || 500}`;
      statusEl.className = "console-status-pill is-err";
      document.getElementById("console-json-output").textContent = JSON.stringify(
        err.payload || { error: err.message },
        null,
        2
      );
    }
  },
};
