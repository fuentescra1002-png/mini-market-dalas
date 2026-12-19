"""CSV (UTF-8 BOM) and native Excel (.xlsx) export generators for Mini Market Dalas, C.A."""
import csv
import io
import zipfile
from typing import Any, Dict, List
from xml.sax.saxutils import escape


def build_csv(orders: List[Dict[str, Any]]) -> bytes:
    """Return UTF-8 BOM CSV bytes compatible with Microsoft Excel and Google Sheets."""
    buffer = io.StringIO()
    writer = csv.writer(buffer)
    writer.writerow(
        [
            "N.° Pedido",
            "Fecha (UTC)",
            "Comprador",
            "Identificación",
            "Teléfono",
            "Documento",
            "Método de Pago",
            "Moneda Pago",
            "Tasa BCV (Bs./$)",
            "Estado",
            "Ítems",
            "Subtotal USD",
            "IVA (%)",
            "IVA USD",
            "Total USD",
            "Total Bs.",
            "Observaciones",
        ]
    )
    for o in orders:
        writer.writerow(
            [
                o["order_code"],
                o["created_at"],
                o["customer_contact"],
                o.get("customer_id_number") or o.get("customer_tax_id", ""),
                o.get("customer_phone", ""),
                o.get("source", "Nota de Entrega"),
                o.get("payment_method", "Pago Móvil"),
                o.get("payment_currency", "VES"),
                f"{float(o.get('exchange_rate') or 0):.4f}",
                o["status"],
                o.get("items_count", 0),
                f"{float(o['subtotal']):.2f}",
                f"{round(float(o.get('tax_rate') or 0) * 100, 1)}%",
                f"{float(o['tax_amount']):.2f}",
                f"{float(o['total']):.2f}",
                f"{float(o.get('total_bs') or 0):.2f}",
                o.get("notes", ""),
            ]
        )
    return ("\ufeff" + buffer.getvalue()).encode("utf-8")


def _col_letter(col_idx: int) -> str:
    result = ""
    while col_idx > 0:
        col_idx, rem = divmod(col_idx - 1, 26)
        result = chr(65 + rem) + result
    return result


def _build_sheet_xml(headers: List[str], rows: List[List[Any]], col_widths: List[int]) -> str:
    cols_xml = "".join(
        f'<col min="{i}" max="{i}" width="{w}" customWidth="1"/>'
        for i, w in enumerate(col_widths, start=1)
    )

    sheet_rows = []
    header_cells = []
    for c_idx, title in enumerate(headers, start=1):
        ref = f"{_col_letter(c_idx)}1"
        header_cells.append(f'<c r="{ref}" t="inlineStr" s="1"><is><t>{escape(str(title))}</t></is></c>')
    sheet_rows.append(f'<row r="1" ht="24" customHeight="1">{"".join(header_cells)}</row>')

    for r_idx, row in enumerate(rows, start=2):
        cells = []
        for c_idx, val in enumerate(row, start=1):
            ref = f"{_col_letter(c_idx)}{r_idx}"
            if isinstance(val, (int, float)) and not isinstance(val, bool):
                style = "2" if isinstance(val, float) else "0"
                cells.append(f'<c r="{ref}" s="{style}"><v>{val}</v></c>')
            else:
                text = "" if val is None else str(val)
                cells.append(f'<c r="{ref}" t="inlineStr"><is><t>{escape(text)}</t></is></c>')
        sheet_rows.append(f'<row r="{r_idx}">{"".join(cells)}</row>')

    return (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
        f"<cols>{cols_xml}</cols>"
        f'<sheetData>{"".join(sheet_rows)}</sheetData>'
        "</worksheet>"
    )


def build_xlsx(orders: List[Dict[str, Any]]) -> bytes:
    """Build a valid multi-sheet OOXML .xlsx file in memory with zero external deps."""
    orders_headers = [
        "N.° Pedido",
        "Fecha (UTC)",
        "Comprador",
        "Identificación",
        "Teléfono",
        "Documento",
        "Método de Pago",
        "Moneda",
        "Tasa BCV",
        "Estado",
        "Ítems",
        "Subtotal USD",
        "IVA USD",
        "Total USD",
        "Total Bs.",
        "Notas",
    ]
    orders_widths = [16, 22, 26, 16, 18, 16, 18, 10, 14, 14, 10, 14, 12, 14, 16, 32]
    orders_rows = [
        [
            o["order_code"],
            o["created_at"],
            o["customer_contact"],
            o.get("customer_id_number") or o.get("customer_tax_id", ""),
            o.get("customer_phone", ""),
            o.get("source", "Nota de Entrega"),
            o.get("payment_method", "Pago Móvil"),
            o.get("payment_currency", "VES"),
            float(o.get("exchange_rate") or 0),
            o["status"],
            int(o.get("items_count", 0)),
            float(o["subtotal"]),
            float(o["tax_amount"]),
            float(o["total"]),
            float(o.get("total_bs") or 0),
            o.get("notes", ""),
        ]
        for o in orders
    ]

    items_headers = [
        "N.° Pedido",
        "Comprador",
        "Método Pago",
        "SKU",
        "Producto",
        "Unidad",
        "Cantidad",
        "Precio Unit. USD",
        "Total Línea USD",
    ]
    items_widths = [16, 26, 18, 14, 34, 12, 12, 16, 16]
    items_rows = []
    for o in orders:
        for item in o.get("items", []):
            items_rows.append(
                [
                    o["order_code"],
                    o["customer_contact"],
                    o.get("payment_method", "Pago Móvil"),
                    item["sku"],
                    item["product_name"],
                    item["unit"],
                    int(item["quantity"]),
                    float(item["unit_price"]),
                    float(item["line_total"]),
                ]
            )

    sheet1_xml = _build_sheet_xml(orders_headers, orders_rows, orders_widths)
    sheet2_xml = _build_sheet_xml(items_headers, items_rows, items_widths)

    content_types = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Default Extension="xml" ContentType="application/xml"/>'
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
        '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
        '<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
        "</Types>"
    )

    rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
        "</Relationships>"
    )

    workbook = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
        "<sheets>"
        '<sheet name="Pedidos_Dalas" sheetId="1" r:id="rId1"/>'
        '<sheet name="Detalle_Mercancia" sheetId="2" r:id="rId2"/>'
        "</sheets>"
        "</workbook>"
    )

    workbook_rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>'
        '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>'
        '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
        "</Relationships>"
    )

    # Espresso header fill (#241913)
    styles = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
        '<fonts count="2">'
        '<font><sz val="11"/><name val="Calibri"/></font>'
        '<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>'
        "</fonts>"
        '<fills count="3">'
        '<fill><patternFill patternType="none"/></fill>'
        '<fill><patternFill patternType="gray125"/></fill>'
        '<fill><patternFill patternType="solid"><fgColor rgb="FF241913"/><bgColor indexed="64"/></patternFill></fill>'
        "</fills>"
        '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
        '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
        '<cellXfs count="3">'
        '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
        '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>'
        '<xf numFmtId="4" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>'
        "</cellXfs>"
        "</styleSheet>"
    )

    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", content_types)
        zf.writestr("_rels/.rels", rels)
        zf.writestr("xl/workbook.xml", workbook)
        zf.writestr("xl/_rels/workbook.xml.rels", workbook_rels)
        zf.writestr("xl/styles.xml", styles)
        zf.writestr("xl/worksheets/sheet1.xml", sheet1_xml)
        zf.writestr("xl/worksheets/sheet2.xml", sheet2_xml)
    return out.getvalue()


def build_inventory_xlsx(products: List[Dict[str, Any]], bcv_rate: float, bcv_source: str = "BCV Oficial") -> bytes:
    """Build a native OOXML .xlsx inventory catalog workbook with USD & Bs. prices."""
    headers = [
        "SKU",
        "Producto",
        "Categoría",
        "Unidad",
        "Stock",
        "Precio USD ($)",
        "Precio Bs. (BCV)",
        "Valor Stock USD ($)",
        "Valor Stock Bs.",
        "Descripción",
    ]
    widths = [12, 38, 22, 12, 10, 16, 18, 20, 20, 46]
    rate = float(bcv_rate or 0)

    rows = []
    total_units = 0
    total_usd = 0.0
    for p in products:
        stock = int(p.get("stock") or 0)
        usd = float(p.get("unit_price") or 0)
        bs = round(usd * rate, 2)
        val_usd = round(usd * stock, 2)
        val_bs = round(val_usd * rate, 2)
        total_units += stock
        total_usd += val_usd
        rows.append(
            [
                p.get("sku", ""),
                p.get("name", ""),
                p.get("category", ""),
                p.get("unit", "Unidad"),
                stock,
                round(usd, 2),
                bs,
                val_usd,
                val_bs,
                p.get("description", ""),
            ]
        )

    summary_headers = ["Indicador", "Valor"]
    summary_rows = [
        ["Empresa", "Mini Market Dalas, C.A. (RIF J-50904908-3)"],
        ["Tasa Oficial BCV (Bs. / USD)", round(rate, 4)],
        ["Fuente BCV", bcv_source],
        ["Total de Productos", len(products)],
        ["Total de Unidades en Stock", total_units],
        ["Valor Total de Inventario (USD)", round(total_usd, 2)],
        ["Valor Total de Inventario (Bs.)", round(total_usd * rate, 2)],
    ]

    sheet1_xml = _build_sheet_xml(headers, rows, widths)
    sheet2_xml = _build_sheet_xml(summary_headers, summary_rows, [36, 48])

    content_types = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Default Extension="xml" ContentType="application/xml"/>'
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
        '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
        '<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
        "</Types>"
    )
    rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
        "</Relationships>"
    )
    workbook = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
        "<sheets>"
        '<sheet name="Inventario_Dalas" sheetId="1" r:id="rId1"/>'
        '<sheet name="Resumen_BCV" sheetId="2" r:id="rId2"/>'
        "</sheets>"
        "</workbook>"
    )
    workbook_rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>'
        '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>'
        '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
        "</Relationships>"
    )
    styles = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
        '<fonts count="2">'
        '<font><sz val="11"/><name val="Calibri"/></font>'
        '<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>'
        "</fonts>"
        '<fills count="3">'
        '<fill><patternFill patternType="none"/></fill>'
        '<fill><patternFill patternType="gray125"/></fill>'
        '<fill><patternFill patternType="solid"><fgColor rgb="FF9A722C"/><bgColor indexed="64"/></patternFill></fill>'
        "</fills>"
        '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
        '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
        '<cellXfs count="3">'
        '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
        '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>'
        '<xf numFmtId="4" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>'
        "</cellXfs>"
        "</styleSheet>"
    )

    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", content_types)
        zf.writestr("_rels/.rels", rels)
        zf.writestr("xl/workbook.xml", workbook)
        zf.writestr("xl/_rels/workbook.xml.rels", workbook_rels)
        zf.writestr("xl/styles.xml", styles)
        zf.writestr("xl/worksheets/sheet1.xml", sheet1_xml)
        zf.writestr("xl/worksheets/sheet2.xml", sheet2_xml)
    return out.getvalue()

