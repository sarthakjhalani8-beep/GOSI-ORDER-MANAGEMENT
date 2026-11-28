import { GoogleGenAI, Type } from '@google/genai';
import ExcelJS from 'exceljs';

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

export interface DispatchParsedItem {
  srNo: number;
  batchNo: string;
  modelCode: string;
  size: string;
  qty: number;
  karat: string;
  netWeight: number;
  grossWeight: number;
  remarks: string;
}

export interface DispatchParseResult {
  dispatchDate: string;
  items: DispatchParsedItem[];
  totalQty: number;
  totalNetWeight: number;
  totalGrossWeight: number;
}

export async function parseDispatchFile(fileBuffer: Buffer, mimeType: string, fileName: string): Promise<DispatchParseResult> {
  const ext = fileName.split('.').pop()?.toLowerCase() || '';

  if (ext === 'xlsx' || mimeType.includes('spreadsheetml') || mimeType.includes('excel')) {
    return parseDispatchExcel(fileBuffer);
  }

  // Otherwise, use Gemini vision for images (png, jpg, jpeg, webp) or PDF
  return parseDispatchWithGemini(fileBuffer, mimeType);
}

async function parseDispatchWithGemini(buffer: Buffer, mimeType: string): Promise<DispatchParseResult> {
  const base64Data = buffer.toString('base64');
  const response = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: [
      {
        inlineData: {
          mimeType: mimeType || 'image/png',
          data: base64Data,
        },
      },
      {
        text: `Extract the manufacturer dispatch list details into JSON. Extract:
1. dispatchDate (String, e.g. "2026-11-26" or format found on sheet)
2. items: Array of objects with:
   - srNo (number)
   - batchNo (string, e.g. "PSG841")
   - modelCode (string, e.g. "11161" extracted from "11161(12mm)")
   - size (string, e.g. "12MM" or "60MM" extracted from model parentheses or size column)
   - qty (number)
   - karat (string, e.g. "22KT")
   - netWeight (number)
   - grossWeight (number)
   - remarks (string)
3. totalQty (number)
4. totalNetWeight (number)
5. totalGrossWeight (number)
Ensure all rows with quantities are extracted accurately.`,
      },
    ],
    config: {
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          dispatchDate: { type: Type.STRING },
          items: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                srNo: { type: Type.INTEGER },
                batchNo: { type: Type.STRING },
                modelCode: { type: Type.STRING },
                size: { type: Type.STRING },
                qty: { type: Type.INTEGER },
                karat: { type: Type.STRING },
                netWeight: { type: Type.NUMBER },
                grossWeight: { type: Type.NUMBER },
                remarks: { type: Type.STRING },
              },
            },
          },
          totalQty: { type: Type.INTEGER },
          totalNetWeight: { type: Type.NUMBER },
          totalGrossWeight: { type: Type.NUMBER },
        },
      },
    },
  });

  const text = response.text || '{}';
  try {
    const parsed = JSON.parse(text);
    const items: DispatchParsedItem[] = (parsed.items || []).map((i: any) => ({
      srNo: Number(i.srNo) || 0,
      batchNo: String(i.batchNo || '').trim(),
      modelCode: String(i.modelCode || '').trim().toUpperCase(),
      size: String(i.size || 'STD').trim().toUpperCase(),
      qty: Math.max(0, Number(i.qty) || 0),
      karat: String(i.karat || '22KT').trim().toUpperCase(),
      netWeight: Number(i.netWeight) || 0,
      grossWeight: Number(i.grossWeight) || 0,
      remarks: String(i.remarks || '').trim(),
    })).filter((i: DispatchParsedItem) => i.qty > 0 && i.modelCode);

    const totalQty = items.reduce((sum, i) => sum + i.qty, 0);
    const totalNetWeight = Number(items.reduce((sum, i) => sum + i.netWeight, 0).toFixed(3));
    const totalGrossWeight = Number(items.reduce((sum, i) => sum + i.grossWeight, 0).toFixed(3));

    return {
      dispatchDate: String(parsed.dispatchDate || new Date().toISOString().slice(0, 10)),
      items,
      totalQty,
      totalNetWeight,
      totalGrossWeight,
    };
  } catch (err) {
    throw new Error('Failed to parse dispatch sheet from image/PDF: ' + (err instanceof Error ? err.message : String(err)));
  }
}

async function parseDispatchExcel(buffer: Buffer): Promise<DispatchParseResult> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
  const sheet = workbook.worksheets[0];
  if (!sheet) throw new Error('Empty Excel workbook.');

  let dispatchDate = new Date().toISOString().slice(0, 10);
  const items: DispatchParsedItem[] = [];

  let headerRowIdx = 0;
  let colMap: Record<string, number> = {};

  for (let r = 1; r <= Math.min(10, sheet.rowCount); r++) {
    const row = sheet.getRow(r);
    let foundModel = false;
    row.eachCell((cell, colNumber) => {
      const val = String(cell.value || '').trim().toUpperCase();
      if (val.includes('MODEL') || val.includes('DESIGN')) {
        foundModel = true;
        headerRowIdx = r;
      }
    });
    if (foundModel) break;
  }

  if (headerRowIdx > 0) {
    const hRow = sheet.getRow(headerRowIdx);
    hRow.eachCell((cell, colNumber) => {
      const v = String(cell.value || '').trim().toUpperCase();
      if (v.includes('SL') || v.includes('SR')) colMap.sr = colNumber;
      else if (v.includes('BATCH')) colMap.batch = colNumber;
      else if (v.includes('MODEL') || v.includes('DESIGN')) colMap.model = colNumber;
      else if (v.includes('QTY')) colMap.qty = colNumber;
      else if (v.includes('KT') || v.includes('KARAT')) colMap.kt = colNumber;
      else if (v.includes('NET') && v.includes('WT')) colMap.net = colNumber;
      else if (v.includes('GROSS') && v.includes('WT')) colMap.gross = colNumber;
      else if (v.includes('REMARK')) colMap.remarks = colNumber;
    });
  }

  const startRow = headerRowIdx > 0 ? headerRowIdx + 1 : 2;
  for (let r = startRow; r <= sheet.rowCount; r++) {
    const row = sheet.getRow(r);
    const modelRaw = String(row.getCell(colMap.model || 3).value || '').trim();
    if (!modelRaw || modelRaw.toUpperCase().includes('TOTAL')) continue;

    // Parse model e.g. "11161(12mm)"
    let modelCode = modelRaw;
    let size = 'STD';
    const match = modelRaw.match(/^([A-Z0-9]+)\s*[\(\[]([^\]\)]+)[\)\]]/i);
    if (match) {
      modelCode = match[1].trim().toUpperCase();
      size = match[2].trim().toUpperCase();
    }

    const qty = Math.max(0, Number(row.getCell(colMap.qty || 4).value) || 0);
    if (qty <= 0) continue;

    const batchNo = String(row.getCell(colMap.batch || 2).value || 'PSG-BATCH').trim();
    const karat = String(row.getCell(colMap.kt || 5).value || '22KT').trim().toUpperCase();
    const netWeight = Number(row.getCell(colMap.net || 6).value) || 0;
    const grossWeight = Number(row.getCell(colMap.gross || 7).value) || 0;
    const remarks = String(row.getCell(colMap.remarks || 8).value || '').trim();

    items.push({
      srNo: items.length + 1,
      batchNo,
      modelCode,
      size,
      qty,
      karat,
      netWeight,
      grossWeight,
      remarks,
    });
  }

  const totalQty = items.reduce((sum, i) => sum + i.qty, 0);
  const totalNetWeight = Number(items.reduce((sum, i) => sum + i.netWeight, 0).toFixed(3));
  const totalGrossWeight = Number(items.reduce((sum, i) => sum + i.grossWeight, 0).toFixed(3));

  return {
    dispatchDate,
    items,
    totalQty,
    totalNetWeight,
    totalGrossWeight,
  };
}
