import { Fragment, useEffect, useState } from 'react';
import { ArrowRight, ChevronDown, ChevronRight, FileDown, FileSpreadsheet, X } from 'lucide-react';
import { apiFetch, downloadAuthFile } from '../api';
import type { DemandClientDetail, DemandSummaryData } from '../types';
import { generateDemandSummaryPdf } from '../utils/pdfGenerator';
import { ProductImage } from './ProductImage';

interface DemandSummaryViewProps {
  isAdmin: boolean;
  canViewWeight: boolean;
  canAssign: boolean;
  onAssignSelected: (designIds: number[]) => void;
}

export function DemandSummaryView({
  isAdmin,
  canViewWeight,
  canAssign,
  onAssignSelected,
}: DemandSummaryViewProps) {
  const [preset, setPreset] = useState<'today' | 'yesterday' | 'last7' | 'month' | 'all' | 'custom'>('today');
  const [fromDate, setFromDate] = useState(new Date().toISOString().slice(0, 10));
  const [toDate, setToDate] = useState(new Date().toISOString().slice(0, 10));
  const [data, setData] = useState<DemandSummaryData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [expandedDesigns, setExpandedDesigns] = useState<Set<number>>(new Set());
  const [selectedDesigns, setSelectedDesigns] = useState<Set<number>>(new Set());
  const [remarkDrafts, setRemarkDrafts] = useState<Record<number, string>>({});
  const [savingRemarkId, setSavingRemarkId] = useState<number | null>(null);
  const [whoModal, setWhoModal] = useState<{ title: string; clients: DemandClientDetail[] } | null>(null);

  async function loadSummary() {
    setLoading(true);
    setError('');
    try {
      const qs = new URLSearchParams({ preset, from: fromDate, to: toDate });
      const res = await apiFetch<DemandSummaryData>(`/api/demand-summary?${qs.toString()}`);
      setData(res);
      const rMap: Record<number, string> = {};
      for (const d of res.designs) rMap[d.designId] = d.remark || '';
      setRemarkDrafts(rMap);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load demand summary');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (preset !== 'custom') {
      loadSummary();
    }
  }, [preset]);

  async function saveRemark(designId: number) {
    setSavingRemarkId(designId);
    try {
      await apiFetch(`/api/demand-summary/remarks/${designId}`, {
        method: 'PUT',
        body: JSON.stringify({ remark: remarkDrafts[designId] || '' }),
      });
      await loadSummary();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save remark');
    } finally {
      setSavingRemarkId(null);
    }
  }

  function toggleExpand(id: number) {
    setExpandedDesigns((prev) => {
      const n = new Set(prev);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  }

  function toggleSelect(id: number) {
    setSelectedDesigns((prev) => {
      const n = new Set(prev);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  }

  async function handleDownloadExcel() {
    try {
      const qs = new URLSearchParams({ preset, from: fromDate, to: toDate });
      await downloadAuthFile(
        `/api/demand-summary/export/excel?${qs.toString()}`,
        `Gosi_Demand_Summary_${data?.range.fromDate || 'export'}.xlsx`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Excel export failed');
    }
  }

  const totalQty = data?.designs.reduce((a, b) => a + b.qty, 0) || 0;
  const totalUnassigned = data?.designs.reduce((a, b) => a + b.unassigned, 0) || 0;
  const totalStock = data?.designs.reduce((a, b) => a + b.stockAvailable, 0) || 0;
  const totalToArrange = data?.designs.reduce((a, b) => a + b.toArrange, 0) || 0;

  return (
    <div className="space-y-4">
      {/* Date Filter + Export Controls */}
      <div className="bg-white border border-neutral-200 rounded p-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex flex-wrap items-center gap-1 p-1 bg-neutral-100 rounded">
            {(
              [
                ['today', 'Today'],
                ['yesterday', 'Yesterday'],
                ['last7', 'Last 7 Days'],
                ['month', 'This Month'],
                ['all', 'All Dates'],
                ['custom', 'Custom'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setPreset(key)}
                className={`px-3 py-1.5 text-xs font-medium rounded whitespace-nowrap shrink-0 ${
                  preset === key ? 'bg-white text-neutral-900 border border-neutral-200' : 'text-neutral-600 hover:text-neutral-900'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {preset === 'custom' && (
            <div className="flex items-center gap-2">
              <input
                type="date"
                value={fromDate}
                onChange={(e) => setFromDate(e.target.value)}
                className="px-2.5 py-1.5 text-xs font-mono border border-neutral-300 rounded"
              />
              <span className="text-xs text-neutral-500">to</span>
              <input
                type="date"
                value={toDate}
                onChange={(e) => setToDate(e.target.value)}
                className="px-2.5 py-1.5 text-xs font-mono border border-neutral-300 rounded"
              />
              <button
                type="button"
                onClick={loadSummary}
                className="px-3 py-1.5 text-xs font-medium text-white bg-neutral-900 rounded"
              >
                Apply
              </button>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {data && (
            <>
              <button
                type="button"
                onClick={() => generateDemandSummaryPdf(data)}
                className="px-3 py-1.5 text-xs font-medium border border-neutral-300 rounded hover:bg-neutral-50 flex items-center gap-1.5 whitespace-nowrap"
              >
                <FileDown className="w-3.5 h-3.5" />
                Print PDF
              </button>
              <button
                type="button"
                onClick={handleDownloadExcel}
                className="px-3 py-1.5 text-xs font-medium border border-neutral-300 rounded hover:bg-neutral-50 flex items-center gap-1.5 whitespace-nowrap"
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />
                Download Excel (3 Sheets)
              </button>
            </>
          )}
          {canAssign && selectedDesigns.size > 0 && (
            <button
              type="button"
              onClick={() => onAssignSelected(Array.from(selectedDesigns))}
              className="px-3.5 py-1.5 text-xs font-medium text-white bg-[#926314] hover:bg-[#7a5210] rounded flex items-center gap-1.5 whitespace-nowrap"
            >
              Assign Selected ({selectedDesigns.size})
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Summary Strip */}
      {data && (
        <div className="bg-white border border-neutral-200 rounded px-4 py-3 flex flex-wrap items-center gap-6 text-sm">
          <div>
            <span className="text-neutral-500">Orders: </span>
            <span className="font-mono font-semibold tabular-nums text-neutral-900">{data.summary.totalOrders}</span>
          </div>
          <div>
            <span className="text-neutral-500">Clients: </span>
            <span className="font-mono font-semibold tabular-nums text-neutral-900">{data.summary.totalClients}</span>
          </div>
          <div>
            <span className="text-neutral-500">Total Pieces: </span>
            <span className="font-mono font-semibold tabular-nums text-neutral-900">{data.summary.totalPieces}</span>
          </div>
          {canViewWeight && typeof data.summary.totalWeight === 'number' && (
            <div>
              <span className="text-neutral-500">Total Weight: </span>
              <span className="font-mono font-semibold tabular-nums text-neutral-900">
                {data.summary.totalWeight.toFixed(2)} gm
              </span>
            </div>
          )}
          <div>
            <span className="text-neutral-500">Unassigned: </span>
            <span className="font-mono font-semibold tabular-nums text-red-700">{data.summary.unassignedPieces}</span>
          </div>
        </div>
      )}

      {error && (
        <div className="px-4 py-2.5 text-sm text-red-700 bg-red-50 border border-red-200 rounded">{error}</div>
      )}

      {/* Design-wise Excel-like Table */}
      <div className="bg-white border border-neutral-200 rounded overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm border-collapse">
            <thead>
              <tr className="bg-[#1F2937] text-white text-left">
                {canAssign && <th className="py-2.5 px-3 w-10" />}
                <th className="py-2.5 px-2 w-8" />
                <th className="py-2.5 px-3 font-medium">Design / Variation</th>
                <th className="py-2.5 px-3 font-medium w-16">Image</th>
                <th className="py-2.5 px-3 font-medium text-right">Qty</th>
                <th className="py-2.5 px-3 font-medium text-right">Clients</th>
                <th className="py-2.5 px-3 font-medium text-right">Unassigned</th>
                <th className="py-2.5 px-3 font-medium text-right">Stock</th>
                <th className="py-2.5 px-3 font-medium text-right">To Arrange</th>
                <th className="py-2.5 px-3 font-medium min-w-[180px]">Remarks</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-200">
              {loading ? (
                <tr>
                  <td colSpan={canAssign ? 10 : 9} className="py-8 text-center text-neutral-500">
                    Calculating demand summary...
                  </td>
                </tr>
              ) : !data || data.designs.length === 0 ? (
                <tr>
                  <td colSpan={canAssign ? 10 : 9} className="py-8 text-center text-neutral-500">
                    No orders found for this period. Try switching to Last 7 Days or All Dates.
                  </td>
                </tr>
              ) : (
                <>
                  {data.designs.map((d) => {
                    const isExp = expandedDesigns.has(d.designId);
                    return (
                      <Fragment key={d.designId}>
                        <tr className="hover:bg-neutral-50">
                          {canAssign && (
                            <td className="py-2.5 px-3 text-center">
                              <input
                                type="checkbox"
                                disabled={d.unassigned === 0}
                                checked={selectedDesigns.has(d.designId)}
                                onChange={() => toggleSelect(d.designId)}
                                className="w-4 h-4 accent-neutral-900"
                              />
                            </td>
                          )}
                          <td className="py-2.5 px-2 text-neutral-500 cursor-pointer" onClick={() => toggleExpand(d.designId)}>
                            {isExp ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                          </td>
                          <td className="py-2.5 px-3 font-semibold text-neutral-900 cursor-pointer" onClick={() => toggleExpand(d.designId)}>
                            <span className="font-mono text-[#926314] mr-2">{d.designCode}</span>
                            {d.name}
                          </td>
                          <td className="py-2 px-3">
                            <ProductImage src={d.photoUrl} alt={d.name} sizeClass="w-9 h-9" zoomable />
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                            <button
                              type="button"
                              onClick={() => setWhoModal({ title: `${d.designCode} ${d.name} — Client Demand`, clients: d.clientDetails })}
                              className="text-neutral-900 font-semibold underline decoration-neutral-300 hover:decoration-neutral-900"
                            >
                              {d.qty}
                            </button>
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums text-neutral-700">
                            {d.clientsCount}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums text-neutral-900">
                            {d.unassigned}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums text-neutral-700">
                            {d.stockAvailable}
                          </td>
                          <td
                            className={`py-2.5 px-3 text-right font-mono tabular-nums font-semibold ${
                              d.toArrange > 0 ? 'text-red-700' : 'text-neutral-700'
                            }`}
                          >
                            {d.toArrange}
                          </td>
                          <td className="py-2 px-3">
                            {isAdmin ? (
                              <div className="flex items-center gap-1.5">
                                <input
                                  type="text"
                                  value={remarkDrafts[d.designId] ?? ''}
                                  onChange={(e) =>
                                    setRemarkDrafts((prev) => ({ ...prev, [d.designId]: e.target.value }))
                                  }
                                  onBlur={() => {
                                    if ((remarkDrafts[d.designId] || '') !== (d.remark || '')) {
                                      saveRemark(d.designId);
                                    }
                                  }}
                                  placeholder="Add remark..."
                                  className="w-full px-2 py-1 text-xs border border-neutral-200 rounded focus:outline-none focus:border-neutral-900"
                                />
                                {savingRemarkId === d.designId && (
                                  <span className="text-[11px] text-neutral-400">...</span>
                                )}
                              </div>
                            ) : (
                              <span className="text-xs text-neutral-600">{d.remark || '-'}</span>
                            )}
                          </td>
                        </tr>

                        {isExp &&
                          d.variations.map((v) => (
                            <tr key={v.variationId} className="bg-neutral-50/80 text-xs">
                              {canAssign && <td />}
                              <td />
                              <td className="py-2 px-3 pl-8 text-neutral-700">
                                {v.karat ? `${v.karat}, ` : ''}
                                {v.finish}, {v.size}
                                <span className="ml-2 font-mono text-neutral-400">{v.sku}</span>
                              </td>
                              <td className="py-1.5 px-3">
                                <ProductImage src={v.photoUrl} alt={v.sku} sizeClass="w-7 h-7" zoomable />
                              </td>
                              <td className="py-2 px-3 text-right font-mono tabular-nums">
                                <button
                                  type="button"
                                  onClick={() => setWhoModal({ title: `${v.sku} — Client Demand`, clients: v.clientDetails })}
                                  className="underline decoration-neutral-300 hover:decoration-neutral-900"
                                >
                                  {v.qty}
                                </button>
                              </td>
                              <td className="py-2 px-3 text-right font-mono tabular-nums text-neutral-600">
                                {v.clientsCount}
                              </td>
                              <td className="py-2 px-3 text-right font-mono tabular-nums">{v.unassigned}</td>
                              <td className="py-2 px-3 text-right font-mono tabular-nums">{v.stockAvailable}</td>
                              <td
                                className={`py-2 px-3 text-right font-mono tabular-nums font-semibold ${
                                  v.toArrange > 0 ? 'text-red-700' : 'text-neutral-700'
                                }`}
                              >
                                {v.toArrange}
                              </td>
                              <td />
                            </tr>
                          ))}
                      </Fragment>
                    );
                  })}

                  <tr className="bg-amber-50/70 font-semibold">
                    {canAssign && <td />}
                    <td />
                    <td className="py-2.5 px-3 text-neutral-900">Total</td>
                    <td />
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums">{totalQty}</td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums">{data.summary.totalClients}</td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums">{totalUnassigned}</td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums">{totalStock}</td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-red-700">{totalToArrange}</td>
                    <td />
                  </tr>
                </>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Who Ordered Modal */}
      {whoModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4" onClick={() => setWhoModal(null)}>
          <div className="bg-white border border-neutral-200 rounded max-w-2xl w-full p-5 space-y-4" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between border-b border-neutral-200 pb-3">
              <h3 className="text-base font-semibold text-neutral-900">{whoModal.title}</h3>
              <button type="button" onClick={() => setWhoModal(null)} className="p-1 text-neutral-500 hover:text-neutral-900">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="border border-neutral-200 rounded overflow-x-auto max-h-80">
              <table className="w-full text-sm border-collapse">
                <thead>
                  <tr className="bg-[#1F2937] text-white text-left">
                    <th className="py-2 px-3 font-medium">Client</th>
                    <th className="py-2 px-3 font-medium">Order No</th>
                    <th className="py-2 px-3 font-medium">Variation</th>
                    <th className="py-2 px-3 font-medium">Delivery Date</th>
                    <th className="py-2 px-3 font-medium text-right">Qty</th>
                    <th className="py-2 px-3 font-medium text-right">Unassigned</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-200">
                  {whoModal.clients.map((c, i) => (
                    <tr key={i}>
                      <td className="py-2 px-3 font-medium text-neutral-900">{c.clientName}</td>
                      <td className="py-2 px-3 font-mono text-xs text-neutral-700">{c.orderNumber}</td>
                      <td className="py-2 px-3 text-xs text-neutral-700">
                        {c.finish}, {c.size}
                      </td>
                      <td className="py-2 px-3 font-mono text-xs text-neutral-700">{c.deliveryDate}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums font-medium">{c.qty}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums text-neutral-600">{c.unassigned}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
