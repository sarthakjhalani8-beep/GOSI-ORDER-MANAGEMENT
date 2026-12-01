import { useEffect, useState } from 'react';
import { RotateCcw, X } from 'lucide-react';
import { apiFetch } from '../api';
import type { DistributionContext, WorkOrderItem } from '../types';
import { SingleDateInput } from './DatePickers';
import { NumericInput } from './NumericInput';
import { ProductImage } from './ProductImage';

interface ReceiveModalProps {
  wo: WorkOrderItem;
  canShortClose: boolean;
  onClose: () => void;
  onComplete: (acceptedQueue: Array<{ variationId: number; qtyAccepted: number }>) => void;
}

const REJECT_REASONS = ['Casting defect', 'Finish issue', 'Wrong size', 'Other'];

export function ReceiveGoodsModal({ wo, canShortClose, onClose, onComplete }: ReceiveModalProps) {
  const pendingLines = wo.lines.filter((l) => l.qtyPending > 0);
  const [receiptDate, setReceiptDate] = useState(new Date().toISOString().slice(0, 10));
  const [challanNo, setChallanNo] = useState('');
  const [qcDoneNow, setQcDoneNow] = useState(true);

  const [rows, setRows] = useState<
    Record<number, { received: number; accepted: number; rejected: number; rejectReason: string }>
  >(() => {
    const init: Record<number, { received: number; accepted: number; rejected: number; rejectReason: string }> = {};
    for (const l of pendingLines) {
      init[l.id] = { received: 0, accepted: 0, rejected: 0, rejectReason: '' };
    }
    return init;
  });

  const [shortCloseLineId, setShortCloseLineId] = useState<number | null>(null);
  const [shortCloseReason, setShortCloseReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  function updateRow(lineId: number, patch: Partial<{ received: number; accepted: number; rejected: number; rejectReason: string }>) {
    setRows((prev) => {
      const cur = prev[lineId];
      const next = { ...cur, ...patch };
      // Keep accepted synced if user edits received
      if ('received' in patch && !('accepted' in patch) && !('rejected' in patch)) {
        next.accepted = Math.max(0, next.received - next.rejected);
      } else if ('rejected' in patch && !('accepted' in patch)) {
        next.accepted = Math.max(0, next.received - next.rejected);
      } else if ('accepted' in patch && !('rejected' in patch)) {
        next.rejected = Math.max(0, next.received - next.accepted);
      }
      return { ...prev, [lineId]: next };
    });
  }

  async function handleSave() {
    setSaving(true);
    setError('');
    try {
      const items = pendingLines
        .map((l) => {
          const r = rows[l.id];
          return {
            woLineId: l.id,
            qtyReceived: r.received,
            qtyAccepted: r.accepted,
            qtyRejected: r.rejected,
            rejectReason: r.rejectReason,
          };
        })
        .filter((x) => x.qtyReceived > 0);

      const res = await apiFetch<{
        ok: boolean;
        acceptedVariations: Array<{ variationId: number; qtyAccepted: number }>;
      }>(`/api/work-orders/${wo.id}/receive`, {
        method: 'POST',
        body: JSON.stringify({ receiptDate, challanNo, qcDoneNow, items }),
      });

      onComplete(res.acceptedVariations || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save receipt');
    } finally {
      setSaving(false);
    }
  }

  async function handleShortClose() {
    if (!shortCloseLineId || !shortCloseReason.trim()) return;
    setSaving(true);
    setError('');
    try {
      await apiFetch(`/api/work-orders/${wo.id}/short-close`, {
        method: 'POST',
        body: JSON.stringify({ woLineId: shortCloseLineId, reason: shortCloseReason.trim() }),
      });
      setShortCloseLineId(null);
      setShortCloseReason('');
      onComplete([]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Short-close failed');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-xs flex items-center justify-center p-4 animate-backdrop-in">
      <div className="bg-white border border-slate-200 rounded-xl shadow-xl max-w-4xl w-full max-h-[90vh] overflow-y-auto p-5 space-y-4 animate-modal-in">
        <div className="flex items-center justify-between border-b border-slate-200 pb-3">
          <div>
            <h2 className="text-base font-bold text-slate-900">
              Receive Goods — {wo.woNumber} ({wo.manufacturerName})
            </h2>
            <p className="text-xs text-slate-500">Enter received quantities and quality check results.</p>
          </div>
          <button type="button" onClick={onClose} className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-lg">
            <X className="w-4 h-4" />
          </button>
        </div>

        {error && <div className="px-3 py-2 text-sm text-red-700 bg-red-50 border border-red-200 rounded">{error}</div>}

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label className="block text-xs font-medium text-neutral-700 mb-1">Receipt Date</label>
            <SingleDateInput
              value={receiptDate}
              onChange={setReceiptDate}
              ariaLabel="Receipt Date"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-neutral-700 mb-1">Challan / Bill No (Optional)</label>
            <input
              type="text"
              value={challanNo}
              onChange={(e) => setChallanNo(e.target.value)}
              placeholder="e.g. CH-412"
              className="w-full px-3 py-1.5 text-sm border border-neutral-300 rounded"
            />
          </div>
          <div className="flex items-end pb-1.5">
            <label className="flex items-center gap-2 text-sm font-medium text-neutral-800 cursor-pointer">
              <input
                type="checkbox"
                checked={qcDoneNow}
                onChange={(e) => setQcDoneNow(e.target.checked)}
                className="w-4 h-4 accent-neutral-900"
              />
              QC done now (uncheck if Awaiting QC)
            </label>
          </div>
        </div>

        <div className="border border-slate-200 rounded-xl overflow-x-auto">
          <table className="w-full text-sm border-collapse">
            <thead>
              <tr className="bg-slate-900 text-white text-left">
                <th className="py-2.5 px-3 font-semibold">Design / Variation</th>
                <th className="py-2.5 px-3 font-semibold text-right">Pending</th>
                <th className="py-2.5 px-3 font-semibold text-right w-24">Received</th>
                {qcDoneNow && (
                  <>
                    <th className="py-2.5 px-3 font-semibold text-right w-24">Accepted</th>
                    <th className="py-2.5 px-3 font-semibold text-right w-24">Rejected</th>
                    <th className="py-2.5 px-3 font-semibold w-40">Reject Reason</th>
                  </>
                )}
                {canShortClose && <th className="py-2.5 px-3 font-semibold text-right">Short-Close</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-200">
              {pendingLines.map((l) => {
                const r = rows[l.id] || { received: 0, accepted: 0, rejected: 0, rejectReason: '' };
                return (
                  <tr key={l.id}>
                    <td className="py-2 px-3">
                      <div className="flex items-center gap-2.5">
                        <ProductImage src={l.photoUrl} alt={l.sku} sizeClass="w-9 h-9" />
                        <div>
                          <div className="font-medium text-neutral-900">
                            {l.designCode} {l.designName}
                          </div>
                          <div className="text-xs text-neutral-500">
                            {l.finish}, {l.size} {l.karat ? `· ${l.karat}` : ''}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums font-semibold text-neutral-900">
                      {l.qtyPending}
                    </td>
                    <td className="py-2 px-3 text-right">
                      <NumericInput
                        min={0}
                        max={l.qtyPending}
                        value={r.received}
                        onChange={(val) => updateRow(l.id, { received: val })}
                        className="w-20 px-2 py-1 text-right font-mono tabular-nums border border-neutral-300 rounded focus:outline-none focus:border-neutral-900"
                      />
                    </td>
                    {qcDoneNow && (
                      <>
                        <td className="py-2 px-3 text-right">
                          <NumericInput
                            min={0}
                            max={r.received}
                            value={r.accepted}
                            onChange={(val) => updateRow(l.id, { accepted: val })}
                            className="w-20 px-2 py-1 text-right font-mono tabular-nums border border-neutral-300 rounded focus:outline-none focus:border-neutral-900"
                          />
                        </td>
                        <td className="py-2 px-3 text-right">
                          <NumericInput
                            min={0}
                            max={r.received}
                            value={r.rejected}
                            onChange={(val) => updateRow(l.id, { rejected: val })}
                            className="w-20 px-2 py-1 text-right font-mono tabular-nums border border-neutral-300 rounded focus:outline-none focus:border-neutral-900"
                          />
                        </td>
                        <td className="py-2 px-3">
                          <select
                            disabled={r.rejected === 0}
                            value={r.rejectReason}
                            onChange={(e) => updateRow(l.id, { rejectReason: e.target.value })}
                            className="w-full px-2 py-1 text-xs border border-neutral-300 rounded bg-white disabled:bg-neutral-100"
                          >
                            <option value="">Select reason</option>
                            {REJECT_REASONS.map((rr) => (
                              <option key={rr} value={rr}>
                                {rr}
                              </option>
                            ))}
                          </select>
                        </td>
                      </>
                    )}
                    {canShortClose && (
                      <td className="py-2 px-3 text-right">
                        <button
                          type="button"
                          onClick={() => {
                            setShortCloseLineId(l.id);
                            setShortCloseReason('');
                          }}
                          className="text-xs text-red-700 hover:underline"
                        >
                          Short-Close
                        </button>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {shortCloseLineId && (
          <div className="p-3 bg-red-50 border border-red-200 rounded space-y-2">
            <div className="text-xs font-semibold text-red-800">Short-Close Remaining Pending Quantity</div>
            <div className="flex gap-2">
              <input
                type="text"
                value={shortCloseReason}
                onChange={(e) => setShortCloseReason(e.target.value)}
                placeholder="Reason why vendor cannot supply remaining pieces..."
                className="flex-1 px-3 py-1.5 text-sm border border-red-300 rounded bg-white"
              />
              <button
                type="button"
                disabled={!shortCloseReason.trim() || saving}
                onClick={handleShortClose}
                className="px-3 py-1.5 text-xs font-medium text-white bg-red-700 rounded disabled:opacity-50"
              >
                Confirm Short-Close
              </button>
              <button
                type="button"
                onClick={() => setShortCloseLineId(null)}
                className="px-2 py-1.5 text-xs text-neutral-600"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
          <button type="button" onClick={onClose} className="px-4 py-2 text-sm font-medium border border-slate-300 rounded-lg hover:bg-slate-50">
            Cancel
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={handleSave}
            className="px-4 py-2 text-sm font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg shadow-xs active:scale-[0.98] disabled:opacity-50"
          >
            {saving ? 'Saving...' : qcDoneNow ? 'Save Receipt & Distribute' : 'Save as Awaiting QC'}
          </button>
        </div>
      </div>
    </div>
  );
}

interface DistributeModalProps {
  variationId: number;
  woId?: number;
  onClose: () => void;
  onSaved: () => void;
}

export function DistributeModal({ variationId, woId, onClose, onSaved }: DistributeModalProps) {
  const [ctx, setCtx] = useState<DistributionContext | null>(null);
  const [giveMap, setGiveMap] = useState<Record<number, number>>({});
  const [showAllClients, setShowAllClients] = useState(false);
  const [shiftSourceId, setShiftSourceId] = useState<number | null>(null);
  const [shiftTargetId, setShiftTargetId] = useState<string>('');
  const [shiftQty, setShiftQty] = useState<number>(1);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  async function loadContext() {
    setError('');
    try {
      const qs = woId ? `?woId=${woId}` : '';
      const res = await apiFetch<DistributionContext>(`/api/distribution/context/${variationId}${qs}`);
      setCtx(res);
      const init: Record<number, number> = {};
      for (const c of res.candidates) {
        init[c.orderLineId] = c.autoSuggestion;
      }
      setGiveMap(init);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load distribution');
    }
  }

  useEffect(() => {
    loadContext();
  }, [variationId, woId]);

  if (!ctx) {
    return (
      <div className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-xs flex items-center justify-center p-4 animate-backdrop-in">
        <div className="bg-white border border-slate-200 rounded-xl shadow-xl p-6 text-sm font-medium text-slate-600 animate-modal-in">
          {error || 'Loading distribution suggestions...'}
        </div>
      </div>
    );
  }

  const visibleCandidates = ctx.candidates.filter((c) => showAllClients || c.isLinkedToWo || (giveMap[c.orderLineId] || 0) > 0 || c.qtyReady > 0);
  const totalGive = Object.values(giveMap).reduce((a, b) => a + b, 0);
  const maxAvail = ctx.variation.available;
  const remainingFree = Math.max(0, maxAvail - totalGive);

  function resetToAuto() {
    if (!ctx) return;
    const next: Record<number, number> = {};
    for (const c of ctx.candidates) next[c.orderLineId] = c.autoSuggestion;
    setGiveMap(next);
  }

  async function handleApply() {
    setSaving(true);
    setError('');
    try {
      const allocations = Object.entries(giveMap).map(([orderLineId, giveQty]) => ({
        orderLineId: Number(orderLineId),
        giveQty,
      }));
      await apiFetch('/api/distribution/apply', {
        method: 'POST',
        body: JSON.stringify({ variationId, woId, allocations }),
      });
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to apply distribution');
    } finally {
      setSaving(false);
    }
  }

  async function handleShift() {
    if (!shiftSourceId || shiftQty <= 0) return;
    setSaving(true);
    setError('');
    try {
      await apiFetch('/api/distribution/shift', {
        method: 'POST',
        body: JSON.stringify({
          variationId,
          fromOrderLineId: shiftSourceId,
          toOrderLineId: shiftTargetId === 'FREE' ? null : Number(shiftTargetId),
          qty: shiftQty,
        }),
      });
      setShiftSourceId(null);
      await loadContext();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Shift failed');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-xs flex items-center justify-center p-4 animate-backdrop-in">
      <div className="bg-white border border-slate-200 rounded-xl shadow-xl max-w-4xl w-full max-h-[90vh] overflow-y-auto p-5 space-y-4 animate-modal-in">
        <div className="flex items-center justify-between border-b border-slate-200 pb-3">
          <div className="flex items-center gap-3">
            <ProductImage src={ctx.variation.photoUrl} alt={ctx.variation.sku} sizeClass="w-11 h-11" />
            <div>
              <h2 className="text-base font-bold text-slate-900">
                Distribute Stock — {ctx.variation.designCode} {ctx.variation.designName}
              </h2>
              <div className="text-xs text-slate-600 font-mono">
                {ctx.variation.sku} · On Hand: {ctx.variation.onHand} · Reserved: {ctx.variation.reserved} · Available to Allocate:{' '}
                <span className="font-bold text-slate-900">{maxAvail}</span>
              </div>
            </div>
          </div>
          <button type="button" onClick={onClose} className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-lg">
            <X className="w-4 h-4" />
          </button>
        </div>

        {error && <div className="px-3 py-2 text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg">{error}</div>}

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={resetToAuto}
              className="px-2.5 py-1.5 border border-slate-300 rounded-lg hover:bg-slate-50 flex items-center gap-1 font-semibold"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Reset to Auto
            </button>
            {ctx.candidates.some((c) => !c.isLinkedToWo) && (
              <button
                type="button"
                onClick={() => setShowAllClients((v) => !v)}
                className="px-2.5 py-1.5 border border-slate-300 rounded-lg hover:bg-slate-50 font-semibold text-[#9A6B16]"
              >
                {showAllClients ? 'Show Linked Clients Only' : '+ Add Another Client (Open Orders)'}
              </button>
            )}
          </div>
          <div className="font-mono tabular-nums text-slate-700">
            Allocating: <span className="font-bold text-slate-900">{totalGive} of {maxAvail}</span> · Remaining Free Stock:{' '}
            <span className="font-bold text-emerald-700">{remainingFree}</span>
          </div>
        </div>

        <div className="border border-slate-200 rounded-xl overflow-x-auto">
          <table className="w-full text-sm border-collapse">
            <thead>
              <tr className="bg-slate-900 text-white text-left">
                <th className="py-2.5 px-3 font-semibold">Client</th>
                <th className="py-2.5 px-3 font-semibold">Order No</th>
                <th className="py-2.5 px-3 font-semibold">Delivery Date</th>
                <th className="py-2.5 px-3 font-semibold text-right">Already Ready</th>
                <th className="py-2.5 px-3 font-semibold text-right">Still Wanted</th>
                <th className="py-2.5 px-3 font-semibold text-right">Auto Suggestion</th>
                <th className="py-2.5 px-3 font-semibold text-right w-28">Give Now</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-200">
              {visibleCandidates.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-6 text-center text-neutral-500">
                    No open client orders waiting for this SKU. Accepted pieces remain in Free Stock.
                  </td>
                </tr>
              ) : (
                visibleCandidates.map((c) => (
                  <tr key={c.orderLineId} className="hover:bg-neutral-50">
                    <td className="py-2 px-3 font-medium text-neutral-900">{c.clientName}</td>
                    <td className="py-2 px-3 font-mono text-xs text-neutral-700">{c.orderNumber}</td>
                    <td className="py-2 px-3 font-mono text-xs text-neutral-700">{c.deliveryDate}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums">
                      {c.qtyReady > 0 ? (
                        <button
                          type="button"
                          onClick={() => {
                            setShiftSourceId(c.orderLineId);
                            setShiftQty(1);
                            setShiftTargetId('FREE');
                          }}
                          className="text-emerald-700 font-medium underline"
                          title="Change distribution for ready undelivered pieces"
                        >
                          {c.qtyReady} (Shift)
                        </button>
                      ) : (
                        0
                      )}
                    </td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums">{c.wanted}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums text-neutral-600">{c.autoSuggestion}</td>
                    <td className="py-2 px-3 text-right">
                      <NumericInput
                        min={0}
                        max={c.wanted}
                        disabled={c.wanted === 0}
                        value={giveMap[c.orderLineId] ?? 0}
                        onChange={(val) => {
                          setGiveMap((prev) => ({ ...prev, [c.orderLineId]: val }));
                        }}
                        className="w-20 px-2 py-1 text-right font-mono tabular-nums border border-neutral-300 rounded disabled:bg-neutral-100 focus:outline-none focus:border-neutral-900"
                      />
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Change Distribution Panel */}
        {shiftSourceId && (
          <div className="p-3 bg-neutral-50 border border-neutral-200 rounded space-y-2">
            <div className="text-xs font-semibold text-neutral-900">Change Distribution (Shift Ready Undelivered Pieces)</div>
            <div className="flex flex-wrap items-center gap-2">
              <NumericInput
                min={1}
                value={shiftQty}
                onChange={(val) => setShiftQty(val)}
                className="w-20 px-2 py-1.5 text-sm font-mono border border-neutral-300 rounded bg-white focus:outline-none focus:border-neutral-900"
              />
              <span className="text-xs text-neutral-600">pieces to:</span>
              <select
                value={shiftTargetId}
                onChange={(e) => setShiftTargetId(e.target.value)}
                className="px-3 py-1.5 text-sm border border-neutral-300 rounded bg-white"
              >
                <option value="FREE">Release to Free Stock</option>
                {ctx.candidates
                  .filter((x) => x.orderLineId !== shiftSourceId && x.wanted > 0)
                  .map((x) => (
                    <option key={x.orderLineId} value={String(x.orderLineId)}>
                      {x.clientName} ({x.orderNumber} — needs {x.wanted})
                    </option>
                  ))}
              </select>
              <button
                type="button"
                disabled={saving}
                onClick={handleShift}
                className="px-3 py-1.5 text-xs font-medium text-white bg-neutral-900 rounded"
              >
                Apply Shift
              </button>
              <button
                type="button"
                onClick={() => setShiftSourceId(null)}
                className="px-2 py-1.5 text-xs text-neutral-600"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        <div className="flex justify-end gap-2 pt-3 border-t border-neutral-200">
          <button type="button" onClick={onClose} className="px-4 py-2 text-sm border border-neutral-300 rounded">
            Skip / Keep Free Stock
          </button>
          <button
            type="button"
            disabled={saving || totalGive > maxAvail}
            onClick={handleApply}
            className="px-4 py-2 text-sm font-medium text-white bg-neutral-900 hover:bg-neutral-800 rounded disabled:opacity-50"
          >
            {saving ? 'Saving...' : 'Confirm Distribution'}
          </button>
        </div>
      </div>
    </div>
  );
}
