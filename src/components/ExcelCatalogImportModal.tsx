import { useEffect, useMemo, useRef, useState } from 'react';
import { FileDown, FileSpreadsheet, X } from 'lucide-react';
import { apiFetch, downloadAuthFile } from '../api';
import type { ExcelCatalogPreviewResponse } from '../types';
import { ProductImage } from './ProductImage';

interface ExcelCatalogImportModalProps {
  initialFile?: File | null;
  existingCategories: string[];
  existingSizes: string[];
  sourceLabel: 'Catalog' | 'Inventory';
  onClose: () => void;
  onImported: (result: { createdCount: number; updatedCount: number; photosUpdatedCount: number; fileName: string }) => void;
}

export function ExcelCatalogImportModal({
  initialFile,
  existingCategories,
  existingSizes,
  sourceLabel,
  onClose,
  onImported,
}: ExcelCatalogImportModalProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [fileBase64, setFileBase64] = useState('');
  const [fileName, setFileName] = useState('');
  const [defaultCategory, setDefaultCategory] = useState('');
  const [defaultSize, setDefaultSize] = useState('');
  const [defaultFinish, setDefaultFinish] = useState('Yellow');
  const [updatePhotos, setUpdatePhotos] = useState(true);
  const [updateDetails, setUpdateDetails] = useState(true);
  const [updateStock, setUpdateStock] = useState(sourceLabel === 'Inventory');
  const [parsing, setParsing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<ExcelCatalogPreviewResponse | null>(null);
  const [selectedKeys, setSelectedKeys] = useState<Record<string, boolean>>({});

  async function runPreview(b64: string, name: string, cat: string, size: string, finish: string) {
    setError('');
    setParsing(true);
    try {
      const res = await apiFetch<ExcelCatalogPreviewResponse>('/api/catalog/excel/preview', {
        method: 'POST',
        body: JSON.stringify({
          fileName: name,
          fileBase64: b64,
          defaultCategory: cat,
          defaultSize: size,
          defaultFinish: finish,
        }),
      });
      setPreview(res);
      const sel: Record<string, boolean> = {};
      for (const r of res.rows) sel[r.rowKey] = true;
      setSelectedKeys(sel);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to read Excel file.');
      setPreview(null);
    } finally {
      setParsing(false);
    }
  }

  async function handleFileSelected(file: File | null | undefined) {
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.xlsx')) {
      setError('Please select a valid .xlsx Excel workbook.');
      return;
    }
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Failed to read Excel file.'));
        reader.readAsDataURL(file);
      });
      setFileBase64(dataUrl);
      setFileName(file.name);
      await runPreview(dataUrl, file.name, defaultCategory, defaultSize, defaultFinish);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to read Excel file.');
    }
  }

  useEffect(() => {
    if (initialFile) {
      void handleFileSelected(initialFile);
    }
  }, [initialFile]);

  const chosenKeys = useMemo(() => {
    if (!preview) return [];
    return preview.rows.filter((r) => selectedKeys[r.rowKey]).map((r) => r.rowKey);
  }, [preview, selectedKeys]);

  async function handleConfirm() {
    if (!fileBase64 || chosenKeys.length === 0) return;
    setError('');
    setConfirming(true);
    try {
      const res = await apiFetch<{
        ok: boolean;
        createdCount: number;
        updatedCount: number;
        photosUpdatedCount: number;
      }>('/api/catalog/excel/confirm', {
        method: 'POST',
        body: JSON.stringify({
          fileBase64,
          fileName,
          defaultCategory,
          defaultSize,
          defaultFinish,
          updatePhotos,
          updateDetails,
          updateStock,
          selectedRowKeys: chosenKeys,
        }),
      });
      onImported({
        createdCount: res.createdCount,
        updatedCount: res.updatedCount,
        photosUpdatedCount: res.photosUpdatedCount,
        fileName,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to import Excel rows.');
    } finally {
      setConfirming(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
      <div className="bg-white border border-neutral-200 rounded max-w-6xl w-full max-h-[92vh] flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-neutral-200 shrink-0">
          <div>
            <h2 className="text-base font-semibold text-neutral-900">
              Import Excel to Catalog &amp; Inventory
            </h2>
            <p className="text-xs text-neutral-600">
              Reads Design ID, embedded cell photos, Category, Size, Finish, Weight, and Stock Qty. Updates sync across both Catalog and Inventory.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-neutral-500 hover:text-neutral-900 rounded"
            aria-label="Close modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto space-y-4 flex-1">
          {error && (
            <div className="px-3.5 py-2.5 text-sm text-red-700 bg-red-50 border border-red-200 rounded">{error}</div>
          )}

          {/* File Selector + Template */}
          <div className="border border-neutral-300 border-dashed rounded p-4 bg-neutral-50 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <FileSpreadsheet className="w-5 h-5 text-neutral-700 shrink-0" />
              <div>
                <div className="text-sm font-medium text-neutral-900">
                  {preview ? `${fileName} (${preview.summary.totalRows} items detected)` : 'Select .xlsx Excel Sheet'}
                </div>
                <div className="text-xs text-neutral-500">
                  Supports standard tables and multi-column sheets (D.NO + embedded Image + Size/Category/Qty).
                </div>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => downloadAuthFile('/api/catalog/excel/template', 'Gosi_Catalog_Inventory_Template.xlsx')}
                className="px-3 py-2 text-xs font-medium text-neutral-700 bg-white border border-neutral-300 hover:bg-neutral-100 rounded flex items-center gap-1.5 whitespace-nowrap"
              >
                <FileDown className="w-3.5 h-3.5" />
                Sample Template
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  void handleFileSelected(f);
                  e.target.value = '';
                }}
                className="hidden"
              />
              <button
                type="button"
                disabled={parsing}
                onClick={() => fileInputRef.current?.click()}
                className="px-4 py-2 text-sm font-medium border border-neutral-900 text-neutral-900 bg-white hover:bg-neutral-100 rounded whitespace-nowrap disabled:opacity-50"
              >
                {parsing ? 'Reading Excel...' : preview ? 'Choose Another Excel' : 'Choose Excel File'}
              </button>
            </div>
          </div>

          {/* Defaults & Sync Options */}
          <div className="border border-neutral-200 rounded p-3.5 bg-white space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
              <div>
                <label className="block text-xs font-medium text-neutral-700 mb-1">
                  Fallback Category (if missing in sheet)
                </label>
                <input
                  type="text"
                  list="excel-category-list"
                  value={defaultCategory}
                  onChange={(e) => setDefaultCategory(e.target.value)}
                  placeholder="Auto or type category (e.g. Pendant)"
                  className="w-full px-2.5 py-1.5 text-sm border border-neutral-300 rounded"
                />
                <datalist id="excel-category-list">
                  {existingCategories.map((c) => (
                    <option key={c} value={c} />
                  ))}
                </datalist>
              </div>
              <div>
                <label className="block text-xs font-medium text-neutral-700 mb-1">
                  Fallback Size (if missing in sheet)
                </label>
                <input
                  type="text"
                  list="excel-size-list"
                  value={defaultSize}
                  onChange={(e) => setDefaultSize(e.target.value.toUpperCase())}
                  placeholder="e.g. 60MM, 40MM, STD"
                  className="w-full px-2.5 py-1.5 text-sm font-mono border border-neutral-300 rounded"
                />
                <datalist id="excel-size-list">
                  {existingSizes.map((s) => (
                    <option key={s} value={s} />
                  ))}
                </datalist>
              </div>
              <div>
                <label className="block text-xs font-medium text-neutral-700 mb-1">Default Finish</label>
                <input
                  type="text"
                  value={defaultFinish}
                  onChange={(e) => setDefaultFinish(e.target.value)}
                  placeholder="Yellow"
                  className="w-full px-2.5 py-1.5 text-sm border border-neutral-300 rounded"
                />
              </div>
              <div>
                <button
                  type="button"
                  disabled={!fileBase64 || parsing}
                  onClick={() => runPreview(fileBase64, fileName, defaultCategory, defaultSize, defaultFinish)}
                  className="w-full px-3 py-1.5 text-sm font-medium border border-neutral-300 rounded bg-neutral-50 hover:bg-neutral-100 disabled:opacity-40"
                >
                  Apply Defaults to Preview
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-5 pt-2 border-t border-neutral-100 text-xs text-neutral-700">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={updatePhotos}
                  onChange={(e) => setUpdatePhotos(e.target.checked)}
                  className="w-3.5 h-3.5 accent-neutral-900"
                />
                Save &amp; set embedded photos in Catalog and Inventory
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={updateDetails}
                  onChange={(e) => setUpdateDetails(e.target.checked)}
                  className="w-3.5 h-3.5 accent-neutral-900"
                />
                Update Design Name, Category &amp; Weight
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={updateStock}
                  onChange={(e) => setUpdateStock(e.target.checked)}
                  className="w-3.5 h-3.5 accent-neutral-900"
                />
                Update Inventory On-Hand Stock (when Qty column is present)
              </label>
            </div>
          </div>

          {preview && (
            <>
              {/* Summary Strip */}
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
                <div className="border border-neutral-200 rounded p-2.5 bg-white">
                  <div className="text-xs text-neutral-500">Total Rows</div>
                  <div className="text-lg font-mono font-semibold tabular-nums">{preview.summary.totalRows}</div>
                </div>
                <div className="border border-neutral-200 rounded p-2.5 bg-white">
                  <div className="text-xs text-neutral-500">Embedded Photos</div>
                  <div className="text-lg font-mono font-semibold tabular-nums text-emerald-700">
                    {preview.summary.withPhotoCount}
                  </div>
                </div>
                <div className="border border-neutral-200 rounded p-2.5 bg-white">
                  <div className="text-xs text-neutral-500">Existing Designs to Update</div>
                  <div className="text-lg font-mono font-semibold tabular-nums text-sky-700">
                    {preview.summary.updateExistingCount}
                  </div>
                </div>
                <div className="border border-neutral-200 rounded p-2.5 bg-white">
                  <div className="text-xs text-neutral-500">New Designs to Create</div>
                  <div className="text-lg font-mono font-semibold tabular-nums text-amber-800">
                    {preview.summary.createNewCount}
                  </div>
                </div>
                <div className="border border-neutral-200 rounded p-2.5 bg-white">
                  <div className="text-xs text-neutral-500">Rows with Stock Qty</div>
                  <div className="text-lg font-mono font-semibold tabular-nums">{preview.summary.withStockCount}</div>
                </div>
              </div>

              {/* Preview Table */}
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-neutral-900">Preview Matched Rows</span>
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() => {
                        const all: Record<string, boolean> = {};
                        for (const r of preview.rows) all[r.rowKey] = true;
                        setSelectedKeys(all);
                      }}
                      className="text-neutral-700 hover:underline font-medium"
                    >
                      Select All
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedKeys({})}
                      className="text-neutral-500 hover:underline"
                    >
                      Clear All
                    </button>
                  </div>
                </div>

                <div className="border border-neutral-200 rounded overflow-x-auto max-h-80 overflow-y-auto">
                  <table className="w-full text-xs border-collapse">
                    <thead>
                      <tr className="bg-[#1F2937] text-white text-left sticky top-0">
                        <th className="py-2 px-2.5 w-10 text-center">Import</th>
                        <th className="py-2 px-2.5 font-medium">Design ID</th>
                        <th className="py-2 px-2.5 font-medium">Excel Photo</th>
                        <th className="py-2 px-2.5 font-medium">Current Photo</th>
                        <th className="py-2 px-2.5 font-medium">Design Name</th>
                        <th className="py-2 px-2.5 font-medium">Category</th>
                        <th className="py-2 px-2.5 font-medium">Finish / Size</th>
                        <th className="py-2 px-2.5 font-medium text-right">Stock Qty</th>
                        <th className="py-2 px-2.5 font-medium">Result</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-neutral-200">
                      {preview.rows.map((r) => {
                        const checked = Boolean(selectedKeys[r.rowKey]);
                        return (
                          <tr key={r.rowKey} className={checked ? 'bg-white' : 'bg-neutral-50 opacity-60'}>
                            <td className="py-1.5 px-2.5 text-center">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={(e) =>
                                  setSelectedKeys((prev) => ({ ...prev, [r.rowKey]: e.target.checked }))
                                }
                                className="w-3.5 h-3.5 accent-neutral-900"
                              />
                            </td>
                            <td className="py-1.5 px-2.5 font-mono font-semibold text-[#926314]">{r.designCode}</td>
                            <td className="py-1.5 px-2.5">
                              {r.previewImageDataUrl ? (
                                <img
                                  src={r.previewImageDataUrl}
                                  alt={r.designCode}
                                  className="w-9 h-9 object-contain border border-neutral-200 rounded bg-white"
                                />
                              ) : (
                                <span className="text-neutral-400">No photo</span>
                              )}
                            </td>
                            <td className="py-1.5 px-2.5">
                              {r.existingPhotoUrl ? (
                                <ProductImage src={r.existingPhotoUrl} alt={r.designCode} sizeClass="w-9 h-9" />
                              ) : (
                                <span className="text-neutral-400">-</span>
                              )}
                            </td>
                            <td className="py-1.5 px-2.5 text-neutral-900">{r.resolvedName}</td>
                            <td className="py-1.5 px-2.5 text-neutral-700">{r.resolvedCategory}</td>
                            <td className="py-1.5 px-2.5 font-mono text-neutral-700">
                              {r.resolvedFinish}, {r.resolvedSize}
                            </td>
                            <td className="py-1.5 px-2.5 text-right font-mono tabular-nums">
                              {r.stockQty !== null ? r.stockQty : '-'}
                            </td>
                            <td className="py-1.5 px-2.5">
                              <span
                                className={
                                  r.action === 'update_existing'
                                    ? 'font-medium text-sky-700'
                                    : 'font-semibold text-emerald-700'
                                }
                              >
                                {r.action === 'update_existing' ? 'Update Existing' : 'Create New'}
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between px-5 py-3.5 border-t border-neutral-200 bg-neutral-50 shrink-0">
          <div className="text-xs text-neutral-600">
            {preview
              ? `${chosenKeys.length} of ${preview.summary.totalRows} rows selected to sync with Catalog & Inventory`
              : 'Upload an .xlsx sheet containing Design IDs and embedded images.'}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-sm border border-neutral-300 bg-white hover:bg-neutral-100 rounded"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={!preview || chosenKeys.length === 0 || confirming}
              onClick={handleConfirm}
              className="px-4 py-2 text-sm font-medium text-white bg-neutral-900 hover:bg-neutral-800 rounded disabled:opacity-50"
            >
              {confirming ? 'Importing...' : `Apply to Catalog & Inventory (${chosenKeys.length})`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
