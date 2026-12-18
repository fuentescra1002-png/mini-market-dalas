"""Unified storage facade routing transparently to Supabase PostgreSQL or local SQLite."""
from backend import bcv, config, database, supabase_store

LOW_STOCK_THRESHOLD = 10


def _backend():
    return supabase_store if config.USE_SUPABASE else database


def backend_name() -> str:
    return f"Supabase PostgreSQL ({config.SUPABASE_URL})" if config.USE_SUPABASE else "SQLite local (data/dalas.db)"


def init_db() -> None:
    _backend().init_db()


def get_user_by_email(email: str):
    return _backend().get_user_by_email(email)


def list_products(category=None, search=None, available_only=False):
    return _backend().list_products(category=category, search=search, available_only=available_only)


def create_product(payload):
    return _backend().create_product(payload)


def update_product(product_id, payload):
    return _backend().update_product(product_id, payload)


def delete_product(product_id):
    return _backend().delete_product(product_id)


def get_inventory(category=None, search=None, include_out_of_stock=False):
    """Return available products (stock > 0 by default), categories, and USD/Bs. availability KPIs."""
    all_active = _backend().list_products(available_only=False)
    available_all = [p for p in all_active if int(p.get("stock") or 0) > 0]
    out_of_stock_all = [p for p in all_active if int(p.get("stock") or 0) <= 0]

    base_list = all_active if include_out_of_stock else available_all

    total_active = len(all_active)
    available_count = len(available_all)
    out_of_stock_count = len(out_of_stock_all)
    availability_rate_pct = round((available_count / total_active) * 100, 1) if total_active else 0.0

    categories = sorted({p["category"] for p in base_list})
    category_counts = {"Todos": len(base_list)}
    for p in base_list:
        cat = p["category"]
        category_counts[cat] = category_counts.get(cat, 0) + 1

    filtered = base_list
    if category and category != "Todos":
        filtered = [p for p in filtered if p["category"] == category]
    if search:
        term = search.strip().lower()
        filtered = [
            p
            for p in filtered
            if term in p["name"].lower()
            or term in p["sku"].lower()
            or term in p["description"].lower()
            or term in p["category"].lower()
        ]

    rate = float(bcv.get_rate()["rate"])
    total_units = sum(max(0, int(p.get("stock") or 0)) for p in filtered)
    inventory_value = round(
        sum(float(p.get("unit_price") or 0) * max(0, int(p.get("stock") or 0)) for p in filtered),
        2,
    )
    inventory_value_bs = round(inventory_value * rate, 2)
    low_stock_count = sum(1 for p in filtered if 0 < int(p.get("stock") or 0) <= LOW_STOCK_THRESHOLD)

    return {
        "products": filtered,
        "categories": categories,
        "category_counts": category_counts,
        "summary": {
            "currency": config.CURRENCY_CODE,
            "exchange_rate": rate,
            "total_active_products": total_active,
            "available_products": available_count,
            "filtered_products": len(filtered),
            "out_of_stock_products": out_of_stock_count,
            "availability_rate_pct": availability_rate_pct,
            "total_units": total_units,
            "inventory_value": inventory_value,
            "inventory_value_bs": inventory_value_bs,
            "low_stock_threshold": LOW_STOCK_THRESHOLD,
            "low_stock_count": low_stock_count,
            "categories_count": len(categories),
        },
    }


def list_orders(status=None, date_from=None, date_to=None, search=None, limit=200):
    return _backend().list_orders(status=status, date_from=date_from, date_to=date_to, search=search, limit=limit)


def get_order_by_id(order_id):
    return _backend().get_order_by_id(order_id)


def create_order(payload):
    return _backend().create_order(payload)


def update_order_status(order_id, new_status):
    return _backend().update_order_status(order_id, new_status)


def get_metrics(status=None, date_from=None, date_to=None, search=None):
    return _backend().get_metrics(status=status, date_from=date_from, date_to=date_to, search=search)


def list_webhook_logs(limit=20):
    return _backend().list_webhook_logs(limit=limit)


def record_webhook_simulation(target_system, order_id=None):
    return _backend().record_webhook_simulation(target_system, order_id=order_id)
