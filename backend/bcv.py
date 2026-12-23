"""Resilient BCV (Banco Central de Venezuela) USD/VES exchange rate service.

Keeps today's official BCV rate fixed for the entire Venezuela calendar day (UTC-4)
so afternoon publications for the next business day do not alter mid-day store prices,
and refreshes automatically on the next day with the new official BCV rate.
"""
from datetime import date, datetime, timedelta, timezone
import json
import re
import ssl
import threading
import time
from typing import Any, Dict, Optional
from urllib.error import URLError
from urllib.request import Request, urlopen

from backend import config, events


VET_TZ = timezone(timedelta(hours=-4))

_lock = threading.Lock()
_state: Dict[str, Any] = {
    "rate": config.BCV_FALLBACK_RATE,
    "source": "Tasa base de respaldo",
    "mode": "auto",  # "auto" | "manual"
    "updated_at": None,
    "fetched_at_ts": 0.0,
    "locked_vet_date": None,  # YYYY-MM-DD in Venezuela time (UTC-4)
    "next_rate": None,
    "next_fecha_valor": None,
    "live": False,
}
_poller_started = False


def _iso_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def _today_vet() -> date:
    return datetime.now(VET_TZ).date()


def _parse_iso_date(raw: Optional[str]) -> Optional[date]:
    if not raw:
        return None
    m = re.match(r"^\s*(\d{4}-\d{2}-\d{2})", str(raw))
    if not m:
        return None
    try:
        return date.fromisoformat(m.group(1))
    except ValueError:
        return None


def _http_get_text(url: str, timeout: float = 8.0, accept: str = "application/json", allow_insecure_ssl: bool = False) -> str:
    req = Request(
        url,
        headers={
            "Accept": accept,
            "User-Agent": "Mozilla/5.0 (compatible; MiniMarketDalas/1.0)",
        },
        method="GET",
    )
    try:
        with urlopen(req, timeout=timeout) as resp:
            return resp.read().decode("utf-8", errors="ignore")
    except (ssl.SSLError, URLError) as exc:
        if not allow_insecure_ssl:
            raise
        reason = getattr(exc, "reason", exc)
        if not isinstance(reason, ssl.SSLError) and "CERTIFICATE_VERIFY_FAILED" not in str(exc):
            raise
        ctx = ssl.create_default_context()
        ctx.check_hostname = False
        ctx.verify_mode = ssl.CERT_NONE
        with urlopen(req, timeout=timeout, context=ctx) as resp:
            return resp.read().decode("utf-8", errors="ignore")


def _http_get_json(url: str, timeout: float = 8.0) -> Any:
    return json.loads(_http_get_text(url, timeout=timeout, accept="application/json"))


def _parse_ve_decimal(raw: str) -> float:
    """Parse Venezuelan formatted decimals such as '947,40280000' or '1.011,4472'."""
    cleaned = raw.strip().replace(" ", "")
    if "," in cleaned and "." in cleaned:
        cleaned = cleaned.replace(".", "").replace(",", ".")
    elif "," in cleaned:
        cleaned = cleaned.replace(",", ".")
    return float(cleaned)


def _fetch_from_bcv_official() -> Optional[Dict[str, Any]]:
    """Read the official USD rate and Fecha Valor directly from bcv.org.ve."""
    html = _http_get_text(
        "https://www.bcv.org.ve/",
        timeout=10.0,
        accept="text/html,application/xhtml+xml",
        allow_insecure_ssl=True,
    )
    match = re.search(
        r'id=["\']dolar["\'].*?<strong[^>]*>\s*([0-9][0-9.,]*)\s*</strong>',
        html,
        re.IGNORECASE | re.DOTALL,
    )
    if not match:
        match = re.search(
            r'>\s*USD\s*<.*?<strong[^>]*>\s*([0-9][0-9.,]*)\s*</strong>',
            html,
            re.IGNORECASE | re.DOTALL,
        )
    if not match:
        return None

    rate = round(_parse_ve_decimal(match.group(1)), 4)
    if rate <= 0:
        return None

    fv_label = ""
    fv_date: Optional[date] = None
    fv_match = re.search(
        r"Fecha\s+Valor\s*:.*?<span([^>]*)>(.*?)</span>",
        html,
        re.IGNORECASE | re.DOTALL,
    )
    if fv_match:
        attrs = fv_match.group(1) or ""
        c_match = re.search(r'content=["\']([^"\']+)["\']', attrs, re.IGNORECASE)
        if c_match:
            fv_date = _parse_iso_date(c_match.group(1))
        fv_text = re.sub(r"<[^>]+>", "", fv_match.group(2))
        fv_label = re.sub(r"\s+", " ", fv_text).strip()

    source = "BCV Oficial (bcv.org.ve)"
    if fv_label:
        source = f"BCV Oficial (bcv.org.ve) · Fecha Valor: {fv_label}"

    return {
        "rate": rate,
        "source": source,
        "fecha_valor_date": fv_date,
        "fecha_valor_label": fv_label,
        "updated_at": _iso_now(),
        "live": True,
    }


def _fetch_from_dolarapi() -> Optional[Dict[str, Any]]:
    """Read the active-day official BCV rate from ve.dolarapi.com."""
    data = _http_get_json("https://ve.dolarapi.com/v1/dolares/oficial")
    val = data.get("promedio") or data.get("venta") or data.get("compra")
    rate = round(float(val), 4)
    if rate <= 0:
        return None
    eff_date = _parse_iso_date(data.get("fechaActualizacion"))
    return {
        "rate": rate,
        "source": "BCV Oficial vigente del día",
        "effective_date": eff_date,
        "updated_at": data.get("fechaActualizacion") or _iso_now(),
        "live": True,
    }


def _fetch_from_providers(today_vet: Optional[date] = None) -> Optional[Dict[str, Any]]:
    """Resolve the active official BCV rate for today's Venezuela calendar day."""
    today = today_vet or _today_vet()

    official: Optional[Dict[str, Any]] = None
    try:
        official = _fetch_from_bcv_official()
    except Exception:
        official = None

    # If bcv.org.ve is already showing today's (or earlier) Fecha Valor, use it directly
    if official and official["rate"] > 0:
        fv_date = official.get("fecha_valor_date")
        if fv_date is None or fv_date <= today:
            return {
                "rate": official["rate"],
                "source": official["source"],
                "updated_at": official["updated_at"],
                "next_rate": None,
                "next_fecha_valor": None,
                "live": True,
            }

        # bcv.org.ve published a FUTURE business day rate (e.g. after 4:30 PM VET).
        # Keep today's active official rate fixed until tomorrow if available!
        try:
            dolar = _fetch_from_dolarapi()
        except Exception:
            dolar = None

        if dolar and dolar["rate"] > 0 and dolar.get("effective_date") == today:
            next_label = official.get("fecha_valor_label") or (fv_date.isoformat() if fv_date else "próximo día hábil")
            next_rate_str = f"{official['rate']:,.4f}".replace(",", "X").replace(".", ",").replace("X", ".")
            return {
                "rate": dolar["rate"],
                "source": f"BCV Oficial fija del día ({today.strftime('%d/%m/%Y')}) · Próxima tasa ({next_label}): Bs. {next_rate_str}",
                "updated_at": _iso_now(),
                "next_rate": official["rate"],
                "next_fecha_valor": next_label,
                "live": True,
            }

        # Next calendar day already started (dolarapi still on yesterday) -> apply new BCV rate!
        return {
            "rate": official["rate"],
            "source": official["source"],
            "updated_at": official["updated_at"],
            "next_rate": None,
            "next_fecha_valor": None,
            "live": True,
        }

    # Provider 2 fallback: DolarAPI Venezuela
    try:
        dolar = _fetch_from_dolarapi()
        if dolar and dolar["rate"] > 0:
            return {
                "rate": dolar["rate"],
                "source": "BCV Oficial · DolarAPI",
                "updated_at": dolar["updated_at"],
                "next_rate": None,
                "next_fecha_valor": None,
                "live": True,
            }
    except Exception:
        pass

    # Provider 3 fallback: Open ExchangeRate API (VES reference)
    try:
        data = _http_get_json("https://open.er-api.com/v6/latest/USD")
        ves = (data.get("rates") or {}).get("VES")
        rate = round(float(ves), 4)
        if rate > 0:
            return {
                "rate": rate,
                "source": "Referencia USD/VES · ExchangeRate",
                "updated_at": data.get("time_last_update_utc") or _iso_now(),
                "next_rate": None,
                "next_fecha_valor": None,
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
        "locked_vet_date": _state["locked_vet_date"],
        "next_rate": _state["next_rate"],
        "next_fecha_valor": _state["next_fecha_valor"],
        "updated_at": _state["updated_at"] or _iso_now(),
        "live": bool(_state["live"]),
    }


def get_rate(force_refresh: bool = False) -> Dict[str, Any]:
    """Return today's official BCV rate, locked fixed per Venezuela day until next day."""
    today = _today_vet()
    today_iso = today.isoformat()
    with _lock:
        if _state["mode"] == "manual" and not force_refresh:
            return _snapshot()
        # Keep rate fixed for the entire Venezuela calendar day once locked
        same_day_locked = bool(_state["live"] and _state["locked_vet_date"] == today_iso)
        if same_day_locked and not force_refresh:
            return _snapshot()

    fetched = _fetch_from_providers(today_vet=today)
    changed = False
    with _lock:
        if fetched:
            # If we already locked today's rate earlier today and force_refresh was triggered
            # after BCV posted a future rate without dolarapi matching today, still keep today's rate
            old_rate = round(float(_state["rate"]), 4)
            _state["rate"] = fetched["rate"]
            _state["source"] = fetched["source"]
            _state["updated_at"] = fetched["updated_at"]
            _state["next_rate"] = fetched.get("next_rate")
            _state["next_fecha_valor"] = fetched.get("next_fecha_valor")
            _state["locked_vet_date"] = today_iso
            _state["live"] = True
            _state["mode"] = "auto"
            _state["fetched_at_ts"] = time.time()
            changed = abs(old_rate - fetched["rate"]) > 0.0001
        else:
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
        _state["locked_vet_date"] = _today_vet().isoformat()
        _state["next_rate"] = None
        _state["next_fecha_valor"] = None
        _state["updated_at"] = _iso_now()
        _state["fetched_at_ts"] = time.time()
        _state["live"] = True
        snap = _snapshot()
    events.broker.publish("rate.updated", snap)
    return snap


def reset_auto_rate() -> Dict[str, Any]:
    """Switch back to automatic daily BCV synchronization and refresh immediately."""
    with _lock:
        _state["mode"] = "auto"
        _state["locked_vet_date"] = None
        _state["fetched_at_ts"] = 0.0
    snap = get_rate(force_refresh=True)
    events.broker.publish("rate.updated", snap)
    return snap


def start_background_poller() -> None:
    """Check periodically if the Venezuela calendar day rolled over to refresh the daily BCV rate."""
    global _poller_started
    with _lock:
        if _poller_started:
            return
        _poller_started = True

    def _loop() -> None:
        # Initial fetch on startup
        try:
            get_rate(force_refresh=True)
        except Exception:
            pass
        # Check every 10 min; get_rate() keeps today's rate fixed and only fetches on a new VET day
        interval = max(120, config.BCV_CACHE_TTL_SECONDS)
        while True:
            time.sleep(interval)
            try:
                with _lock:
                    is_auto = _state["mode"] == "auto"
                if is_auto:
                    get_rate(force_refresh=False)
            except Exception:
                pass

    t = threading.Thread(target=_loop, name="bcv-rate-poller", daemon=True)
    t.start()
