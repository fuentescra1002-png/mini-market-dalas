/* ==========================================================================
   Panel Administrativo — Pedidos en USD y Bolívares (BCV) en Tiempo Real
   ========================================================================== */
window.App = window.App || {};

App.dashboardModule = {
  orders: [],
  filters: {
    status: "",
    date_from: "",
    date_to: "",
    search: "",
  },
  initialized: false,
  highlightOrderId: null,
  selectedOrderId: null,

  async load() {
    if (!this.initialized) {
      this._bindEvents();
      this.initialized = true;
    }
    await this.refresh();
  },

  _bindEvents() {
    document.querySelectorAll("#status-pills .pill-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll("#status-pills .pill-btn").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        this.filters.status = btn.dataset.status || "";
        this.refresh();
      });
    });

    let searchTimer = null;
    document.getElementById("filter-search").addEventListener("input", (e) => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        this.filters.search = e.target.value.trim();
        this.refresh();
      }, 220);
    });

    document.getElementById("filter-date-from").addEventListener("change", (e) => {
      this.filters.date_from = e.target.value;
      this.refresh();
    });

    document.getElementById("filter-date-to").addEventListener("change", (e) => {
      this.filters.date_to = e.target.value;
      this.refresh();
    });

    document.getElementById("btn-clear-filters").addEventListener("click", () => {
      this.filters = { status: "", date_from: "", date_to: "", search: "" };
      document.getElementById("filter-search").value = "";
      document.getElementById("filter-date-from").value = "";
      document.getElementById("filter-date-to").value = "";
      document.querySelectorAll("#status-pills .pill-btn").forEach((b) => {
        b.classList.toggle("active", !b.dataset.status);
      });
      this.refresh();
    });

    document.getElementById("btn-export-xlsx").addEventListener("click", () => {
      App.api.downloadExport("xlsx", this.filters);
    });
    document.getElementById("btn-export-csv").addEventListener("click", () => {
      App.api.downloadExport("csv", this.filters);
    });

    const closeDrawer = () => {
      document.getElementById("order-drawer-backdrop").classList.add("hidden");
      this.selectedOrderId = null;
    };
    document.getElementById("btn-close-drawer").addEventListener("click", closeDrawer);
    document.getElementById("order-drawer-backdrop").addEventListener("click", (e) => {
      if (e.target.id === "order-drawer-backdrop") closeDrawer();
    });
  },

  _buildQueryString() {
    const params = new URLSearchParams();
    if (this.filters.status) params.set("status", this.filters.status);
    if (this.filters.date_from) params.set("date_from", this.filters.date_from);
    if (this.filters.date_to) params.set("date_to", this.filters.date_to);
    if (this.filters.search) params.set("search", this.filters.search);
    const qs = params.toString();
    return qs ? `?${qs}` : "";
  },

  async refresh() {
    const qs = this._buildQueryString();
    const [ordersRes, metricsRes] = await Promise.all([
      App.api.get(`/api/v1/orders${qs}`),
      App.api.get(`/api/v1/metrics${qs}`),
    ]);
    this.orders = ordersRes.data || [];
    this._renderMetrics(metricsRes.data);
    this._renderTable();

    if (this.selectedOrderId) {
      const updated = this.orders.find((o) => String(o.id) === String(this.selectedOrderId));
      if (updated) this.openDrawer(updated);
    }
  },

  onRealtimeOrderCreated(order) {
    this.highlightOrderId = order.id;
    App.toast(
      `Nuevo pedido ${order.order_code} de ${order.customer_contact} (${App.fmt.money(order.total)} · ${order.payment_method})`,
      "success"
    );
    this.refresh();
  },

  onRealtimeOrderUpdated(order) {
    this.highlightOrderId = order.id;
    this.refresh();
  },

  _renderMetrics(m) {
    if (!m) return;
    document.getElementById("kpi-revenue").textContent = App.fmt.money(m.total_revenue);
    document.getElementById("kpi-revenue-sub").textContent = `${App.fmt.bs(m.total_revenue_bs || 0)} · Total acumulado`;
    document.getElementById("kpi-orders").textContent = String(m.total_orders);
    document.getElementById("kpi-orders-sub").textContent =
      `${m.counts_by_status.Pendiente || 0} pendientes · ${m.counts_by_status.Aprobado || 0} aprobados`;
    document.getElementById("kpi-avg").textContent = App.fmt.money(m.average_ticket);
    document.getElementById("kpi-avg-sub").textContent = `${App.fmt.usdToBs(m.average_ticket)} a tasa BCV actual`;
    document.getElementById("kpi-dispatch").textContent = `${m.dispatch_rate_pct}%`;
    document.getElementById("kpi-dispatch-sub").textContent =
      `${m.counts_by_status.Despachado || 0} de ${m.total_orders} despachados`;

    const dispatchBar = document.getElementById("kpi-dispatch-bar");
    if (dispatchBar) {
      dispatchBar.style.width = `${Math.max(0, Math.min(100, Number(m.dispatch_rate_pct) || 0))}%`;
    }

    const gc = m.global_counts || {};
    document.getElementById("cnt-Todos").textContent = String(gc.Todos || 0);
    document.getElementById("cnt-Pendiente").textContent = String(gc.Pendiente || 0);
    document.getElementById("cnt-Aprobado").textContent = String(gc.Aprobado || 0);
    document.getElementById("cnt-Despachado").textContent = String(gc.Despachado || 0);

    const navPending = document.getElementById("nav-pending-badge");
    if (navPending) navPending.textContent = String(gc.Pendiente || 0);
  },

  _renderTable() {
    const tbody = document.getElementById("orders-table-body");
    if (!this.orders.length) {
      tbody.innerHTML = `
        <tr>
          <td colspan="8" class="empty-state">
            Aún no hay pedidos registrados con estos criterios. Crea tu primer pedido desde <strong>Nuevo Pedido</strong>.
          </td>
        </tr>`;
      return;
    }

    tbody.innerHTML = this.orders
      .map((o) => {
        const isHighlighted = String(o.id) === String(this.highlightOrderId);
        const safeStatus = App.fmt.esc(o.status);
        const isBs = o.payment_currency === "VES";
        const taxTag = Number(o.tax_rate) > 0 ? "IVA 16%" : "Sin IVA";

        return `
        <tr class="${isHighlighted ? "row-highlight" : ""}">
          <td>
            <strong class="mono order-code-cell">${App.fmt.esc(o.order_code)}</strong>
            <div class="order-source-sub">${App.fmt.esc(o.source)}</div>
          </td>
          <td class="tabular" style="white-space:nowrap; font-size:12.5px; color:var(--text-secondary);">
            ${App.fmt.esc(App.fmt.dateTime(o.created_at))}
          </td>
          <td class="company-cell">
            <strong>${App.fmt.esc(o.customer_contact)}</strong>
            <span>ID: ${App.fmt.esc(o.customer_id_number || o.customer_tax_id)} · Tel: ${App.fmt.esc(o.customer_phone || "—")}</span>
          </td>
          <td>
            <span class="payment-tax-chip ${isBs ? "payment-tax-chip--bs" : "payment-tax-chip--usd"}">
              ${App.fmt.esc(o.payment_method || "Pago Móvil")}
            </span>
            <div class="order-source-sub">${taxTag}</div>
          </td>
          <td class="tabular">
            <strong>${o.items_count}</strong> <span style="font-size:12px; color:var(--text-muted);">uds.</span>
          </td>
          <td class="tabular">
            <div class="order-total-main">${isBs ? App.fmt.bs(o.total_bs) : App.fmt.money(o.total)}</div>
            <div class="order-total-sub">${isBs ? App.fmt.money(o.total) : App.fmt.bs(o.total_bs)}</div>
          </td>
          <td>
            <div class="status-select-wrap">
              <span class="status-select-dot status-select-dot--${safeStatus}" aria-hidden="true"></span>
              <select class="status-select status-select--${safeStatus}" data-status-order="${App.fmt.esc(o.id)}" aria-label="Estado de ${App.fmt.esc(o.order_code)}">
                <option value="Pendiente" ${o.status === "Pendiente" ? "selected" : ""}>Pendiente</option>
                <option value="Aprobado" ${o.status === "Aprobado" ? "selected" : ""}>Aprobado</option>
                <option value="Despachado" ${o.status === "Despachado" ? "selected" : ""}>Despachado</option>
                <option value="Cancelado" ${o.status === "Cancelado" ? "selected" : ""}>Cancelado</option>
              </select>
            </div>
          </td>
          <td style="text-align:right; white-space:nowrap;">
            <button class="btn btn-secondary btn-sm" data-view-order="${App.fmt.esc(o.id)}">Ver detalle</button>
          </td>
        </tr>`;
      })
      .join("");

    this.highlightOrderId = null;

    tbody.querySelectorAll("[data-status-order]").forEach((sel) => {
      sel.addEventListener("change", async () => {
        const id = String(sel.dataset.statusOrder);
        const newStatus = sel.value;
        try {
          await App.api.patch(`/api/v1/orders/${encodeURIComponent(id)}/status`, { status: newStatus });
          App.toast(`Pedido actualizado a "${newStatus}".`, "success");
          this.refresh();
        } catch (err) {
          App.toast(err.message, "error");
          this.refresh();
        }
      });
    });

    tbody.querySelectorAll("[data-view-order]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const order = this.orders.find((o) => String(o.id) === String(btn.dataset.viewOrder));
        if (order) this.openDrawer(order);
      });
    });
  },

  openDrawer(order) {
    this.selectedOrderId = order.id;
    document.getElementById("drawer-order-code").textContent = order.order_code;
    document.getElementById("drawer-order-date").textContent = `Emitido: ${App.fmt.dateTime(order.created_at)}`;

    const rate = Number(order.exchange_rate || App.bcv.rate || 1);
    const itemsRows = (order.items || [])
      .map(
        (i) => `
        <tr>
          <td>
            <strong style="font-size:13px;">${App.fmt.esc(i.product_name)}</strong>
            <div class="mono" style="font-size:11px; color:var(--text-muted);">${App.fmt.esc(i.sku)}</div>
          </td>
          <td class="tabular">${i.quantity}</td>
          <td class="tabular" style="text-align:right;">
            <strong>${App.fmt.money(i.line_total)}</strong>
            <div style="font-size:11px; color:var(--text-muted);">${App.fmt.bs(i.line_total * rate)}</div>
          </td>
        </tr>`
      )
      .join("");

    const taxPct = Math.round(Number(order.tax_rate || 0) * 100);
    const taxLabel = taxPct > 0 ? `IVA (${taxPct}% · Pago en Bs.)` : "IVA (0% · Pago en USD)";

    document.getElementById("drawer-body").innerHTML = `
      <div class="drawer-status-row">
        <span class="status-badge status-${App.fmt.esc(order.status)}"><span class="status-dot"></span>${App.fmt.esc(order.status)}</span>
        <span style="font-size:12px; color:var(--text-muted);">${App.fmt.esc(order.source)} · ${App.fmt.esc(order.payment_method)}</span>
      </div>

      <div class="drawer-meta-card">
        <div class="drawer-section-label">Datos del Comprador</div>
        <div class="drawer-company-name">${App.fmt.esc(order.customer_contact)}</div>
        <div class="drawer-meta-line">Identificación: <span class="mono">${App.fmt.esc(order.customer_id_number || order.customer_tax_id)}</span></div>
        <div class="drawer-meta-line">Teléfono: <span class="tabular">${App.fmt.esc(order.customer_phone || "—")}</span></div>
        <div class="drawer-meta-line">Tasa BCV aplicada: <strong class="tabular">${App.fmt.bs(rate)} / $</strong></div>
        ${order.notes ? `<div class="drawer-notes"><strong>Notas:</strong> ${App.fmt.esc(order.notes)}</div>` : ""}
      </div>

      <div class="drawer-section-label">Detalle de Mercancía</div>
      <div class="drawer-table-card">
        <table class="data-table">
          <thead>
            <tr><th>Producto</th><th>Cant.</th><th style="text-align:right;">Subtotal</th></tr>
          </thead>
          <tbody>${itemsRows}</tbody>
        </table>
      </div>

      <div class="totals-box tabular">
        <div class="total-row">
          <span>Subtotal</span>
          <strong>${App.fmt.money(order.subtotal)} · ${App.fmt.bs(order.subtotal_bs)}</strong>
        </div>
        <div class="total-row">
          <span>${taxLabel}</span>
          <strong>${App.fmt.money(order.tax_amount)} · ${App.fmt.bs(order.tax_amount_bs)}</strong>
        </div>
        <div class="total-row grand">
          <span>Total General</span>
          <span>${App.fmt.money(order.total)} / ${App.fmt.bs(order.total_bs)}</span>
        </div>
      </div>
    `;

    const footer = document.getElementById("drawer-footer");
    footer.innerHTML = "";
    if (order.status === "Pendiente") {
      const btnApprove = document.createElement("button");
      btnApprove.className = "btn btn-primary";
      btnApprove.textContent = "Aprobar Pedido";
      btnApprove.onclick = async () => {
        await App.api.patch(`/api/v1/orders/${encodeURIComponent(order.id)}/status`, { status: "Aprobado" });
        App.toast(`Pedido ${order.order_code} aprobado.`, "success");
        this.refresh();
      };
      footer.appendChild(btnApprove);
    }
    if (order.status !== "Despachado") {
      const btnDispatch = document.createElement("button");
      btnDispatch.className = "btn btn-success";
      btnDispatch.textContent = "Marcar como Despachado";
      btnDispatch.onclick = async () => {
        await App.api.patch(`/api/v1/orders/${encodeURIComponent(order.id)}/status`, { status: "Despachado" });
        App.toast(`Pedido ${order.order_code} despachado.`, "success");
        this.refresh();
      };
      footer.appendChild(btnDispatch);
    }

    document.getElementById("order-drawer-backdrop").classList.remove("hidden");
  },
};
