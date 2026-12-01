import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import type { DemandSummaryData, OrderItem, WorkOrderItem } from '../types';

interface LoadedPdfImage {
  dataUrl: string;
  format: 'JPEG' | 'PNG';
  width: number;
  height: number;
}

function getImageDimensions(dataUrl: string): Promise<{ width: number; height: number; normalizedUrl?: string }> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const w = img.naturalWidth || 1;
      const h = img.naturalHeight || 1;
      if (!dataUrl.startsWith('data:image/jpeg') && !dataUrl.startsWith('data:image/png')) {
        try {
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.fillStyle = '#FFFFFF';
            ctx.fillRect(0, 0, w, h);
            ctx.drawImage(img, 0, 0, w, h);
            resolve({ width: w, height: h, normalizedUrl: canvas.toDataURL('image/jpeg', 0.92) });
            return;
          }
        } catch {
          // Fallback to original dimensions
        }
      }
      resolve({ width: w, height: h });
    };
    img.onerror = () => resolve({ width: 1, height: 1 });
    img.src = dataUrl;
  });
}

async function loadImageForPdf(url: string): Promise<LoadedPdfImage | null> {
  if (!url) return null;
  try {
    let rawDataUrl: string | null = null;
    if (url.startsWith('data:image/')) {
      rawDataUrl = url;
    } else {
      const resp = await fetch(url);
      if (!resp.ok) return null;
      const blob = await resp.blob();
      rawDataUrl = await new Promise((resolve) => {
        const reader = new FileReader();
        reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : null);
        reader.onerror = () => resolve(null);
        reader.readAsDataURL(blob);
      });
    }
    if (!rawDataUrl) return null;

    const dims = await getImageDimensions(rawDataUrl);
    const finalUrl = dims.normalizedUrl || rawDataUrl;
    const format: 'JPEG' | 'PNG' = finalUrl.startsWith('data:image/png') ? 'PNG' : 'JPEG';
    return {
      dataUrl: finalUrl,
      format,
      width: dims.width,
      height: dims.height,
    };
  } catch {
    return null;
  }
}

async function preloadImages(urls: string[]): Promise<Map<string, LoadedPdfImage>> {
  const map = new Map<string, LoadedPdfImage>();
  const unique = Array.from(new Set(urls.filter(Boolean)));
  await Promise.all(
    unique.map(async (u) => {
      const loaded = await loadImageForPdf(u);
      if (loaded) map.set(u, loaded);
    })
  );
  return map;
}

function drawContainedImage(
  doc: jsPDF,
  img: LoadedPdfImage,
  cellX: number,
  cellY: number,
  cellW: number,
  cellH: number,
  padding = 5
) {
  const maxW = Math.max(10, cellW - padding * 2);
  const maxH = Math.max(10, cellH - padding * 2);
  const scale = Math.min(maxW / img.width, maxH / img.height);
  const drawW = img.width * scale;
  const drawH = img.height * scale;
  const x = cellX + (cellW - drawW) / 2;
  const y = cellY + (cellH - drawH) / 2;
  doc.addImage(img.dataUrl, img.format, x, y, drawW, drawH);
}

export async function generateOrderConfirmationPdf(order: OrderItem) {
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  const imgMap = await preloadImages(order.lines.map((l) => l.photoUrl));
  const hasKarat = order.lines.some((l) => l.karat.trim() !== '');

  doc.setFontSize(18);
  doc.setTextColor(17, 24, 39);
  doc.text('Gosi Jewels', 40, 42);
  doc.setFontSize(10);
  doc.setTextColor(107, 114, 128);
  doc.text('Order Confirmation', 40, 58);

  doc.setFontSize(10);
  doc.setTextColor(17, 24, 39);
  doc.text(`Order No: ${order.orderNumber}`, 360, 42);
  doc.text(`Date: ${order.orderDate}`, 360, 56);
  doc.text(`Expected Delivery: ${order.deliveryDate}`, 360, 70);

  doc.setDrawColor(229, 231, 235);
  doc.line(40, 82, 555, 82);

  doc.setFontSize(11);
  doc.text(`Client: ${order.clientName} (${order.clientPhone})`, 40, 102);

  const head = hasKarat
    ? [['Sr', 'Photo', 'Design', 'Karat', 'Finish', 'Size', 'Qty']]
    : [['Sr', 'Photo', 'Design', 'Finish', 'Size', 'Qty']];

  const body = order.lines.map((l, idx) =>
    hasKarat
      ? [String(idx + 1), '', `${l.designCode} ${l.designName}`, l.karat || '-', l.finish, l.size, String(l.qtyOrdered)]
      : [String(idx + 1), '', `${l.designCode} ${l.designName}`, l.finish, l.size, String(l.qtyOrdered)]
  );

  const totalQty = order.lines.reduce((a, b) => a + b.qtyOrdered, 0);
  body.push(hasKarat ? ['', '', 'Total Pieces', '', '', '', String(totalQty)] : ['', '', 'Total Pieces', '', '', String(totalQty)]);

  autoTable(doc, {
    startY: 116,
    head,
    body,
    theme: 'grid',
    styles: { fontSize: 9.5, cellPadding: 6, valign: 'middle' },
    headStyles: { fillColor: [31, 41, 55], textColor: 255 },
    columnStyles: {
      0: { cellWidth: 26, halign: 'center' },
      1: { cellWidth: 82 },
      [head[0].length - 1]: { halign: 'right', fontStyle: 'bold' },
    },
    didParseCell: (data) => {
      if (data.section === 'body' && data.row.index < order.lines.length) {
        data.cell.styles.minCellHeight = 80;
      } else if (data.section === 'body' && data.row.index === order.lines.length) {
        data.cell.styles.fontStyle = 'bold';
      }
    },
    didDrawCell: (data) => {
      if (data.section === 'body' && data.column.index === 1 && data.row.index < order.lines.length) {
        const line = order.lines[data.row.index];
        const img = imgMap.get(line.photoUrl);
        if (img) {
          drawContainedImage(doc, img, data.cell.x, data.cell.y, data.cell.width, data.cell.height, 5);
        }
      }
    },
  });

  if (order.notes) {
    const finalY = (doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY || 220;
    doc.setFontSize(9);
    doc.setTextColor(75, 85, 99);
    doc.text('Order Notes:', 40, finalY + 24);
    doc.text(doc.splitTextToSize(order.notes, 515), 40, finalY + 38);
  }

  doc.save(`${order.orderNumber}_Confirmation.pdf`);
}

export async function generateDemandSummaryPdf(data: DemandSummaryData) {
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  const imgMap = await preloadImages(data.designs.map((d) => d.photoUrl));

  doc.setFontSize(17);
  doc.setTextColor(17, 24, 39);
  doc.text('Gosi Jewels — Demand Summary', 40, 42);
  doc.setFontSize(10);
  doc.setTextColor(107, 114, 128);
  doc.text(`Period: ${data.range.fromDate} to ${data.range.toDate}`, 40, 58);

  doc.setTextColor(17, 24, 39);
  doc.text(
    `Orders: ${data.summary.totalOrders}   |   Clients: ${data.summary.totalClients}   |   Total Pieces: ${data.summary.totalPieces}   |   Unassigned: ${data.summary.unassignedPieces}`,
    40,
    78
  );

  const body = data.designs.map((d, i) => [
    String(i + 1),
    '',
    `${d.designCode} ${d.name}`,
    String(d.qty),
    String(d.clientsCount),
    String(d.unassigned),
    String(d.stockAvailable),
    String(d.toArrange),
    d.remark || '',
  ]);

  body.push([
    '',
    '',
    'Total',
    String(data.designs.reduce((a, b) => a + b.qty, 0)),
    String(data.summary.totalClients),
    String(data.designs.reduce((a, b) => a + b.unassigned, 0)),
    String(data.designs.reduce((a, b) => a + b.stockAvailable, 0)),
    String(data.designs.reduce((a, b) => a + b.toArrange, 0)),
    '',
  ]);

  autoTable(doc, {
    startY: 94,
    head: [['Sr', 'Photo', 'Design', 'Qty', 'Clients', 'Unassigned', 'Stock', 'To Arrange', 'Remarks']],
    body,
    theme: 'grid',
    styles: { fontSize: 8.5, cellPadding: 5, valign: 'middle' },
    headStyles: { fillColor: [31, 41, 55], textColor: 255 },
    columnStyles: {
      0: { cellWidth: 24, halign: 'center' },
      1: { cellWidth: 68 },
      3: { halign: 'right' },
      4: { halign: 'right' },
      5: { halign: 'right' },
      6: { halign: 'right' },
      7: { halign: 'right', fontStyle: 'bold' },
    },
    didParseCell: (cellData) => {
      if (cellData.section === 'body' && cellData.row.index < data.designs.length) {
        cellData.cell.styles.minCellHeight = 66;
      } else if (cellData.section === 'body' && cellData.row.index === data.designs.length) {
        cellData.cell.styles.fontStyle = 'bold';
      }
    },
    didDrawCell: (cellData) => {
      if (cellData.section === 'body' && cellData.column.index === 1 && cellData.row.index < data.designs.length) {
        const d = data.designs[cellData.row.index];
        const img = imgMap.get(d.photoUrl);
        if (img) {
          drawContainedImage(doc, img, cellData.cell.x, cellData.cell.y, cellData.cell.width, cellData.cell.height, 4);
        }
      }
    },
  });

  doc.save(`Gosi_Demand_Summary_${data.range.fromDate}.pdf`);
}

export async function generateWorkOrderPdf(wo: WorkOrderItem) {
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  const imgMap = await preloadImages(wo.lines.map((l) => l.photoUrl));
  const hasKarat = wo.lines.some((l) => l.karat.trim() !== '');
  const totalPieces = wo.lines.reduce((a, b) => a + b.qtyToVendor, 0);

  // Header
  doc.setFontSize(18);
  doc.setTextColor(17, 24, 39);
  doc.text('Gosi Jewels', 40, 40);
  doc.setFontSize(11);
  doc.text('MANUFACTURING WORK ORDER', 40, 56);

  if (wo.revision > 1) {
    doc.setFillColor(185, 28, 28);
    doc.rect(235, 30, 110, 22, 'F');
    doc.setFontSize(10);
    doc.setTextColor(255, 255, 255);
    doc.text(`REVISED (Rev ${wo.revision})`, 245, 45);
  }

  // Big Total Pieces Box top-right
  doc.setDrawColor(17, 24, 39);
  doc.setLineWidth(1.5);
  doc.rect(425, 26, 130, 52);
  doc.setFontSize(9);
  doc.setTextColor(107, 114, 128);
  doc.text('TOTAL PIECES', 442, 42);
  doc.setFontSize(22);
  doc.setTextColor(17, 24, 39);
  doc.text(String(totalPieces), 442, 68);

  doc.setFontSize(10);
  doc.setTextColor(17, 24, 39);
  doc.text(`WO Number: ${wo.woNumber}`, 40, 82);
  doc.text(`Manufacturer: ${wo.manufacturerName}`, 40, 97);
  doc.text(`Date: ${wo.sentDate || wo.createdAt.slice(0, 10)}`, 240, 82);
  doc.text(`Expected Delivery: ${wo.expectedDate}`, 240, 97);

  const head = hasKarat
    ? [['Sr', 'Photo', 'Design ID', 'Design Name', 'Karat', 'Finish', 'Size', 'Quantity', 'Notes']]
    : [['Sr', 'Photo', 'Design ID', 'Design Name', 'Finish', 'Size', 'Quantity', 'Notes']];

  const body = wo.lines.map((l, i) =>
    hasKarat
      ? [String(i + 1), '', l.designCode, l.designName, l.karat || '', l.finish, l.size, String(l.qtyToVendor), l.notes || '']
      : [String(i + 1), '', l.designCode, l.designName, l.finish, l.size, String(l.qtyToVendor), l.notes || '']
  );

  const qtyColIndex = head[0].length - 2;
  const grandTotalRow = hasKarat
    ? ['', '', '', 'GRAND TOTAL', '', '', '', String(totalPieces), '']
    : ['', '', '', 'GRAND TOTAL', '', '', String(totalPieces), ''];
  body.push(grandTotalRow);

  autoTable(doc, {
    startY: 114,
    head,
    body,
    theme: 'grid',
    styles: { fontSize: 9.5, cellPadding: 5, valign: 'middle' },
    headStyles: { fillColor: [31, 41, 55], textColor: 255 },
    columnStyles: {
      0: { cellWidth: 24, halign: 'center' },
      1: { cellWidth: 86 },
      [qtyColIndex]: { halign: 'right', fontStyle: 'bold' },
    },
    didParseCell: (data) => {
      if (data.section === 'body' && data.row.index < wo.lines.length) {
        data.cell.styles.minCellHeight = 84;
      } else if (data.section === 'body' && data.row.index === wo.lines.length) {
        data.cell.styles.fontStyle = 'bold';
      }
    },
    didDrawCell: (data) => {
      if (data.section === 'body' && data.column.index === 1 && data.row.index < wo.lines.length) {
        const line = wo.lines[data.row.index];
        const img = imgMap.get(line.photoUrl);
        if (img) {
          drawContainedImage(doc, img, data.cell.x, data.cell.y, data.cell.width, data.cell.height, 5);
        }
      }
    },
    didDrawPage: (pageData) => {
      // Page subtotal footer for multi-page documents
      const pageCount = doc.getNumberOfPages();
      doc.setFontSize(8);
      doc.setTextColor(107, 114, 128);
      doc.text(`Gosi Jewels · ${wo.woNumber} · Page ${pageData.pageNumber} of ${pageCount}`, 40, 818);
    },
  });

  if (wo.notes) {
    const finalY = (doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY || 220;
    doc.setFontSize(10);
    doc.setTextColor(17, 24, 39);
    doc.text('Notes to Manufacturer:', 40, finalY + 24);
    doc.setFontSize(9.5);
    doc.setTextColor(55, 65, 81);
    doc.text(doc.splitTextToSize(wo.notes, 515), 40, finalY + 40);
  }

  doc.save(`${wo.woNumber}${wo.revision > 1 ? `_Rev${wo.revision}` : ''}.pdf`);
}

export function generateDeliveryNotePdf(note: {
  deliveryNoteNo: string;
  clientName: string;
  clientPhone: string;
  deliveryDate: string;
  courierNote: string;
  totalPieces: number;
  items: Array<{ designCode: string; designName: string; sku: string; finish: string; size: string; karat: string; qty: number }>;
}) {
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  const hasKarat = note.items.some((i) => i.karat.trim() !== '');

  doc.setFontSize(18);
  doc.setTextColor(17, 24, 39);
  doc.text('Gosi Jewels', 40, 42);
  doc.setFontSize(11);
  doc.text('DELIVERY NOTE / PACKING LIST', 40, 58);

  doc.setDrawColor(17, 24, 39);
  doc.setLineWidth(1.2);
  doc.rect(425, 26, 130, 52);
  doc.setFontSize(9);
  doc.setTextColor(107, 114, 128);
  doc.text('TOTAL PIECES', 442, 42);
  doc.setFontSize(22);
  doc.setTextColor(17, 24, 39);
  doc.text(String(note.totalPieces), 442, 68);

  doc.setFontSize(10);
  doc.text(`Note No: ${note.deliveryNoteNo || 'DELIVERY'}`, 40, 84);
  doc.text(`Date: ${note.deliveryDate}`, 220, 84);
  doc.text(`Client: ${note.clientName} (${note.clientPhone})`, 40, 100);
  if (note.courierNote) {
    doc.text(`Courier / Vehicle: ${note.courierNote}`, 40, 116);
  }

  const head = hasKarat
    ? [['Sr', 'Design ID', 'Design Name', 'Karat', 'Finish', 'Size', 'Quantity']]
    : [['Sr', 'Design ID', 'Design Name', 'Finish', 'Size', 'Quantity']];

  const body = note.items.map((it, idx) =>
    hasKarat
      ? [String(idx + 1), it.designCode, it.designName, it.karat || '-', it.finish, it.size, String(it.qty)]
      : [String(idx + 1), it.designCode, it.designName, it.finish, it.size, String(it.qty)]
  );
  body.push(hasKarat ? ['', '', 'Total Pieces', '', '', '', String(note.totalPieces)] : ['', '', 'Total Pieces', '', '', String(note.totalPieces)]);

  autoTable(doc, {
    startY: note.courierNote ? 132 : 118,
    head,
    body,
    theme: 'grid',
    styles: { fontSize: 9.5, cellPadding: 6 },
    headStyles: { fillColor: [31, 41, 55], textColor: 255 },
    columnStyles: {
      [head[0].length - 1]: { halign: 'right', fontStyle: 'bold' },
    },
  });

  doc.save(`${note.deliveryNoteNo || 'Delivery_Note'}_${note.clientName.replace(/\s+/g, '_')}.pdf`);
}

export function generateManufacturerLedgerPdf(manufacturerName: string, dateRange: string, rows: any[]) {
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  doc.setFontSize(18);
  doc.setTextColor(17, 24, 39);
  doc.text('Gosi Jewels — Manufacturer Order Ledger', 40, 42);
  doc.setFontSize(10);
  doc.setTextColor(107, 114, 128);
  const woCount = new Set(rows.map((r) => r.wo_number)).size;
  const totalOrdered = rows.reduce((a, b) => a + (b.qty_to_vendor || 0), 0);
  const totalWip = rows.reduce((a, b) => a + (b.qty_wip || 0), 0);
  const totalReceived = rows.reduce((a, b) => a + (b.qty_accepted || 0), 0);
  const totalPending = rows.reduce((a, b) => a + (b.qty_pending ?? Math.max(0, (b.qty_to_vendor || 0) - (b.qty_accepted || 0))), 0);

  doc.text(`Vendor: ${manufacturerName} | Period: ${dateRange} | WOs: ${woCount} | Ordered: ${totalOrdered} | WIP: ${totalWip} | Received: ${totalReceived} | Pending: ${totalPending}`, 40, 58);

  // Section 1: Consolidated by SKU
  doc.setFontSize(12);
  doc.setTextColor(17, 24, 39);
  doc.text('1. Consolidated Summary (Grouped by SKU)', 40, 82);

  const skuMap = new Map<string, { design_code: string; design_name: string; sku: string; category: string; finish: string; size: string; karat: string; ordered: number; wip: number; received: number; pending: number; wos: Set<string> }>();
  for (const r of rows) {
    const key = r.sku || `${r.design_code}-${r.finish}-${r.size}`;
    let entry = skuMap.get(key);
    if (!entry) {
      entry = {
        design_code: r.design_code,
        design_name: r.design_name,
        sku: r.sku,
        category: r.category,
        finish: r.finish,
        size: r.size,
        karat: r.karat || '-',
        ordered: 0,
        wip: 0,
        received: 0,
        pending: 0,
        wos: new Set<string>(),
      };
      skuMap.set(key, entry);
    }
    entry.ordered += r.qty_to_vendor || 0;
    entry.wip += r.qty_wip || 0;
    entry.received += r.qty_accepted || 0;
    entry.pending += r.qty_pending ?? Math.max(0, (r.qty_to_vendor || 0) - (r.qty_accepted || 0));
    entry.wos.add(r.wo_number);
  }

  const consHead = [['Design / SKU', 'Category', 'Specs', 'WOs', 'Ordered', 'In WIP', 'Received', 'Pending']];
  const consBody = Array.from(skuMap.values()).map((c) => [
    `${c.design_code} (${c.sku})`,
    c.category,
    `${c.size} · ${c.finish}${c.karat && c.karat !== '-' ? ` · ${c.karat}` : ''}`,
    String(c.wos.size),
    String(c.ordered),
    String(c.wip),
    String(c.received),
    String(c.pending),
  ]);
  consBody.push(['Total Consolidated', '', '', String(woCount), String(totalOrdered), String(totalWip), String(totalReceived), String(totalPending)]);

  autoTable(doc, {
    startY: 90,
    head: consHead,
    body: consBody,
    theme: 'grid',
    styles: { fontSize: 8.5, cellPadding: 4.5 },
    headStyles: { fillColor: [31, 41, 55], textColor: 255 },
    columnStyles: {
      3: { halign: 'right' },
      4: { halign: 'right', fontStyle: 'bold' },
      5: { halign: 'right' },
      6: { halign: 'right' },
      7: { halign: 'right', fontStyle: 'bold' },
    },
  });

  // Section 2: Individual Work Order Lines
  const nextY = ((doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY || 240) + 24;
  doc.setFontSize(12);
  doc.setTextColor(17, 24, 39);
  doc.text('2. Individual Work Orders Breakdown', 40, nextY);

  const head = [['WO No', 'Date Given', 'Design Code', 'Specs', 'Status', 'Ordered', 'In WIP', 'Received', 'Pending']];
  const body = rows.map((r) => [
    r.wo_number,
    r.effective_date || r.sent_date || '-',
    `${r.design_code} (${r.sku})`,
    `${r.size} · ${r.finish}`,
    r.wo_status,
    String(r.qty_to_vendor || 0),
    String(r.qty_wip || 0),
    String(r.qty_accepted || 0),
    String(r.qty_pending ?? Math.max(0, (r.qty_to_vendor || 0) - (r.qty_accepted || 0))),
  ]);

  body.push(['Total', '', '', '', '', String(totalOrdered), String(totalWip), String(totalReceived), String(totalPending)]);

  autoTable(doc, {
    startY: nextY + 8,
    head,
    body,
    theme: 'grid',
    styles: { fontSize: 8, cellPadding: 4 },
    headStyles: { fillColor: [31, 41, 55], textColor: 255 },
    columnStyles: {
      5: { halign: 'right', fontStyle: 'bold' },
      6: { halign: 'right' },
      7: { halign: 'right' },
      8: { halign: 'right', fontStyle: 'bold' },
    },
  });

  doc.save(`Manufacturer_Ledger_${manufacturerName.replace(/\s+/g, '_')}.pdf`);
}

export function generateConsolidatedClientPdf(clientName: string, clientPhone: string, orders: OrderItem[]) {
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  doc.setFontSize(18);
  doc.setTextColor(17, 24, 39);
  doc.text('Gosi Jewels — Consolidated Client Order Sheet', 40, 42);
  doc.setFontSize(10);
  doc.setTextColor(107, 114, 128);
  doc.text(`Client: ${clientName} (${clientPhone}) | Generated: ${new Date().toISOString().slice(0, 10)}`, 40, 58);

  const head = [['Order No', 'Date Given', 'Design Code & Name', 'Finish', 'Size', 'KT', 'Ordered', 'Delivered', 'Status']];
  const body: any[] = [];

  let grandTotal = 0;
  for (const o of orders) {
    for (const l of o.lines) {
      body.push([
        o.orderNumber,
        o.orderDate,
        `${l.designCode} - ${l.designName}`,
        l.finish,
        l.size,
        l.karat || '-',
        String(l.qtyOrdered),
        String(l.qtyDelivered),
        o.stageBadge,
      ]);
      grandTotal += l.qtyOrdered;
    }
  }

  body.push(['Total Pieces', '', '', '', '', '', String(grandTotal), '', '']);

  autoTable(doc, {
    startY: 76,
    head,
    body,
    theme: 'grid',
    styles: { fontSize: 8.5, cellPadding: 5 },
    headStyles: { fillColor: [31, 41, 55], textColor: 255 },
    columnStyles: {
      6: { halign: 'right', fontStyle: 'bold' },
      7: { halign: 'right' },
    },
  });

  doc.save(`Client_Order_Sheet_${clientName.replace(/\s+/g, '_')}.pdf`);
}

export function generateConsolidatedVendorPdf(
  manufacturerName: string,
  workOrders: WorkOrderItem[],
  dateRangeText?: string
) {
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  doc.setFontSize(18);
  doc.setTextColor(17, 24, 39);
  doc.text('Gosi Jewels — Consolidated Vendor Work Orders', 40, 42);
  doc.setFontSize(10);
  doc.setTextColor(107, 114, 128);
  doc.text(
    `Manufacturer: ${manufacturerName} | Period: ${dateRangeText || 'All Dates'} | Generated: ${new Date().toISOString().slice(0, 10)}`,
    40,
    58
  );

  const head = [['WO Number', 'Sent Date', 'Expected Date', 'Designs & SKUs', 'Ordered', 'Received', 'Pending', 'Status']];
  const body: any[] = [];

  let grandOrdered = 0;
  let grandReceived = 0;
  let grandPending = 0;

  for (const wo of workOrders) {
    const designsSummary = wo.lines.map((l) => `${l.designCode} (${l.qtyToVendor}p)`).join(', ');
    body.push([
      wo.woNumber + (wo.revision > 1 ? ` (Rev ${wo.revision})` : ''),
      wo.sentDate || '-',
      wo.expectedDate || '-',
      designsSummary || '-',
      String(wo.ordered),
      String(wo.accepted),
      String(wo.pending),
      wo.status + (wo.isLate ? ' (Late)' : ''),
    ]);
    grandOrdered += wo.ordered;
    grandReceived += wo.accepted;
    grandPending += wo.pending;
  }

  body.push(['Total', '', '', '', String(grandOrdered), String(grandReceived), String(grandPending), '']);

  autoTable(doc, {
    startY: 76,
    head,
    body,
    theme: 'grid',
    styles: { fontSize: 8.5, cellPadding: 5 },
    headStyles: { fillColor: [31, 41, 55], textColor: 255 },
    columnStyles: {
      4: { halign: 'right', fontStyle: 'bold' },
      5: { halign: 'right', fontStyle: 'bold' },
      6: { halign: 'right', fontStyle: 'bold' },
    },
  });

  doc.save(`Vendor_Work_Orders_${manufacturerName.replace(/\s+/g, '_')}.pdf`);
}

