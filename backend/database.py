"""SQLite database schema, product CRUD, orders with USD/VES + conditional 16% IVA, and stock deduction."""
from datetime import datetime, timezone
import json
import sqlite3
from typing import Any, Dict, List, Optional

from backend import auth, bcv, config

VALID_STATUSES = ("Pendiente", "Aprobado", "Despachado", "Cancelado")


def _iso_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def get_connection() -> sqlite3.Connection:
    config.DATA_DIR.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(config.DB_PATH), check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")
    return conn


def init_db() -> None:
    conn = get_connection()
    try:
        cur = conn.cursor()
        cur.executescript(
            """
            CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                email TEXT UNIQUE NOT NULL,
                password_hash TEXT NOT NULL,
                full_name TEXT NOT NULL,
                role TEXT NOT NULL CHECK (role IN ('admin', 'client')),
                company TEXT NOT NULL,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS products (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                sku TEXT UNIQUE NOT NULL,
                name TEXT NOT NULL,
                category TEXT NOT NULL,
                description TEXT NOT NULL DEFAULT '',
                unit TEXT NOT NULL DEFAULT 'Unidad',
                unit_price REAL NOT NULL DEFAULT 0,
                stock INTEGER NOT NULL DEFAULT 0,
                active INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL DEFAULT ''
            );

            CREATE TABLE IF NOT EXISTS orders (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                order_code TEXT UNIQUE NOT NULL,
                customer_company TEXT NOT NULL,
                customer_tax_id TEXT NOT NULL,
                customer_contact TEXT NOT NULL,
                customer_phone TEXT DEFAULT '',
                customer_email TEXT DEFAULT '',
                notes TEXT DEFAULT '',
                payment_method TEXT NOT NULL DEFAULT 'Pago Móvil',
                payment_currency TEXT NOT NULL DEFAULT 'VES',
                exchange_rate REAL NOT NULL DEFAULT 1.0,
                subtotal REAL NOT NULL,
                tax_rate REAL NOT NULL,
                tax_amount REAL NOT NULL,
                total REAL NOT NULL,
                subtotal_bs REAL NOT NULL DEFAULT 0,
                tax_amount_bs REAL NOT NULL DEFAULT 0,
                total_bs REAL NOT NULL DEFAULT 0,
                currency TEXT NOT NULL DEFAULT 'USD',
                status TEXT NOT NULL CHECK (status IN ('Pendiente', 'Aprobado', 'Despachado', 'Cancelado')),
                source TEXT NOT NULL DEFAULT 'Nota de Entrega',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS order_items (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                order_id INTEGER NOT NULL,
                product_id INTEGER NOT NULL,
                sku TEXT NOT NULL,
                product_name TEXT NOT NULL,
                unit TEXT NOT NULL,
                quantity INTEGER NOT NULL,
                unit_price REAL NOT NULL,
                line_total REAL NOT NULL,
                FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS webhook_logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                event_type TEXT NOT NULL,
                target_system TEXT NOT NULL,
                order_code TEXT NOT NULL,
                http_status INTEGER NOT NULL,
                payload_json TEXT NOT NULL,
                created_at TEXT NOT NULL
            );
            """
        )
        conn.commit()
        _ensure_admin_users(conn)
    finally:
        conn.close()


def _ensure_admin_users(conn: sqlite3.Connection) -> None:
    """Ensure production administrator (and optional seller) accounts exist with empty catalog/orders."""
    cur = conn.cursor()
    now = _iso_now()

    admin_row = cur.execute(
        "SELECT id FROM users WHERE LOWER(email) = LOWER(?)", (config.ADMIN_EMAIL,)
    ).fetchone()
    if not admin_row:
        cur.execute(
            """
            INSERT INTO users (email, password_hash, full_name, role, company, created_at)
            VALUES (?, ?, ?, 'admin', ?, ?)
            """,
            (
                config.ADMIN_EMAIL,
                auth.hash_password(config.ADMIN_PASSWORD),
                config.ADMIN_NAME,
                config.BRAND_NAME,
                now,
            ),
        )

    if config.SELLER_EMAIL and config.SELLER_PASSWORD:
        seller_row = cur.execute(
            "SELECT id FROM users WHERE LOWER(email) = LOWER(?)", (config.SELLER_EMAIL,)
        ).fetchone()
        if not seller_row:
            cur.execute(
                """
                INSERT INTO users (email, password_hash, full_name, role, company, created_at)
                VALUES (?, ?, ?, 'client', ?, ?)
                """,
                (
                    config.SELLER_EMAIL,
                    auth.hash_password(config.SELLER_PASSWORD),
                    config.SELLER_NAME,
                    config.BRAND_NAME,
                    now,
                ),
            )
    conn.commit()


def get_user_by_email(email: str) -> Optional[Dict[str, Any]]:
    conn = get_connection()
    try:
        row = conn.execute("SELECT * FROM users WHERE LOWER(email) = LOWER(?)", (email.strip(),)).fetchone()
        return dict(row) if row else None
    finally:
        conn.close()


def list_products(
    category: Optional[str] = None,
    search: Optional[str] = None,
    available_only: bool = False,
) -> List[Dict[str, Any]]:
    conn = get_connection()
    try:
        query = "SELECT * FROM products WHERE active = 1"
        params: List[Any] = []
        if available_only:
            query += " AND stock > 0"
        if category and category != "Todos":
            query += " AND category = ?"
            params.append(category)
        if search:
            query += " AND (LOWER(name) LIKE ? OR LOWER(sku) LIKE ? OR LOWER(description) LIKE ? OR LOWER(category) LIKE ?)"
            term = f"%{search.strip().lower()}%"
            params.extend([term, term, term, term])
        query += " ORDER BY category, name"
        rows = conn.execute(query, params).fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


def _generate_next_sku(cur: sqlite3.Cursor) -> str:
    last_id = cur.execute("SELECT COALESCE(MAX(id), 0) FROM products").fetchone()[0]
    candidate_num = int(last_id) + 1
    while True:
        sku = f"DLS-{candidate_num:04d}"
        exists = cur.execute("SELECT 1 FROM products WHERE LOWER(sku) = LOWER(?)", (sku,)).fetchone()
        if not exists:
            return sku
        candidate_num += 1


def create_product(payload: Dict[str, Any]) -> Dict[str, Any]:
    name = str(payload.get("name") or "").strip()
    sku = str(payload.get("sku") or "").strip().upper()
    category = str(payload.get("category") or "Confitería").strip() or "Confitería"
    description = str(payload.get("description") or "").strip()
    unit = str(payload.get("unit") or "Unidad").strip() or "Unidad"

    if not name:
        raise ValueError("El nombre del producto es obligatorio.")

    try:
        unit_price = round(float(payload.get("unit_price", 0)), 2)
    except (TypeError, ValueError):
        raise ValueError("Ingresa un precio unitario en USD válido.")
    if unit_price < 0:
        raise ValueError("El precio unitario no puede ser negativo.")

    try:
        stock = int(payload.get("stock", 0))
    except (TypeError, ValueError):
        raise ValueError("Ingresa una cantidad de stock válida.")
    if stock < 0:
        raise ValueError("El stock inicial no puede ser negativo.")

    conn = get_connection()
    try:
        cur = conn.cursor()
        if not sku:
            sku = _generate_next_sku(cur)
        else:
            dup = cur.execute("SELECT id FROM products WHERE LOWER(sku) = LOWER(?)", (sku,)).fetchone()
            if dup:
                raise ValueError(f"Ya existe un producto con el código SKU '{sku}'.")

        now = _iso_now()
        cur.execute(
            """
            INSERT INTO products (sku, name, category, description, unit, unit_price, stock, active, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)
            """,
            (sku, name, category, description, unit, unit_price, stock, now),
        )
        conn.commit()
        row = cur.execute("SELECT * FROM products WHERE id = ?", (cur.lastrowid,)).fetchone()
        return dict(row)
    finally:
        conn.close()


def update_product(product_id: Any, payload: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    try:
        pid = int(product_id)
    except (TypeError, ValueError):
        return None

    conn = get_connection()
    try:
        cur = conn.cursor()
        existing = cur.execute("SELECT * FROM products WHERE id = ?", (pid,)).fetchone()
        if not existing:
            return None
        current = dict(existing)

        name = str(payload.get("name", current["name"])).strip()
        sku = str(payload.get("sku", current["sku"])).strip().upper()
        category = str(payload.get("category", current["category"])).strip() or current["category"]
        description = str(payload.get("description", current["description"])).strip()
        unit = str(payload.get("unit", current["unit"])).strip() or current["unit"]

        if not name:
            raise ValueError("El nombre del producto es obligatorio.")
        if not sku:
            raise ValueError("El código SKU es obligatorio.")

        dup = cur.execute(
            "SELECT id FROM products WHERE LOWER(sku) = LOWER(?) AND id != ?", (sku, pid)
        ).fetchone()
        if dup:
            raise ValueError(f"Ya existe otro producto con el código SKU '{sku}'.")

        try:
            unit_price = round(float(payload.get("unit_price", current["unit_price"])), 2)
        except (TypeError, ValueError):
            raise ValueError("Ingresa un precio unitario en USD válido.")
        if unit_price < 0:
            raise ValueError("El precio unitario no puede ser negativo.")

        try:
            stock = int(payload.get("stock", current["stock"]))
        except (TypeError, ValueError):
            raise ValueError("Ingresa una cantidad de stock válida.")
        if stock < 0:
            raise ValueError("El stock no puede ser negativo.")

        active = 1 if payload.get("active", current["active"]) else 0

        cur.execute(
            """
            UPDATE products
            SET sku = ?, name = ?, category = ?, description = ?, unit = ?, unit_price = ?, stock = ?, active = ?
            WHERE id = ?
            """,
            (sku, name, category, description, unit, unit_price, stock, active, pid),
        )
        conn.commit()
        row = cur.execute("SELECT * FROM products WHERE id = ?", (pid,)).fetchone()
        return dict(row)
    finally:
        conn.close()


def delete_product(product_id: Any) -> bool:
    try:
        pid = int(product_id)
    except (TypeError, ValueError):
        return False

    conn = get_connection()
    try:
        cur = conn.cursor()
        res = cur.execute("UPDATE products SET active = 0 WHERE id = ? AND active = 1", (pid,))
        conn.commit()
        return res.rowcount > 0
    finally:
        conn.close()


def _attach_items(conn: sqlite3.Connection, orders: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    if not orders:
        return []
    ids = [o["id"] for o in orders]
    placeholders = ",".join("?" for _ in ids)
    item_rows = conn.execute(
        f"SELECT * FROM order_items WHERE order_id IN ({placeholders}) ORDER BY id",
        ids,
    ).fetchall()
    by_order: Dict[int, List[Dict[str, Any]]] = {oid: [] for oid in ids}
    for row in item_rows:
        by_order[row["order_id"]].append(dict(row))
    for o in orders:
        items = by_order.get(o["id"], [])
        o["items"] = items
        o["items_count"] = sum(i["quantity"] for i in items)
        o.setdefault("customer_phone", "")
        o["customer_id_number"] = o.get("customer_tax_id") or ""
        rate = float(o.get("exchange_rate") or 1.0)
        o["subtotal_bs"] = round(float(o.get("subtotal_bs") or (float(o["subtotal"]) * rate)), 2)
        o["tax_amount_bs"] = round(float(o.get("tax_amount_bs") or (float(o["tax_amount"]) * rate)), 2)
        o["total_bs"] = round(float(o.get("total_bs") or (float(o["total"]) * rate)), 2)
    return orders


def list_orders(
    status: Optional[str] = None,
    date_from: Optional[str] = None,
    date_to: Optional[str] = None,
    search: Optional[str] = None,
    limit: int = 200,
) -> List[Dict[str, Any]]:
    conn = get_connection()
    try:
        query = "SELECT * FROM orders WHERE 1=1"
        params: List[Any] = []
        if status and status in VALID_STATUSES:
            query += " AND status = ?"
            params.append(status)
        if date_from:
            query += " AND substr(created_at, 1, 10) >= ?"
            params.append(date_from[:10])
        if date_to:
            query += " AND substr(created_at, 1, 10) <= ?"
            params.append(date_to[:10])
        if search:
            term = f"%{search.strip().lower()}%"
            query += (
                " AND (LOWER(order_code) LIKE ? OR LOWER(customer_company) LIKE ?"
                " OR LOWER(customer_contact) LIKE ? OR LOWER(customer_tax_id) LIKE ?"
                " OR LOWER(COALESCE(customer_phone, '')) LIKE ? OR LOWER(COALESCE(payment_method, '')) LIKE ?)"
            )
            params.extend([term, term, term, term, term, term])
        query += " ORDER BY created_at DESC, id DESC LIMIT ?"
        params.append(max(1, min(limit, 1000)))
        rows = [dict(r) for r in conn.execute(query, params).fetchall()]
        return _attach_items(conn, rows)
    finally:
        conn.close()


def get_order_by_id(order_id: Any) -> Optional[Dict[str, Any]]:
    try:
        oid = int(order_id)
    except (TypeError, ValueError):
        return None
    conn = get_connection()
    try:
        row = conn.execute("SELECT * FROM orders WHERE id = ?", (oid,)).fetchone()
        if not row:
            return None
        return _attach_items(conn, [dict(row)])[0]
    finally:
        conn.close()


def create_order(payload: Dict[str, Any]) -> Dict[str, Any]:
    customer_name = str(
        payload.get("customer_name")
        or payload.get("customer_contact")
        or payload.get("customer_company")
        or ""
    ).strip()
    customer_company = str(payload.get("customer_company") or customer_name).strip()
    customer_contact = str(payload.get("customer_contact") or customer_name).strip()
    customer_id_number = str(
        payload.get("customer_id_number") or payload.get("customer_tax_id") or ""
    ).strip()
    customer_phone = str(payload.get("customer_phone") or "").strip()
    customer_email = str(payload.get("customer_email") or "").strip()
    notes = str(payload.get("notes") or "").strip()
    source = str(payload.get("source") or "Nota de Entrega").strip() or "Nota de Entrega"
    items_input = payload.get("items") or []

    if not customer_contact:
        raise ValueError("El nombre y apellido del cliente es obligatorio.")
    if not customer_id_number:
        raise ValueError("El número de identificación del cliente es obligatorio.")
    if not customer_phone:
        raise ValueError("El número telefónico del cliente es obligatorio.")
    if customer_email and "@" not in customer_email:
        raise ValueError("Ingrese un correo válido.")
    if not isinstance(items_input, list) or len(items_input) == 0:
        raise ValueError("Debe seleccionar al menos un producto.")

    payment_method, payment_currency, tax_rate = config.resolve_payment_terms(
        str(payload.get("payment_method") or ""),
        str(payload.get("payment_currency") or ""),
    )

    rate_info = bcv.get_rate()
    exchange_rate = round(float(rate_info["rate"]), 4)

    conn = get_connection()
    try:
        cur = conn.cursor()
        resolved_items = []
        qty_by_product: Dict[int, int] = {}
        products_by_id: Dict[int, Dict[str, Any]] = {}
        subtotal = 0.0

        for entry in items_input:
            product_id = entry.get("product_id")
            sku = entry.get("sku")
            qty = int(entry.get("quantity", 0))
            if qty <= 0:
                raise ValueError("La cantidad de cada producto debe ser mayor a cero.")

            if product_id is not None and str(product_id).strip() != "":
                prod = cur.execute("SELECT * FROM products WHERE id = ? AND active = 1", (int(product_id),)).fetchone()
            elif sku:
                prod = cur.execute("SELECT * FROM products WHERE sku = ? AND active = 1", (str(sku),)).fetchone()
            else:
                raise ValueError("Cada ítem debe incluir product_id o sku.")

            if not prod:
                raise ValueError(f"Producto no encontrado: {product_id or sku}")

            prod_dict = dict(prod)
            pid = int(prod_dict["id"])
            products_by_id[pid] = prod_dict
            qty_by_product[pid] = qty_by_product.get(pid, 0) + qty

            line_total = round(float(prod_dict["unit_price"]) * qty, 2)
            subtotal += line_total
            resolved_items.append((prod_dict, qty, line_total))

        # Validate available stock
        for pid, requested_qty in qty_by_product.items():
            prod_dict = products_by_id[pid]
            available_stock = int(prod_dict.get("stock") or 0)
            if available_stock <= 0:
                raise ValueError(
                    f"El producto '{prod_dict['name']}' ({prod_dict['sku']}) no tiene stock disponible."
                )
            if requested_qty > available_stock:
                raise ValueError(
                    f"Stock insuficiente para '{prod_dict['name']}' ({prod_dict['sku']}): "
                    f"disponible {available_stock}, solicitado {requested_qty}."
                )

        gross_total = round(subtotal, 2)
        base_net = round(gross_total / (1.0 + config.TAX_RATE_BS), 2)
        if tax_rate > 0:
            subtotal = base_net
            tax_amount = round(gross_total - base_net, 2)
            total = gross_total
        else:
            subtotal = base_net
            tax_amount = 0.0
            total = base_net

        subtotal_bs = round(subtotal * exchange_rate, 2)
        tax_amount_bs = round(tax_amount * exchange_rate, 2)
        total_bs = round(total * exchange_rate, 2)

        now_iso = _iso_now()
        year = datetime.now(timezone.utc).year
        last_id = cur.execute("SELECT COALESCE(MAX(id), 0) FROM orders").fetchone()[0]
        order_code = f"DLS-{year}-{last_id + 1:04d}"

        cur.execute(
            """
            INSERT INTO orders (
                order_code, customer_company, customer_tax_id, customer_contact,
                customer_phone, customer_email, notes,
                payment_method, payment_currency, exchange_rate,
                subtotal, tax_rate, tax_amount, total,
                subtotal_bs, tax_amount_bs, total_bs,
                currency, status, source, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Pendiente', ?, ?, ?)
            """,
            (
                order_code,
                customer_company,
                customer_id_number,
                customer_contact,
                customer_phone,
                customer_email,
                notes,
                payment_method,
                payment_currency,
                exchange_rate,
                subtotal,
                tax_rate,
                tax_amount,
                total,
                subtotal_bs,
                tax_amount_bs,
                total_bs,
                config.CURRENCY_CODE,
                source,
                now_iso,
                now_iso,
            ),
        )
        order_id = cur.lastrowid

        for prod, qty, line_total in resolved_items:
            cur.execute(
                """
                INSERT INTO order_items (
                    order_id, product_id, sku, product_name, unit, quantity, unit_price, line_total
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    order_id,
                    prod["id"],
                    prod["sku"],
                    prod["name"],
                    prod["unit"],
                    qty,
                    prod["unit_price"],
                    line_total,
                ),
            )

        # Deduct stock atomically
        for pid, requested_qty in qty_by_product.items():
            res = cur.execute(
                "UPDATE products SET stock = stock - ? WHERE id = ? AND active = 1 AND stock >= ?",
                (requested_qty, pid, requested_qty),
            )
            if res.rowcount != 1:
                prod_dict = products_by_id[pid]
                raise ValueError(
                    f"Stock insuficiente al confirmar '{prod_dict['name']}' ({prod_dict['sku']})."
                )

        conn.commit()
        row = cur.execute("SELECT * FROM orders WHERE id = ?", (order_id,)).fetchone()
        return _attach_items(conn, [dict(row)])[0]
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def update_order_status(order_id: Any, new_status: str) -> Optional[Dict[str, Any]]:
    if new_status not in VALID_STATUSES:
        raise ValueError(f"Estado inválido. Valores permitidos: {', '.join(VALID_STATUSES)}")
    try:
        oid = int(order_id)
    except (TypeError, ValueError):
        return None
    conn = get_connection()
    try:
        cur = conn.cursor()
        exists = cur.execute("SELECT id FROM orders WHERE id = ?", (oid,)).fetchone()
        if not exists:
            return None
        now_iso = _iso_now()
        cur.execute(
            "UPDATE orders SET status = ?, updated_at = ? WHERE id = ?",
            (new_status, now_iso, oid),
        )
        conn.commit()
        row = cur.execute("SELECT * FROM orders WHERE id = ?", (oid,)).fetchone()
        return _attach_items(conn, [dict(row)])[0]
    finally:
        conn.close()


def get_metrics(
    status: Optional[str] = None,
    date_from: Optional[str] = None,
    date_to: Optional[str] = None,
    search: Optional[str] = None,
) -> Dict[str, Any]:
    orders = list_orders(status=status, date_from=date_from, date_to=date_to, search=search, limit=1000)
    total_orders = len(orders)
    total_revenue = round(sum(o["total"] for o in orders), 2)
    total_revenue_bs = round(sum(o.get("total_bs", 0.0) for o in orders), 2)
    avg_ticket = round(total_revenue / total_orders, 2) if total_orders else 0.0

    counts = {s: 0 for s in VALID_STATUSES}
    revenue_by_status = {s: 0.0 for s in VALID_STATUSES}
    counts_by_payment: Dict[str, int] = {}
    for o in orders:
        s = o["status"]
        counts[s] = counts.get(s, 0) + 1
        revenue_by_status[s] = round(revenue_by_status.get(s, 0.0) + o["total"], 2)
        pm = o.get("payment_method") or "Pago Móvil"
        counts_by_payment[pm] = counts_by_payment.get(pm, 0) + 1

    dispatched_rate = round((counts["Despachado"] / total_orders) * 100, 1) if total_orders else 0.0

    conn = get_connection()
    try:
        global_rows = conn.execute("SELECT status, COUNT(*) as cnt FROM orders GROUP BY status").fetchall()
        global_counts = {s: 0 for s in VALID_STATUSES}
        for r in global_rows:
            global_counts[r["status"]] = r["cnt"]
        global_total = sum(global_counts.values())
    finally:
        conn.close()

    return {
        "currency": config.CURRENCY_CODE,
        "total_orders": total_orders,
        "total_revenue": total_revenue,
        "total_revenue_bs": total_revenue_bs,
        "average_ticket": avg_ticket,
        "dispatch_rate_pct": dispatched_rate,
        "counts_by_status": counts,
        "revenue_by_status": revenue_by_status,
        "counts_by_payment": counts_by_payment,
        "global_counts": {"Todos": global_total, **global_counts},
    }


def list_webhook_logs(limit: int = 20) -> List[Dict[str, Any]]:
    conn = get_connection()
    try:
        rows = conn.execute("SELECT * FROM webhook_logs ORDER BY id DESC LIMIT ?", (limit,)).fetchall()
        result = []
        for r in rows:
            item = dict(r)
            try:
                item["payload"] = json.loads(item["payload_json"])
            except Exception:
                item["payload"] = {}
            result.append(item)
        return result
    finally:
        conn.close()


def record_webhook_simulation(target_system: str, order_id: Optional[int] = None) -> Dict[str, Any]:
    orders = list_orders(limit=1)
    order = get_order_by_id(order_id) if order_id else (orders[0] if orders else None)
    if not order:
        raise ValueError("Registra al menos un pedido antes de probar la sincronización.")

    erp_payload = {
        "event": "order.sync",
        "timestamp": _iso_now(),
        "external_reference": order["order_code"],
        "target_system": target_system,
        "customer": {
            "name": order["customer_contact"],
            "id_number": order["customer_id_number"],
            "phone": order["customer_phone"],
        },
        "payment": {
            "method": order["payment_method"],
            "currency": order["payment_currency"],
            "exchange_rate_bcv": order["exchange_rate"],
            "subtotal_usd": order["subtotal"],
            "tax_rate": order["tax_rate"],
            "tax_usd": order["tax_amount"],
            "total_usd": order["total"],
            "total_bs": order["total_bs"],
        },
        "status": order["status"],
        "line_items": order["items"],
    }

    conn = get_connection()
    try:
        now = _iso_now()
        cur = conn.cursor()
        cur.execute(
            """
            INSERT INTO webhook_logs (event_type, target_system, order_code, http_status, payload_json, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (
                "order.sync",
                target_system,
                order["order_code"],
                200,
                json.dumps(erp_payload, ensure_ascii=False),
                now,
            ),
        )
        conn.commit()
        return {
            "id": cur.lastrowid,
            "event_type": "order.sync",
            "target_system": target_system,
            "order_code": order["order_code"],
            "http_status": 200,
            "created_at": now,
            "payload": erp_payload,
        }
    finally:
        conn.close()
