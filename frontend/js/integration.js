/* ==========================================================================
   Reportes y Exportación Excel / CSV
   ========================================================================== */
window.App = window.App || {};

App.integrationModule = {
  initialized: false,

  async load() {
    if (!this.initialized) {
      this._bindEvents();
      this.initialized = true;
    }
  },

  _bindEvents() {
    const xlsxBtn = document.getElementById("btn-int-xlsx");
    const csvBtn = document.getElementById("btn-int-csv");
    if (xlsxBtn) {
      xlsxBtn.addEventListener("click", () => App.api.downloadExport("xlsx"));
    }
    if (csvBtn) {
      csvBtn.addEventListener("click", () => App.api.downloadExport("csv"));
    }
  },
};
