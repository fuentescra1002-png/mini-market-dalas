"""Centralized configuration for Mini Market Dalas, C.A. — Repostería & Confitería."""
from pathlib import Path
import os

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = BASE_DIR / "data"
FRONTEND_DIR = BASE_DIR / "frontend"
DB_PATH = DATA_DIR / "dalas.db"
ENV_PATH = BASE_DIR / ".env"


def _load_dotenv(path: Path) -> None:
    if not path.is_file():
        return
    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip().strip('"').strip("'")
        if key and key not in os.environ:
            os.environ[key] = value


_load_dotenv(ENV_PATH)

# Cloud platforms (Render, Railway, Fly.io) inject PORT and require binding 0.0.0.0
_cloud_port = os.environ.get("PORT")
HOST = os.environ.get("APP_HOST") or ("0.0.0.0" if _cloud_port else "127.0.0.1")
PORT = int(_cloud_port or os.environ.get("APP_PORT", "8080"))

# Official business identity (SENIAT RIF & Brand)
BRAND_NAME = os.environ.get("BRAND_NAME", "Mini Market Dalas, C.A.")
LEGAL_NAME = os.environ.get("LEGAL_NAME", "MINI MARKET DALA, C.A.")
BRAND_SUBTITLE = os.environ.get("BRAND_SUBTITLE", "Repostería & Confitería")
BUSINESS_RIF = os.environ.get("BUSINESS_RIF", "J-50904908-3")
BUSINESS_PHONE = os.environ.get("BUSINESS_PHONE", "+58 416-2129010")
BUSINESS_ADDRESS = os.environ.get(
    "BUSINESS_ADDRESS",
    "Calle Real del Prado de María, Edif. 5 de Julio, PB, Local A, Urb. Santa Rosa, Caracas",
)

CURRENCY_CODE = "USD"
CURRENCY_SYMBOL = "$"
VES_CODE = "VES"
VES_SYMBOL = "Bs."

# Tax rule: 16% IVA applies ONLY when customer pays in Bolívares (VES); 0% when paid in USD
TAX_RATE_BS = float(os.environ.get("TAX_RATE_BS", "0.16"))
TAX_RATE_USD = 0.0

PAYMENT_METHODS = {
    "Pago Móvil": {"currency": "VES", "tax_rate": TAX_RATE_BS, "label": "Pago Móvil (Bs.)"},
    "Punto de Venta": {"currency": "VES", "tax_rate": TAX_RATE_BS, "label": "Punto de Venta (Bs.)"},
    "Efectivo (Bs.)": {"currency": "VES", "tax_rate": TAX_RATE_BS, "label": "Efectivo (Bs.)"},
    "Efectivo (USD)": {"currency": "USD", "tax_rate": TAX_RATE_USD, "label": "Efectivo (USD $)"},
}


def resolve_payment_terms(payment_method: str, payment_currency: str = "") -> tuple[str, str, float]:
    """Return canonical (payment_method, payment_currency, tax_rate)."""
    raw_method = (payment_method or "").strip()
    raw_curr = (payment_currency or "").strip().upper()

    if raw_method in PAYMENT_METHODS:
        cfg = PAYMENT_METHODS[raw_method]
        return raw_method, cfg["currency"], cfg["tax_rate"]

    low = raw_method.lower()
    if "punto" in low:
        return "Punto de Venta", "VES", TAX_RATE_BS
    if "móvil" in low or "movil" in low:
        return "Pago Móvil", "VES", TAX_RATE_BS
    if "efectivo" in low:
        if raw_curr == "USD" or "$" in low or "usd" in low or "dolar" in low or "dólar" in low:
            return "Efectivo (USD)", "USD", TAX_RATE_USD
        return "Efectivo (Bs.)", "VES", TAX_RATE_BS

    if raw_curr == "USD":
        return "Efectivo (USD)", "USD", TAX_RATE_USD
    return "Pago Móvil", "VES", TAX_RATE_BS


# Security & Session signing
SECRET_KEY = os.environ.get("APP_SECRET_KEY", "mini-market-dalas-secret-key-change-in-render-2026")
API_KEY = os.environ.get("ERP_API_KEY", "dalas_api_7c9e2a4b8d1f6035a9c8e1b4d2f7a031")

# Production administrator credentials (no public demo buttons)
ADMIN_EMAIL = os.environ.get("ADMIN_EMAIL", "confidalas26@gmail.com").strip()
ADMIN_PASSWORD = os.environ.get("ADMIN_PASSWORD", "Dalas2026*")
ADMIN_NAME = os.environ.get("ADMIN_NAME", "Administración Dalas")

# Optional secondary seller/cashier user configured via env
SELLER_EMAIL = os.environ.get("SELLER_EMAIL", "").strip()
SELLER_PASSWORD = os.environ.get("SELLER_PASSWORD", "")
SELLER_NAME = os.environ.get("SELLER_NAME", "Caja / Ventas Dalas")

# BCV Exchange Rate API configuration
BCV_CACHE_TTL_SECONDS = int(os.environ.get("BCV_CACHE_TTL_SECONDS", "600"))  # 10 min auto-refresh
BCV_FALLBACK_RATE = float(os.environ.get("BCV_FALLBACK_RATE", "60.00"))

# Supabase configuration (PostgREST API — zero external dependencies)
SUPABASE_URL = os.environ.get("SUPABASE_URL", "").strip().rstrip("/")
SUPABASE_KEY = os.environ.get("SUPABASE_KEY", "").strip()
_PLACEHOLDER_KEYS = {"", "PEGA_AQUI_TU_SERVICE_ROLE_O_SECRET_KEY", "your-supabase-key"}
USE_SUPABASE = bool(SUPABASE_URL and SUPABASE_KEY not in _PLACEHOLDER_KEYS)
