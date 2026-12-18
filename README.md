# Mini Market Dalas, C.A. — Repostería & Confitería

Sistema web administrativo de ventas, inventario y emisión de **Notas de Entrega / Facturas** en **USD ($) y Bolívares (Bs.)**, conectado automáticamente a la **tasa oficial del BCV**.

- **Razón Social:** MINI MARKET DALA, C.A.
- **RIF:** `J-50904908-3`
- **Dirección:** Calle Real del Prado de María, Edif. 5 de Julio, PB, Local A, Urb. Santa Rosa, Caracas
- **Teléfono / WhatsApp:** `+58 416-2129010`
- **Administrador:** `confidalas26@gmail.com`

## Funcionalidades Principales

1. **Acceso Privado (Producción)**
   - Inicio de sesión seguro con correo y contraseña (sin botones demo públicos), tokens firmados HMAC-SHA256 y contraseñas PBKDF2.
2. **Tasa Oficial BCV Automática**
   - Sincronización automática periódica vía API pública (`ve.dolarapi.com` con respaldos automáticos) y actualización en vivo por SSE en toda la plataforma.
   - Permite refrescar manualmente o fijar una tasa temporal desde la barra superior si el portal BCV falla.
3. **Nuevo Pedido · Nota de Entrega / Factura (3 Pasos)**
   - **Paso 1:** Datos del comprador (Nombre y Apellido, Cédula/RIF, Teléfono) y método de pago (**Pago Móvil, Punto de Venta, Efectivo Bs. o Efectivo USD**).
   - **Regla fiscal automática:** aplica **IVA 16% únicamente cuando el cliente paga en Bolívares (Bs.)**; los pagos en **Efectivo USD** se calculan exentos de IVA (0%).
   - **Paso 2:** Selección de mercancía con precios en USD y su equivalente en Bolívares a tasa BCV en vivo.
   - **Paso 3:** **Nota de Entrega o Factura** formal e imprimible (`Imprimir / Guardar PDF`) con el logo oficial, RIF, dirección, datos del comprador, detalle de mercancía, tasa BCV aplicada y totales en ambas monedas, con **descuento automático de stock** al confirmar.
4. **Productos Disponibles / Inventario (Catálogo Administrable)**
   - Inicia limpio y listo para que el cliente cargue sus productos reales (`+ Nuevo Producto`, editar precios/stock, eliminar).
   - KPIs de disponibilidad en USD y Bolívares, filtro por categoría, búsqueda, alertas de stock bajo (`≤ 10 uds.`) y vista opcional de agotados para reposición.
5. **Panel Administrativo y Reportes Excel/CSV**
   - Seguimiento en tiempo real de pedidos, estados (`Pendiente`, `Aprobado`, `Despachado`, `Cancelado`) y exportación nativa a `.xlsx` y `.csv`.

## Despliegue en Supabase + Render

### 1. Configurar Supabase
1. Crea un proyecto nuevo en [Supabase](https://supabase.com).
2. Abre **SQL Editor**, pega el contenido de `supabase_schema.sql` y ejecútalo.
3. En **Settings → API** copia tu `Project URL` (`SUPABASE_URL`) y tu llave `service_role` / `sb_secret_...` (`SUPABASE_KEY`).

### 2. Configurar Render
1. En Render, crea un proyecto nuevo (`Mini Market Dalas`) y agrega un **Web Service** conectado a este repositorio (`fuentescra1002-png/mini-market-dalas`).
2. Selecciona **Instance Type: Starter (\$7/mes)** para mantenerlo activo 24/7.
3. En **Environment Variables** configura:

| Variable | Valor |
|---|---|
| `ADMIN_EMAIL` | `confidalas26@gmail.com` |
| `ADMIN_PASSWORD` | *(contraseña segura elegida para el cliente)* |
| `APP_SECRET_KEY` | *(clave aleatoria larga)* |
| `SUPABASE_URL` | `https://xxxx.supabase.co` |
| `SUPABASE_KEY` | *(tu service_role / secret key de Supabase)* |

## Ejecución Local

```bash
python3 app.py
```

Abre `http://127.0.0.1:8080` e inicia sesión con `confidalas26@gmail.com` (clave local por defecto: `Dalas2026*`, cámbiala vía `ADMIN_PASSWORD` en Render).
