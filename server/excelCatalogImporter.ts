import ExcelJS from 'exceljs';

export interface ParsedExcelCatalogRow {
  rowKey: string;
  sheetName: string;
  excelRow: number;
  designCode: string;
  name: string;
  category: string;
  size: string;
  finish: string;
  karat: string;
  approxWeight: number | null;
  stockQty: number | null;
  imageBuffer: Buffer | null;
  imageExt: 'png' | 'jpg' | 'webp' | null;
}

export interface ExcelCatalogParseOptions {
  defaultCategory?: string;
  defaultSize?: string;
  defaultFinish?: string;
}

type ColumnRole =
  | 'designCode'
  | 'name'
  | 'category'
  | 'size'
  | 'finish'
  | 'karat'
  | 'weight'
  | 'stock'
  | 'image';

interface ColumnBlock {
  designCodeCol: number;
  nameCol?: number;
  categoryCol?: number;
  sizeCol?: number;
  finishCol?: number;
  karatCol?: number;
  weightCol?: number;
  stockCol?: number;
  imageCol?: number;
}

function cellToText(val: ExcelJS.CellValue): string {
  if (val === null || val === undefined) return '';
  if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
    return String(val).trim();
  }
  if (val instanceof Date) {
    return val.toISOString().slice(0, 10);
  }
  if (typeof val === 'object') {
    if ('richText' in val && Array.isArray(val.richText)) {
      return val.richText.map((r) => r.text || '').join('').trim();
    }
    if ('text' in val && typeof val.text === 'string') {
      return val.text.trim();
    }
    if ('result' in val && val.result !== undefined && val.result !== null) {
      return String(val.result).trim();
    }
  }
  return '';
}

function normalizeHeader(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function classifyHeader(raw: string): ColumnRole | null {
  const h = normalizeHeader(raw);
  if (!h) return null;

  if (
    h === 'd no' ||
    h === 'dno' ||
    h === 'design id' ||
    h === 'design no' ||
    h === 'design code' ||
    h === 'model no' ||
    h === 'model id' ||
    h === 'model' ||
    h === 'code'
  ) {
    return 'designCode';
  }
  if (h === 'design name' || h === 'name' || h === 'item name' || h === 'title') {
    return 'name';
  }
  if (h === 'category' || h === 'cat' || h === 'type' || h === 'product type') {
    return 'category';
  }
  if (h === 'size' || h === 'mm' || h === 'dimension') {
    return 'size';
  }
  if (h === 'finish' || h === 'color' || h === 'polish') {
    return 'finish';
  }
  if (h === 'karat' || h === 'kt' || h === 'purity') {
    return 'karat';
  }
  if (h === 'weight' || h === 'wt' || h === 'approx weight' || h === 'weight gm' || h === 'wt gm' || h === 'wt pcs') {
    return 'weight';
  }
  if (h === 'stock' || h === 'on hand' || h === 'stock qty' || h === 'qty' || h === 'quantity' || h === 'pcs') {
    return 'stock';
  }
  if (h === 'image' || h === 'photo' || h === 'pic' || h === 'picture' || h === 'img') {
    return 'image';
  }
  return null;
}

function normalizeImageExt(extRaw?: string): 'png' | 'jpg' | 'webp' | null {
  const ext = String(extRaw || '').toLowerCase().replace('.', '');
  if (ext === 'png') return 'png';
  if (ext === 'jpeg' || ext === 'jpg') return 'jpg';
  if (ext === 'webp') return 'webp';
  return null;
}

function inferBannerDefaults(sheet: ExcelJS.Worksheet, maxCheckRows: number): { bannerCategory?: string; bannerSize?: string } {
  let bannerCategory: string | undefined;
  let bannerSize: string | undefined;

  for (let r = 1; r <= Math.min(maxCheckRows, sheet.rowCount); r++) {
    const row = sheet.getRow(r);
    row.eachCell((cell) => {
      const text = cellToText(cell.value).toUpperCase();
      if (!text) return;
      if (!bannerSize) {
        const sizeMatch = text.match(/\b(\d+(?:\.\d+)?)\s*MM\b/);
        if (sizeMatch) bannerSize = `${sizeMatch[1]}MM`;
      }
      if (!bannerCategory) {
        const cats = ['PENDANT', 'NECKLACE', 'EARRING', 'BANGLE', 'BRACELET', 'RING', 'CHAIN', 'CHOKER', 'MANGALSUTRA'];
        for (const cat of cats) {
          if (text.includes(cat)) {
            bannerCategory = cat.charAt(0) + cat.slice(1).toLowerCase();
            break;
          }
        }
      }
    });
  }

  return { bannerCategory, bannerSize };
}

export async function parseCatalogExcel(
  excelBuffer: Buffer,
  options: ExcelCatalogParseOptions = {}
): Promise<ParsedExcelCatalogRow[]> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(excelBuffer as unknown as ArrayBuffer);

  const results: ParsedExcelCatalogRow[] = [];

  for (const sheet of workbook.worksheets) {
    if (sheet.rowCount === 0) continue;

    // Index embedded images by 1-based (row, col) using their anchor midpoint (immune to slight border overhang)
    const imageMap = new Map<string, { buffer: Buffer; ext: 'png' | 'jpg' | 'webp' }>();
    const images = sheet.getImages();
    for (const img of images) {
      const range = img.range as unknown as {
        tl?: { nativeRow?: number; nativeCol?: number; row?: number; col?: number };
        br?: { nativeRow?: number; nativeCol?: number; row?: number; col?: number };
      };
      if (!range?.tl) continue;

      const tlRow = range.tl.nativeRow ?? range.tl.row ?? 0;
      const tlCol = range.tl.nativeCol ?? range.tl.col ?? 0;
      const brRow = range.br ? (range.br.nativeRow ?? range.br.row ?? tlRow) : tlRow;
      const brCol = range.br ? (range.br.nativeCol ?? range.br.col ?? tlCol) : tlCol;

      // 1-indexed worksheet cell coordinates
      const row1 = Math.floor((tlRow + brRow) / 2) + 1;
      const col1 = Math.floor((tlCol + brCol) / 2) + 1;

      const media = workbook.getImage(Number(img.imageId));
      if (!media?.buffer) continue;
      const ext = normalizeImageExt(media.extension);
      if (!ext) continue;
      const buf = Buffer.isBuffer(media.buffer)
        ? media.buffer
        : Buffer.from(media.buffer as unknown as Uint8Array);
      if (buf.length === 0 || buf.length > 5 * 1024 * 1024) continue;

      imageMap.set(`${row1}:${col1}`, { buffer: buf, ext });
      // Also map tl cell directly in case midpoint lands on an adjacent border for wide cells
      const tlRow1 = Math.floor(tlRow) + 1;
      const tlCol1 = Math.floor(tlCol) + 1;
      if (!imageMap.has(`${tlRow1}:${tlCol1}`)) {
        imageMap.set(`${tlRow1}:${tlCol1}`, { buffer: buf, ext });
      }
    }

    // Locate header row (first row with at least one designCode header)
    let headerRowNum = 0;
    let blocks: ColumnBlock[] = [];

    for (let r = 1; r <= Math.min(15, sheet.rowCount); r++) {
      const row = sheet.getRow(r);
      const colRoles: Array<{ col: number; role: ColumnRole }> = [];
      row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
        const role = classifyHeader(cellToText(cell.value));
        if (role) colRoles.push({ col: colNumber, role });
      });

      const designCols = colRoles.filter((c) => c.role === 'designCode').sort((a, b) => a.col - b.col);
      if (designCols.length > 0) {
        headerRowNum = r;
        blocks = designCols.map((dc, idx) => {
          const nextDcCol = designCols[idx + 1]?.col ?? Number.MAX_SAFE_INTEGER;
          // Look slightly left if image precedes D.NO, otherwise within [dc.col, nextDcCol)
          const blockRoles = colRoles.filter((c) => c.col >= dc.col && c.col < nextDcCol);
          const findCol = (role: ColumnRole) => blockRoles.find((c) => c.role === role)?.col;
          return {
            designCodeCol: dc.col,
            nameCol: findCol('name'),
            categoryCol: findCol('category'),
            sizeCol: findCol('size'),
            finishCol: findCol('finish'),
            karatCol: findCol('karat'),
            weightCol: findCol('weight'),
            stockCol: findCol('stock'),
            imageCol: findCol('image'),
          };
        });
        break;
      }
    }

    const { bannerCategory, bannerSize } = inferBannerDefaults(sheet, headerRowNum > 0 ? headerRowNum : 3);
    const fallbackCategory = options.defaultCategory?.trim() || bannerCategory || '';
    const fallbackSize = options.defaultSize?.trim() || bannerSize || '';
    const fallbackFinish = options.defaultFinish?.trim() || 'Yellow';

    // Fallback if no explicit header row: assume Col A = Design ID, Col B = Image (plus optional Name/Category/Size/Stock)
    if (headerRowNum === 0) {
      blocks = [{ designCodeCol: 1, imageCol: 2, nameCol: 3, categoryCol: 4, sizeCol: 5, stockCol: 6 }];
    }

    const startRow = headerRowNum > 0 ? headerRowNum + 1 : 1;

    for (let r = startRow; r <= sheet.rowCount; r++) {
      const row = sheet.getRow(r);
      for (let bIdx = 0; bIdx < blocks.length; bIdx++) {
        const blk = blocks[bIdx];
        const rawCode = cellToText(row.getCell(blk.designCodeCol).value);
        if (!rawCode) continue;

        const designCode = rawCode.toUpperCase();
        // Skip accidental repeat headers or totals
        if (['D.NO', 'D NO', 'DESIGN ID', 'DESIGN NO', 'MODEL NO', 'TOTAL', 'GRAND TOTAL'].includes(designCode)) {
          continue;
        }

        const rawName = blk.nameCol ? cellToText(row.getCell(blk.nameCol).value) : '';
        const rawCat = blk.categoryCol ? cellToText(row.getCell(blk.categoryCol).value) : '';
        const rawSize = blk.sizeCol ? cellToText(row.getCell(blk.sizeCol).value) : '';
        const rawFinish = blk.finishCol ? cellToText(row.getCell(blk.finishCol).value) : '';
        const rawKarat = blk.karatCol ? cellToText(row.getCell(blk.karatCol).value) : '';
        const rawWeight = blk.weightCol ? cellToText(row.getCell(blk.weightCol).value) : '';
        const rawStock = blk.stockCol ? cellToText(row.getCell(blk.stockCol).value) : '';

        // Find embedded image in declared imageCol, or adjacent columns around designCodeCol
        let imgFound = blk.imageCol ? imageMap.get(`${r}:${blk.imageCol}`) : undefined;
        if (!imgFound) {
          for (const offset of [1, 2, -1, 0]) {
            const candidate = imageMap.get(`${r}:${blk.designCodeCol + offset}`);
            if (candidate) {
              imgFound = candidate;
              break;
            }
          }
        }

        const parsedWeight = rawWeight !== '' && Number.isFinite(Number(rawWeight)) ? Math.max(0, Number(rawWeight)) : null;
        const parsedStock =
          rawStock !== '' && Number.isFinite(Number(rawStock)) ? Math.max(0, Math.round(Number(rawStock))) : null;

        const category = rawCat || fallbackCategory;
        const size = rawSize ? rawSize.toUpperCase() : fallbackSize;
        const finish = rawFinish || fallbackFinish;

        results.push({
          rowKey: `${sheet.name}_${r}_${bIdx}`,
          sheetName: sheet.name,
          excelRow: r,
          designCode,
          name: rawName,
          category,
          size,
          finish,
          karat: rawKarat,
          approxWeight: parsedWeight,
          stockQty: parsedStock,
          imageBuffer: imgFound?.buffer || null,
          imageExt: imgFound?.ext || null,
        });
      }
    }
  }

  return results;
}
