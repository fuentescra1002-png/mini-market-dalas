"""Entrypoint for Mini Market Dalas, C.A. — Plataforma Comercial y de Inventario."""
from http.server import ThreadingHTTPServer
import sys

from backend import bcv, config, store
from backend.router import AppRequestHandler


class DalasHTTPServer(ThreadingHTTPServer):
    allow_reuse_address = True
    daemon_threads = True


def main() -> int:
    try:
        store.init_db()
    except Exception as exc:
        print(f"[ERROR] No se pudo inicializar la base de datos ({store.backend_name()}):")
        print(f"        {exc}")
        return 1

    bcv.start_background_poller()

    server = DalasHTTPServer((config.HOST, config.PORT), AppRequestHandler)
    url = f"http://{config.HOST}:{config.PORT}"
    print("=" * 68)
    print(f"  {config.BRAND_NAME} — {config.BRAND_SUBTITLE}")
    print(f"  RIF: {config.BUSINESS_RIF} | Tel: {config.BUSINESS_PHONE}")
    print("=" * 68)
    print(f"  Base de datos:  {store.backend_name()}")
    print(f"  Aplicación Web: {url}")
    print(f"  Admin:          {config.ADMIN_EMAIL}")
    print("=" * 68)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nServidor detenido correctamente.")
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
