/* ==========================================================================
   Nuevo Pedido · 1. Cliente & Pago → 2. Mercancía → 3. Nota de Entrega / Factura
   Regla fiscal: IVA 16% aplica SOLO si el pago es en Bolívares (VES); 0% en USD.
   ========================================================================== */
window.App = window.App || {};

App.catalogModule = {
  products: [],
  categories: [],
  selectedCategory: "Todos",
  searchTerm: "",
  cart: {}, // { productId: quantity }
  initialized: false,

  step: 1,
  docType: "Nota de Entrega", // "Nota de Entrega" | "Factura"
  paymentMethod: "Pago Móvil", // "Pago Móvil" | "Punto de Venta" | "Efectivo (Bs.)" | "Efectivo (USD)"
  customer: {
    fullName: "",
    idNumber: "",
    phone: "",
    notes: "",
  },
  confirmedOrder: null,
  sourceQuoteId: null,
  sourceQuoteCode: null,

  async load() {
    if (!this.initialized) {
      this._bindEvents();
      this.initialized = true;
    }
    if (this.confirmedOrder) {
      this.startNewOrder();
    }
    await this.refreshProducts();
    this._syncStepUI();
  },

  async refreshProducts() {
    const res = await App.api.get("/api/v1/products");
    this.products = res.data || [];
    this.categories = ["Todos", ...((res.meta && res.meta.categories) || [])];
    this._sanitizeCartAgainstStock();
    this._renderCategories();
    this._renderProducts();
    this._renderCheckoutBar();
    if (this.step === 3) {
      this._renderInvoice();
    }
  },

  onRateUpdated() {
    if (!this.initialized) return;
    this._renderProducts();
    this._renderCheckoutBar();
    if (this.step === 3) {
      this._renderInvoice();
    }
  },

  _getPaymentRule(methodName) {
    return App.PAYMENT_RULES[methodName || this.paymentMethod] || App.PAYMENT_RULES["Pago Móvil"];
  },

  _sanitizeCartAgainstStock() {
    Object.keys(this.cart).forEach((pid) => {
      const prod = this.products.find((p) => String(p.id) === String(pid));
      const available = prod ? Number(prod.stock || 0) : 0;
      if (!prod || available <= 0) {
        delete this.cart[pid];
      } else if (this.cart[pid] > available) {
        this.cart[pid] = available;
      }
    });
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

  startNewOrder() {
    this.confirmedOrder = null;
    this.sourceQuoteId = null;
    this.sourceQuoteCode = null;
    this.cart = {};
    this.customer = { fullName: "", idNumber: "", phone: "", notes: "" };
    this.docType = "Nota de Entrega";
    this.paymentMethod = "Pago Móvil";
    this.selectedCategory = "Todos";
    this.searchTerm = "";
    this.step = 1;
    const form = document.getElementById("customer-step-form");
    if (form) form.reset();
    const searchInput = document.getElementById("catalog-search");
    if (searchInput) searchInput.value = "";
    this._updatePaymentButtons();
    this._updateDocTypeButtons();
    this._renderCategories();
    this._renderProducts();
    this._renderCheckoutBar();
    this._syncStepUI();
    window.scrollTo({ top: 0, behavior: "smooth" });
  },

  async loadFromQuote(quote) {
    if (!quote) return;
    if (!this.initialized) {
      this._bindEvents();
      this.initialized = true;
    }

    // Fetch latest products so we validate live stock accurately
    const res = await App.api.get("/api/v1/products");
    this.products = res.data || [];
    this.categories = ["Todos", ...((res.meta && res.meta.categories) || [])];

    this.confirmedOrder = null;
    this.sourceQuoteId = quote.id || null;
    this.sourceQuoteCode = quote.quoteCode || null;
    this.docType = "Nota de Entrega";
    this.paymentMethod =
      App.PAYMENT_RULES[quote.paymentMethod] ? quote.paymentMethod : "Pago Móvil";
    this.customer = {
      fullName: (quote.customer && quote.customer.fullName) || "",
      idNumber: (quote.customer && quote.customer.idNumber) || "",
      phone: (quote.customer && quote.customer.phone) || "",
      notes: (quote.customer && quote.customer.notes) || "",
    };

    const nextCart = {};
    const warnings = [];
    (quote.items || []).forEach((item) => {
      const prod = this.products.find(
        (p) => String(p.id) === String(item.productId) || (item.sku && p.sku === item.sku)
      );
      const qty = Number(item.quantity || 0);
      if (!prod) {
        warnings.push(`${item.productName || "Producto"} ya no existe en inventario.`);
        return;
      }
      const stock = Number(prod.stock || 0);
      if (stock <= 0) {
        warnings.push(`${prod.name} está agotado actualmente.`);
        return;
      }
      if (qty > stock) {
        nextCart[String(prod.id)] = stock;
        warnings.push(`${prod.name}: ajustado a stock disponible (${stock} uds.).`);
      } else if (qty > 0) {
        nextCart[String(prod.id)] = qty;
      }
    });

    this.cart = nextCart;
    const hasItems = this._getCartEntries().length > 0;
    this.step = this._hasValidCustomer() ? (hasItems ? 3 : 2) : 1;

    await App.navigate("catalog");
    if (warnings.length > 0) {
      App.toast(warnings[0], "error");
    } else {
      App.toast(
        `Cotización ${this.sourceQuoteCode || ""} cargada en Nuevo Pedido. Revisa y confirma.`,
        "success"
      );
    }
  },

  async addToCartAndOpen(productId) {
    if (this.confirmedOrder) {
      this.startNewOrder();
    }
    const key = String(productId);
    const prod = this.products.find((p) => String(p.id) === key);
    const nextQty = (this.cart[key] || 0) + 1;
    if (prod && nextQty > Number(prod.stock || 0)) {
      App.toast(`Stock máximo disponible alcanzado para ${prod.name} (${prod.stock} uds.).`, "error");
    } else {
      this.cart[key] = nextQty;
    }

    this.step = this._hasValidCustomer() ? 2 : 1;
    await App.navigate("catalog");
  },

  async onRealtimeStockChanged() {
    if (!this.initialized) return;
    try {
      await this.refreshProducts();
    } catch {}
  },

  goToStep(targetStep) {
    if (this.confirmedOrder && targetStep !== 3) {
      this.startNewOrder();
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
      if (!this.confirmedOrder && this._getCartEntries().length === 0) {
        App.toast("Agrega al menos un producto para ver la Nota de Entrega o Factura.", "error");
        return;
      }
    }
    this.step = targetStep;
    this._syncStepUI();
    window.scrollTo({ top: 0, behavior: "smooth" });
  },

  _bindEvents() {
    document.querySelectorAll(".order-stepper .stepper-item").forEach((btn) => {
      btn.addEventListener("click", () => {
        const target = Number(btn.dataset.step);
        if (!btn.disabled) this.goToStep(target);
      });
    });

    // Step 1: Payment method cards
    document.querySelectorAll("#step1-payment-grid [data-payment-method]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.paymentMethod = btn.dataset.paymentMethod;
        this._updatePaymentButtons();
      });
    });

    // Step 1: Submit customer data -> Step 2
    document.getElementById("customer-step-form").addEventListener("submit", (e) => {
      e.preventDefault();
      const fullName = document.getElementById("cust-fullname").value.trim();
      const idNumber = document.getElementById("cust-id-number").value.trim();
      const phone = document.getElementById("cust-phone").value.trim();
      const notes = document.getElementById("cust-notes").value.trim();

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
      this.goToStep(2);
    });

    // Step 2 controls
    document.getElementById("catalog-search").addEventListener("input", (e) => {
      this.searchTerm = e.target.value.trim().toLowerCase();
      this._renderProducts();
    });

    document.getElementById("btn-edit-customer").addEventListener("click", () => this.goToStep(1));
    document.getElementById("btn-step2-back").addEventListener("click", () => this.goToStep(1));

    document.getElementById("btn-clear-cart").addEventListener("click", () => {
      this.cart = {};
      this._renderProducts();
      this._renderCheckoutBar();
      this._syncStepUI();
    });

    document.getElementById("btn-goto-invoice").addEventListener("click", () => this.goToStep(3));

    // Step 3 controls
    document.querySelectorAll("[data-doc-type]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.docType = btn.dataset.docType === "Factura" ? "Factura" : "Nota de Entrega";
        this._updateDocTypeButtons();
        this._renderInvoice();
      });
    });

    document.getElementById("inv-payment-select").addEventListener("change", (e) => {
      if (this.confirmedOrder) return;
      this.paymentMethod = e.target.value;
      this._updatePaymentButtons();
      this._renderInvoice();
      this._renderCheckoutBar();
    });

    document.getElementById("btn-inv-edit-customer").addEventListener("click", () => this.goToStep(1));
    document.getElementById("btn-inv-back-top").addEventListener("click", () => this.goToStep(2));
    document.getElementById("btn-inv-back-products").addEventListener("click", () => this.goToStep(2));

    document.getElementById("btn-submit-order").addEventListener("click", () => this._confirmOrder());
    document.getElementById("btn-print-invoice").addEventListener("click", () => window.print());
    document.getElementById("btn-new-order-flow").addEventListener("click", () => {
      this.startNewOrder();
      App.toast("Listo para registrar un nuevo pedido.");
    });
    document.getElementById("btn-invoice-goto-dashboard").addEventListener("click", () => {
      this.startNewOrder();
      App.navigate("dashboard");
    });
  },

  _updatePaymentButtons() {
    document.querySelectorAll("#step1-payment-grid [data-payment-method]").forEach((btn) => {
      btn.classList.toggle("is-selected", btn.dataset.paymentMethod === this.paymentMethod);
    });
    const invSelect = document.getElementById("inv-payment-select");
    if (invSelect) invSelect.value = this.paymentMethod;
  },

  _updateDocTypeButtons() {
    document.querySelectorAll("[data-doc-type]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.docType === this.docType);
    });
  },

  _syncStepUI() {
    const hasCustomer = this._hasValidCustomer();
    const hasItems = this._getCartEntries().length > 0;
    const isConfirmed = Boolean(this.confirmedOrder);

    document.getElementById("cust-fullname").value = this.customer.fullName;
    document.getElementById("cust-id-number").value = this.customer.idNumber;
    document.getElementById("cust-phone").value = this.customer.phone;
    document.getElementById("cust-notes").value = this.customer.notes;
    this._updatePaymentButtons();

    const preBanner = document.getElementById("step1-preselected-banner");
    const entries = this._getCartEntries();
    if (this.step === 1 && entries.length > 0 && !isConfirmed) {
      const units = entries.reduce((sum, e) => sum + e.qty, 0);
      document.getElementById("step1-preselected-text").textContent =
        `Tienes ${units} ${units === 1 ? "unidad preseleccionada" : "unidades preseleccionadas"} listas. Completa los datos del cliente para continuar.`;
      preBanner.classList.remove("hidden");
    } else {
      preBanner.classList.add("hidden");
    }

    [1, 2, 3].forEach((n) => {
      const panel = document.getElementById(`order-step-${n}`);
      if (panel) panel.classList.toggle("hidden", this.step !== n);
    });

    const s1 = document.getElementById("stepper-1");
    const s2 = document.getElementById("stepper-2");
    const s3 = document.getElementById("stepper-3");

    s1.classList.toggle("is-active", this.step === 1);
    s1.classList.toggle("is-done", this.step > 1 || isConfirmed);
    s1.disabled = false;

    s2.classList.toggle("is-active", this.step === 2);
    s2.classList.toggle("is-done", this.step > 2 || isConfirmed);
    s2.disabled = isConfirmed || !hasCustomer;

    s3.classList.toggle("is-active", this.step === 3);
    s3.classList.toggle("is-done", isConfirmed);
    s3.disabled = !isConfirmed && (!hasCustomer || !hasItems);

    if (hasCustomer) {
      const initials =
        this.customer.fullName
          .split(/\s+/)
          .filter(Boolean)
          .slice(0, 2)
          .map((w) => w[0].toUpperCase())
          .join("") || "CL";
      document.getElementById("ribbon-cust-avatar").textContent = initials;
      document.getElementById("ribbon-cust-name").textContent = this.customer.fullName;
      document.getElementById("ribbon-cust-meta").textContent =
        `ID: ${this.customer.idNumber} · Tel: ${this.customer.phone}`;

      const rule = this._getPaymentRule();
      const payBadge = document.getElementById("ribbon-payment-badge");
      payBadge.textContent = `${this.paymentMethod} · ${rule.isBs ? "+16% IVA" : "Sin IVA"}`;
      payBadge.className = `payment-tax-chip ${rule.isBs ? "payment-tax-chip--bs" : "payment-tax-chip--usd"}`;
    }

    this._renderCheckoutBar();
    if (this.step === 3) {
      this._renderInvoice();
    }
  },

  _renderCategories() {
    const el = document.getElementById("catalog-categories");
    if (!el) return;
    el.innerHTML = this.categories
      .map(
        (cat) => `
        <button type="button" class="pill-btn ${cat === this.selectedCategory ? "active" : ""}" data-cat="${App.fmt.esc(cat)}">
          ${App.fmt.esc(cat)}
        </button>`
      )
      .join("");

    el.querySelectorAll("button").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.selectedCategory = btn.dataset.cat;
        this._renderCategories();
        this._renderProducts();
      });
    });
  },

  _renderProducts() {
    const grid = document.getElementById("products-grid");
    if (!grid) return;

    if (this.products.length === 0) {
      const user = App.storage.getUser();
      const isAdmin = user && user.role === "admin";
      grid.innerHTML = `
        <div class="card empty-catalog-card" style="grid-column:1/-1;">
          <h3>Tu catálogo está listo para comenzar</h3>
          <p>Aún no has cargado productos de Mini Market Dalas, C.A. Agrega tu primer producto con precio en USD y stock inicial para empezar a vender.</p>
          ${isAdmin ? `<button type="button" class="btn btn-primary" id="btn-empty-add-product">+ Agregar Primer Producto</button>` : ""}
        </div>`;
      const addBtn = document.getElementById("btn-empty-add-product");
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
        const qty = outOfStock ? 0 : this.cart[pid] || 0;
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
                por ${App.fmt.esc(p.unit)} · ${outOfStock ? "Agotado (0)" : `Stock: ${stock}`}
              </span>
            </div>
            ${
              outOfStock
                ? `<button type="button" class="btn btn-secondary btn-sm" disabled>Sin stock</button>`
                : qty === 0
                  ? `<button type="button" class="btn btn-secondary btn-sm" data-add="${App.fmt.esc(pid)}">+ Agregar</button>`
                  : `<div class="qty-control">
                       <button type="button" class="qty-btn" data-dec="${App.fmt.esc(pid)}" aria-label="Disminuir cantidad">−</button>
                       <span class="qty-val tabular">${qty}</span>
                       <button type="button" class="qty-btn" data-inc="${App.fmt.esc(pid)}" aria-label="Aumentar cantidad" ${qty >= stock ? "disabled" : ""}>+</button>
                     </div>`
            }
          </div>
        </article>`;
      })
      .join("");

    grid.querySelectorAll("[data-add]").forEach((btn) => {
      btn.addEventListener("click", () => this._updateQty(String(btn.dataset.add), 1));
    });
    grid.querySelectorAll("[data-inc]").forEach((btn) => {
      btn.addEventListener("click", () => this._updateQty(String(btn.dataset.inc), 1));
    });
    grid.querySelectorAll("[data-dec]").forEach((btn) => {
      btn.addEventListener("click", () => this._updateQty(String(btn.dataset.dec), -1));
    });
  },

  _updateQty(productId, delta) {
    const key = String(productId);
    const prod = this.products.find((p) => String(p.id) === key);
    const maxStock = prod ? Number(prod.stock || 0) : 0;

    if (delta > 0 && maxStock <= 0) {
      App.toast("Este producto está agotado.", "error");
      return;
    }

    const next = (this.cart[key] || 0) + delta;
    if (next <= 0) {
      delete this.cart[key];
    } else if (next > maxStock) {
      this.cart[key] = maxStock;
      App.toast(`Stock máximo disponible alcanzado (${maxStock} uds.).`, "error");
    } else {
      this.cart[key] = next;
    }

    this._renderProducts();
    this._renderCheckoutBar();

    if (this.step === 3) {
      if (this._getCartEntries().length === 0 && !this.confirmedOrder) {
        App.toast("Agrega al menos un producto para mantener el documento.");
        this.goToStep(2);
      } else {
        this._renderInvoice();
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

    const navBadge = document.getElementById("nav-cart-badge");
    if (navBadge) {
      navBadge.textContent = String(totalUnits);
      navBadge.classList.toggle("hidden", totalUnits === 0);
    }

    const countEl = document.getElementById("checkout-bar-count");
    const totalEl = document.getElementById("checkout-bar-total");
    const clearBtn = document.getElementById("btn-clear-cart");
    const gotoBtn = document.getElementById("btn-goto-invoice");
    if (!countEl || !totalEl) return;

    if (entries.length === 0) {
      countEl.textContent = "0 productos seleccionados";
      totalEl.textContent = "Agrega mercancía para generar la Nota de Entrega o Factura";
      clearBtn.classList.add("hidden");
      gotoBtn.disabled = true;
    } else {
      countEl.textContent = `${entries.length} ${entries.length === 1 ? "producto" : "productos"} · ${totalUnits} ${totalUnits === 1 ? "ud." : "uds."}`;
      totalEl.textContent = rule.isBs
        ? `Total (IVA 16% incl.): ${App.fmt.usdToBs(total)} (${App.fmt.money(total)})`
        : `Total (Sin IVA · USD): ${App.fmt.money(total)} (Ref. ${App.fmt.usdToBs(total)})`;
      clearBtn.classList.remove("hidden");
      gotoBtn.disabled = false;
    }
  },

  _renderInvoice() {
    const isConfirmed = Boolean(this.confirmedOrder);
    const order = this.confirmedOrder;

    const activeMethod = isConfirmed ? order.payment_method : this.paymentMethod;
    const rule = this._getPaymentRule(activeMethod);
    const rate = isConfirmed ? Number(order.exchange_rate || App.bcv.rate) : Number(App.bcv.rate);

    document.getElementById("inv-doc-heading").textContent = this.docType.toUpperCase();
    document.getElementById("inv-doc-bcv").textContent = `${App.fmt.bs(rate)} / $`;

    const paySelect = document.getElementById("inv-payment-select");
    if (paySelect) {
      paySelect.value = activeMethod;
      paySelect.classList.toggle("hidden", isConfirmed);
    }

    const docCodeEl = document.getElementById("inv-doc-code");
    const docDateEl = document.getElementById("inv-doc-date");
    const docStatusEl = document.getElementById("inv-doc-status");

    if (isConfirmed) {
      docCodeEl.textContent = order.order_code;
      docDateEl.textContent = App.fmt.dateTime(order.created_at);
      docStatusEl.className = "status-badge status-Despachado";
      docStatusEl.innerHTML = `<span class="status-dot"></span>Emitida · ${App.fmt.esc(order.status)}`;
    } else {
      docCodeEl.textContent = "BORRADOR";
      docDateEl.textContent = App.fmt.dateTime(new Date().toISOString());
      docStatusEl.className = "status-badge status-Pendiente";
      docStatusEl.innerHTML = `<span class="status-dot"></span>Vista previa · Sin confirmar`;
    }

    const buyerName = isConfirmed ? order.customer_contact || order.customer_company : this.customer.fullName;
    const buyerId = isConfirmed ? order.customer_id_number || order.customer_tax_id : this.customer.idNumber;
    const buyerPhone = isConfirmed ? order.customer_phone || "—" : this.customer.phone;
    const buyerNotes = isConfirmed ? order.notes || "" : this.customer.notes;

    document.getElementById("inv-buyer-name").textContent = buyerName || "—";
    document.getElementById("inv-buyer-id").textContent = buyerId || "—";
    document.getElementById("inv-buyer-phone").textContent = buyerPhone || "—";
    document.getElementById("inv-buyer-payment").textContent =
      `${activeMethod} (${rule.isBs ? "Bs. · IVA 16% incl." : "USD · Sin IVA"})`;
    document.getElementById("inv-sign-buyer").textContent = buyerName || "Cliente";

    const notesWrap = document.getElementById("inv-buyer-notes-wrap");
    if (buyerNotes) {
      document.getElementById("inv-buyer-notes").textContent = buyerNotes;
      notesWrap.classList.remove("hidden");
    } else {
      notesWrap.classList.add("hidden");
    }

    const tbody = document.getElementById("invoice-items-body");
    const actionTh = document.querySelector("#invoice-sheet .invoice-col-action");
    if (actionTh) actionTh.classList.toggle("hidden", isConfirmed);

    let subtotal = 0;
    let tax = 0;
    let total = 0;
    let subtotalBs = 0;
    let taxBs = 0;
    let totalBs = 0;

    if (isConfirmed) {
      const items = order.items || [];
      tbody.innerHTML = items
        .map(
          (i) => `
          <tr>
            <td><span class="sku-tag">${App.fmt.esc(i.sku)}</span></td>
            <td>
              <strong>${App.fmt.esc(i.product_name)}</strong>
              <div class="order-total-sub">por ${App.fmt.esc(i.unit || "Unidad")}</div>
            </td>
            <td class="tabular" style="text-align:center;"><strong>${i.quantity}</strong></td>
            <td class="tabular" style="text-align:right;">
              <div>${App.fmt.money(i.unit_price)}</div>
              <div class="order-total-sub">${App.fmt.bs(i.unit_price * rate)}</div>
            </td>
            <td class="tabular" style="text-align:right;">
              <strong>${App.fmt.money(i.line_total)}</strong>
              <div class="order-total-sub">${App.fmt.bs(i.line_total * rate)}</div>
            </td>
          </tr>`
        )
        .join("");

      subtotal = Number(order.subtotal || 0);
      tax = Number(order.tax_amount || 0);
      total = Number(order.total || 0);
      subtotalBs = Number(order.subtotal_bs || subtotal * rate);
      taxBs = Number(order.tax_amount_bs || tax * rate);
      totalBs = Number(order.total_bs || total * rate);
    } else {
      const entries = this._getCartEntries();
      tbody.innerHTML = entries
        .map(({ product, qty }) => {
          const lineTotal = product.unit_price * qty;
          const stock = Number(product.stock || 0);
          return `
          <tr>
            <td><span class="sku-tag">${App.fmt.esc(product.sku)}</span></td>
            <td>
              <strong>${App.fmt.esc(product.name)}</strong>
              <div class="order-total-sub">${App.fmt.esc(product.category)} · por ${App.fmt.esc(product.unit)}</div>
            </td>
            <td class="tabular" style="text-align:center;">
              <div class="qty-control qty-control--compact no-print">
                <button type="button" class="qty-btn" data-inv-dec="${App.fmt.esc(product.id)}" aria-label="Disminuir">−</button>
                <span class="qty-val tabular">${qty}</span>
                <button type="button" class="qty-btn" data-inv-inc="${App.fmt.esc(product.id)}" aria-label="Aumentar" ${qty >= stock ? "disabled" : ""}>+</button>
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
              <button type="button" class="btn btn-ghost btn-xs" data-inv-remove="${App.fmt.esc(product.id)}" title="Quitar">✕</button>
            </td>
          </tr>`;
        })
        .join("");

      tbody.querySelectorAll("[data-inv-inc]").forEach((btn) => {
        btn.addEventListener("click", () => this._updateQty(String(btn.dataset.invInc), 1));
      });
      tbody.querySelectorAll("[data-inv-dec]").forEach((btn) => {
        btn.addEventListener("click", () => this._updateQty(String(btn.dataset.invDec), -1));
      });
      tbody.querySelectorAll("[data-inv-remove]").forEach((btn) => {
        btn.addEventListener("click", () => {
          delete this.cart[String(btn.dataset.invRemove)];
          this._renderProducts();
          this._renderCheckoutBar();
          if (this._getCartEntries().length === 0) {
            App.toast("Agrega al menos un producto para mantener el documento.");
            this.goToStep(2);
          } else {
            this._renderInvoice();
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

    document.getElementById("summary-tax-label").textContent = rule.isBs
      ? "IVA (16% incluido · Pago en Bs.)"
      : "IVA (0% · Pago en USD exento)";
    document.getElementById("summary-total-label").textContent = rule.isBs
      ? "Total a Pagar (Bs.)"
      : "Total a Pagar (USD)";

    document.getElementById("summary-subtotal").textContent = rule.isBs ? App.fmt.bs(subtotalBs) : App.fmt.money(subtotal);
    document.getElementById("summary-subtotal-bs").textContent = rule.isBs ? App.fmt.money(subtotal) : App.fmt.bs(subtotalBs);

    document.getElementById("summary-tax").textContent = rule.isBs ? App.fmt.bs(taxBs) : App.fmt.money(tax);
    document.getElementById("summary-tax-bs").textContent = rule.isBs ? App.fmt.money(tax) : App.fmt.bs(taxBs);

    document.getElementById("summary-total").textContent = rule.isBs ? App.fmt.bs(totalBs) : App.fmt.money(total);
    document.getElementById("summary-total-bs").textContent = rule.isBs
      ? `Ref. ${App.fmt.money(total)}`
      : `Ref. ${App.fmt.bs(totalBs)}`;

    document.getElementById("invoice-top-edit-actions").classList.toggle("hidden", isConfirmed);
    document.getElementById("invoice-preview-actions").classList.toggle("hidden", isConfirmed);
    document.getElementById("invoice-confirmed-actions").classList.toggle("hidden", !isConfirmed);

    const quoteOriginBanner = document.getElementById("invoice-quote-origin-banner");
    if (quoteOriginBanner) {
      const showOrigin = !isConfirmed && Boolean(this.sourceQuoteCode);
      quoteOriginBanner.classList.toggle("hidden", !showOrigin);
      if (showOrigin) {
        document.getElementById("invoice-quote-origin-text").textContent =
          `Datos cargados desde la Cotización ${this.sourceQuoteCode}. Revisa los detalles y confirma el pedido para descontar stock.`;
      }
    }

    const banner = document.getElementById("invoice-confirmed-banner");
    banner.classList.toggle("hidden", !isConfirmed);
    if (isConfirmed) {
      document.getElementById("invoice-confirmed-title").textContent =
        `${this.docType} ${order.order_code} emitida y registrada`;
      const user = App.storage.getUser();
      const dashBtn = document.getElementById("btn-invoice-goto-dashboard");
      if (dashBtn) dashBtn.classList.toggle("hidden", !user || user.role !== "admin");
    }
  },

  async _confirmOrder() {
    const entries = this._getCartEntries();
    if (entries.length === 0) {
      App.toast("Selecciona al menos un producto antes de confirmar.", "error");
      return;
    }
    if (!this._hasValidCustomer()) {
      App.toast("Faltan datos obligatorios del cliente.", "error");
      this.goToStep(1);
      return;
    }

    const rule = this._getPaymentRule();
    const items = entries.map(({ product, qty }) => ({
      product_id: String(product.id),
      quantity: qty,
    }));

    const btn = document.getElementById("btn-submit-order");
    btn.disabled = true;
    btn.textContent = "Emitiendo documento...";

    try {
      const notesWithQuote = this.sourceQuoteCode
        ? [this.customer.notes, `Origen: Cotización ${this.sourceQuoteCode}`].filter(Boolean).join(" · ")
        : this.customer.notes;
      const payload = {
        customer_name: this.customer.fullName,
        customer_company: this.customer.fullName,
        customer_contact: this.customer.fullName,
        customer_id_number: this.customer.idNumber,
        customer_tax_id: this.customer.idNumber,
        customer_phone: this.customer.phone,
        payment_method: this.paymentMethod,
        payment_currency: rule.currency,
        notes: notesWithQuote,
        source: this.docType,
        items,
      };
      const res = await App.api.post("/api/v1/orders", payload);
      const created = res.data;

      if (this.sourceQuoteId && App.quotesModule && App.quotesModule.markConverted) {
        App.quotesModule.markConverted(this.sourceQuoteId, created.order_code);
      }

      this.confirmedOrder = created;
      this.sourceQuoteId = null;
      this.sourceQuoteCode = null;
      this.cart = {};
      await this.refreshProducts();
      if (App.inventoryModule && App.inventoryModule.refreshBadge) {
        App.inventoryModule.refreshBadge();
      }
      this._syncStepUI();
      App.toast(`${this.docType} ${created.order_code} confirmada. Stock actualizado.`, "success");
    } catch (err) {
      App.toast(err.message, "error");
      await this.refreshProducts().catch(() => {});
    } finally {
      btn.disabled = false;
      btn.textContent = "Confirmar Pedido y Emitir Documento";
    }
  },
};
