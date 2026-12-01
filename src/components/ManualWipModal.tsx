import { useEffect, useState } from 'react';
import { Check, Layers, X } from 'lucide-react';
import { apiFetch } from '../api';
import type { WorkOrderItem } from '../types';
import { SingleDateInput } from './DatePickers';
import { NumericInput } from './NumericInput';
import { ProductImage } from './ProductImage';

export const JEWELLERY_PRODUCTION_STAGES = [
  'Not Started',
  'CAD / Wax',
  'Casting',
  'Filing & Pre-Polish',
  'Setting',
  'Polishing',
  'Plating / Finishing',
  'QC Ready',
  'Completed',
] as const;

export const WO_WORKFLOW_STATUSES = ['Draft', 'Sent', 'In Progress', 'Partly Received', 'Completed'] as const;

interface EditableLineState {
  qtyWip: number;
  wipStage: string;
  wipPlanDate: string;
  notes: string;
}

interface ManualWipModalProps {
  workOrders: WorkOrderItem[];
  initialWo: WorkOrderItem | null;
  onClose: () => void;
  onSaved: (message: string) => void;
}

export function ManualWipModal({ workOrders, initialWo, onClose, onSaved }: ManualWipModalProps) {
  const editableWos = workOrders.filter((w) => w.status !== 'Cancelled' && w.lines.length > 0);
  const [selectedWoId, setSelectedWoId] = useState<number>(
    () => initialWo?.id || editableWos[0]?.id || 0
  );

  const activeWo = workOrders.find((w) => w.id === selectedWoId) || initialWo || null;

  const [woStatus, setWoStatus] = useState<string>(activeWo?.status || 'In Progress');
  const [assignDate, setAssignDate] = useState<string>(activeWo?.assignDate || '');
  const [expectedDate, setExpectedDate] = useState<string>(activeWo?.expectedDate || '');
  const [lineEdits, setLineEdits] = useState<Record<number, EditableLineState>>({});
  const [bulkStage, setBulkStage] = useState<string>('Casting');
  const [bulkPlanDate, setBulkPlanDate] = useState<string>('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!activeWo) return;
    setWoStatus(activeWo.status);
    setAssignDate(activeWo.assignDate || activeWo.sentDate || '');
    setExpectedDate(activeWo.expectedDate || '');
    const map: Record<number, EditableLineState> = {};
    for (const l of activeWo.lines) {
      map[l.id] = {
        qtyWip: l.qtyWip || 0,
        wipStage: l.wipStage || 'Not Started',
        wipPlanDate: l.wipPlanDate || '',
        notes: l.notes || '',
      };
    }
    setLineEdits(map);
    setError('');
  }, [activeWo?.id]);

  function applyStageToAll() {
    if (!activeWo) return;
    setLineEdits((prev) => {
      const next = { ...prev };
      for (const l of activeWo.lines) {
        const cur = next[l.id] || { qtyWip: 0, wipStage: 'Not Started', wipPlanDate: '', notes: '' };
        next[l.id] = {
          ...cur,
          wipStage: bulkStage,
          wipPlanDate: bulkPlanDate || cur.wipPlanDate,
        };
      }
      return next;
    });
  }

  function fillWipFromPending() {
    if (!activeWo) return;
    setLineEdits((prev) => {
      const next = { ...prev };
      for (const l of activeWo.lines) {
        const cur = next[l.id] || { qtyWip: 0, wipStage: 'Not Started', wipPlanDate: '', notes: '' };
        next[l.id] = {
          ...cur,
          qtyWip: l.qtyPending,
          wipStage: cur.wipStage === 'Not Started' || !cur.wipStage ? 'Casting' : cur.wipStage,
        };
      }
      return next;
    });
  }

  function clearAllWip() {
    if (!activeWo) return;
    setLineEdits((prev) => {
      const next = { ...prev };
      for (const l of activeWo.lines) {
        const cur = next[l.id] || { qtyWip: 0, wipStage: 'Not Started', wipPlanDate: '', notes: '' };
        next[l.id] = { ...cur, qtyWip: 0, wipStage: 'Not Started', wipPlanDate: '' };
      }
      return next;
    });
  }

  async function handleSave() {
    if (!activeWo) return;
    setSaving(true);
    setError('');
    try {
      const lines = activeWo.lines.map((l) => {
        const ed = lineEdits[l.id] || {
          qtyWip: l.qtyWip || 0,
          wipStage: l.wipStage || '',
          wipPlanDate: l.wipPlanDate || '',
          notes: l.notes || '',
        };
        return {
          woLineId: l.id,
          qtyWip: Math.max(0, ed.qtyWip),
          wipStage: ed.wipStage === 'Not Started' ? '' : ed.wipStage.trim(),
          wipPlanDate: ed.wipPlanDate,
          notes: ed.notes,
        };
      });

      const res = await apiFetch<{ status: string; linesUpdated: number }>(`/api/work-orders/${activeWo.id}/wip`, {
        method: 'PUT',
        body: JSON.stringify({
          woStatus,
          assignDate,
          expectedDate,
          autoAdvance: false,
          lines,
        }),
      });
      onSaved(`Updated WIP & production stage for ${activeWo.woNumber} (Status: ${res.status}).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save WIP details');
    } finally {
      setSaving(false);
    }
  }

  const totalPending = activeWo ? activeWo.lines.reduce((s, l) => s + l.qtyPending, 0) : 0;
  const totalWip = activeWo
    ? activeWo.lines.reduce((s, l) => s + (lineEdits[l.id]?.qtyWip ?? l.qtyWip ?? 0), 0)
    : 0;

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-xs flex items-center justify-center p-4 animate-backdrop-in">
      <div className="bg-white border border-slate-200 rounded-xl shadow-xl max-w-5xl w-full max-h-[92vh] flex flex-col overflow-hidden animate-modal-in">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-amber-50 border border-amber-200/80 flex items-center justify-center shrink-0">
              <Layers className="w-4 h-4 text-[#9A6B16]" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base font-bold text-slate-900 truncate">
                Manual WIP & Production Stage Update
              </h2>
              <p className="text-xs text-slate-500">
                Fill WIP pieces, production stage, plan date, and Work Order workflow status manually.
              </p>
            </div>
          </div>
          <button type="button" onClick={onClose} className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-lg">
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4 overflow-y-auto flex-1">
          {error && (
            <div className="px-3 py-2 text-xs text-red-700 bg-red-50 border border-red-200 rounded">{error}</div>
          )}

          {!activeWo ? (
            <div className="py-10 text-center text-sm text-neutral-500">
              No active Work Orders with vendor lines are available to update.
            </div>
          ) : (
            <>
              {/* WO Selector + Dates + Status */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 bg-slate-50/80 border border-slate-200 rounded-xl p-3.5">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Work Order</label>
                  <select
                    value={activeWo.id}
                    onChange={(e) => setSelectedWoId(Number(e.target.value))}
                    className="w-full px-2.5 py-1.5 text-sm font-semibold border border-slate-300 rounded-lg bg-white font-mono"
                  >
                    {editableWos.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.woNumber} · {w.manufacturerName} ({w.pending} pend)
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">WO Workflow Stage</label>
                  <select
                    value={woStatus}
                    onChange={(e) => setWoStatus(e.target.value)}
                    className="w-full px-2.5 py-1.5 text-sm font-medium border border-slate-300 rounded-lg bg-white"
                  >
                    {WO_WORKFLOW_STATUSES.map((st) => (
                      <option key={st} value={st}>
                        {st}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Assigned Date</label>
                  <SingleDateInput
                    value={assignDate}
                    onChange={setAssignDate}
                    ariaLabel="Assigned Date"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Expected Date (Optional)</label>
                  <SingleDateInput
                    value={expectedDate}
                    allowClear
                    placeholder="Optional"
                    onChange={setExpectedDate}
                    ariaLabel="Expected Date"
                  />
                </div>
              </div>

              {/* Bulk Fill Strip */}
              <div className="flex flex-wrap items-center justify-between gap-2 bg-white border border-slate-200 rounded-xl px-3.5 py-2.5 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-bold text-slate-800">Quick Apply:</span>
                  <select
                    value={bulkStage}
                    onChange={(e) => setBulkStage(e.target.value)}
                    className="px-2.5 py-1 border border-slate-300 rounded-lg bg-white font-medium"
                  >
                    {JEWELLERY_PRODUCTION_STAGES.map((st) => (
                      <option key={st} value={st}>
                        {st}
                      </option>
                    ))}
                  </select>
                  <SingleDateInput
                    compact
                    allowClear
                    placeholder="Plan date"
                    value={bulkPlanDate}
                    onChange={setBulkPlanDate}
                    title="Optional Plan Date for bulk apply"
                    className="w-36"
                  />
                  <button
                    type="button"
                    onClick={applyStageToAll}
                    className="px-3 py-1 border border-slate-300 rounded-lg hover:bg-slate-50 font-semibold text-slate-800 active:scale-[0.98] whitespace-nowrap"
                  >
                    Apply Stage to All Lines
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={fillWipFromPending}
                    className="px-3 py-1 border border-slate-900 text-slate-900 rounded-lg hover:bg-slate-50 font-semibold active:scale-[0.98] whitespace-nowrap"
                  >
                    Fill WIP = Pending ({totalPending})
                  </button>
                  <button
                    type="button"
                    onClick={clearAllWip}
                    className="px-2 py-1 text-slate-600 hover:text-slate-900 font-medium underline whitespace-nowrap"
                  >
                    Clear WIP
                  </button>
                </div>
              </div>

              {/* Lines Table */}
              <div className="border border-slate-200 rounded-xl overflow-x-auto">
                <table className="w-full text-xs border-collapse">
                  <thead>
                    <tr className="bg-slate-900 text-white text-left">
                      <th className="py-2.5 px-3 font-semibold">Design / SKU</th>
                      <th className="py-2.5 px-3 font-semibold text-right">To Vendor</th>
                      <th className="py-2.5 px-3 font-semibold text-right">Pending</th>
                      <th className="py-2.5 px-3 font-semibold text-right w-24">WIP Qty</th>
                      <th className="py-2.5 px-3 font-semibold w-48">Production Stage</th>
                      <th className="py-2.5 px-3 font-semibold w-36">WIP Plan Date</th>
                      <th className="py-2.5 px-3 font-semibold">Line Note</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {activeWo.lines.map((l) => {
                      const ed = lineEdits[l.id] || {
                        qtyWip: l.qtyWip || 0,
                        wipStage: l.wipStage || 'Not Started',
                        wipPlanDate: l.wipPlanDate || '',
                        notes: l.notes || '',
                      };
                      const isPreset = JEWELLERY_PRODUCTION_STAGES.includes(
                        (ed.wipStage || 'Not Started') as (typeof JEWELLERY_PRODUCTION_STAGES)[number]
                      );
                      return (
                        <tr key={l.id} className="hover:bg-neutral-50/70">
                          <td className="py-2 px-2.5">
                            <div className="flex items-center gap-2">
                              <ProductImage src={l.photoUrl} alt={l.sku} sizeClass="w-8 h-8" zoomable />
                              <div className="min-w-0">
                                <div className="font-semibold text-neutral-900">
                                  {l.designCode} {l.designName}
                                </div>
                                <div className="text-neutral-500 font-mono">
                                  {l.finish}, {l.size} {l.karat ? `· ${l.karat}` : ''}
                                </div>
                                {l.lastWipDate && (
                                  <div className="text-[11px] text-neutral-400 font-mono">
                                    Last WIP: {l.lastWipDate}
                                  </div>
                                )}
                              </div>
                            </div>
                          </td>
                          <td className="py-2 px-2.5 text-right font-mono tabular-nums">{l.qtyToVendor}</td>
                          <td className="py-2 px-2.5 text-right font-mono tabular-nums font-semibold">
                            {l.qtyPending}
                          </td>
                          <td className="py-2 px-2.5 text-right">
                            <NumericInput
                              min={0}
                              value={ed.qtyWip}
                              onChange={(val) =>
                                setLineEdits((prev) => ({
                                  ...prev,
                                  [l.id]: { ...ed, qtyWip: val },
                                }))
                              }
                              className="w-20 px-2 py-1 text-right font-mono tabular-nums border border-neutral-300 rounded bg-white focus:outline-none focus:border-neutral-900"
                            />
                          </td>
                          <td className="py-2 px-2.5">
                            <div className="space-y-1">
                              <select
                                value={isPreset ? ed.wipStage || 'Not Started' : '__custom__'}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setLineEdits((prev) => ({
                                    ...prev,
                                    [l.id]: {
                                      ...ed,
                                      wipStage: val === '__custom__' ? (isPreset ? '' : ed.wipStage) : val,
                                    },
                                  }));
                                }}
                                className="w-full px-2 py-1 border border-neutral-300 rounded bg-white text-xs"
                              >
                                {JEWELLERY_PRODUCTION_STAGES.map((st) => (
                                  <option key={st} value={st}>
                                    {st}
                                  </option>
                                ))}
                                <option value="__custom__">Custom Stage...</option>
                              </select>
                              {!isPreset && (
                                <input
                                  type="text"
                                  maxLength={64}
                                  value={ed.wipStage}
                                  onChange={(e) =>
                                    setLineEdits((prev) => ({
                                      ...prev,
                                      [l.id]: { ...ed, wipStage: e.target.value },
                                    }))
                                  }
                                  placeholder="Enter stage name..."
                                  className="w-full px-2 py-1 border border-neutral-300 rounded text-xs"
                                />
                              )}
                            </div>
                          </td>
                          <td className="py-2 px-2.5">
                            <SingleDateInput
                              compact
                              allowClear
                              placeholder="Plan date"
                              value={ed.wipPlanDate}
                              onChange={(val) =>
                                setLineEdits((prev) => ({
                                  ...prev,
                                  [l.id]: { ...ed, wipPlanDate: val },
                                }))
                              }
                              className="w-34"
                            />
                          </td>
                          <td className="py-2 px-2.5">
                            <input
                              type="text"
                              maxLength={500}
                              value={ed.notes}
                              onChange={(e) =>
                                setLineEdits((prev) => ({
                                  ...prev,
                                  [l.id]: { ...ed, notes: e.target.value },
                                }))
                              }
                              placeholder="Optional remark"
                              className="w-full px-2 py-1 border border-neutral-300 rounded text-xs"
                            />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                  <tfoot>
                    <tr className="bg-amber-50/70 border-t border-slate-200 font-bold text-slate-900">
                      <td className="py-2.5 px-3">Total ({activeWo.lines.length} SKU lines)</td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums">{activeWo.ordered}</td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums">{totalPending}</td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[#9A6B16]">{totalWip}</td>
                      <td colSpan={3} />
                    </tr>
                  </tfoot>
                </table>
              </div>
            </>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between px-5 py-3.5 border-t border-slate-200 bg-slate-50/80 shrink-0">
          <span className="text-xs text-slate-500">
            Changes update Work Order progress & sync across refreshes.
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-sm font-medium border border-slate-300 rounded-lg bg-white hover:bg-slate-50 active:scale-[0.98]"
            >
              Cancel
            </button>
            {activeWo && (
              <button
                type="button"
                disabled={saving}
                onClick={handleSave}
                className="px-4 py-2 text-sm font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg flex items-center gap-1.5 shadow-xs active:scale-[0.98] disabled:opacity-50"
              >
                <Check className="w-4 h-4" />
                {saving ? 'Saving...' : 'Save WIP & Stage'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
