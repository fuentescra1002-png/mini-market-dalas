"""HTTP Router for Mini Market Dalas, C.A. — REST API v1, BCV rate sync, Product CRUD, SSE, and SPA."""
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler
import json
import mimetypes
import queue
import re
from typing import Any, Dict, Optional, Tuple
from urllib.parse import parse_qs, urlparse

from backend import auth, bcv, config, events, exports, store


ORDER_ID_RE = re.compile(r"^/api/v1/orders/([^/]+)$")
ORDER_STATUS_RE = re.compile(r"^/api/v1/orders/([^/]+)/status$")
PRODUCT_ID_RE = re.compile(r"^/api/v1/products/([^/]+)$")


def build_openapi_spec(base_url: str) -> Dict[str, Any]:
    return {
        "openapi": "3.0.3",
        "info": {
            "title": f"{config.BRAND_NAME} — API Comercial y de Inventario",
            "version": "1.0.0",
            "description": (
                f"API REST JSON para {config.BRAND_NAME} ({config.BRAND_SUBTITLE}), RIF {config.BUSINESS_RIF}. "
                "Gestión de inventario, tasa BCV automática (USD/Bs.), pedidos con IVA condicional (16% en Bs.) y exportación."
            ),
        },
        "servers": [{"url": base_url, "description": "Instancia activa"}],
        "components": {
            "securitySchemes": {
                "ApiKeyAuth": {"type": "apiKey", "in": "header", "name": "X-API-Key"},
                "BearerAuth": {"type": "http", "scheme": "bearer"},
            }
        },
        "security": [{"ApiKeyAuth": []}, {"BearerAuth": []}],
        "paths": {
            "/api/v1/health": {"get": {"summary": "Estado del servicio y base de datos", "responses": {"200": {"description": "OK"}}}},
            "/api/v1/exchange-rate": {
                "get": {"summary": "Consultar tasa oficial BCV USD/VES vigente", "responses": {"200": {"description": "Tasa BCV actual"}}},
                "patch": {"summary": "Fijar tasa manual o restaurar sincronización automática BCV (Admin)", "responses": {"200": {"description": "Tasa actualizada"}}},
            },
            "/api/v1/products": {
                "get": {"summary": "Listar catálogo de productos", "responses": {"200": {"description": "Listado de productos"}}},
                "post": {"summary": "Crear un nuevo producto en el inventario (Admin)", "responses": {"201": {"description": "Producto creado"}}},
            },
            "/api/v1/products/{id}": {
                "patch": {"summary": "Editar producto, precio o stock (Admin)", "responses": {"200": {"description": "Producto actualizado"}}},
                "delete": {"summary": "Eliminar/desactivar producto (Admin)", "responses": {"200": {"description": "Producto eliminado"}}},
            },
            "/api/v1/inventory": {
                "get": {"summary": "Productos disponibles (stock > 0) y KPIs en USD/Bs.", "responses": {"200": {"description": "Inventario disponible"}}},
            },
            "/api/v1/orders": {
                "get": {"summary": "Consultar pedidos con filtros", "responses": {"200": {"description": "Listado de pedidos"}}},
                "post": {"summary": "Crear pedido con descuento automático de stock y cálculo USD/Bs.", "responses": {"201": {"description": "Pedido creado"}}},
            },
            "/api/v1/orders/{id}/status": {
                "patch": {"summary": "Actualizar estado del pedido (Admin)", "responses": {"200": {"description": "Estado actualizado"}}},
            },
            "/api/v1/metrics": {"get": {"summary": "KPIs financieros en USD y Bolívares", "responses": {"200": {"description": "Métricas"}}}},
            "/api/v1/export/xlsx": {"get": {"summary": "Exportar pedidos a Excel (.xlsx)", "responses": {"200": {"description": "Excel"}}}},
            "/api/v1/export/csv": {"get": {"summary": "Exportar pedidos a CSV (UTF-8 BOM)", "responses": {"200": {"description": "CSV"}}}},
        },
    }


class AppRequestHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args: Any) -> None:
        ts = datetime.now().strftime("%H:%M:%S")
        print(f"[{ts}] {self.address_string()} - {format % args}")

    def _send_json(self, data: Any, status_code: int = 200, meta: Optional[Dict[str, Any]] = None) -> None:
        envelope: Dict[str, Any] = {
            "status": "ok" if status_code < 400 else "error",
            "timestamp": datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z"),
            "api_version": "v1",
        }
        if meta:
            envelope["meta"] = meta
        if status_code < 400:
            envelope["data"] = data
        else:
            envelope["error"] = data

        body = json.dumps(envelope, ensure_ascii=False, indent=2).encode("utf-8")
        self.send_response(status_code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization, X-API-Key")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _send_raw_json(self, obj: Any, status_code: int = 200) -> None:
        body = json.dumps(obj, ensure_ascii=False, indent=2).encode("utf-8")
        self.send_response(status_code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        self.wfile.write(body)

    def _send_binary(self, data: bytes, content_type: str, filename: Optional[str] = None) -> None:
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Access-Control-Allow-Origin", "*")
        if filename:
            self.send_header("Content-Disposition", f'attachment; filename="{filename}"')
            self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def _read_json_body(self) -> Dict[str, Any]:
        length = int(self.headers.get("Content-Length", "0") or "0")
        if length <= 0:
            return {}
        raw = self.rfile.read(min(length, 2_000_000))
        try:
            return json.loads(raw.decode("utf-8"))
        except Exception:
            raise ValueError("Cuerpo JSON inválido.")

    def _authenticate(self, query: Dict[str, Any]) -> Tuple[Optional[Dict[str, Any]], bool]:
        api_key = self.headers.get("X-API-Key") or (query.get("api_key", [None])[0])
        if auth.verify_api_key(api_key):
            return (
                {
                    "sub": 0,
                    "email": "api@minimarketdalas.ve",
                    "name": "API Mini Market Dalas",
                    "role": "admin",
                    "company": config.BRAND_NAME,
                },
                True,
            )

        auth_header = self.headers.get("Authorization", "")
        token = None
        if auth_header.lower().startswith("bearer "):
            token = auth_header[7:].strip()
        elif "token" in query and query["token"]:
            token = query["token"][0]

        if token:
            payload = auth.verify_token(token)
            if payload:
                return payload, False
        return None, False

    def _require_auth(self, query: Dict[str, Any], admin_only: bool = False) -> Optional[Dict[str, Any]]:
        user, _ = self._authenticate(query)
        if not user:
            self._send_json({"code": "UNAUTHORIZED", "message": "Inicia sesión para acceder a la plataforma."}, 401)
            return None
        if admin_only and user.get("role") != "admin":
            self._send_json({"code": "FORBIDDEN", "message": "Acceso restringido al Administrador."}, 403)
            return None
        return user

    def _parse_query(self) -> Tuple[str, Dict[str, Any]]:
        parsed = urlparse(self.path)
        return parsed.path, parse_qs(parsed.query)

    def _qs_first(self, query: Dict[str, Any], key: str) -> Optional[str]:
        vals = query.get(key)
        if not vals:
            return None
        v = vals[0].strip()
        return v if v else None

    def do_OPTIONS(self) -> None:
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization, X-API-Key")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self) -> None:
        path, query = self._parse_query()

        if path == "/api/v1/health":
            self._send_json(
                {
                    "service": config.BRAND_NAME,
                    "database": store.backend_name(),
                    "realtime": "SSE enabled",
                    "bcv_rate": bcv.get_rate(),
                    "version": "1.0.0",
                }
            )
            return

        if path == "/api/v1/config":
            self._send_json(
                {
                    "brand_name": config.BRAND_NAME,
                    "legal_name": config.LEGAL_NAME,
                    "brand_subtitle": config.BRAND_SUBTITLE,
                    "rif": config.BUSINESS_RIF,
                    "phone": config.BUSINESS_PHONE,
                    "address": config.BUSINESS_ADDRESS,
                    "currency": config.CURRENCY_CODE,
                    "currency_symbol": config.CURRENCY_SYMBOL,
                    "ves_symbol": config.VES_SYMBOL,
                    "tax_rate_bs": config.TAX_RATE_BS,
                    "tax_rate_usd": config.TAX_RATE_USD,
                    "payment_methods": list(config.PAYMENT_METHODS.keys()),
                    "exchange_rate": bcv.get_rate(),
                }
            )
            return

        if path == "/api/v1/exchange-rate":
            force = (self._qs_first(query, "refresh") or "").lower() in ("1", "true", "yes")
            self._send_json(bcv.get_rate(force_refresh=force))
            return

        if path == "/api/v1/openapi.json":
            host = self.headers.get("Host", f"{config.HOST}:{config.PORT}")
            proto = self.headers.get("X-Forwarded-Proto", "http").split(",")[0].strip()
            self._send_raw_json(build_openapi_spec(f"{proto}://{host}"))
            return

        if path == "/api/v1/auth/me":
            user = self._require_auth(query)
            if not user:
                return
            self._send_json(
                {
                    "user": user,
                    "api_key_preview": config.API_KEY if user["role"] == "admin" else None,
                }
            )
            return

        if path == "/api/v1/products":
            if not self._require_auth(query):
                return
            try:
                avail_raw = (self._qs_first(query, "available_only") or "").lower()
                available_only = avail_raw in ("1", "true", "yes", "si")
                products = store.list_products(
                    category=self._qs_first(query, "category"),
                    search=self._qs_first(query, "search"),
                    available_only=available_only,
                )
                categories = sorted({p["category"] for p in store.list_products(available_only=available_only)})
                self._send_json(
                    products,
                    meta={"count": len(products), "categories": categories, "available_only": available_only},
                )
            except RuntimeError as exc:
                self._send_json({"code": "DATABASE_ERROR", "message": str(exc)}, 502)
            return

        if path == "/api/v1/inventory":
            if not self._require_auth(query):
                return
            try:
                inc_oos = (self._qs_first(query, "include_out_of_stock") or "").lower() in ("1", "true", "yes")
                inventory = store.get_inventory(
                    category=self._qs_first(query, "category"),
                    search=self._qs_first(query, "search"),
                    include_out_of_stock=inc_oos,
                )
                self._send_json(
                    inventory,
                    meta={"count": len(inventory["products"]), "available_only": not inc_oos},
                )
            except RuntimeError as exc:
                self._send_json({"code": "DATABASE_ERROR", "message": str(exc)}, 502)
            return

        if path == "/api/v1/orders":
            if not self._require_auth(query):
                return
            status = self._qs_first(query, "status")
            date_from = self._qs_first(query, "date_from")
            date_to = self._qs_first(query, "date_to")
            search = self._qs_first(query, "search")
            limit_str = self._qs_first(query, "limit")
            limit = int(limit_str) if limit_str and limit_str.isdigit() else 200
            try:
                orders = store.list_orders(
                    status=status,
                    date_from=date_from,
                    date_to=date_to,
                    search=search,
                    limit=limit,
                )
            except RuntimeError as exc:
                self._send_json({"code": "DATABASE_ERROR", "message": str(exc)}, 502)
                return
            self._send_json(orders, meta={"count": len(orders)})
            return

        match_id = ORDER_ID_RE.match(path)
        if match_id:
            if not self._require_auth(query):
                return
            try:
                order = store.get_order_by_id(match_id.group(1))
            except RuntimeError as exc:
                self._send_json({"code": "DATABASE_ERROR", "message": str(exc)}, 502)
                return
            if not order:
                self._send_json({"code": "NOT_FOUND", "message": "Pedido no encontrado."}, 404)
                return
            self._send_json(order)
            return

        if path == "/api/v1/metrics":
            if not self._require_auth(query):
                return
            try:
                metrics = store.get_metrics(
                    status=self._qs_first(query, "status"),
                    date_from=self._qs_first(query, "date_from"),
                    date_to=self._qs_first(query, "date_to"),
                    search=self._qs_first(query, "search"),
                )
                self._send_json(metrics)
            except RuntimeError as exc:
                self._send_json({"code": "DATABASE_ERROR", "message": str(exc)}, 502)
            return

        if path in ("/api/v1/export/csv", "/api/v1/export/xlsx"):
            if not self._require_auth(query):
                return
            try:
                orders = store.list_orders(
                    status=self._qs_first(query, "status"),
                    date_from=self._qs_first(query, "date_from"),
                    date_to=self._qs_first(query, "date_to"),
                    search=self._qs_first(query, "search"),
                    limit=1000,
                )
            except RuntimeError as exc:
                self._send_json({"code": "DATABASE_ERROR", "message": str(exc)}, 502)
                return
            stamp = datetime.now().strftime("%Y%m%d_%H%M")
            if path.endswith("/csv"):
                data = exports.build_csv(orders)
                self._send_binary(data, "text/csv; charset=utf-8", f"pedidos_dalas_{stamp}.csv")
            else:
                data = exports.build_xlsx(orders)
                self._send_binary(
                    data,
                    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    f"pedidos_dalas_{stamp}.xlsx",
                )
            return

        if path == "/api/v1/export/inventory/xlsx":
            if not self._require_auth(query):
                return
            try:
                products = store.list_products(active_only=True)
            except RuntimeError as exc:
                self._send_json({"code": "DATABASE_ERROR", "message": str(exc)}, 502)
                return
            rate_info = bcv.get_rate()
            data = exports.build_inventory_xlsx(
                products,
                float(rate_info.get("rate") or config.BCV_FALLBACK_RATE),
                str(rate_info.get("source") or "BCV Oficial"),
            )
            stamp = datetime.now().strftime("%Y%m%d")
            self._send_binary(
                data,
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                f"Inventario_Mini_Market_Dalas_{stamp}.xlsx",
            )
            return

        if path == "/api/v1/integrations/webhooks":
            if not self._require_auth(query, admin_only=True):
                return
            logs = store.list_webhook_logs(limit=25)
            self._send_json({"api_key": config.API_KEY, "logs": logs}, meta={"count": len(logs)})
            return

        if path == "/api/v1/stream/orders":
            if not self._require_auth(query):
                return
            self._handle_sse()
            return

        if path.startswith("/api/"):
            self._send_json({"code": "NOT_FOUND", "message": f"Endpoint no encontrado: {path}"}, 404)
            return

        self._serve_static(path)

    def do_POST(self) -> None:
        path, query = self._parse_query()
        try:
            body = self._read_json_body()
        except ValueError as exc:
            self._send_json({"code": "BAD_REQUEST", "message": str(exc)}, 400)
            return

        if path == "/api/v1/auth/login":
            email = str(body.get("email", "")).strip()
            password = str(body.get("password", ""))
            user = store.get_user_by_email(email)
            if not user or not auth.verify_password(password, user["password_hash"]):
                self._send_json(
                    {"code": "INVALID_CREDENTIALS", "message": "Correo o contraseña incorrectos."},
                    401,
                )
                return
            token = auth.create_token(user)
            self._send_json(
                {
                    "token": token,
                    "user": {
                        "id": user["id"],
                        "email": user["email"],
                        "name": user["full_name"],
                        "role": user["role"],
                        "company": user["company"],
                    },
                    "api_key": config.API_KEY if user["role"] == "admin" else None,
                }
            )
            return

        if path == "/api/v1/products":
            if not self._require_auth(query, admin_only=True):
                return
            try:
                product = store.create_product(body)
            except ValueError as exc:
                self._send_json({"code": "VALIDATION_ERROR", "message": str(exc)}, 400)
                return
            except RuntimeError as exc:
                self._send_json({"code": "DATABASE_ERROR", "message": str(exc)}, 502)
                return
            events.broker.publish("inventory.updated", {"affected_product_ids": [str(product["id"])]})
            self._send_json(product, 201)
            return

        if path == "/api/v1/orders":
            if not self._require_auth(query):
                return
            try:
                order = store.create_order(body)
            except ValueError as exc:
                self._send_json({"code": "VALIDATION_ERROR", "message": str(exc)}, 400)
                return
            except RuntimeError as exc:
                self._send_json({"code": "DATABASE_ERROR", "message": str(exc)}, 502)
                return
            events.broker.publish("order.created", order)
            events.broker.publish(
                "inventory.updated",
                {
                    "order_code": order.get("order_code"),
                    "affected_product_ids": [str(i.get("product_id")) for i in order.get("items", [])],
                },
            )
            self._send_json(order, 201)
            return

        if path == "/api/v1/integrations/webhooks/simulate":
            if not self._require_auth(query, admin_only=True):
                return
            target = str(body.get("target_system", "Sistema Contable")).strip()
            try:
                entry = store.record_webhook_simulation(target or "Sistema Contable", body.get("order_id"))
            except ValueError as exc:
                self._send_json({"code": "VALIDATION_ERROR", "message": str(exc)}, 400)
                return
            except RuntimeError as exc:
                self._send_json({"code": "DATABASE_ERROR", "message": str(exc)}, 502)
                return
            self._send_json(entry, 201)
            return

        self._send_json({"code": "NOT_FOUND", "message": f"Endpoint no encontrado: {path}"}, 404)

    def do_PATCH(self) -> None:
        path, query = self._parse_query()

        if path == "/api/v1/exchange-rate":
            if not self._require_auth(query, admin_only=True):
                return
            try:
                body = self._read_json_body()
                if str(body.get("mode", "")).strip().lower() == "auto":
                    snap = bcv.reset_auto_rate()
                else:
                    snap = bcv.set_manual_rate(float(body.get("rate", 0)))
            except (TypeError, ValueError) as exc:
                self._send_json({"code": "VALIDATION_ERROR", "message": str(exc)}, 400)
                return
            self._send_json(snap)
            return

        match_prod = PRODUCT_ID_RE.match(path)
        if match_prod:
            if not self._require_auth(query, admin_only=True):
                return
            try:
                body = self._read_json_body()
                product = store.update_product(match_prod.group(1), body)
            except ValueError as exc:
                self._send_json({"code": "VALIDATION_ERROR", "message": str(exc)}, 400)
                return
            except RuntimeError as exc:
                self._send_json({"code": "DATABASE_ERROR", "message": str(exc)}, 502)
                return
            if not product:
                self._send_json({"code": "NOT_FOUND", "message": "Producto no encontrado."}, 404)
                return
            events.broker.publish("inventory.updated", {"affected_product_ids": [str(product["id"])]})
            self._send_json(product)
            return

        match_status = ORDER_STATUS_RE.match(path)
        if match_status:
            if not self._require_auth(query, admin_only=True):
                return
            try:
                body = self._read_json_body()
                order = store.update_order_status(match_status.group(1), str(body.get("status", "")).strip())
            except ValueError as exc:
                self._send_json({"code": "VALIDATION_ERROR", "message": str(exc)}, 400)
                return
            except RuntimeError as exc:
                self._send_json({"code": "DATABASE_ERROR", "message": str(exc)}, 502)
                return
            if not order:
                self._send_json({"code": "NOT_FOUND", "message": "Pedido no encontrado."}, 404)
                return
            events.broker.publish("order.updated", order)
            self._send_json(order)
            return

        self._send_json({"code": "NOT_FOUND", "message": f"Endpoint no encontrado: {path}"}, 404)

    def do_DELETE(self) -> None:
        path, query = self._parse_query()
        match_prod = PRODUCT_ID_RE.match(path)
        if not match_prod:
            self._send_json({"code": "NOT_FOUND", "message": f"Endpoint no encontrado: {path}"}, 404)
            return

        if not self._require_auth(query, admin_only=True):
            return
        try:
            deleted = store.delete_product(match_prod.group(1))
        except RuntimeError as exc:
            self._send_json({"code": "DATABASE_ERROR", "message": str(exc)}, 502)
            return
        if not deleted:
            self._send_json({"code": "NOT_FOUND", "message": "Producto no encontrado."}, 404)
            return
        events.broker.publish("inventory.updated", {"affected_product_ids": [str(match_prod.group(1))]})
        self._send_json({"deleted": True, "id": match_prod.group(1)})

    def _handle_sse(self) -> None:
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "keep-alive")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()

        sub_queue = events.broker.subscribe()
        try:
            self.wfile.write(b'event: connected\ndata: {"realtime":true}\n\n')
            self.wfile.flush()
            while True:
                try:
                    msg = sub_queue.get(timeout=20)
                    self.wfile.write(msg.encode("utf-8"))
                    self.wfile.flush()
                except queue.Empty:
                    self.wfile.write(b": keep-alive\n\n")
                    self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
            pass
        finally:
            events.broker.unsubscribe(sub_queue)

    def _serve_static(self, url_path: str) -> None:
        rel = url_path.lstrip("/")
        if not rel or rel == "/":
            rel = "index.html"

        target = (config.FRONTEND_DIR / rel).resolve()
        if not str(target).startswith(str(config.FRONTEND_DIR.resolve())) or not target.is_file():
            target = config.FRONTEND_DIR / "index.html"

        content = target.read_bytes()
        mime, _ = mimetypes.guess_type(str(target))
        if not mime:
            mime = "application/octet-stream"
        if mime.startswith("text/") or mime == "application/javascript":
            mime = f"{mime}; charset=utf-8"

        self.send_response(200)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(content)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(content)
