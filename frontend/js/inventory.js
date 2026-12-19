/* ==========================================================================
   Productos Disponibles / Inventario + Gestión CRUD de Productos (USD & Bs.)
   ========================================================================== */
window.App = window.App || {};

App.inventoryModule = {
  products: [],
  categories: [],
  categoryCounts: {},
  summary: null,
  selectedCategory: "Todos",
  searchTerm: "",
  onlyLowStock: false,
  includeOutOfStock: false,
  sortBy: "name_asc",
  viewMode: "table",
  initialized: false,
  modalBound: false,
  highlightProductIds: new Set(),

  async load() {
    if (!this.initialized) {
      this._bindEvents();
      this.initialized = true;
    }
    this._ensureModalBound();
    await this.refresh();
  },

  async refresh(showFeedback = false) {
    const qs = this.includeOutOfStock ? "?include_out_of_stock=true" : "";
    const res = await App.api.get(`/api/v1/inventory${qs}`);
    const payload = res.data || {};
    this.products = this.includeOutOfStock
      ? payload.products || []
      : (payload.products || []).filter((p) => Number(p.stock) > 0);
    this.categories = ["Todos", ...(payload.categories || [])];
    this.categoryCounts = payload.category_counts || { Todos: this.products.length };
    this.summary = payload.summary || null;

    if (this.selectedCategory !== "Todos" && !this.categories.includes(this.selectedCategory)) {
      this.selectedCategory = "Todos";
    }

    this._updateSidebarBadge();
    if (this.initialized) {
      this._renderCategories();
      this._renderCurrentView();
    }

    if (showFeedback) {
      App.toast("Inventario actualizado.", "success");
    }
  },

  async refreshBadge() {
    try {
      const qs = this.includeOutOfStock ? "?include_out_of_stock=true" : "";
      const res = await App.api.get(`/api/v1/inventory${qs}`);
      const payload = res.data || {};
      this.products = this.includeOutOfStock
        ? payload.products || []
        : (payload.products || []).filter((p) => Number(p.stock) > 0);
      this.categories = ["Todos", ...(payload.categories || [])];
      this.categoryCounts = payload.category_counts || { Todos: this.products.length };
      this.summary = payload.summary || null;
      this._updateSidebarBadge();
      if (this.initialized && App.currentView === "inventory") {
        this._renderCategories();
        this._renderCurrentView();
      }
    } catch {}
  },

  onRateUpdated() {
    if (this.initialized && App.currentView === "inventory") {
      this._renderCurrentView();
    }
    this._updateModalBsPreview();
  },

  async onRealtimeStockChanged(eventData) {
    const ids = [];
    if (eventData && Array.isArray(eventData.affected_product_ids)) {
      ids.push(...eventData.affected_product_ids.map(String));
    }
    this.highlightProductIds = new Set(ids);
    await this.refreshBadge();
  },

  _updateSidebarBadge() {
    const badge = document.getElementById("nav-inventory-badge");
    if (!badge) return;
    const count = this.summary ? Number(this.summary.available_products || 0) : this.products.length;
    badge.textContent = String(count);
  },

  _isAdmin() {
    const user = App.storage.getUser();
    return Boolean(user && user.role === "admin");
  },

  _ensureModalBound() {
    if (this.modalBound) return;
    this.modalBound = true;

    const closeModal = () => {
      document.getElementById("product-modal-backdrop").classList.add("hidden");
    };
    document.getElementById("btn-close-product-modal").addEventListener("click", closeModal);
    document.getElementById("btn-cancel-product").addEventListener("click", closeModal);
    document.getElementById("product-modal-backdrop").addEventListener("click", (e) => {
      if (e.target.id === "product-modal-backdrop") closeModal();
    });

    document.getElementById("prod-price").addEventListener("input", () => this._updateModalBsPreview());

    document.getElementById("product-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const pid = document.getElementById("prod-id").value.trim();
      const payload = {
        name: document.getElementById("prod-name").value.trim(),
        sku: document.getElementById("prod-sku").value.trim(),
        category: document.getElementById("prod-category").value.trim(),
        unit: document.getElementById("prod-unit").value,
        unit_price: Number(document.getElementById("prod-price").value),
        stock: Number(document.getElementById("prod-stock").value),
        description: document.getElementById("prod-desc").value.trim(),
      };

      const btn = document.getElementById("btn-save-product");
      btn.disabled = true;
      btn.textContent = "Guardando...";
      try {
        if (pid) {
          await App.api.patch(`/api/v1/products/${encodeURIComponent(pid)}`, payload);
          App.toast("Producto actualizado correctamente.", "success");
        } else {
          await App.api.post("/api/v1/products", payload);
          App.toast("Producto agregado al catálogo.", "success");
        }
        closeModal();
        await this.refresh();
        if (App.catalogModule && App.catalogModule.initialized) {
          await App.catalogModule.refreshProducts();
        }
      } catch (err) {
        App.toast(err.message, "error");
      } finally {
        btn.disabled = false;
        btn.textContent = "Guardar Producto";
      }
    });

    document.getElementById("btn-delete-product").addEventListener("click", async () => {
      const pid = document.getElementById("prod-id").value.trim();
      if (!pid) return;
      if (!window.confirm("¿Deseas eliminar este producto del catálogo activo?")) return;
      try {
        await App.api.del(`/api/v1/products/${encodeURIComponent(pid)}`);
        App.toast("Producto eliminado del catálogo.", "success");
        closeModal();
        await this.refresh();
        if (App.catalogModule && App.catalogModule.initialized) {
          await App.catalogModule.refreshProducts();
        }
      } catch (err) {
        App.toast(err.message, "error");
      }
    });
  },

  _updateModalBsPreview() {
    const input = document.getElementById("prod-price");
    const preview = document.getElementById("prod-price-bs-preview");
    if (!input || !preview) return;
    const usd = Number(input.value || 0);
    preview.textContent = `Equivalente BCV (${App.fmt.bs(App.bcv.rate)}/$): ${App.fmt.usdToBs(usd)}`;
  },

  openProductModal(product) {
    this._ensureModalBound();
    const isEdit = Boolean(product);
    document.getElementById("product-modal-title").textContent = isEdit ? "Editar Producto" : "Nuevo Producto";
    document.getElementById("product-modal-sub").textContent = isEdit
      ? `Actualiza precio, stock o datos de ${product.sku}`
      : "Agrega un producto al catálogo de Mini Market Dalas, C.A.";

    document.getElementById("prod-id").value = isEdit ? String(product.id) : "";
    document.getElementById("prod-name").value = isEdit ? product.name : "";
    document.getElementById("prod-sku").value = isEdit ? product.sku : "";
    document.getElementById("prod-category").value = isEdit ? product.category : "Repostería";
    document.getElementById("prod-unit").value = isEdit ? product.unit : "Unidad";
    document.getElementById("prod-price").value = isEdit ? String(product.unit_price) : "";
    document.getElementById("prod-stock").value = isEdit ? String(product.stock) : "";
    document.getElementById("prod-desc").value = isEdit ? product.description || "" : "";

    document.getElementById("btn-delete-product").classList.toggle("hidden", !isEdit);
    this._updateModalBsPreview();
    document.getElementById("product-modal-backdrop").classList.remove("hidden");
    setTimeout(() => document.getElementById("prod-name").focus(), 40);
  },

  _bindEvents() {
    const isAdmin = this._isAdmin();
    const newBtn = document.getElementById("btn-inv-new-product");
    const oosBtn = document.getElementById("btn-inv-show-oos");
    if (newBtn) {
      newBtn.classList.toggle("hidden", !isAdmin);
      newBtn.addEventListener("click", () => this.openProductModal(null));
    }
    if (oosBtn) {
      oosBtn.classList.toggle("hidden", !isAdmin);
      oosBtn.addEventListener("click", async () => {
        this.includeOutOfStock = !this.includeOutOfStock;
        oosBtn.classList.toggle("active", this.includeOutOfStock);
        oosBtn.setAttribute("aria-pressed", String(this.includeOutOfStock));
        await this.refresh();
      });
    }

    document.getElementById("inventory-search").addEventListener("input", (e) => {
      this.searchTerm = e.target.value.trim().toLowerCase();
      this._renderCurrentView();
    });

    document.getElementById("inventory-sort").addEventListener("change", (e) => {
      this.sortBy = e.target.value;
      this._renderCurrentView();
    });

    const lowStockBtn = document.getElementById("btn-inv-low-stock");
    lowStockBtn.addEventListener("click", () => {
      this.onlyLowStock = !this.onlyLowStock;
      lowStockBtn.classList.toggle("active", this.onlyLowStock);
      lowStockBtn.setAttribute("aria-pressed", String(this.onlyLowStock));
      this._renderCurrentView();
    });

    document.querySelectorAll("[data-inv-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.viewMode = btn.dataset.invMode === "cards" ? "cards" : "table";
        document.querySelectorAll("[data-inv-mode]").forEach((b) => {
          b.classList.toggle("active", b.dataset.invMode === this.viewMode);
        });
        document.getElementById("inventory-table-wrap").classList.toggle("hidden", this.viewMode !== "table");
        document.getElementById("inventory-cards-wrap").classList.toggle("hidden", this.viewMode !== "cards");
        this._renderCurrentView();
      });
    });

    const exportBtn = document.getElementById("btn-inv-export-xlsx");
    if (exportBtn) {
      exportBtn.addEventListener("click", () => {
        const token = App.storage.getToken();
        const qs = token ? `?token=${encodeURIComponent(token)}` : "";
        window.location.href = `/api/v1/export/inventory/xlsx${qs}`;
        App.toast("Descargando Inventario en Excel (.xlsx)...", "success");
      });
    }

    document.getElementById("btn-inv-clear-filters").addEventListener("click", () => {
      this.selectedCategory = "Todos";
      this.searchTerm = "";
      this.onlyLowStock = false;
      this.sortBy = "name_asc";
      document.getElementById("inventory-search").value = "";
      document.getElementById("inventory-sort").value = "name_asc";
      lowStockBtn.classList.remove("active");
      lowStockBtn.setAttribute("aria-pressed", "false");
      this._renderCategories();
      this._renderCurrentView();
    });
  },

  _getFilteredProducts() {
    const threshold = (this.summary && this.summary.low_stock_threshold) || 10;
    const term = this.searchTerm;

    const filtered = this.products.filter((p) => {
      const stock = Number(p.stock) || 0;
      if (!this.includeOutOfStock && stock <= 0) return false;
      if (this.selectedCategory !== "Todos" && p.category !== this.selectedCategory) return false;
      if (this.onlyLowStock && (stock <= 0 || stock > threshold)) return false;
      if (term) {
        const match =
          p.name.toLowerCase().includes(term) ||
          p.sku.toLowerCase().includes(term) ||
          (p.description || "").toLowerCase().includes(term) ||
          (p.category || "").toLowerCase().includes(term);
        if (!match) return false;
      }
      return true;
    });

    const sorted = [...filtered];
    switch (this.sortBy) {
      case "stock_asc":
        sorted.sort((a, b) => Number(a.stock) - Number(b.stock) || a.name.localeCompare(b.name));
        break;
      case "stock_desc":
        sorted.sort((a, b) => Number(b.stock) - Number(a.stock) || a.name.localeCompare(b.name));
        break;
      case "price_desc":
        sorted.sort((a, b) => Number(b.unit_price) - Number(a.unit_price) || a.name.localeCompare(b.name));
        break;
      case "value_desc":
        sorted.sort(
          (a, b) =>
            Number(b.unit_price) * Number(b.stock) - Number(a.unit_price) * Number(a.stock) ||
            a.name.localeCompare(b.name)
        );
        break;
      case "name_asc":
      default:
        sorted.sort((a, b) => a.name.localeCompare(b.name, "es"));
        break;
    }
    return sorted;
  },

  _renderCategories() {
    const el = document.getElementById("inventory-categories");
    el.innerHTML = this.categories
      .map((cat) => {
        const count = this.categoryCounts[cat] ?? 0;
        return `
        <button type="button" class="pill-btn ${cat === this.selectedCategory ? "active" : ""}" data-inv-cat="${App.fmt.esc(cat)}">
          ${App.fmt.esc(cat)} <span class="pill-count">${count}</span>
        </button>`;
      })
      .join("");

    el.querySelectorAll("[data-inv-cat]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.selectedCategory = btn.dataset.invCat;
        this._renderCategories();
        this._renderCurrentView();
      });
    });
  },

  _renderKpis(filteredProducts) {
    const s = this.summary || {
      total_active_products: 0,
      available_products: 0,
      out_of_stock_products: 0,
      availability_rate_pct: 0,
      low_stock_threshold: 10,
      categories_count: 0,
    };
    const threshold = s.low_stock_threshold || 10;
    const isFiltered =
      this.selectedCategory !== "Todos" || Boolean(this.searchTerm) || this.onlyLowStock;

    const availableItems = filteredProducts.filter((p) => Number(p.stock) > 0);
    const totalUnits = availableItems.reduce((sum, p) => sum + Number(p.stock || 0), 0);
    const totalValue = availableItems.reduce(
      (sum, p) => sum + Number(p.unit_price || 0) * Number(p.stock || 0),
      0
    );
    const lowStockCount = availableItems.filter((p) => Number(p.stock || 0) <= threshold).length;

    document.getElementById("inv-kpi-available").textContent = isFiltered
      ? `${availableItems.length} / ${s.available_products}`
      : String(s.available_products);

    const availBar = document.getElementById("inv-kpi-availability-bar");
    if (availBar) {
      availBar.style.width = `${Math.max(0, Math.min(100, Number(s.availability_rate_pct) || 0))}%`;
    }

    const outLabel =
      s.out_of_stock_products === 1
        ? "1 agotado"
        : `${s.out_of_stock_products} agotados`;
    document.getElementById("inv-kpi-available-sub").textContent =
      s.total_active_products === 0
        ? "Agrega productos para comenzar"
        : `${s.availability_rate_pct}% de ${s.total_active_products} activos · ${outLabel}`;

    document.getElementById("inv-kpi-units").textContent = totalUnits.toLocaleString("en-US");
    document.getElementById("inv-kpi-units-sub").textContent =
      `Distribuidas en ${s.categories_count} ${s.categories_count === 1 ? "categoría" : "categorías"}`;

    document.getElementById("inv-kpi-value").textContent = App.fmt.money(totalValue);
    document.getElementById("inv-kpi-value-sub").textContent = `${App.fmt.usdToBs(totalValue)} a tasa BCV`;

    document.getElementById("inv-kpi-low-stock").textContent = String(lowStockCount);
    document.getElementById("inv-kpi-low-stock-sub").textContent =
      lowStockCount > 0
        ? `${lowStockCount === 1 ? "1 producto requiere" : `${lowStockCount} productos requieren`} reposición`
        : "Stock visible en nivel saludable";
  },

  _renderCurrentView() {
    const items = this._getFilteredProducts();
    this._renderKpis(items);
    if (this.viewMode === "cards") {
      this._renderCards(items);
    } else {
      this._renderTable(items);
    }
    this.highlightProductIds.clear();
  },

  _renderTable(items) {
    const tbody = document.getElementById("inventory-table-body");
    const threshold = (this.summary && this.summary.low_stock_threshold) || 10;
    const isAdmin = this._isAdmin();

    if (!items.length) {
      const noCatalogYet = (this.summary && this.summary.total_active_products === 0);
      tbody.innerHTML = `
        <tr>
          <td colspan="8" class="empty-state">
            ${
              noCatalogYet
                ? `<div style="padding:12px 0;">
                     <strong style="display:block; font-size:15px; color:var(--text-primary); margin-bottom:6px;">Aún no hay productos registrados</strong>
                     <div style="margin-bottom:14px;">Carga los productos de Mini Market Dalas, C.A. con su precio en USD y existencias iniciales.</div>
                     ${isAdmin ? `<button type="button" class="btn btn-primary btn-sm" id="btn-table-first-prod">+ Agregar Primer Producto</button>` : ""}
                   </div>`
                : "No hay productos que coincidan con los filtros aplicados."
            }
          </td>
        </tr>`;
      const firstBtn = document.getElementById("btn-table-first-prod");
      if (firstBtn) firstBtn.addEventListener("click", () => this.openProductModal(null));
      return;
    }

    const maxStock = Math.max(...this.products.map((p) => Number(p.stock || 0)), 1);

    tbody.innerHTML = items
      .map((p) => {
        const stock = Number(p.stock || 0);
        const out = stock <= 0;
        const low = stock > 0 && stock <= threshold;
        const barPct = out ? 0 : Math.max(8, Math.min(100, Math.round((stock / maxStock) * 100)));
        const stockValue = Number(p.unit_price || 0) * Math.max(0, stock);
        const highlighted = this.highlightProductIds.has(String(p.id));
        const badgeCls = out ? "status-Cancelado" : low ? "status-StockBajo" : "status-Disponible";
        const badgeTxt = out ? "Agotado" : low ? "Stock bajo" : "Disponible";

        return `
        <tr class="${highlighted ? "row-highlight" : ""}">
          <td><span class="sku-tag">${App.fmt.esc(p.sku)}</span></td>
          <td class="inv-product-cell">
            <strong>${App.fmt.esc(p.name)}</strong>
            ${p.description ? `<span>${App.fmt.esc(p.description)}</span>` : ""}
          </td>
          <td><span class="cat-tag">${App.fmt.esc(p.category)}</span></td>
          <td class="tabular">
            <div class="order-total-main">${App.fmt.money(p.unit_price)}</div>
            <div class="order-total-sub">${App.fmt.usdToBs(p.unit_price)} · ${App.fmt.esc(p.unit)}</div>
          </td>
          <td class="tabular">
            <div class="inv-stock-cell">
              <div class="inv-stock-numbers">
                <strong>${stock.toLocaleString("en-US")}</strong>
                <span>uds.</span>
              </div>
              <div class="inv-stock-bar-track" aria-hidden="true">
                <div class="inv-stock-bar-fill ${low ? "inv-stock-bar-fill--low" : ""}" style="width:${barPct}%"></div>
              </div>
            </div>
          </td>
          <td>
            <span class="status-badge ${badgeCls}"><span class="status-dot"></span>${badgeTxt}</span>
          </td>
          <td class="tabular">
            <div class="order-total-main">${App.fmt.money(stockValue)}</div>
            <div class="order-total-sub">${App.fmt.usdToBs(stockValue)}</div>
          </td>
          <td style="text-align:right; white-space:nowrap;">
            ${isAdmin ? `<button type="button" class="btn btn-ghost btn-xs" data-inv-edit="${App.fmt.esc(p.id)}">Editar</button>` : ""}
            ${!out ? `<button type="button" class="btn btn-secondary btn-xs" data-inv-order="${App.fmt.esc(p.id)}">Pedir →</button>` : ""}
          </td>
        </tr>`;
      })
      .join("");

    tbody.querySelectorAll("[data-inv-edit]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const prod = this.products.find((p) => String(p.id) === String(btn.dataset.invEdit));
        if (prod) this.openProductModal(prod);
      });
    });

    tbody.querySelectorAll("[data-inv-order]").forEach((btn) => {
      btn.addEventListener("click", () => {
        App.catalogModule.addToCartAndOpen(String(btn.dataset.invOrder));
      });
    });
  },

  _renderCards(items) {
    const grid = document.getElementById("inventory-cards-grid");
    const threshold = (this.summary && this.summary.low_stock_threshold) || 10;
    const isAdmin = this._isAdmin();

    if (!items.length) {
      grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1;">No hay productos que coincidan con los filtros.</div>`;
      return;
    }

    const maxStock = Math.max(...this.products.map((p) => Number(p.stock || 0)), 1);

    grid.innerHTML = items
      .map((p) => {
        const stock = Number(p.stock || 0);
        const out = stock <= 0;
        const low = stock > 0 && stock <= threshold;
        const barPct = out ? 0 : Math.max(8, Math.min(100, Math.round((stock / maxStock) * 100)));
        const stockValue = Number(p.unit_price || 0) * Math.max(0, stock);
        const badgeCls = out ? "status-Cancelado" : low ? "status-StockBajo" : "status-Disponible";
        const badgeTxt = out ? "Agotado" : low ? "Stock bajo" : "Disponible";

        return `
        <article class="product-card inv-card">
          <div>
            <div class="product-top">
              <span class="sku-tag">${App.fmt.esc(p.sku)}</span>
              <span class="status-badge ${badgeCls}"><span class="status-dot"></span>${badgeTxt}</span>
            </div>
            <div class="inv-card-cat">${App.fmt.esc(p.category)}</div>
            <h4 class="product-title">${App.fmt.esc(p.name)}</h4>
            ${p.description ? `<p class="product-desc">${App.fmt.esc(p.description)}</p>` : ""}
          </div>

          <div class="inv-card-stock-block">
            <div class="inv-card-stock-row tabular">
              <span>Existencia</span>
              <strong>${stock.toLocaleString("en-US")} uds.</strong>
            </div>
            <div class="inv-stock-bar-track" aria-hidden="true">
              <div class="inv-stock-bar-fill ${low ? "inv-stock-bar-fill--low" : ""}" style="width:${barPct}%"></div>
            </div>
            <div class="inv-card-stock-row inv-card-val-row tabular">
              <span>Valor en stock</span>
              <span>${App.fmt.money(stockValue)} · ${App.fmt.usdToBs(stockValue)}</span>
            </div>
          </div>

          <div class="product-footer">
            <div class="tabular">
              <div class="product-price">${App.fmt.money(p.unit_price)}</div>
              <div class="product-price-bs">${App.fmt.usdToBs(p.unit_price)}</div>
            </div>
            <div style="display:flex; gap:6px;">
              ${isAdmin ? `<button type="button" class="btn btn-ghost btn-sm" data-inv-edit="${App.fmt.esc(p.id)}">Editar</button>` : ""}
              ${!out ? `<button type="button" class="btn btn-secondary btn-sm" data-inv-order="${App.fmt.esc(p.id)}">Pedir →</button>` : ""}
            </div>
          </div>
        </article>`;
      })
      .join("");

    grid.querySelectorAll("[data-inv-edit]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const prod = this.products.find((p) => String(p.id) === String(btn.dataset.invEdit));
        if (prod) this.openProductModal(prod);
      });
    });

    grid.querySelectorAll("[data-inv-order]").forEach((btn) => {
      btn.addEventListener("click", () => {
        App.catalogModule.addToCartAndOpen(String(btn.dataset.invOrder));
      });
    });
  },
};
