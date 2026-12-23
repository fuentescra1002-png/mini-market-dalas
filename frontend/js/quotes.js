/* ==========================================================================
   Cotizaciones / Presupuestos · Mini Market Dalas, C.A.
   Crea cotizaciones en USD y Bolívares (tasa BCV + IVA 16% solo en Bs.)
   sin descontar inventario, y transfiere toda la información a Nuevo Pedido
   con un solo clic.
   ========================================================================== */
window.App = window.App || {};

App.quotesModule = {
  STORAGE_KEY: "dalas_quotes_v1",
  products: [],
  categories: [],
  selectedCategory: "Todos",
  searchTerm: "",
  cart: {}, // { productId: quantity }
  initialized: false,

  activeTab: "builder", // "builder" | "history"
  step: 1, // 1: cliente, 2: mercancía, 3: cotización
  paymentMethod: "Pago Móvil",
  validityLabel: "48 horas",
  customer: {
    fullName: "",
    idNumber: "",
    phone: "",
    notes: "",
  },
  activeQuote: null, // Saved quote currently being viewed in Step 3

  // History filters
  historyFilterStatus: "",
  historySearch: "",

  async load() {
    if (!this.initialized) {
      this._bindEvents();
      this.initialized = true;
    }
    await this.refreshProducts();
    this.refreshBadge();
    this._syncTabUI();
    this._syncStepUI();
    this._renderHistory();
  },

  async refreshProducts() {
    const res = await App.api.get("/api/v1/products");
    this.products = res.data || [];
    this.categories = ["Todos", ...((res.meta && res.meta.categories) || [])];
    this._renderCategories();
    this._renderProducts();
    this._renderCheckoutBar();
    if (this.step === 3) {
      this._renderQuoteSheet();
    }
  },

  onRateUpdated() {
    if (!this.initialized) return;
    this._renderProducts();
    this._renderCheckoutBar();
    if (this.step === 3) {
      this._renderQuoteSheet();
    }
  },

  async onRealtimeStockChanged() {
    if (!this.initialized) return;
    try {
      await this.refreshProducts();
    } catch {}
  },

  /* ------------------------------------------------------------------------
     Almacenamiento local resiliente de Cotizaciones
     ------------------------------------------------------------------------ */
  _readStore() {
    try {
      const raw = localStorage.getItem(this.STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  },

  _writeStore(quotes) {
    try {
      localStorage.setItem(this.STORAGE_KEY, JSON.stringify(quotes));
    } catch {
      App.toast("No se pudo guardar la cotización en el navegador.", "error");
    }
    this.refreshBadge();
  },

  _nextQuoteCode(existing) {
    const year = new Date().getFullYear();
    const prefix = `COT-${year}-`;
    let maxNum = 0;
    existing.forEach((q) => {
      if (q.quoteCode && q.quoteCode.startsWith(prefix)) {
        const n = parseInt(q.quoteCode.slice(prefix.length), 10);
        if (!Number.isNaN(n) && n > maxNum) maxNum = n;
      }
    });
    return `${prefix}${String(maxNum + 1).padStart(4, "0")}`;
  },

  getQuotes() {
    return this._readStore();
  },

  getQuoteById(id) {
    return this._readStore().find((q) => String(q.id) === String(id)) || null;
  },

  refreshBadge() {
    const all = this._readStore();
    const activeCount = all.filter((q) => q.status !== "Convertida").length;
    const navBadge = document.getElementById("nav-quotes-badge");
    if (navBadge) {
      navBadge.textContent = String(activeCount);
      navBadge.classList.toggle("hidden", activeCount === 0);
    }
    const histCount = document.getElementById("quotes-tab-history-count");
    if (histCount) {
      histCount.textContent = String(all.length);
    }
  },

  markConverted(quoteId, orderCode) {
    if (!quoteId) return;
    const quotes = this._readStore();
    const idx = quotes.findIndex((q) => String(q.id) === String(quoteId));
    if (idx === -1) return;
    quotes[idx].status = "Convertida";
    quotes[idx].convertedOrderCode = orderCode || "";
    quotes[idx].convertedAt = new Date().toISOString();
    this._writeStore(quotes);
    if (this.activeQuote && String(this.activeQuote.id) === String(quoteId)) {
      this.activeQuote = quotes[idx];
      if (this.initialized && this.step === 3) {
        this._renderQuoteSheet();
      }
    }
    if (this.initialized) {
      this._renderHistory();
    }
  },

  deleteQuote(quoteId) {
    const quotes = this._readStore();
    const next = quotes.filter((q) => String(q.id) !== String(quoteId));
    this._writeStore(next);
    if (this.activeQuote && String(this.activeQuote.id) === String(quoteId)) {
      this.startNewQuote({ silent: true });
    }
    this._renderHistory();
    App.toast("Cotización eliminada.");
  },

  /* ------------------------------------------------------------------------
     Helpers de estado y flujo
     ------------------------------------------------------------------------ */
  _getPaymentRule(methodName) {
    return App.PAYMENT_RULES[methodName || this.paymentMethod] || App.PAYMENT_RULES["Pago Móvil"];
  },

  _hasValidCustomer() {
    return Boolean(
      this.customer.fullName.trim() &&
        this.customer.idNumber.trim() &&
        this.customer.phone.trim()
    );
  },

  _getCartEntries() {
    return Object.entries(this.cart)
      .map(([id, qty]) => ({
        product: this.products.find((p) => String(p.id) === String(id)),
        qty: Number(qty || 0),
      }))
      .filter((e) => e.product && e.qty > 0);
  },

  setTab(tab) {
    this.activeTab = tab === "history" ? "history" : "builder";
    this._syncTabUI();
    if (this.activeTab === "history") {
      this._renderHistory();
    } else {
      this._syncStepUI();
    }
  },

  _syncTabUI() {
    const builderPanel = document.getElementById("quotes-builder-panel");
    const historyPanel = document.getElementById("quotes-history-panel");
    const tabBuilder = document.getElementById("quotes-tab-builder");
    const tabHistory = document.getElementById("quotes-tab-history");
    if (!builderPanel || !historyPanel) return;

    builderPanel.classList.toggle("hidden", this.activeTab !== "builder");
    historyPanel.classList.toggle("hidden", this.activeTab !== "history");
    if (tabBuilder) tabBuilder.classList.toggle("active", this.activeTab === "builder");
    if (tabHistory) tabHistory.classList.toggle("active", this.activeTab === "history");
  },

  startNewQuote(opts = {}) {
    this.activeQuote = null;
    this.cart = {};
    this.customer = { fullName: "", idNumber: "", phone: "", notes: "" };
    this.paymentMethod = "Pago Móvil";
    this.validityLabel = "48 horas";
    this.selectedCategory = "Todos";
    this.searchTerm = "";
    this.step = 1;
    this.activeTab = "builder";

    const form = document.getElementById("quote-customer-form");
    if (form) form.reset();
    const validitySel = document.getElementById("quote-cust-validity");
    if (validitySel) validitySel.value = this.validityLabel;
    const searchInput = document.getElementById("quote-catalog-search");
    if (searchInput) searchInput.value = "";

    this._updatePaymentButtons();
    this._syncTabUI();
    this._renderCategories();
    this._renderProducts();
    this._renderCheckoutBar();
    this._syncStepUI();
    if (!opts.silent) {
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  },

  openSavedQuote(quoteId) {
    const q = this.getQuoteById(quoteId);
    if (!q) {
      App.toast("No se encontró esa cotización.", "error");
      return;
    }
    this.activeQuote = q;
    this.activeTab = "builder";
    this.step = 3;
    this._syncTabUI();
    this._syncStepUI();
    window.scrollTo({ top: 0, behavior: "smooth" });
  },

  goToStep(targetStep) {
    if (this.activeQuote && targetStep !== 3) {
      this.startNewQuote();
      return;
    }
    if (targetStep === 2 && !this._hasValidCustomer()) {
      App.toast("Primero completa los datos del cliente.", "error");
      return;
    }
    if (targetStep === 3) {
      if (!this._hasValidCustomer()) {
        App.toast("Primero completa los datos del cliente.", "error");
        return;
      }
      if (!this.activeQuote && this._getCartEntries().length === 0) {
        App.toast("Agrega al menos un producto para generar la cotización.", "error");
        return;
      }
    }
    this.step = targetStep;
    this._syncStepUI();
    window.scrollTo({ top: 0, behavior: "smooth" });
  },

  /* ------------------------------------------------------------------------
     Eventos del módulo
     ------------------------------------------------------------------------ */
  _bindEvents() {
    // Sub-tabs
    document.getElementById("quotes-tab-builder").addEventListener("click", () => {
      this.setTab("builder");
    });
    document.getElementById("quotes-tab-history").addEventListener("click", () => {
      this.setTab("history");
    });
    document.getElementById("btn-quotes-new-top").addEventListener("click", () => {
      this.startNewQuote();
    });

    // Stepper
    document.querySelectorAll("#quote-stepper .stepper-item").forEach((btn) => {
      btn.addEventListener("click", () => {
        const target = Number(btn.dataset.step);
        if (!btn.disabled) this.goToStep(target);
      });
    });

    // Step 1: Payment method selector
    document.querySelectorAll("#quote-payment-grid [data-quote-payment]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.paymentMethod = btn.dataset.quotePayment;
        this._updatePaymentButtons();
      });
    });

    // Step 1: Submit customer form
    document.getElementById("quote-customer-form").addEventListener("submit", (e) => {
      e.preventDefault();
      const fullName = document.getElementById("quote-cust-fullname").value.trim();
      const idNumber = document.getElementById("quote-cust-id").value.trim();
      const phone = document.getElementById("quote-cust-phone").value.trim();
      const notes = document.getElementById("quote-cust-notes").value.trim();
      const validity = document.getElementById("quote-cust-validity").value || "48 horas";

      if (!fullName) {
        App.toast("Ingresa el nombre y apellido del cliente.", "error");
        return;
      }
      if (!idNumber) {
        App.toast("Ingresa el número de identificación del cliente.", "error");
        return;
      }
      if (!phone) {
        App.toast("Ingresa el número telefónico del cliente.", "error");
        return;
      }

      this.customer = { fullName, idNumber, phone, notes };
      this.validityLabel = validity;
      this.goToStep(2);
    });

    // Step 2 controls
    document.getElementById("quote-catalog-search").addEventListener("input", (e) => {
      this.searchTerm = e.target.value.trim().toLowerCase();
      this._renderProducts();
    });

    document.getElementById("btn-quote-edit-customer").addEventListener("click", () => this.goToStep(1));
    document.getElementById("btn-quote-step2-back").addEventListener("click", () => this.goToStep(1));
    document.getElementById("btn-quote-clear-cart").addEventListener("click", () => {
      this.cart = {};
      this._renderProducts();
      this._renderCheckoutBar();
      this._syncStepUI();
    });
    document.getElementById("btn-goto-quote-sheet").addEventListener("click", () => this.goToStep(3));

    // Step 3 controls
    document.getElementById("quote-sheet-payment-select").addEventListener("change", (e) => {
      if (this.activeQuote) return;
      this.paymentMethod = e.target.value;
      this._updatePaymentButtons();
      this._renderQuoteSheet();
      this._renderCheckoutBar();
    });

    document.getElementById("quote-sheet-validity-select").addEventListener("change", (e) => {
      if (this.activeQuote) return;
      this.validityLabel = e.target.value;
      const s1 = document.getElementById("quote-cust-validity");
      if (s1) s1.value = this.validityLabel;
      this._renderQuoteSheet();
    });

    document.getElementById("btn-quote-sheet-edit-cust").addEventListener("click", () => this.goToStep(1));
    document.getElementById("btn-quote-sheet-back-top").addEventListener("click", () => this.goToStep(2));
    document.getElementById("btn-quote-back-products").addEventListener("click", () => this.goToStep(2));

    document.getElementById("btn-save-quote").addEventListener("click", () => {
      const saved = this._saveCurrentDraft();
      if (saved) {
        App.toast(`Cotización ${saved.quoteCode} guardada (sin descontar inventario).`, "success");
      }
    });

    document.getElementById("btn-draft-convert-order").addEventListener("click", async () => {
      const saved = this._saveCurrentDraft();
      if (saved) {
        await this.convertToOrder(saved);
      }
    });

    document.getElementById("btn-print-quote").addEventListener("click", () => window.print());

    document.getElementById("btn-new-quote-after").addEventListener("click", () => {
      this.startNewQuote();
      App.toast("Listo para crear una nueva cotización.");
    });

    document.getElementById("btn-saved-convert-order").addEventListener("click", async () => {
      if (this.activeQuote) {
        await this.convertToOrder(this.activeQuote);
      }
    });

    // History filters
    document.querySelectorAll("#quotes-status-pills .pill-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.historyFilterStatus = btn.dataset.quoteStatus || "";
        document.querySelectorAll("#quotes-status-pills .pill-btn").forEach((b) => {
          b.classList.toggle("active", b === btn);
        });
        this._renderHistory();
      });
    });

    document.getElementById("quotes-history-search").addEventListener("input", (e) => {
      this.historySearch = e.target.value.trim().toLowerCase();
      this._renderHistory();
    });
  },

  _updatePaymentButtons() {
    document.querySelectorAll("#quote-payment-grid [data-quote-payment]").forEach((btn) => {
      btn.classList.toggle("is-selected", btn.dataset.quotePayment === this.paymentMethod);
    });
    const sheetPay = document.getElementById("quote-sheet-payment-select");
    if (sheetPay) sheetPay.value = this.paymentMethod;
  },

  _syncStepUI() {
    const hasCustomer = this._hasValidCustomer();
    const hasItems = this._getCartEntries().length > 0;
    const isSaved = Boolean(this.activeQuote);

    if (!isSaved) {
      document.getElementById("quote-cust-fullname").value = this.customer.fullName;
      document.getElementById("quote-cust-id").value = this.customer.idNumber;
      document.getElementById("quote-cust-phone").value = this.customer.phone;
      document.getElementById("quote-cust-notes").value = this.customer.notes;
      document.getElementById("quote-cust-validity").value = this.validityLabel;
      this._updatePaymentButtons();
    }

    [1, 2, 3].forEach((n) => {
      const panel = document.getElementById(`quote-step-${n}`);
      if (panel) panel.classList.toggle("hidden", this.step !== n);
    });

    const s1 = document.getElementById("quote-stepper-1");
    const s2 = document.getElementById("quote-stepper-2");
    const s3 = document.getElementById("quote-stepper-3");

    s1.classList.toggle("is-active", this.step === 1);
    s1.classList.toggle("is-done", this.step > 1 || isSaved);
    s1.disabled = false;

    s2.classList.toggle("is-active", this.step === 2);
    s2.classList.toggle("is-done", this.step > 2 || isSaved);
    s2.disabled = isSaved || !hasCustomer;

    s3.classList.toggle("is-active", this.step === 3);
    s3.classList.toggle("is-done", isSaved);
    s3.disabled = !isSaved && (!hasCustomer || !hasItems);

    if (hasCustomer) {
      const initials =
        this.customer.fullName
          .split(/\s+/)
          .filter(Boolean)
          .slice(0, 2)
          .map((w) => w[0].toUpperCase())
          .join("") || "CL";
      document.getElementById("quote-ribbon-avatar").textContent = initials;
      document.getElementById("quote-ribbon-name").textContent = this.customer.fullName;
      document.getElementById("quote-ribbon-meta").textContent =
        `ID: ${this.customer.idNumber} · Tel: ${this.customer.phone}`;

      const rule = this._getPaymentRule();
      const payBadge = document.getElementById("quote-ribbon-payment");
      payBadge.textContent = `${this.paymentMethod} · ${rule.isBs ? "+16% IVA" : "Sin IVA"}`;
      payBadge.className = `payment-tax-chip ${rule.isBs ? "payment-tax-chip--bs" : "payment-tax-chip--usd"}`;
    }

    this._renderCheckoutBar();
    if (this.step === 3) {
      this._renderQuoteSheet();
    }
  },

  /* ------------------------------------------------------------------------
     Paso 2: Catálogo para Cotización (no descuenta stock)
     ------------------------------------------------------------------------ */
  _renderCategories() {
    const el = document.getElementById("quote-catalog-categories");
    if (!el) return;
    el.innerHTML = this.categories
      .map(
        (cat) => `
        <button type="button" class="pill-btn ${cat === this.selectedCategory ? "active" : ""}" data-qcat="${App.fmt.esc(cat)}">
          ${App.fmt.esc(cat)}
        </button>`
      )
      .join("");

    el.querySelectorAll("button").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.selectedCategory = btn.dataset.qcat;
        this._renderCategories();
        this._renderProducts();
      });
    });
  },

  _renderProducts() {
    const grid = document.getElementById("quote-products-grid");
    if (!grid) return;

    if (this.products.length === 0) {
      const user = App.storage.getUser();
      const isAdmin = user && user.role === "admin";
      grid.innerHTML = `
        <div class="card empty-catalog-card" style="grid-column:1/-1;">
          <h3>Aún no hay productos en el catálogo</h3>
          <p>Agrega tus productos de Mini Market Dalas, C.A. con precio en USD para poder cotizarlos y venderlos.</p>
          ${isAdmin ? `<button type="button" class="btn btn-primary" id="btn-quote-empty-add-product">+ Agregar Primer Producto</button>` : ""}
        </div>`;
      const addBtn = document.getElementById("btn-quote-empty-add-product");
      if (addBtn) {
        addBtn.addEventListener("click", () => App.inventoryModule.openProductModal(null));
      }
      return;
    }

    const filtered = this.products
      .filter((p) => {
        const catOk = this.selectedCategory === "Todos" || p.category === this.selectedCategory;
        const term = this.searchTerm;
        const searchOk =
          !term ||
          p.name.toLowerCase().includes(term) ||
          p.sku.toLowerCase().includes(term) ||
          (p.description || "").toLowerCase().includes(term);
        return catOk && searchOk;
      })
      .sort((a, b) => (Number(b.stock) > 0 ? 1 : 0) - (Number(a.stock) > 0 ? 1 : 0));

    if (filtered.length === 0) {
      grid.innerHTML = `<div class="card empty-state" style="grid-column:1/-1;">No se encontraron productos con ese criterio.</div>`;
      return;
    }

    grid.innerHTML = filtered
      .map((p) => {
        const pid = String(p.id);
        const stock = Number(p.stock || 0);
        const outOfStock = stock <= 0;
        const lowStock = stock > 0 && stock <= 10;
        const qty = this.cart[pid] || 0;
        const dotClass = outOfStock ? "stock-dot--empty" : lowStock ? "stock-dot--low" : "";
        return `
        <article class="product-card ${qty > 0 ? "in-cart" : ""} ${outOfStock ? "is-out-of-stock" : ""}">
          <div>
            <div class="product-top">
              <span class="sku-tag">${App.fmt.esc(p.sku)}</span>
              <span class="cat-tag">${App.fmt.esc(p.category)}</span>
            </div>
            <h4 class="product-title">${App.fmt.esc(p.name)}</h4>
            ${p.description ? `<p class="product-desc">${App.fmt.esc(p.description)}</p>` : ""}
          </div>
          <div class="product-footer">
            <div class="tabular">
              <div class="product-price">${App.fmt.money(p.unit_price)}</div>
              <div class="product-price-bs">${App.fmt.usdToBs(p.unit_price)}</div>
              <span class="product-unit">
                <span class="stock-dot ${dotClass}" aria-hidden="true"></span>
                por ${App.fmt.esc(p.unit)} · ${outOfStock ? "Sin stock (0)" : `Disponible: ${stock}`}
              </span>
            </div>
            ${
              qty === 0
                ? `<button type="button" class="btn btn-secondary btn-sm" data-qadd="${App.fmt.esc(pid)}">+ Cotizar</button>`
                : `<div class="qty-control">
                     <button type="button" class="qty-btn" data-qdec="${App.fmt.esc(pid)}" aria-label="Disminuir cantidad">−</button>
                     <span class="qty-val tabular">${qty}</span>
                     <button type="button" class="qty-btn" data-qinc="${App.fmt.esc(pid)}" aria-label="Aumentar cantidad">+</button>
                   </div>`
            }
          </div>
        </article>`;
      })
      .join("");

    grid.querySelectorAll("[data-qadd]").forEach((btn) => {
      btn.addEventListener("click", () => this._updateQty(String(btn.dataset.qadd), 1));
    });
    grid.querySelectorAll("[data-qinc]").forEach((btn) => {
      btn.addEventListener("click", () => this._updateQty(String(btn.dataset.qinc), 1));
    });
    grid.querySelectorAll("[data-qdec]").forEach((btn) => {
      btn.addEventListener("click", () => this._updateQty(String(btn.dataset.qdec), -1));
    });
  },

  _updateQty(productId, delta) {
    const key = String(productId);
    const next = (this.cart[key] || 0) + delta;
    if (next <= 0) {
      delete this.cart[key];
    } else {
      this.cart[key] = next;
    }

    this._renderProducts();
    this._renderCheckoutBar();

    if (this.step === 3) {
      if (this._getCartEntries().length === 0 && !this.activeQuote) {
        App.toast("Agrega al menos un producto para mantener la cotización.");
        this.goToStep(2);
      } else {
        this._renderQuoteSheet();
      }
    } else {
      this._syncStepUI();
    }
  },

  _renderCheckoutBar() {
    const entries = this._getCartEntries();
    const totalUnits = entries.reduce((acc, e) => acc + e.qty, 0);
    const grossTotal = Number(entries.reduce((sum, e) => sum + e.product.unit_price * e.qty, 0).toFixed(2));
    const baseNet = Number((grossTotal / 1.16).toFixed(2));
    const rule = this._getPaymentRule();
    const total = rule.isBs ? grossTotal : baseNet;

    const countEl = document.getElementById("quote-bar-count");
    const totalEl = document.getElementById("quote-bar-total");
    const clearBtn = document.getElementById("btn-quote-clear-cart");
    const gotoBtn = document.getElementById("btn-goto-quote-sheet");
    if (!countEl || !totalEl) return;

    if (entries.length === 0) {
      countEl.textContent = "0 productos en cotización";
      totalEl.textContent = "Agrega mercancía para generar la Cotización (no descuenta stock)";
      clearBtn.classList.add("hidden");
      gotoBtn.disabled = true;
    } else {
      countEl.textContent = `${entries.length} ${entries.length === 1 ? "producto" : "productos"} · ${totalUnits} ${totalUnits === 1 ? "ud." : "uds."}`;
      totalEl.textContent = rule.isBs
        ? `Total estimado (IVA 16% incl.): ${App.fmt.usdToBs(total)} (${App.fmt.money(total)})`
        : `Total estimado (Sin IVA · USD): ${App.fmt.money(total)} (Ref. ${App.fmt.usdToBs(total)})`;
      clearBtn.classList.remove("hidden");
      gotoBtn.disabled = false;
    }
  },

  /* ------------------------------------------------------------------------
     Paso 3: Documento de Cotización + Guardar + Pasar a Pedido
     ------------------------------------------------------------------------ */
  _renderQuoteSheet() {
    const isSaved = Boolean(this.activeQuote);
    const quote = this.activeQuote;

    const activeMethod = isSaved ? quote.paymentMethod : this.paymentMethod;
    const rule = this._getPaymentRule(activeMethod);
    const rate = isSaved ? Number(quote.exchangeRate || App.bcv.rate) : Number(App.bcv.rate);
    const validity = isSaved ? quote.validityLabel || "48 horas" : this.validityLabel;

    document.getElementById("quote-doc-bcv").textContent = `${App.fmt.bs(rate)} / $`;
    document.getElementById("quote-doc-validity").textContent = validity;

    const paySelect = document.getElementById("quote-sheet-payment-select");
    if (paySelect) {
      paySelect.value = activeMethod;
      paySelect.classList.toggle("hidden", isSaved);
    }
    const valSelect = document.getElementById("quote-sheet-validity-select");
    if (valSelect) {
      valSelect.value = validity;
      valSelect.classList.toggle("hidden", isSaved);
    }

    const codeEl = document.getElementById("quote-doc-code");
    const dateEl = document.getElementById("quote-doc-date");
    const statusEl = document.getElementById("quote-doc-status");

    if (isSaved) {
      codeEl.textContent = quote.quoteCode;
      dateEl.textContent = App.fmt.dateTime(quote.createdAt);
      if (quote.status === "Convertida") {
        statusEl.className = "status-badge status-Despachado";
        statusEl.innerHTML = `<span class="status-dot"></span>Convertida · ${App.fmt.esc(quote.convertedOrderCode || "Pedido")}`;
      } else {
        statusEl.className = "status-badge status-Aprobado";
        statusEl.innerHTML = `<span class="status-dot"></span>Cotización Activa`;
      }
    } else {
      codeEl.textContent = "BORRADOR";
      dateEl.textContent = App.fmt.dateTime(new Date().toISOString());
      statusEl.className = "status-badge status-Pendiente";
      statusEl.innerHTML = `<span class="status-dot"></span>Vista previa · Sin guardar`;
    }

    const buyer = isSaved ? quote.customer : this.customer;
    document.getElementById("quote-buyer-name").textContent = buyer.fullName || "—";
    document.getElementById("quote-buyer-id").textContent = buyer.idNumber || "—";
    document.getElementById("quote-buyer-phone").textContent = buyer.phone || "—";
    document.getElementById("quote-buyer-payment").textContent =
      `${activeMethod} (${rule.isBs ? "Bs. · IVA 16% incl." : "USD · Sin IVA"})`;

    const notesWrap = document.getElementById("quote-buyer-notes-wrap");
    if (buyer.notes) {
      document.getElementById("quote-buyer-notes").textContent = buyer.notes;
      notesWrap.classList.remove("hidden");
    } else {
      notesWrap.classList.add("hidden");
    }

    const tbody = document.getElementById("quote-items-body");
    const actionTh = document.querySelector("#quote-sheet .invoice-col-action");
    if (actionTh) actionTh.classList.toggle("hidden", isSaved);

    let subtotal = 0;
    let tax = 0;
    let total = 0;
    let subtotalBs = 0;
    let taxBs = 0;
    let totalBs = 0;

    if (isSaved) {
      const items = quote.items || [];
      tbody.innerHTML = items
        .map(
          (i) => `
          <tr>
            <td><span class="sku-tag">${App.fmt.esc(i.sku)}</span></td>
            <td>
              <strong>${App.fmt.esc(i.productName)}</strong>
              <div class="order-total-sub">por ${App.fmt.esc(i.unit || "Unidad")}</div>
            </td>
            <td class="tabular" style="text-align:center;"><strong>${i.quantity}</strong></td>
            <td class="tabular" style="text-align:right;">
              <div>${App.fmt.money(i.unitPrice)}</div>
              <div class="order-total-sub">${App.fmt.bs(i.unitPrice * rate)}</div>
            </td>
            <td class="tabular" style="text-align:right;">
              <strong>${App.fmt.money(i.lineTotal)}</strong>
              <div class="order-total-sub">${App.fmt.bs(i.lineTotal * rate)}</div>
            </td>
          </tr>`
        )
        .join("");

      subtotal = Number(quote.subtotal || 0);
      tax = Number(quote.taxAmount || 0);
      total = Number(quote.total || 0);
      subtotalBs = subtotal * rate;
      taxBs = tax * rate;
      totalBs = total * rate;
    } else {
      const entries = this._getCartEntries();
      tbody.innerHTML = entries
        .map(({ product, qty }) => {
          const lineTotal = product.unit_price * qty;
          return `
          <tr>
            <td><span class="sku-tag">${App.fmt.esc(product.sku)}</span></td>
            <td>
              <strong>${App.fmt.esc(product.name)}</strong>
              <div class="order-total-sub">${App.fmt.esc(product.category)} · por ${App.fmt.esc(product.unit)}</div>
            </td>
            <td class="tabular" style="text-align:center;">
              <div class="qty-control qty-control--compact no-print">
                <button type="button" class="qty-btn" data-qsheet-dec="${App.fmt.esc(product.id)}" aria-label="Disminuir">−</button>
                <span class="qty-val tabular">${qty}</span>
                <button type="button" class="qty-btn" data-qsheet-inc="${App.fmt.esc(product.id)}" aria-label="Aumentar">+</button>
              </div>
              <span class="print-only">${qty}</span>
            </td>
            <td class="tabular" style="text-align:right;">
              <div>${App.fmt.money(product.unit_price)}</div>
              <div class="order-total-sub">${App.fmt.bs(product.unit_price * rate)}</div>
            </td>
            <td class="tabular" style="text-align:right;">
              <strong>${App.fmt.money(lineTotal)}</strong>
              <div class="order-total-sub">${App.fmt.bs(lineTotal * rate)}</div>
            </td>
            <td class="no-print" style="text-align:right;">
              <button type="button" class="btn btn-ghost btn-xs" data-qsheet-remove="${App.fmt.esc(product.id)}" title="Quitar">✕</button>
            </td>
          </tr>`;
        })
        .join("");

      tbody.querySelectorAll("[data-qsheet-inc]").forEach((btn) => {
        btn.addEventListener("click", () => this._updateQty(String(btn.dataset.qsheetInc), 1));
      });
      tbody.querySelectorAll("[data-qsheet-dec]").forEach((btn) => {
        btn.addEventListener("click", () => this._updateQty(String(btn.dataset.qsheetDec), -1));
      });
      tbody.querySelectorAll("[data-qsheet-remove]").forEach((btn) => {
        btn.addEventListener("click", () => {
          delete this.cart[String(btn.dataset.qsheetRemove)];
          this._renderProducts();
          this._renderCheckoutBar();
          if (this._getCartEntries().length === 0) {
            App.toast("Agrega al menos un producto para mantener la cotización.");
            this.goToStep(2);
          } else {
            this._renderQuoteSheet();
          }
        });
      });

      const grossTotal = Number(entries.reduce((sum, e) => sum + e.product.unit_price * e.qty, 0).toFixed(2));
      const baseNet = Number((grossTotal / 1.16).toFixed(2));
      if (rule.isBs) {
        subtotal = baseNet;
        tax = Number((grossTotal - baseNet).toFixed(2));
        total = grossTotal;
      } else {
        subtotal = baseNet;
        tax = 0;
        total = baseNet;
      }
      subtotalBs = subtotal * rate;
      taxBs = tax * rate;
      totalBs = total * rate;
    }

    document.getElementById("quote-tax-label").textContent = rule.isBs
      ? "IVA (16% incluido · Pago en Bs.)"
      : "IVA (0% · Pago en USD exento)";
    document.getElementById("quote-total-label").textContent = rule.isBs
      ? "Total Cotizado (Bs.)"
      : "Total Cotizado (USD)";

    document.getElementById("quote-subtotal").textContent = rule.isBs ? App.fmt.bs(subtotalBs) : App.fmt.money(subtotal);
    document.getElementById("quote-subtotal-bs").textContent = rule.isBs ? App.fmt.money(subtotal) : App.fmt.bs(subtotalBs);

    document.getElementById("quote-tax").textContent = rule.isBs ? App.fmt.bs(taxBs) : App.fmt.money(tax);
    document.getElementById("quote-tax-bs").textContent = rule.isBs ? App.fmt.money(tax) : App.fmt.bs(taxBs);

    document.getElementById("quote-total").textContent = rule.isBs ? App.fmt.bs(totalBs) : App.fmt.money(total);
    document.getElementById("quote-total-bs").textContent = rule.isBs
      ? `Ref. ${App.fmt.money(total)}`
      : `Ref. ${App.fmt.bs(totalBs)}`;

    document.getElementById("quote-top-edit-actions").classList.toggle("hidden", isSaved);
    document.getElementById("quote-draft-actions").classList.toggle("hidden", isSaved);
    document.getElementById("quote-saved-actions").classList.toggle("hidden", !isSaved);

    const savedBanner = document.getElementById("quote-saved-banner");
    savedBanner.classList.toggle("hidden", !isSaved);
    if (isSaved) {
      const convertBtn = document.getElementById("btn-saved-convert-order");
      if (quote.status === "Convertida") {
        document.getElementById("quote-saved-title").textContent =
          `Cotización ${quote.quoteCode} convertida en pedido ${quote.convertedOrderCode || ""}`;
        document.getElementById("quote-saved-sub").textContent =
          "Esta cotización ya fue convertida en un pedido real. Puedes imprimirla o usarla nuevamente para crear otro pedido.";
        if (convertBtn) convertBtn.textContent = "Usar de nuevo en Pedido →";
      } else {
        document.getElementById("quote-saved-title").textContent =
          `Cotización ${quote.quoteCode} guardada`;
        document.getElementById("quote-saved-sub").textContent =
          "No se ha descontado stock del inventario. Cuando el cliente apruebe, haz clic en «Pasar a Pedido →» sin volver a llenar los datos.";
        if (convertBtn) convertBtn.textContent = "Pasar a Pedido →";
      }
    }
  },

  _saveCurrentDraft() {
    if (this.activeQuote) return this.activeQuote;

    const entries = this._getCartEntries();
    if (!this._hasValidCustomer()) {
      App.toast("Faltan datos obligatorios del cliente.", "error");
      this.goToStep(1);
      return null;
    }
    if (entries.length === 0) {
      App.toast("Selecciona al menos un producto para cotizar.", "error");
      this.goToStep(2);
      return null;
    }

    const rule = this._getPaymentRule();
    const rate = Number(App.bcv.rate || 0);
    const items = entries.map(({ product, qty }) => ({
      productId: String(product.id),
      sku: product.sku,
      productName: product.name,
      category: product.category,
      unit: product.unit || "Unidad",
      unitPrice: Number(product.unit_price || 0),
      quantity: qty,
      lineTotal: Number((product.unit_price * qty).toFixed(2)),
    }));
    const grossTotal = Number(items.reduce((s, i) => s + i.lineTotal, 0).toFixed(2));
    const baseNet = Number((grossTotal / 1.16).toFixed(2));
    const subtotal = baseNet;
    const taxAmount = rule.isBs ? Number((grossTotal - baseNet).toFixed(2)) : 0;
    const total = rule.isBs ? grossTotal : baseNet;

    const existing = this._readStore();
    const quote = {
      id: `q_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      quoteCode: this._nextQuoteCode(existing),
      createdAt: new Date().toISOString(),
      validityLabel: this.validityLabel,
      paymentMethod: this.paymentMethod,
      paymentCurrency: rule.currency,
      exchangeRate: rate,
      customer: { ...this.customer },
      items,
      subtotal,
      taxAmount,
      total,
      totalBs: Number((total * rate).toFixed(2)),
      status: "Activa",
      convertedOrderCode: "",
      convertedAt: null,
    };

    existing.unshift(quote);
    this._writeStore(existing);

    this.activeQuote = quote;
    this.cart = {};
    this._syncStepUI();
    this._renderHistory();
    return quote;
  },

  async convertToOrder(quote) {
    if (!quote) return;
    if (!App.catalogModule || typeof App.catalogModule.loadFromQuote !== "function") {
      App.toast("No se pudo abrir el módulo de Nuevo Pedido.", "error");
      return;
    }
    await App.catalogModule.loadFromQuote(quote);
  },

  /* ------------------------------------------------------------------------
     Tab 2: Historial de Cotizaciones Guardadas
     ------------------------------------------------------------------------ */
  _renderHistory() {
    const tbody = document.getElementById("quotes-history-body");
    if (!tbody) return;

    const all = this._readStore();
    const activeCnt = all.filter((q) => q.status !== "Convertida").length;
    const convCnt = all.filter((q) => q.status === "Convertida").length;

    const cAll = document.getElementById("qcnt-Todas");
    const cAct = document.getElementById("qcnt-Activa");
    const cConv = document.getElementById("qcnt-Convertida");
    if (cAll) cAll.textContent = String(all.length);
    if (cAct) cAct.textContent = String(activeCnt);
    if (cConv) cConv.textContent = String(convCnt);

    const filtered = all.filter((q) => {
      const statusOk =
        !this.historyFilterStatus ||
        (this.historyFilterStatus === "Activa" && q.status !== "Convertida") ||
        (this.historyFilterStatus === "Convertida" && q.status === "Convertida");
      const term = this.historySearch;
      const searchOk =
        !term ||
        (q.quoteCode || "").toLowerCase().includes(term) ||
        (q.customer && q.customer.fullName || "").toLowerCase().includes(term) ||
        (q.customer && q.customer.idNumber || "").toLowerCase().includes(term) ||
        (q.customer && q.customer.phone || "").toLowerCase().includes(term) ||
        (q.paymentMethod || "").toLowerCase().includes(term);
      return statusOk && searchOk;
    });

    if (filtered.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="8" class="empty-state">
            ${
              all.length === 0
                ? "Aún no has guardado cotizaciones. Crea tu primera cotización desde «Nueva Cotización»."
                : "No se encontraron cotizaciones con ese filtro."
            }
          </td>
        </tr>`;
      return;
    }

    tbody.innerHTML = filtered
      .map((q) => {
        const rule = this._getPaymentRule(q.paymentMethod);
        const rate = Number(q.exchangeRate || App.bcv.rate || 0);
        const totalBs = Number(q.total || 0) * rate;
        const itemCount = (q.items || []).reduce((s, i) => s + Number(i.quantity || 0), 0);
        const isConverted = q.status === "Convertida";
        return `
        <tr>
          <td>
            <div class="order-code-cell mono">${App.fmt.esc(q.quoteCode)}</div>
            <div class="order-source-sub">Validez: ${App.fmt.esc(q.validityLabel || "48 horas")}</div>
          </td>
          <td class="tabular">${App.fmt.dateTime(q.createdAt)}</td>
          <td>
            <div class="company-cell">
              <strong>${App.fmt.esc(q.customer.fullName)}</strong>
              <span>${App.fmt.esc(q.customer.idNumber)} · ${App.fmt.esc(q.customer.phone)}</span>
            </div>
          </td>
          <td>
            <span class="payment-tax-chip ${rule.isBs ? "payment-tax-chip--bs" : "payment-tax-chip--usd"}">
              ${App.fmt.esc(q.paymentMethod)}
            </span>
          </td>
          <td class="tabular">${itemCount} ${itemCount === 1 ? "ud." : "uds."}</td>
          <td class="tabular">
            <div class="order-total-main">${rule.isBs ? App.fmt.bs(totalBs) : App.fmt.money(q.total)}</div>
            <div class="order-total-sub">${rule.isBs ? App.fmt.money(q.total) : App.fmt.bs(totalBs)}</div>
          </td>
          <td>
            ${
              isConverted
                ? `<span class="status-badge status-Despachado"><span class="status-dot"></span>Convertida${q.convertedOrderCode ? ` · ${App.fmt.esc(q.convertedOrderCode)}` : ""}</span>`
                : `<span class="status-badge status-Aprobado"><span class="status-dot"></span>Activa</span>`
            }
          </td>
          <td style="text-align:right; white-space:nowrap;">
            <div class="quote-row-actions">
              <button type="button" class="btn btn-secondary btn-xs" data-qview="${App.fmt.esc(q.id)}">Ver</button>
              <button type="button" class="btn btn-primary btn-xs" data-qconvert="${App.fmt.esc(q.id)}">Pasar a Pedido →</button>
              <button type="button" class="btn btn-ghost btn-xs" data-qdel="${App.fmt.esc(q.id)}" title="Eliminar cotización">✕</button>
            </div>
          </td>
        </tr>`;
      })
      .join("");

    tbody.querySelectorAll("[data-qview]").forEach((btn) => {
      btn.addEventListener("click", () => this.openSavedQuote(btn.dataset.qview));
    });
    tbody.querySelectorAll("[data-qconvert]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const q = this.getQuoteById(btn.dataset.qconvert);
        if (q) await this.convertToOrder(q);
      });
    });
    tbody.querySelectorAll("[data-qdel]").forEach((btn) => {
      btn.addEventListener("click", () => this.deleteQuote(btn.dataset.qdel));
    });
  },
};
