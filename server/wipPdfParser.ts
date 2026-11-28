import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';

export interface ParsedWipRow {
  srNo: string;
  planDate: string;
  modelNo: string;
  size: string;
  qty: number;
  pageNumber: number;
}

export interface ParsedWipPdfResult {
  totalPages: number;
  rows: ParsedWipRow[];
}

interface TextItemPos {
  str: string;
  x: number;
  y: number;
}

function normalizeHeaderText(s: string): string {
  return s.replace(/\s+/g, ' ').trim().toUpperCase();
}

export async function parseVendorWipPdf(pdfBuffer: Uint8Array): Promise<ParsedWipPdfResult> {
  const doc = await pdfjsLib.getDocument({
    data: pdfBuffer,
    useSystemFonts: true,
    verbosity: 0,
  }).promise;

  const totalPages = doc.numPages;
  const allRows: ParsedWipRow[] = [];

  for (let pageNum = 1; pageNum <= totalPages; pageNum++) {
    const page = await doc.getPage(pageNum);
    const content = await page.getTextContent();
    const rawItems: TextItemPos[] = [];

    for (const item of content.items as Array<{ str?: string; transform?: number[] }>) {
      const str = (item.str || '').trim();
      if (!str || !item.transform) continue;
      rawItems.push({
        str,
        x: Math.round(item.transform[4] * 10) / 10,
        y: Math.round(item.transform[5] * 10) / 10,
      });
    }

    if (rawItems.length === 0) continue;

    // Locate table header row (contains MODEL NO, SIZE, QTY)
    const headerModel = rawItems.find((i) => normalizeHeaderText(i.str).includes('MODEL'));
    const headerQty = rawItems.find((i) => normalizeHeaderText(i.str) === 'QTY');
    const headerSize = rawItems.find((i) => normalizeHeaderText(i.str) === 'SIZE');
    const headerPlanDate = rawItems.find((i) => normalizeHeaderText(i.str).includes('PLAN DATE'));
    const headerSi = rawItems.find((i) => {
      const t = normalizeHeaderText(i.str);
      return t === 'SI NO' || t === 'SR NO' || t === 'S.NO' || t === 'SL NO';
    });

    if (!headerModel || !headerQty) {
      continue;
    }

    const headerY = headerQty.y;
    const rightOfQty = rawItems
      .filter((i) => Math.abs(i.y - headerY) <= 6 && i.x > headerQty.x + 12)
      .sort((a, b) => a.x - b.x)[0];

    // Hard X-coordinate boundaries: stop strictly at the QTY column!
    const siX = headerSi ? headerSi.x : 25;
    const planDateX = headerPlanDate ? headerPlanDate.x : siX + 27;
    const modelX = headerModel.x;
    const sizeX = headerSize ? headerSize.x : modelX + 55;
    const qtyX = headerQty.x;

    const siMaxX = (siX + planDateX) / 2;
    const dateMaxX = (planDateX + modelX) / 2;
    const modelMaxX = (modelX + sizeX) / 2;
    const sizeMaxX = headerSize
      ? (sizeX + (rawItems.find((i) => Math.abs(i.y - headerY) <= 6 && i.x > sizeX + 5 && i.x < qtyX)?.x ?? qtyX)) / 2
      : qtyX - 20;
    const qtyMinX = qtyX - 18;
    const qtyCutoffX = rightOfQty ? (qtyX + 20 + rightOfQty.x) / 2 : qtyX + 42;

    // Keep ONLY items below header and strictly to the left of anything after QTY
    const bodyItems = rawItems
      .filter(
        (i) =>
          i.y < headerY - 8 &&
          i.x < qtyCutoffX &&
          !/^Page\s+\d+/i.test(i.str) &&
          normalizeHeaderText(i.str) !== 'CUSTOMER REPORT'
      )
      .sort((a, b) => b.y - a.y || a.x - b.x);

    // Group items that share the same horizontal baseline (+/- 4pt)
    const lines: Array<{ y: number; items: TextItemPos[] }> = [];
    for (const item of bodyItems) {
      const existing = lines.find((l) => Math.abs(l.y - item.y) <= 4);
      if (existing) {
        existing.items.push(item);
      } else {
        lines.push({ y: item.y, items: [item] });
      }
    }

    let currentRow: (ParsedWipRow & { rowY: number }) | null = null;

    for (const line of lines) {
      const siParts: string[] = [];
      const dateParts: string[] = [];
      const modelParts: string[] = [];
      const sizeParts: string[] = [];
      const qtyParts: string[] = [];

      for (const it of line.items) {
        if (it.x < siMaxX) {
          siParts.push(it.str);
        } else if (it.x < dateMaxX) {
          dateParts.push(it.str);
        } else if (it.x < modelMaxX) {
          modelParts.push(it.str);
        } else if (it.x < sizeMaxX) {
          sizeParts.push(it.str);
        } else if (it.x >= qtyMinX && it.x < qtyCutoffX) {
          qtyParts.push(it.str);
        }
      }

      const srNo = siParts.join('').trim();
      const planDate = dateParts.join('').trim();
      const modelNo = modelParts.join('').trim();
      const sizeVal = sizeParts.join('').trim();
      const qtyText = qtyParts.join('').trim();

      // Skip summary Total row
      if (modelNo.toUpperCase() === 'TOTAL' || planDate.toUpperCase() === 'TOTAL') {
        currentRow = null;
        continue;
      }

      const parsedQty = Number(qtyText.replace(/,/g, ''));
      const isPrimaryRow = Boolean(modelNo && qtyText && Number.isFinite(parsedQty) && parsedQty > 0);

      if (isPrimaryRow) {
        currentRow = {
          rowY: line.y,
          srNo: srNo || String(allRows.length + 1),
          planDate,
          modelNo: modelNo.toUpperCase(),
          size: sizeVal,
          qty: Math.round(parsedQty),
          pageNumber: pageNum,
        };
        allRows.push({
          srNo: currentRow.srNo,
          planDate: currentRow.planDate,
          modelNo: currentRow.modelNo,
          size: currentRow.size,
          qty: currentRow.qty,
          pageNumber: currentRow.pageNumber,
        });
      } else if (
        currentRow &&
        sizeVal &&
        !srNo &&
        !modelNo &&
        !qtyText &&
        currentRow.rowY - line.y > 0 &&
        currentRow.rowY - line.y <= 24
      ) {
        // Wrapped SIZE continuation line (e.g. '40/18K' followed by 'T' directly underneath)
        currentRow.size = `${currentRow.size}${sizeVal}`;
        allRows[allRows.length - 1].size = currentRow.size;
      }
    }
  }

  return { totalPages, rows: allRows };
}

export function extractSizePrefix(rawSize: string): string {
  const cleaned = rawSize.trim().toUpperCase().replace(/\s+/g, '');
  if (!cleaned) return '';
  const beforeSlash = cleaned.split('/')[0];
  return beforeSlash.replace(/(MM|KT|K)$/i, '').trim();
}

export function scoreSizeMatch(pdfSize: string, catalogSize: string, sameModelSentCount: number): { score: number; note: string } {
  const pdfNorm = pdfSize.trim().toUpperCase().replace(/\s+/g, '');
  const catNorm = catalogSize.trim().toUpperCase().replace(/\s+/g, '');
  const pdfPrefix = extractSizePrefix(pdfNorm);
  const catPrefix = catNorm.replace(/MM$/i, '').trim();

  if (pdfNorm && pdfNorm === catNorm) {
    return { score: 4, note: 'Exact size match' };
  }
  if (pdfPrefix && (pdfPrefix === catNorm || `${pdfPrefix}MM` === catNorm || pdfPrefix === catPrefix)) {
    return { score: 4, note: `Size mapped (${pdfSize} → ${catalogSize})` };
  }
  // Common vendor casting notation: 45/18kt used for 40MM pendant frames
  if (pdfPrefix === '45' && (catPrefix === '40' || catNorm === '40MM')) {
    return { score: 3, note: `Frame size mapped (${pdfSize} → ${catalogSize})` };
  }
  if (sameModelSentCount === 1) {
    return { score: 2, note: `Matched only Sent size (${catalogSize})` };
  }
  return { score: 0, note: '' };
}
