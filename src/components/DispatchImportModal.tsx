import { useState } from 'react';
import { FileUp, X, Check } from 'lucide-react';
import { apiFetch } from '../api';

interface DispatchImportModalProps {
  onClose: () => void;
  onSuccess: () => void;
}

export function DispatchImportModal({ onClose, onSuccess }: DispatchImportModalProps) {
  const [, setFile] = useState<File | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [previewData, setPreviewData] = useState<any | null>(null);
  const [selectedMfgId, setSelectedMfgId] = useState<number>(0);
  const [editableRows, setEditableRows] = useState<any[]>([]);

  async function handleFileUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    if (!f) return;
    setFile(f);
    setLoading(true);
    setError('');

    try {
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const res = reader.result as string;
          const comma = res.indexOf(',');
          resolve(comma >= 0 ? res.slice(comma + 1) : res);
        };
        reader.onerror = reject;
        reader.readAsDataURL(f);
      });

      const res = await apiFetch<any>('/api/work-orders/dispatch-import/preview', {
        method: 'POST',
        body: JSON.stringify({
          fileBase64: base64,
          fileName: f.name,
          mimeType: f.type,
          manufacturerId: selectedMfgId || undefined,
        }),
      });

      setPreviewData(res);
      if (res.manufacturers?.length > 0 && !selectedMfgId) {
        setSelectedMfgId(res.manufacturers[0].id);
      }
      setEditableRows(
        (res.rows || []).map((r: any) => ({
          ...r,
          woLineId: r.matchedWoLineId || '',
        }))
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to parse dispatch sheet');
    } finally {
      setLoading(false);
    }
  }

  async function handleConfirm() {
    if (!previewData) return;
    setLoading(true);
    setError('');
    try {
      await apiFetch('/api/work-orders/dispatch-import/confirm', {
        method: 'POST',
        body: JSON.stringify({
          manufacturerId: selectedMfgId,
          dispatchDate: previewData.dispatchDate,
          fileName: previewData.fileName,
          items: editableRows.map((r) => ({
            ...r,
            woLineId: Number(r.woLineId),
          })),
        }),
      });
      onSuccess();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Dispatch import confirmation failed');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
      <div className="bg-white border border-neutral-200 rounded max-w-5xl w-full max-h-[90vh] overflow-y-auto p-5 space-y-4">
        <div className="flex items-center justify-between border-b border-neutral-200 pb-3">
          <div>
            <h2 className="text-base font-semibold text-neutral-900">Upload Manufacturer Dispatch List</h2>
            <p className="text-xs text-neutral-500">Upload screenshot or PDF of manufacturer dispatch details to auto-receive and allocate.</p>
          </div>
          <button type="button" onClick={onClose} className="p-1 text-neutral-500 hover:text-neutral-900">
            <X className="w-4 h-4" />
          </button>
        </div>

        {error && <div className="p-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded">{error}</div>}

        {!previewData ? (
          <div className="border-2 border-dashed border-neutral-300 rounded-lg p-8 text-center space-y-3">
            <FileUp className="w-10 h-10 text-neutral-400 mx-auto" />
            <div>
              <p className="text-sm font-medium text-neutral-800">Select Dispatch Sheet (Image, PDF, Excel)</p>
              <p className="text-xs text-neutral-500 mt-1">Extracts batches, models, quantities, and net/gross weights.</p>
            </div>
            <label className="inline-block px-4 py-2 text-xs font-medium text-white bg-[#1F2937] rounded cursor-pointer hover:bg-neutral-800">
              Browse File
              <input type="file" accept="image/*,.pdf,.xlsx" onChange={handleFileUpload} className="hidden" />
            </label>
            {loading && <p className="text-xs text-neutral-600 animate-pulse mt-2">Parsing dispatch sheet with AI vision...</p>}
          </div>
        ) : (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 bg-neutral-50 p-3 rounded border border-neutral-200">
              <div className="flex items-center gap-4 text-xs">
                <div><strong>File:</strong> {previewData.fileName}</div>
                <div><strong>Dispatch Date:</strong> {previewData.dispatchDate}</div>
                <div><strong>Total Qty:</strong> {previewData.summary.totalQty} pcs</div>
                <div><strong>Net Wt:</strong> {previewData.summary.totalNetWeight}g</div>
                <div><strong>Gross Wt:</strong> {previewData.summary.totalGrossWeight}g</div>
              </div>
              <div>
                <label className="text-xs font-medium text-neutral-700 mr-2">Assign Manufacturer:</label>
                <select
                  value={selectedMfgId}
                  onChange={(e) => setSelectedMfgId(Number(e.target.value))}
                  className="text-xs border border-neutral-300 rounded p-1.5 bg-white"
                >
                  {previewData.manufacturers?.map((m: any) => (
                    <option key={m.id} value={m.id}>{m.name}</option>
                  ))}
                </select>
              </div>
            </div>

            <div className="border border-neutral-200 rounded overflow-hidden">
              <div className="max-h-96 overflow-y-auto">
                <table className="w-full text-xs border-collapse">
                  <thead className="sticky top-0 bg-[#1F2937] text-white">
                    <tr>
                      <th className="py-2 px-2 text-left">Sr</th>
                      <th className="py-2 px-2 text-left">Batch</th>
                      <th className="py-2 px-2 text-left">Model (Size)</th>
                      <th className="py-2 px-2 text-right">Qty</th>
                      <th className="py-2 px-2 text-left">KT</th>
                      <th className="py-2 px-2 text-right">Net Wt (g)</th>
                      <th className="py-2 px-2 text-right">Gross Wt (g)</th>
                      <th className="py-2 px-2 text-left">Matched Work Order Line</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-neutral-200">
                    {editableRows.map((row, idx) => (
                      <tr key={idx} className={row.isMatched ? 'bg-white' : 'bg-amber-50/50'}>
                        <td className="py-2 px-2 font-mono">{row.index}</td>
                        <td className="py-2 px-2 font-mono font-semibold">{row.batchNo}</td>
                        <td className="py-2 px-2 font-medium">{row.modelCode} ({row.size})</td>
                        <td className="py-2 px-2 text-right font-mono font-bold">{row.qty}</td>
                        <td className="py-2 px-2">{row.karat}</td>
                        <td className="py-2 px-2 text-right font-mono">{row.netWeight}</td>
                        <td className="py-2 px-2 text-right font-mono">{row.grossWeight}</td>
                        <td className="py-2 px-2">
                          <select
                            value={row.woLineId || ''}
                            onChange={(e) => {
                              const val = e.target.value;
                              setEditableRows((prev) =>
                                prev.map((r, i) => (i === idx ? { ...r, woLineId: val } : r))
                              );
                            }}
                            className="w-full text-xs border border-neutral-300 rounded p-1 bg-white font-mono"
                          >
                            <option value="">-- Select Work Order Line --</option>
                            {previewData.openWoLines?.map((wol: any) => (
                              <option key={wol.wo_line_id} value={wol.wo_line_id}>
                                {wol.wo_number} — {wol.design_code} ({wol.size}) [Pending: {wol.qty_to_vendor - wol.qty_accepted}]
                              </option>
                            ))}
                          </select>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setPreviewData(null)}
                className="px-4 py-2 text-xs font-medium text-neutral-700 bg-neutral-100 rounded hover:bg-neutral-200"
              >
                Upload Different File
              </button>
              <button
                type="button"
                disabled={loading}
                onClick={handleConfirm}
                className="px-4 py-2 text-xs font-medium text-white bg-emerald-700 rounded hover:bg-emerald-800 disabled:opacity-50 flex items-center gap-1.5"
              >
                <Check className="w-4 h-4" />
                {loading ? 'Confirming & Allocating...' : 'Confirm Dispatch & Auto-Allocate'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
