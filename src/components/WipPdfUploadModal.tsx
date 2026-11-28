import { useEffect, useMemo, useRef, useState } from 'react';
import { FileUp, X } from 'lucide-react';
import { apiFetch } from '../api';
import type { WipPdfPreviewResponse } from '../types';
import { useFirebase } from './FirebaseContext';

interface WipPdfUploadModalProps {
  initialFile?: File | null;
  onClose: () => void;
  onConfirmed: (result: { updatedCount: number; updatedWoNumbers: string[]; fileName: string }) => void;
}

type PreviewFilter = 'all' | 'matched_sent' | 'other_wo' | 'unmatched';

export function WipPdfUploadModal({ initialFile, onClose, onConfirmed }: WipPdfUploadModalProps) {
  const { syncWipBatchToFirestore } = useFirebase();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [parsing, setParsing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<WipPdfPreviewResponse | null>(null);
  const [selectedWoIds, setSelectedWoIds] = useState<Record<number, boolean>>({});
  const [rowFilter, setRowFilter] = useState<PreviewFilter>('all');

  useEffect(() => {
    if (initialFile) {
      void handleFileSelected(initialFile);
    }
  }, [initialFile]);

  async function handleFileSelected(file: File | undefined | null) {
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.pdf') && file.type !== 'application/pdf') {
      setError('Please select a valid PDF file (.pdf).');
      return;
    }

    setError('');
    setParsing(true);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Failed to read the selected PDF file.'));
        reader.readAsDataURL(file);
      });

      const res = await apiFetch<WipPdfPreviewResponse>('/api/work-orders/wip-pdf/preview', {
        method: 'POST',
        body: JSON.stringify({
          fileName: file.name,
          pdfBase64: dataUrl,
        }),
      });

      setPreview(res);
      const initSelected: Record<number, boolean> = {};
      for (const wo of res.matchedWorkOrders) {
        initSelected[wo.woId] = true;
      }
      setSelectedWoIds(initSelected);
      setRowFilter(res.matchedWorkOrders.length > 0 ? 'matched_sent' : 'all');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to parse vendor WIP PDF.');
      setPreview(null);
    } finally {
      setParsing(false);
    }
  }

  const chosenWoIds = useMemo(() => {
    if (!preview) return [];
    return preview.matchedWorkOrders.filter((w) => selectedWoIds[w.woId]).map((w) => w.woId);
  }, [preview, selectedWoIds]);

  const filteredRows = useMemo(() => {
    if (!preview) return [];
    if (rowFilter === 'all') return preview.rows;
    if (rowFilter === 'matched_sent') return preview.rows.filter((r) => r.matchStatus === 'matched_sent');
    if (rowFilter === 'other_wo') {
      return preview.rows.filter((r) => r.matchStatus === 'already_in_progress' || r.matchStatus === 'draft_wo');
    }
    return preview.rows.filter((r) => r.matchStatus === 'in_catalog_no_wo' || r.matchStatus === 'not_in_catalog');
  }, [preview, rowFilter]);

  async function handleConfirm() {
    if (!preview || chosenWoIds.length === 0) return;
    setError('');
    setConfirming(true);
    try {
      const res = await apiFetch<{ ok: boolean; updatedCount: number; updatedWoNumbers: string[] }>(
        '/api/work-orders/wip-pdf/confirm',
        {
          method: 'POST',
          body: JSON.stringify({
            woIds: chosenWoIds,
            fileName: preview.fileName,
          }),
        }
      );
      try {
        await syncWipBatchToFirestore({
          fileName: preview.fileName,
          totalPages: preview.totalPages,
          totalPdfRows: preview.summary.totalPdfRows,
          totalPdfQty: preview.summary.totalPdfQty,
          matchedSentWosCount: res.updatedCount,
          updatedWoNumbers: res.updatedWoNumbers,
        });
      } catch {
        // Non-blocking cloud audit log
      }
      onConfirmed({
        updatedCount: res.updatedCount,
        updatedWoNumbers: res.updatedWoNumbers,
        fileName: preview.fileName,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update work orders.');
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
            <h2 className="text-base font-semibold text-neutral-900">Upload Vendor WIP PDF</h2>
            <p className="text-xs text-neutral-600">
              Extracts SI No, Plan Date, Model No, Size, and Qty only (all columns after Qty are ignored). Review matched Sent Work Orders before marking them In Progress.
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
            <div className="px-3.5 py-2.5 text-sm text-red-700 bg-red-50 border border-red-200 rounded">
              {error}
            </div>
          )}

          {/* File Selector */}
          <div className="border border-neutral-300 border-dashed rounded p-4 bg-neutral-50 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <FileUp className="w-5 h-5 text-neutral-600 shrink-0" />
              <div>
                <div className="text-sm font-medium text-neutral-900">
                  {preview ? `${preview.fileName} (${preview.totalPages} pages parsed)` : 'Select Vendor Customer Report PDF'}
                </div>
                <div className="text-xs text-neutral-500">
                  Reads columns up to QTY only and maps sizes such as 40/18kt or 45/18kt to 40MM catalog variations.
                </div>
              </div>
            </div>
            <div>
              <input
                ref={fileInputRef}
                type="file"
                accept="application/pdf,.pdf"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  handleFileSelected(f);
                  e.target.value = '';
                }}
                className="hidden"
              />
              <button
                type="button"
                disabled={parsing}
                onClick={() => fileInputRef.current?.click()}
                className="px-4 py-2 text-sm font-medium border border-neutral-900 text-neutral-900 bg-white hover:bg-neutral-100 rounded whitespace-nowrap shrink-0 disabled:opacity-50"
              >
                {parsing ? 'Reading PDF...' : preview ? 'Choose Another PDF' : 'Choose PDF File'}
              </button>
            </div>
          </div>

          {preview && (
            <>
              {/* Summary Strip */}
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
                <div className="border border-neutral-200 rounded p-2.5 bg-white">
                  <div className="text-xs text-neutral-500">PDF Rows</div>
                  <div className="text-lg font-mono font-semibold tabular-nums text-neutral-900">
                    {preview.summary.totalPdfRows}
                  </div>
                </div>
                <div className="border border-neutral-200 rounded p-2.5 bg-white">
                  <div className="text-xs text-neutral-500">Total PDF Qty</div>
                  <div className="text-lg font-mono font-semibold tabular-nums text-neutral-900">
                    {preview.summary.totalPdfQty}
                  </div>
                </div>
                <div className="border border-neutral-200 rounded p-2.5 bg-white">
                  <div className="text-xs text-neutral-500">Matched Sent WOs</div>
                  <div className="text-lg font-mono font-semibold tabular-nums text-emerald-700">
                    {preview.summary.matchedSentWosCount} ({preview.summary.matchedSentRows} rows)
                  </div>
                </div>
                <div className="border border-neutral-200 rounded p-2.5 bg-white">
                  <div className="text-xs text-neutral-500">Already In Progress / Draft</div>
                  <div className="text-lg font-mono font-semibold tabular-nums text-amber-800">
                    {preview.summary.alreadyInProgressRows + preview.summary.draftWoRows}
                  </div>
                </div>
                <div className="border border-neutral-200 rounded p-2.5 bg-white">
                  <div className="text-xs text-neutral-500">Unmatched Rows</div>
                  <div className="text-lg font-mono font-semibold tabular-nums text-neutral-700">
                    {preview.summary.unmatchedCatalogRows + preview.summary.unknownModelRows}
                  </div>
                </div>
              </div>

              {/* Section 1: Matched Sent Work Orders */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-neutral-900">
                    1. Matched Sent Work Orders (Review & Select to Mark In Progress)
                  </h3>
                  {preview.matchedWorkOrders.length > 0 && (
                    <div className="flex items-center gap-3 text-xs">
                      <button
                        type="button"
                        onClick={() => {
                          const all: Record<number, boolean> = {};
                          for (const w of preview.matchedWorkOrders) all[w.woId] = true;
                          setSelectedWoIds(all);
                        }}
                        className="text-neutral-700 hover:underline font-medium"
                      >
                        Select All
                      </button>
                      <button
                        type="button"
                        onClick={() => setSelectedWoIds({})}
                        className="text-neutral-500 hover:underline"
                      >
                        Clear All
                      </button>
                    </div>
                  )}
                </div>

                {preview.matchedWorkOrders.length === 0 ? (
                  <div className="border border-neutral-200 rounded p-4 text-sm text-neutral-600 bg-neutral-50">
                    No open Work Orders in <strong>Sent</strong> status matched the models in this vendor PDF. You can inspect all {preview.summary.totalPdfRows} parsed rows below.
                  </div>
                ) : (
                  <div className="border border-neutral-200 rounded overflow-x-auto">
                    <table className="w-full text-sm border-collapse">
                      <thead>
                        <tr className="bg-[#1F2937] text-white text-left">
                          <th className="py-2 px-3 w-10 text-center">Update</th>
                          <th className="py-2 px-3 font-medium">WO #</th>
                          <th className="py-2 px-3 font-medium">Manufacturer</th>
                          <th className="py-2 px-3 font-medium">Sent Date</th>
                          <th className="py-2 px-3 font-medium">Expected Date</th>
                          <th className="py-2 px-3 font-medium text-right">Matched Lines</th>
                          <th className="py-2 px-3 font-medium text-right">PDF Qty</th>
                          <th className="py-2 px-3 font-medium text-right">WO Qty</th>
                          <th className="py-2 px-3 font-medium">Matched Models</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-neutral-200">
                        {preview.matchedWorkOrders.map((w) => {
                          const checked = Boolean(selectedWoIds[w.woId]);
                          return (
                            <tr key={w.woId} className={checked ? 'bg-emerald-50/40' : 'bg-white'}>
                              <td className="py-2 px-3 text-center">
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={(e) =>
                                    setSelectedWoIds((prev) => ({ ...prev, [w.woId]: e.target.checked }))
                                  }
                                  className="w-4 h-4 accent-neutral-900"
                                />
                              </td>
                              <td className="py-2 px-3 font-mono font-semibold text-neutral-900 whitespace-nowrap">
                                {w.woNumber}
                              </td>
                              <td className="py-2 px-3 text-neutral-800">{w.manufacturerName}</td>
                              <td className="py-2 px-3 font-mono text-xs text-neutral-700 whitespace-nowrap">
                                {w.sentDate || '-'}
                              </td>
                              <td className="py-2 px-3 font-mono text-xs text-neutral-700 whitespace-nowrap">
                                {w.expectedDate}
                              </td>
                              <td className="py-2 px-3 text-right font-mono tabular-nums">
                                {w.matchedLinesCount} / {w.totalWoLines}
                              </td>
                              <td className="py-2 px-3 text-right font-mono tabular-nums font-medium">
                                {w.pdfMatchedQty}
                              </td>
                              <td className="py-2 px-3 text-right font-mono tabular-nums">
                                {w.woOrderedQty}
                              </td>
                              <td className="py-2 px-3 text-xs text-neutral-700">
                                {w.matchedModels.slice(0, 6).join(', ')}
                                {w.matchedModels.length > 6 ? ` +${w.matchedModels.length - 6} more` : ''}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Section 2: Parsed Rows Table */}
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-neutral-900">
                    2. Parsed Vendor PDF Rows (Up to QTY Only)
                  </h3>
                  <div className="flex flex-wrap items-center gap-1 p-1 bg-neutral-100 rounded">
                    {(
                      [
                        { key: 'all', label: `All (${preview.rows.length})` },
                        { key: 'matched_sent', label: `Matched Sent (${preview.summary.matchedSentRows})` },
                        {
                          key: 'other_wo',
                          label: `In Progress / Draft (${preview.summary.alreadyInProgressRows + preview.summary.draftWoRows})`,
                        },
                        {
                          key: 'unmatched',
                          label: `Unmatched (${preview.summary.unmatchedCatalogRows + preview.summary.unknownModelRows})`,
                        },
                      ] as const
                    ).map((tab) => (
                      <button
                        key={tab.key}
                        type="button"
                        onClick={() => setRowFilter(tab.key)}
                        className={`px-2.5 py-1 text-xs font-medium rounded whitespace-nowrap shrink-0 ${
                          rowFilter === tab.key
                            ? 'bg-white text-neutral-900 border border-neutral-200'
                            : 'text-neutral-600 hover:text-neutral-900'
                        }`}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="border border-neutral-200 rounded overflow-x-auto max-h-80 overflow-y-auto">
                  <table className="w-full text-xs border-collapse">
                    <thead>
                      <tr className="bg-[#1F2937] text-white text-left sticky top-0">
                        <th className="py-2 px-2.5 font-medium">Sr</th>
                        <th className="py-2 px-2.5 font-medium">Plan Date</th>
                        <th className="py-2 px-2.5 font-medium">Model No</th>
                        <th className="py-2 px-2.5 font-medium">PDF Size</th>
                        <th className="py-2 px-2.5 font-medium text-right">PDF Qty</th>
                        <th className="py-2 px-2.5 font-medium">Matched WO</th>
                        <th className="py-2 px-2.5 font-medium">WO SKU / Size</th>
                        <th className="py-2 px-2.5 font-medium text-right">WO Qty</th>
                        <th className="py-2 px-2.5 font-medium">Match Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-neutral-200">
                      {filteredRows.length === 0 ? (
                        <tr>
                          <td colSpan={9} className="py-6 text-center text-neutral-500">
                            No rows in this filter.
                          </td>
                        </tr>
                      ) : (
                        filteredRows.map((row) => (
                          <tr key={row.rowIndex} className="hover:bg-neutral-50">
                            <td className="py-1.5 px-2.5 font-mono tabular-nums text-neutral-600">{row.srNo}</td>
                            <td className="py-1.5 px-2.5 font-mono text-neutral-700 whitespace-nowrap">{row.planDate}</td>
                            <td className="py-1.5 px-2.5 font-mono font-semibold text-neutral-900">{row.modelNo}</td>
                            <td className="py-1.5 px-2.5 font-mono text-neutral-800">{row.pdfSize}</td>
                            <td className="py-1.5 px-2.5 text-right font-mono tabular-nums font-semibold text-neutral-900">
                              {row.pdfQty}
                            </td>
                            <td className="py-1.5 px-2.5 font-mono text-neutral-800 whitespace-nowrap">
                              {row.woNumber || '-'}
                            </td>
                            <td className="py-1.5 px-2.5 font-mono text-neutral-700">
                              {row.woSku ? `${row.woSku} (${row.woSize})` : '-'}
                            </td>
                            <td className="py-1.5 px-2.5 text-right font-mono tabular-nums text-neutral-800">
                              {row.woQty > 0 ? row.woQty : '-'}
                            </td>
                            <td className="py-1.5 px-2.5">
                              <span
                                className={
                                  row.matchStatus === 'matched_sent'
                                    ? 'font-semibold text-emerald-700'
                                    : row.matchStatus === 'already_in_progress'
                                      ? 'font-medium text-sky-700'
                                      : row.matchStatus === 'draft_wo'
                                        ? 'font-medium text-amber-800'
                                        : 'text-neutral-600'
                                }
                              >
                                {row.matchLabel}
                              </span>
                              {row.matchNote && (
                                <span className="ml-1.5 text-neutral-500">· {row.matchNote}</span>
                              )}
                            </td>
                          </tr>
                        ))
                      )}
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
              ? `${chosenWoIds.length} Sent Work Order${chosenWoIds.length === 1 ? '' : 's'} selected to mark as In Progress`
              : 'Upload a vendor PDF to preview matches.'}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-sm border border-neutral-300 bg-white hover:bg-neutral-100 rounded whitespace-nowrap"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={!preview || chosenWoIds.length === 0 || confirming}
              onClick={handleConfirm}
              className="px-4 py-2 text-sm font-medium text-white bg-neutral-900 hover:bg-neutral-800 rounded whitespace-nowrap disabled:opacity-50"
            >
              {confirming
                ? 'Updating...'
                : `Confirm & Mark In Progress (${chosenWoIds.length})`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
