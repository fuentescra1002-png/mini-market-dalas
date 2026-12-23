"""Supabase PostgREST adapter for Mini Market Dalas, C.A.
Compatible with supabase_schema.sql (clientes, productos, pedidos, pedido_detalles).
"""
from datetime import datetime, timezone
import json
import re
import threading
from typing import Any, Dict, List, Optional
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from backend import auth, bcv, config

VALID_STATUSES = ("Pendiente", "Aprobado", "Despachado", "Cancelado")
_SYNTHETIC_EMAIL_SUFFIX = "@cliente.dalas.local"
_SYNTHETIC_EMAIL_RE = re.compile(r"^id\.(.+)@cliente\.dalas\.local$", re.IGNORECASE)

_webhook_lock = threading.Lock()
_webhook_logs: List[Dict[str, Any]] = []
_users_cache: Optional[Dict[str, Dict[str, Any]]] = None


def _iso_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def _encode_synthetic_email(id_number: str, fallback: str = "") -> str:
    raw = (id_number or fallback or "cliente").strip()
    slug = re.sub(r"[^A-Za-z0-9._-]+", "_", raw).strip("_") or "cliente"
    return f"id.{slug}{_SYNTHETIC_EMAIL_SUFFIX}"


def _decode_synthetic_email(email: str) -> Optional[str]:
    match = _SYNTHETIC_EMAIL_RE.match((email or "").strip())
    if not match:
        return None
    return match.group(1).replace("_", " ")


def _headers(extra: Optional[Dict[str, str]] = None) -> Dict[str, str]:
    key = config.SUPABASE_KEY
    hdrs = {
        "apikey": key,
        "Content-Type": "application/json",
        "Accept": "application/json",
    }
    if key.startswith("eyJ"):
        hdrs["Authorization"] = f"Bearer {key}"
    if extra:
        hdrs.update(extra)
    return hdrs


def _request(
    method: str,
    table_or_path: str,
    params: Optional[Dict[str, str]] = None,
    body: Any = None,
    prefer: Optional[str] = None,
) -> Any:
    url = f"{config.SUPABASE_URL}/rest/v1/{table_or_path.lstrip('/')}"
    if params:
        url = f"{url}?{urlencode(params, safe='(),*.:')}"
    extra = {"Prefer": prefer} if prefer else None
    data = json.dumps(body, ensure_ascii=False).encode("utf-8") if body is not None else None
    req = Request(url, data=data, headers=_headers(extra), method=method)
    try:
        with urlopen(req, timeout=15) as resp:
            raw = resp.read().decode("utf-8").strip()
            return json.loads(raw) if raw else None
    except HTTPError as exc:
        err_body = exc.read().decode("utf-8", errors="replace")
        try:
            err_json = json.loads(err_body)
            detail = err_json.get("message") or err_json.get("hint") or err_body
        except Exception:
            detail = err_body
        raise RuntimeError(f"Error Supabase HTTP {exc.code}: {detail}") from exc
    except URLError as exc:
        raise RuntimeError(f"No se pudo conectar con Supabase ({config.SUPABASE_URL}): {exc.reason}") from exc


def _map_product(row: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "id": str(row["id"]),
        "sku": str(row.get("codigo_sku") or ""),
        "name": str(row.get("nombre") or ""),
        "category": str(row.get("categoria") or "Confitería"),
        "description": str(row.get("descripcion") or ""),
        "unit": str(row.get("unidad") or "Unidad"),
        "unit_price": round(float(row.get("precio_unitario") or 0), 2),
        "stock": int(row.get("stock_disponible") or 0),
        "active": 1 if row.get("activo", True) else 0,
    }


def _format_order_code(numero_orden: Any, fecha_pedido: str) -> str:
    year = str(fecha_pedido or "")[:4]
    if not year.isdigit():
        year = str(datetime.now(timezone.utc).year)
    try:
        return f"DLS-{year}-{int(numero_orden):04d}"
    except Exception:
        return f"DLS-{year}-{str(numero_orden)[:6]}"


def _map_order(row: Dict[str, Any]) -> Dict[str, Any]:
    cliente = row.get("clientes") or {}
    detalles = row.get("pedido_detalles") or []
    fecha = row.get("fecha_pedido") or _iso_now()
    numero = row.get("numero_orden") or 0

    items = []
    subtotal_calc = 0.0
    for d in detalles:
        prod = d.get("productos") or {}
        qty = int(d.get("cantidad") or 0)
        unit_price = round(float(d.get("precio_unitario") or 0), 2)
        line_total = round(float(d.get("subtotal") if d.get("subtotal") is not None else unit_price * qty), 2)
        subtotal_calc += line_total
        items.append(
            {
                "id": str(d.get("id") or ""),
                "order_id": str(row["id"]),
                "product_id": str(d.get("producto_id") or ""),
                "sku": prod.get("codigo_sku") or str(d.get("producto_id") or "")[:8],
                "product_name": prod.get("nombre") or "Producto",
                "unit": prod.get("unidad") or "Unidad",
                "quantity": qty,
                "unit_price": unit_price,
                "line_total": line_total,
            }
        )

    payment_method = str(row.get("metodo_pago") or "Pago Móvil")
    payment_currency = str(row.get("moneda_pago") or ("USD" if "USD" in payment_method else "VES"))
    exchange_rate = round(float(row.get("tasa_bcv") or bcv.get_rate()["rate"]), 4)

    total = round(float(row.get("total") or 0), 2)
    tax_rate = float(row["iva_tasa"]) if row.get("iva_tasa") is not None else (
        config.TAX_RATE_BS if payment_currency == "VES" else 0.0
    )
    subtotal = round(float(row["subtotal_usd"]), 2) if row.get("subtotal_usd") is not None else round(subtotal_calc, 2)
    tax_amount = round(float(row["iva_usd"]), 2) if row.get("iva_usd") is not None else round(max(0.0, total - subtotal), 2)

    subtotal_bs = round(subtotal * exchange_rate, 2)
    tax_amount_bs = round(tax_amount * exchange_rate, 2)
    total_bs = round(float(row["total_bs"]), 2) if row.get("total_bs") is not None else round(total * exchange_rate, 2)

    raw_email = cliente.get("email") or ""
    decoded_id = _decode_synthetic_email(raw_email)
    customer_id_number = str(cliente.get("identificacion") or decoded_id or cliente.get("telefono") or "N/A")
    customer_email = "" if decoded_id is not None else raw_email

    return {
        "id": str(row["id"]),
        "numero_orden": numero,
        "order_code": _format_order_code(numero, fecha),
        "customer_id": str(row.get("cliente_id") or ""),
        "customer_company": cliente.get("nombre_empresa") or "Cliente",
        "customer_tax_id": customer_id_number,
        "customer_id_number": customer_id_number,
        "customer_phone": cliente.get("telefono") or "",
        "customer_contact": cliente.get("contacto_nombre") or "—",
        "customer_email": customer_email,
        "notes": row.get("notas") or "",
        "payment_method": payment_method,
        "payment_currency": payment_currency,
        "exchange_rate": exchange_rate,
        "subtotal": subtotal,
        "tax_rate": tax_rate,
        "tax_amount": tax_amount,
        "total": total,
        "subtotal_bs": subtotal_bs,
        "tax_amount_bs": tax_amount_bs,
        "total_bs": total_bs,
        "currency": config.CURRENCY_CODE,
        "status": row.get("estado") or "Pendiente",
        "source": row.get("tipo_documento") or "Nota de Entrega",
        "created_at": fecha,
        "updated_at": fecha,
        "items": items,
        "items_count": sum(i["quantity"] for i in items),
    }


def _init_users() -> Dict[str, Dict[str, Any]]:
    global _users_cache
    if _users_cache is None:
        users = {
            config.ADMIN_EMAIL.lower(): {
                "id": "dalas-admin-001",
                "email": config.ADMIN_EMAIL,
                "password_hash": auth.hash_password(config.ADMIN_PASSWORD),
                "full_name": config.ADMIN_NAME,
                "role": "admin",
                "company": config.BRAND_NAME,
            }
        }
        if config.SELLER_EMAIL and config.SELLER_PASSWORD:
            users[config.SELLER_EMAIL.lower()] = {
                "id": "dalas-seller-001",
                "email": config.SELLER_EMAIL,
                "password_hash": auth.hash_password(config.SELLER_PASSWORD),
                "full_name": config.SELLER_NAME,
                "role": "client",
                "company": config.BRAND_NAME,
            }
        _users_cache = users
    return _users_cache


def init_db() -> None:
    _init_users()
    # Lightweight connectivity check against productos table
    _request("GET", "productos", params={"select": "id", "limit": "1"})


def get_user_by_email(email: str) -> Optional[Dict[str, Any]]:
    return _init_users().get(email.strip().lower())


def list_products(
    category: Optional[str] = None,
    search: Optional[str] = None,
    available_only: bool = False,
) -> List[Dict[str, Any]]:
    params = {"select": "*", "activo": "eq.true", "order": "codigo_sku.asc"}
    if available_only:
        params["stock_disponible"] = "gt.0"
    rows = _request("GET", "productos", params=params) or []
    products = [_map_product(r) for r in rows]
    if available_only:
        products = [p for p in products if int(p["stock"]) > 0]
    if category and category != "Todos":
        products = [p for p in products if p["category"] == category]
    if search:
        term = search.strip().lower()
        products = [
            p
            for p in products
            if term in p["name"].lower()
            or term in p["sku"].lower()
            or term in p["description"].lower()
            or term in p["category"].lower()
        ]
    return products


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

    if not sku:
        existing = _request("GET", "productos", params={"select": "codigo_sku"}) or []
        used = {str(r.get("codigo_sku") or "").upper() for r in existing}
        n = len(used) + 1
        while f"DLS-{n:04d}" in used:
            n += 1
        sku = f"DLS-{n:04d}"

    rows = _request(
        "POST",
        "productos",
        body={
            "codigo_sku": sku,
            "nombre": name,
            "categoria": category,
            "descripcion": description,
            "unidad": unit,
            "precio_unitario": unit_price,
            "stock_disponible": stock,
            "activo": True,
        },
        prefer="return=representation",
    )
    if not rows:
        raise RuntimeError("No se pudo crear el producto en Supabase.")
    return _map_product(rows[0])


def update_product(product_id: Any, payload: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    pid = str(product_id).strip()
    existing_rows = _request("GET", "productos", params={"select": "*", "id": f"eq.{pid}", "limit": "1"}) or []
    if not existing_rows:
        return None
    current = _map_product(existing_rows[0])

    name = str(payload.get("name", current["name"])).strip()
    sku = str(payload.get("sku", current["sku"])).strip().upper()
    category = str(payload.get("category", current["category"])).strip() or current["category"]
    description = str(payload.get("description", current["description"])).strip()
    unit = str(payload.get("unit", current["unit"])).strip() or current["unit"]
    if not name or not sku:
        raise ValueError("El nombre y código SKU del producto son obligatorios.")

    unit_price = round(float(payload.get("unit_price", current["unit_price"])), 2)
    if unit_price < 0:
        raise ValueError("El precio unitario no puede ser negativo.")
    stock = int(payload.get("stock", current["stock"]))
    if stock < 0:
        raise ValueError("El stock no puede ser negativo.")
    active = bool(payload.get("active", bool(current["active"])))

    rows = _request(
        "PATCH",
        "productos",
        params={"id": f"eq.{pid}"},
        body={
            "codigo_sku": sku,
            "nombre": name,
            "categoria": category,
            "descripcion": description,
            "unidad": unit,
            "precio_unitario": unit_price,
            "stock_disponible": stock,
            "activo": active,
        },
        prefer="return=representation",
    )
    if not rows:
        return None
    return _map_product(rows[0])


def delete_product(product_id: Any) -> bool:
    pid = str(product_id).strip()
    rows = _request(
        "PATCH",
        "productos",
        params={"id": f"eq.{pid}"},
        body={"activo": False},
        prefer="return=representation",
    )
    return bool(rows)


def _fetch_all_orders_raw(limit: int = 500) -> List[Dict[str, Any]]:
    rows = _request(
        "GET",
        "pedidos",
        params={
            "select": "*,clientes(*),pedido_detalles(*,productos(id,codigo_sku,nombre,unidad,precio_unitario))",
            "order": "fecha_pedido.desc",
            "limit": str(max(1, min(limit, 1000))),
        },
    ) or []
    return [_map_order(r) for r in rows]


def list_orders(
    status: Optional[str] = None,
    date_from: Optional[str] = None,
    date_to: Optional[str] = None,
    search: Optional[str] = None,
    limit: int = 200,
) -> List[Dict[str, Any]]:
    orders = _fetch_all_orders_raw(limit=max(limit, 500))
    result = []
    term = search.strip().lower() if search else None
    for o in orders:
        if status and status in VALID_STATUSES and o["status"] != status:
            continue
        order_date = str(o["created_at"])[:10]
        if date_from and order_date < date_from[:10]:
            continue
        if date_to and order_date > date_to[:10]:
            continue
        if term:
            haystack = " ".join(
                [
                    o["order_code"],
                    o["customer_company"],
                    o["customer_contact"],
                    o["customer_tax_id"],
                    o.get("customer_phone", ""),
                    o.get("payment_method", ""),
                ]
            ).lower()
            if term not in haystack:
                continue
        result.append(o)
    return result[:limit]


def get_order_by_id(order_id: Any) -> Optional[Dict[str, Any]]:
    oid = str(order_id).strip()
    rows = _request(
        "GET",
        "pedidos",
        params={
            "select": "*,clientes(*),pedido_detalles(*,productos(id,codigo_sku,nombre,unidad,precio_unitario))",
            "id": f"eq.{oid}",
            "limit": "1",
        },
    ) or []
    if not rows:
        return None
    return _map_order(rows[0])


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
    customer_email_raw = str(payload.get("customer_email") or "").strip().lower()
    notes = str(payload.get("notes") or "").strip()
    doc_type = str(payload.get("source") or "Nota de Entrega").strip() or "Nota de Entrega"
    items_input = payload.get("items") or []

    if not customer_contact:
        raise ValueError("El nombre y apellido del cliente es obligatorio.")
    if not customer_id_number:
        raise ValueError("El número de identificación del cliente es obligatorio.")
    if not customer_phone:
        raise ValueError("El número telefónico del cliente es obligatorio.")
    if not isinstance(items_input, list) or len(items_input) == 0:
        raise ValueError("Debe seleccionar al menos un producto.")

    payment_method, payment_currency, tax_rate = config.resolve_payment_terms(
        str(payload.get("payment_method") or ""),
        str(payload.get("payment_currency") or ""),
    )
    exchange_rate = round(float(bcv.get_rate()["rate"]), 4)

    db_email = customer_email_raw or _encode_synthetic_email(customer_id_number, customer_phone or customer_contact)

    catalog = list_products()
    by_id = {p["id"]: p for p in catalog}
    by_sku = {p["sku"]: p for p in catalog}

    resolved_items = []
    qty_by_product: Dict[str, int] = {}
    subtotal = 0.0
    for entry in items_input:
        qty = int(entry.get("quantity", 0))
        if qty <= 0:
            raise ValueError("La cantidad de cada producto debe ser mayor a cero.")
        pid = str(entry.get("product_id") or "").strip()
        sku = str(entry.get("sku") or "").strip()
        prod = by_id.get(pid) if pid else by_sku.get(sku)
        if not prod:
            raise ValueError(f"Producto no encontrado en Supabase: {pid or sku}")
        qty_by_product[prod["id"]] = qty_by_product.get(prod["id"], 0) + qty
        line_total = round(prod["unit_price"] * qty, 2)
        subtotal += line_total
        resolved_items.append((prod, qty, line_total))

    for prod_id, requested_qty in qty_by_product.items():
        prod = by_id[prod_id]
        available_stock = int(prod.get("stock") or 0)
        if available_stock <= 0:
            raise ValueError(f"El producto '{prod['name']}' ({prod['sku']}) no tiene stock disponible.")
        if requested_qty > available_stock:
            raise ValueError(
                f"Stock insuficiente para '{prod['name']}' ({prod['sku']}): "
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
    total_bs = round(total * exchange_rate, 2)

    client_rows = _request(
        "POST",
        "clientes",
        params={"on_conflict": "email"},
        body={
            "nombre_empresa": customer_company,
            "contacto_nombre": customer_contact,
            "identificacion": customer_id_number,
            "email": db_email,
            "telefono": customer_phone or None,
        },
        prefer="resolution=merge-duplicates,return=representation",
    )
    if not client_rows:
        raise RuntimeError("No se pudo registrar el cliente en Supabase.")
    cliente_id = client_rows[0]["id"]

    order_rows = _request(
        "POST",
        "pedidos",
        body={
            "cliente_id": cliente_id,
            "estado": "Pendiente",
            "moneda_pago": payment_currency,
            "metodo_pago": payment_method,
            "tipo_documento": doc_type,
            "tasa_bcv": exchange_rate,
            "subtotal_usd": subtotal,
            "iva_tasa": tax_rate,
            "iva_usd": tax_amount,
            "total": total,
            "total_bs": total_bs,
            "notas": notes or None,
        },
        prefer="return=representation",
    )
    if not order_rows:
        raise RuntimeError("No se pudo crear el pedido en Supabase.")
    pedido_id = order_rows[0]["id"]

    detalles_payload = [
        {
            "pedido_id": pedido_id,
            "producto_id": prod["id"],
            "cantidad": qty,
            "precio_unitario": prod["unit_price"],
            "subtotal": line_total,
        }
        for prod, qty, line_total in resolved_items
    ]
    _request("POST", "pedido_detalles", body=detalles_payload, prefer="return=minimal")

    for prod_id, requested_qty in qty_by_product.items():
        new_stock = max(0, int(by_id[prod_id]["stock"]) - requested_qty)
        _request(
            "PATCH",
            "productos",
            params={"id": f"eq.{prod_id}"},
            body={"stock_disponible": new_stock},
            prefer="return=minimal",
        )

    created = get_order_by_id(pedido_id)
    if not created:
        raise RuntimeError("Pedido creado pero no se pudo recuperar de Supabase.")
    return created


def update_order_status(order_id: Any, new_status: str) -> Optional[Dict[str, Any]]:
    if new_status not in VALID_STATUSES:
        raise ValueError(f"Estado inválido. Valores permitidos: {', '.join(VALID_STATUSES)}")
    oid = str(order_id).strip()
    updated = _request(
        "PATCH",
        "pedidos",
        params={"id": f"eq.{oid}"},
        body={"estado": new_status},
        prefer="return=representation",
    )
    if not updated:
        return None
    return get_order_by_id(oid)


def get_metrics(
    status: Optional[str] = None,
    date_from: Optional[str] = None,
    date_to: Optional[str] = None,
    search: Optional[str] = None,
) -> Dict[str, Any]:
    all_orders = _fetch_all_orders_raw(limit=1000)
    global_counts = {s: 0 for s in VALID_STATUSES}
    for o in all_orders:
        st = o["status"]
        global_counts[st] = global_counts.get(st, 0) + 1

    filtered = list_orders(status=status, date_from=date_from, date_to=date_to, search=search, limit=1000)
    total_orders = len(filtered)
    total_revenue = round(sum(o["total"] for o in filtered), 2)
    total_revenue_bs = round(sum(o.get("total_bs", 0.0) for o in filtered), 2)
    avg_ticket = round(total_revenue / total_orders, 2) if total_orders else 0.0

    counts = {s: 0 for s in VALID_STATUSES}
    revenue_by_status = {s: 0.0 for s in VALID_STATUSES}
    counts_by_payment: Dict[str, int] = {}
    for o in filtered:
        s = o["status"]
        counts[s] = counts.get(s, 0) + 1
        revenue_by_status[s] = round(revenue_by_status.get(s, 0.0) + o["total"], 2)
        pm = o.get("payment_method") or "Pago Móvil"
        counts_by_payment[pm] = counts_by_payment.get(pm, 0) + 1

    dispatched_rate = round((counts["Despachado"] / total_orders) * 100, 1) if total_orders else 0.0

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
        "global_counts": {"Todos": len(all_orders), **global_counts},
    }


def list_webhook_logs(limit: int = 20) -> List[Dict[str, Any]]:
    with _webhook_lock:
        return list(reversed(_webhook_logs))[:limit]


def record_webhook_simulation(target_system: str, order_id: Optional[Any] = None) -> Dict[str, Any]:
    order = get_order_by_id(order_id) if order_id else None
    if not order:
        latest = list_orders(limit=1)
        order = latest[0] if latest else None
    if not order:
        raise ValueError("Registra al menos un pedido antes de probar la sincronización.")

    payload = {
        "event": "order.sync",
        "timestamp": _iso_now(),
        "external_reference": order["order_code"],
        "target_system": target_system,
        "payment_method": order["payment_method"],
        "exchange_rate_bcv": order["exchange_rate"],
        "total_usd": order["total"],
        "total_bs": order["total_bs"],
    }
    with _webhook_lock:
        entry = {
            "id": len(_webhook_logs) + 1,
            "event_type": "order.sync",
            "target_system": target_system,
            "order_code": order["order_code"],
            "http_status": 200,
            "created_at": _iso_now(),
            "payload": payload,
        }
        _webhook_logs.append(entry)
        return entry
