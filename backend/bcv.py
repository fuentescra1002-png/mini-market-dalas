"""Resilient BCV (Banco Central de Venezuela) USD/VES exchange rate service.

Cascades across public no-key JSON APIs (ve.dolarapi.com -> pydolarve -> open.er-api)
with TTL caching, automatic periodic background polling so rate changes at BCV
propagate immediately via SSE, and optional admin manual override.
"""
from datetime import datetime, timezone
import json
import threading
import time
from typing import Any, Dict, Optional
from urllib.request import Request, urlopen

from backend import config, events


_lock = threading.Lock()
_state: Dict[str, Any] = {
    "rate": config.BCV_FALLBACK_RATE,
    "source": "Tasa base de respaldo",
    "mode": "auto",  # "auto" | "manual"
    "updated_at": None,
    "fetched_at_ts": 0.0,
    "live": False,
}
_poller_started = False


def _iso_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def _http_get_json(url: str, timeout: float = 8.0) -> Any:
    req = Request(
        url,
        headers={
            "Accept": "application/json",
            "User-Agent": "MiniMarketDalas/1.0 (+https://minimarketdalas.ve)",
        },
        method="GET",
    )
    with urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _fetch_from_providers() -> Optional[Dict[str, Any]]:
    # Provider 1: DolarAPI Venezuela (CDN-backed official BCV JSON, no key required)
    try:
        data = _http_get_json("https://ve.dolarapi.com/v1/dolares/oficial")
        val = data.get("promedio") or data.get("venta") or data.get("compra")
        rate = round(float(val), 4)
        if rate > 0:
            return {
                "rate": rate,
                "source": "BCV Oficial · DolarAPI",
                "updated_at": data.get("fechaActualizacion") or _iso_now(),
                "live": True,
            }
    except Exception:
        pass

    # Provider 2: PyDolarVE official BCV endpoint
    try:
        data = _http_get_json("https://pydolarve.org/api/v2/dollar?monitor=bcv")
        val = data.get("price") or (data.get("monitors") or {}).get("bcv", {}).get("price")
        rate = round(float(val), 4)
        if rate > 0:
            return {
                "rate": rate,
                "source": "BCV Oficial · PyDolarVE",
                "updated_at": data.get("last_update") or _iso_now(),
                "live": True,
            }
    except Exception:
        pass

    # Provider 3: Open ExchangeRate API (VES reference fallback)
    try:
        data = _http_get_json("https://open.er-api.com/v6/latest/USD")
        ves = (data.get("rates") or {}).get("VES")
        rate = round(float(ves), 4)
        if rate > 0:
            return {
                "rate": rate,
                "source": "Referencia USD/VES · ExchangeRate",
                "updated_at": data.get("time_last_update_utc") or _iso_now(),
                "live": True,
            }
    except Exception:
        pass

    return None


def _snapshot() -> Dict[str, Any]:
    return {
        "currency_from": "USD",
        "currency_to": "VES",
        "rate": round(float(_state["rate"]), 4),
        "rate_display": round(float(_state["rate"]), 2),
        "source": _state["source"],
        "mode": _state["mode"],
        "updated_at": _state["updated_at"] or _iso_now(),
        "live": bool(_state["live"]),
    }


def get_rate(force_refresh: bool = False) -> Dict[str, Any]:
    """Return current BCV USD/VES rate, refreshing automatically when TTL expires."""
    now = time.time()
    with _lock:
        if _state["mode"] == "manual" and not force_refresh:
            return _snapshot()
        stale = (now - float(_state["fetched_at_ts"])) >= config.BCV_CACHE_TTL_SECONDS
        if not force_refresh and not stale and _state["live"]:
            return _snapshot()

    fetched = _fetch_from_providers()
    changed = False
    with _lock:
        if fetched:
            old_rate = round(float(_state["rate"]), 4)
            _state["rate"] = fetched["rate"]
            _state["source"] = fetched["source"]
            _state["updated_at"] = fetched["updated_at"]
            _state["live"] = True
            _state["mode"] = "auto"
            _state["fetched_at_ts"] = time.time()
            changed = abs(old_rate - fetched["rate"]) > 0.0001
        else:
            # Keep last known good rate (or fallback) and avoid hammering providers
            _state["fetched_at_ts"] = time.time() - max(0, config.BCV_CACHE_TTL_SECONDS - 90)
            if not _state["updated_at"]:
                _state["updated_at"] = _iso_now()
        snap = _snapshot()

    if changed:
        events.broker.publish("rate.updated", snap)
    return snap


def set_manual_rate(rate_value: float) -> Dict[str, Any]:
    """Allow administrator to pin a manual BCV rate temporarily."""
    rate = round(float(rate_value), 4)
    if rate <= 0:
        raise ValueError("La tasa BCV debe ser mayor a cero.")
    with _lock:
        _state["rate"] = rate
        _state["source"] = "Tasa fijada manualmente"
        _state["mode"] = "manual"
        _state["updated_at"] = _iso_now()
        _state["fetched_at_ts"] = time.time()
        _state["live"] = True
        snap = _snapshot()
    events.broker.publish("rate.updated", snap)
    return snap


def reset_auto_rate() -> Dict[str, Any]:
    """Switch back to automatic BCV API synchronization and refresh immediately."""
    with _lock:
        _state["mode"] = "auto"
        _state["fetched_at_ts"] = 0.0
    snap = get_rate(force_refresh=True)
    events.broker.publish("rate.updated", snap)
    return snap


def start_background_poller() -> None:
    """Poll BCV API periodically in the background so changes broadcast automatically."""
    global _poller_started
    with _lock:
        if _poller_started:
            return
        _poller_started = True

    def _loop() -> None:
        # Initial fetch shortly after startup
        try:
            get_rate(force_refresh=True)
        except Exception:
            pass
        interval = max(120, config.BCV_CACHE_TTL_SECONDS)
        while True:
            time.sleep(interval)
            try:
                with _lock:
                    is_auto = _state["mode"] == "auto"
                if is_auto:
                    get_rate(force_refresh=True)
            except Exception:
                pass

    t = threading.Thread(target=_loop, name="bcv-rate-poller", daemon=True)
    t.start()
