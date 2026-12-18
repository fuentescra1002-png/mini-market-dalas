-- ============================================================================
-- Mini Market Dalas, C.A. — Esquema PostgreSQL para Supabase
-- Ejecuta este script una sola vez en el SQL Editor de tu proyecto Supabase.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 1. Clientes / Compradores
CREATE TABLE IF NOT EXISTS clientes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  nombre_empresa TEXT NOT NULL,
  contacto_nombre TEXT NOT NULL,
  identificacion TEXT DEFAULT '',
  email TEXT UNIQUE NOT NULL,
  telefono TEXT,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Catálogo de Productos (Repostería & Confitería)
CREATE TABLE IF NOT EXISTS productos (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  codigo_sku TEXT UNIQUE NOT NULL,
  nombre TEXT NOT NULL,
  categoria TEXT NOT NULL DEFAULT 'Confitería',
  descripcion TEXT DEFAULT '',
  unidad TEXT NOT NULL DEFAULT 'Unidad',
  precio_unitario NUMERIC(12, 2) NOT NULL DEFAULT 0,
  stock_disponible INTEGER NOT NULL DEFAULT 0,
  activo BOOLEAN NOT NULL DEFAULT TRUE,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. Pedidos (Notas de Entrega / Facturas)
CREATE TABLE IF NOT EXISTS pedidos (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  numero_orden BIGSERIAL UNIQUE,
  cliente_id UUID NOT NULL REFERENCES clientes(id),
  estado TEXT NOT NULL DEFAULT 'Pendiente',
  moneda_pago TEXT NOT NULL DEFAULT 'VES',
  metodo_pago TEXT NOT NULL DEFAULT 'Pago Móvil',
  tipo_documento TEXT NOT NULL DEFAULT 'Nota de Entrega',
  tasa_bcv NUMERIC(14, 4) NOT NULL DEFAULT 1,
  subtotal_usd NUMERIC(12, 2) NOT NULL DEFAULT 0,
  iva_tasa NUMERIC(6, 4) NOT NULL DEFAULT 0.16,
  iva_usd NUMERIC(12, 2) NOT NULL DEFAULT 0,
  total NUMERIC(12, 2) NOT NULL DEFAULT 0,
  total_bs NUMERIC(16, 2) NOT NULL DEFAULT 0,
  notas TEXT,
  fecha_pedido TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. Detalle de Mercancía por Pedido
CREATE TABLE IF NOT EXISTS pedido_detalles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  pedido_id UUID NOT NULL REFERENCES pedidos(id) ON DELETE CASCADE,
  producto_id UUID NOT NULL REFERENCES productos(id),
  cantidad INTEGER NOT NULL CHECK (cantidad > 0),
  precio_unitario NUMERIC(12, 2) NOT NULL,
  subtotal NUMERIC(12, 2) NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_productos_activo ON productos(activo);
CREATE INDEX IF NOT EXISTS idx_pedidos_fecha ON pedidos(fecha_pedido DESC);
CREATE INDEX IF NOT EXISTS idx_pedido_detalles_pedido ON pedido_detalles(pedido_id);

-- Permisos para el backend (clave Secret / service_role) manteniendo acceso público bloqueado
GRANT USAGE ON SCHEMA public TO service_role;
GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO service_role;
GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO service_role;
