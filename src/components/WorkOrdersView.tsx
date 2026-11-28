import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import {
  Calendar,
  ChevronDown,
  ChevronRight,
  Factory,
  FileDown,
  FileSpreadsheet,
  FileUp,
  LayoutList,
  PackageCheck,
  Plus,
  Search,
  Send,
  X,
} from 'lucide-react';
import { apiFetch, downloadAuthFile } from '../api';
import type { AssignPoolLine, ManufacturerItem, WorkOrderItem } from '../types';
import { generateWorkOrderPdf, generateConsolidatedVendorPdf } from '../utils/pdfGenerator';
import { NumericInput } from './NumericInput';
import { ProductImage } from './ProductImage';
import { DistributeModal, ReceiveGoodsModal } from './ReceiveAndDistributeModal';
import { WipPdfUploadModal } from './WipPdfUploadModal';
import { DispatchImportModal } from './DispatchImportModal';

interface WorkOrdersViewProps {
  canAssign: boolean;
  canReceive: boolean;
  canShortClose: boolean;
  initialFilter?: string;
  assignDesignIds: number[] | null;
  onClearAssignIds: () => void;
}

const WO_TABS = ['All', 'Draft', 'Sent', 'In Progress', 'Partly Received', 'Late', 'Completed'];

export function WorkOrdersView({
  canAssign,
  canReceive,
  canShortClose,
  initialFilter,
  assignDesignIds,
  onClearAssignIds,
}: WorkOrdersViewProps) {
  const [workOrders, setWorkOrders] = useState<WorkOrderItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [activeTab, setActiveTab] = useState(
    initialFilter && WO_TABS.includes(initialFilter) ? initialFilter : initialFilter === 'Open' ? 'All' : 'All'
  );
  const [expandedId, setExpandedId] = useState<number | null>(null);

  // Vendor Consolidation state
  const [viewMode, setViewMode] = useState<'consolidated' | 'list'>('consolidated');
  const [selectedVendorId, setSelectedVendorId] = useState<number | null>(null);
  const [vendorDatePreset, setVendorDatePreset] = useState<'all' | 'today' | 'last7' | 'month' | 'custom'>('all');
  const [vendorFromDate, setVendorFromDate] = useState('');
  const [vendorToDate, setVendorToDate] = useState('');
  const [vendorSearch, setVendorSearch] = useState('');

  // Step 4 Assign Wizard state
  const [showAssign, setShowAssign] = useState(false);
  const [manufacturers, setManufacturers] = useState<ManufacturerItem[]>([]);
  const [pool, setPool] = useState<AssignPoolLine[]>([]);
  const [mfgId, setMfgId] = useState<number>(0);
  const [expectedDate, setExpectedDate] = useState('');
  const [woNotes, setWoNotes] = useState('');
  const [selectedLines, setSelectedLines] = useState<Record<number, number>>({});
  const [useStockByVar, setUseStockByVar] = useState<Record<number, boolean>>({});
  const [extraMoqOverride, setExtraMoqOverride] = useState<Record<number, number>>({});
  const [belowMoqAgreed, setBelowMoqAgreed] = useState(false);
  const [belowMoqReason, setBelowMoqReason] = useState('');
  const [savingWo, setSavingWo] = useState(false);
  const [assignError, setAssignError] = useState('');

  // Step 5 Revise Modal
  const [reviseWo, setReviseWo] = useState<WorkOrderItem | null>(null);
  const [reviseDate, setReviseDate] = useState('');
  const [reviseNotes, setReviseNotes] = useState('');
  const [reviseLines, setReviseLines] = useState<Record<number, { qtyToVendor: number; notes: string }>>({});

  // Step 7 & 8 Modals
  const [receiveWo, setReceiveWo] = useState<WorkOrderItem | null>(null);
  const [distQueue, setDistQueue] = useState<Array<{ variationId: number; woId?: number }>>([]);
  const [showWipModal, setShowWipModal] = useState(false);
  const [showDispatchModal, setShowDispatchModal] = useState(false);
  const [initialWipFile, setInitialWipFile] = useState<File | null>(null);
  const [wipBanner, setWipBanner] = useState('');
  const wipFileInputRef = useRef<HTMLInputElement | null>(null);

  async function loadWorkOrders() {
    setLoading(true);
    setError('');
    try {
      const res = await apiFetch<{ workOrders: WorkOrderItem[] }>('/api/work-orders');
      setWorkOrders(res.workOrders);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load work orders');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadWorkOrders();
  }, []);

  useEffect(() => {
    if (initialFilter && WO_TABS.includes(initialFilter)) {
      setActiveTab(initialFilter);
    } else if (initialFilter === 'Open') {
      setActiveTab('All');
    }
  }, [initialFilter]);

  async function openAssignWizard(preselectDesignIds?: number[] | null) {
    setAssignError('');
    try {
      const res = await apiFetch<{ manufacturers: ManufacturerItem[]; pool: AssignPoolLine[] }>('/api/assign/pool');
      setManufacturers(res.manufacturers);
      setPool(res.pool);
      const firstMfg = res.manufacturers[0];
      if (firstMfg) {
        setMfgId(firstMfg.id);
        const d = new Date();
        d.setDate(d.getDate() + firstMfg.lead_days);
        setExpectedDate(d.toISOString().slice(0, 10));
      }
      const initSel: Record<number, number> = {};
      const initUseStock: Record<number, boolean> = {};
      for (const l of res.pool) {
        initUseStock[l.variationId] = true;
        if (preselectDesignIds && preselectDesignIds.includes(l.designId)) {
          initSel[l.orderLineId] = l.qtyUnassigned;
        }
      }
      setSelectedLines(initSel);
      setUseStockByVar(initUseStock);
      setExtraMoqOverride({});
      setBelowMoqAgreed(false);
      setBelowMoqReason('');
      setWoNotes('');
      setShowAssign(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load unassigned demand pool');
    }
  }

  useEffect(() => {
    if (assignDesignIds && assignDesignIds.length > 0 && canAssign) {
      openAssignWizard(assignDesignIds);
      onClearAssignIds();
    }
  }, [assignDesignIds]);

  const activeMfg = useMemo(() => manufacturers.find((m) => m.id === mfgId) || null, [manufacturers, mfgId]);

  // Group selected lines by variation and compute stock + MOQ
  const assignPreview = useMemo(() => {
    const varMap = new Map<
      number,
      {
        variationId: number;
        designId: number;
        designCode: string;
        designName: string;
        sku: string;
        finish: string;
        size: string;
        photoUrl: string;
        stockAvailable: number;
        demand: number;
        allocations: Array<{ orderLineId: number; qty: number }>;
      }
    >();

    for (const line of pool) {
      const q = selectedLines[line.orderLineId] || 0;
      if (q <= 0) continue;
      let entry = varMap.get(line.variationId);
      if (!entry) {
        entry = {
          variationId: line.variationId,
          designId: line.designId,
          designCode: line.designCode,
          designName: line.designName,
          sku: line.sku,
          finish: line.finish,
          size: line.size,
          photoUrl: line.photoUrl,
          stockAvailable: line.stockAvailable,
          demand: 0,
          allocations: [],
        };
        varMap.set(line.variationId, entry);
      }
      entry.demand += q;
      entry.allocations.push({ orderLineId: line.orderLineId, qty: q });
    }

    const items = Array.from(varMap.values()).map((it) => {
      const useStock = useStockByVar[it.variationId] !== false;
      const fromStock = useStock ? Math.min(it.stockAvailable, it.demand) : 0;
      const toManufacture = it.demand - fromStock;
      return { ...it, useStock, fromStock, toManufacture };
    });

    // Calculate design-level totals to check manufacturer MOQ per design
    const designTotals = new Map<number, number>();
    for (const it of items) {
      designTotals.set(it.designId, (designTotals.get(it.designId) || 0) + it.toManufacture);
    }

    const moq = activeMfg?.moq_per_design || 1;
    const designFirstVar = new Map<number, number>();
    for (const it of items) {
      if (it.toManufacture > 0 && !designFirstVar.has(it.designId)) {
        designFirstVar.set(it.designId, it.variationId);
      }
    }

    let anyUnderMoq = false;
    const finalRows = items.map((it) => {
      const designSum = designTotals.get(it.designId) || 0;
      let autoExtra = 0;
      if (designSum > 0 && designSum < moq && designFirstVar.get(it.designId) === it.variationId) {
        autoExtra = moq - designSum;
      }
      const hasOverride = it.variationId in extraMoqOverride;
      const extraMoq = belowMoqAgreed ? 0 : hasOverride ? extraMoqOverride[it.variationId] : autoExtra;
      if (designSum > 0 && designSum + extraMoq < moq) {
        anyUnderMoq = true;
      }
      const toVendor = it.toManufacture + extraMoq;
      return { ...it, autoExtra, extraMoq, toVendor, designSum };
    });

    return { rows: finalRows, moq, anyUnderMoq };
  }, [pool, selectedLines, useStockByVar, extraMoqOverride, activeMfg, belowMoqAgreed]);

  async function submitWorkOrder(saveMode: 'draft' | 'sent') {
    if (assignPreview.rows.length === 0) {
      setAssignError('Select at least one client order line.');
      return;
    }
    if (belowMoqAgreed && !belowMoqReason.trim()) {
      setAssignError('Please enter a reason for "Below MOQ (vendor agreed)".');
      return;
    }
    setSavingWo(true);
    setAssignError('');
    try {
      await apiFetch('/api/work-orders', {
        method: 'POST',
        body: JSON.stringify({
          manufacturerId: mfgId,
          expectedDate,
          notes: woNotes,
          belowMoqReason: belowMoqAgreed ? belowMoqReason.trim() : '',
          saveMode,
          items: assignPreview.rows.map((r) => ({
            variationId: r.variationId,
            qtyFromStock: r.fromStock,
            qtyExtraMoq: r.extraMoq,
            clientAllocations: r.allocations,
          })),
        }),
      });
      setShowAssign(false);
      await loadWorkOrders();
    } catch (err) {
      setAssignError(err instanceof Error ? err.message : 'Failed to create work order');
      // Refresh pool in case of 409 conflict
      const poolRes = await apiFetch<{ manufacturers: ManufacturerItem[]; pool: AssignPoolLine[] }>('/api/assign/pool').catch(() => null);
      if (poolRes) setPool(poolRes.pool);
    } finally {
      setSavingWo(false);
    }
  }

  async function markAsSent(wo: WorkOrderItem) {
    await apiFetch(`/api/work-orders/${wo.id}/mark-sent`, { method: 'POST' });
    await loadWorkOrders();
  }

  async function updateWoStatusOrDate(wo: WorkOrderItem, status?: string, expectedDateNew?: string) {
    await apiFetch(`/api/work-orders/${wo.id}/status`, {
      method: 'POST',
      body: JSON.stringify({ status, expectedDate: expectedDateNew }),
    });
    await loadWorkOrders();
  }

  function openRevise(wo: WorkOrderItem) {
    setReviseWo(wo);
    setReviseDate(wo.expectedDate);
    setReviseNotes(wo.notes);
    const map: Record<number, { qtyToVendor: number; notes: string }> = {};
    for (const l of wo.lines) {
      map[l.id] = { qtyToVendor: l.qtyToVendor, notes: l.notes };
    }
    setReviseLines(map);
  }

  async function submitRevise() {
    if (!reviseWo) return;
    setError('');
    try {
      await apiFetch(`/api/work-orders/${reviseWo.id}/revise`, {
        method: 'PUT',
        body: JSON.stringify({
          expectedDate: reviseDate,
          notes: reviseNotes,
          lineUpdates: Object.entries(reviseLines).map(([woLineId, val]) => ({
            woLineId: Number(woLineId),
            qtyToVendor: val.qtyToVendor,
            notes: val.notes,
          })),
        }),
      });
      setReviseWo(null);
      await loadWorkOrders();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Revise failed');
    }
  }

  const filteredWos = useMemo(() => {
    return workOrders.filter((w) => {
      if (activeTab === 'All') return true;
      if (activeTab === 'Late') return w.isLate;
      return w.status === activeTab;
    });
  }, [workOrders, activeTab]);

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div className="bg-white border border-neutral-200 rounded p-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-neutral-100 rounded">
          {WO_TABS.map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setActiveTab(t)}
              className={`px-3 py-1.5 text-xs font-medium rounded whitespace-nowrap shrink-0 ${
                activeTab === t ? 'bg-white text-neutral-900 border border-neutral-200' : 'text-neutral-600 hover:text-neutral-900'
              }`}
            >
              {t}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {(canAssign || canReceive) && (
            <>
              <input
                ref={wipFileInputRef}
                type="file"
                accept="application/pdf,.pdf"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) {
                    setInitialWipFile(file);
                    setShowWipModal(true);
                  }
                  e.target.value = '';
                }}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => wipFileInputRef.current?.click()}
                className="px-4 py-2 text-sm font-medium text-neutral-900 bg-white border border-neutral-300 hover:bg-neutral-50 rounded flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <FileUp className="w-4 h-4" />
                Upload Vendor WIP PDF
              </button>
              <button
                type="button"
                onClick={() => setShowDispatchModal(true)}
                className="px-4 py-2 text-sm font-medium text-white bg-[#926314] hover:bg-[#7a5210] rounded flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <FileUp className="w-4 h-4" />
                Upload Dispatch List
              </button>
            </>
          )}
          {canAssign && (
            <button
              type="button"
              onClick={() => openAssignWizard(null)}
              className="px-4 py-2 text-sm font-medium text-white bg-neutral-900 hover:bg-neutral-800 rounded flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Plus className="w-4 h-4" />
              New Work Order (Assign)
            </button>
          )}
        </div>
      </div>

      {wipBanner && (
        <div className="px-4 py-2.5 text-sm text-emerald-800 bg-emerald-50 border border-emerald-200 rounded flex items-center justify-between gap-2">
          <span>{wipBanner}</span>
          <button
            type="button"
            onClick={() => setWipBanner('')}
            className="text-xs font-medium text-emerald-900 hover:underline shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {error && <div className="px-4 py-2.5 text-sm text-red-700 bg-red-50 border border-red-200 rounded">{error}</div>}

      {/* Work Orders Table */}
      <div className="bg-white border border-neutral-200 rounded overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm border-collapse">
            <thead>
              <tr className="bg-[#1F2937] text-white text-left">
                <th className="py-2.5 px-3 w-8" />
                <th className="py-2.5 px-3 font-medium">WO</th>
                <th className="py-2.5 px-3 font-medium">Manufacturer</th>
                <th className="py-2.5 px-3 font-medium text-right">Ordered</th>
                <th className="py-2.5 px-3 font-medium text-right">Received</th>
                <th className="py-2.5 px-3 font-medium text-right">Pending</th>
                <th className="py-2.5 px-3 font-medium w-32">Progress</th>
                <th className="py-2.5 px-3 font-medium">Expected Date</th>
                <th className="py-2.5 px-3 font-medium">Status</th>
                <th className="py-2.5 px-3 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-200">
              {loading ? (
                <tr>
                  <td colSpan={10} className="py-8 text-center text-neutral-500">
                    Loading work orders...
                  </td>
                </tr>
              ) : filteredWos.length === 0 ? (
                <tr>
                  <td colSpan={10} className="py-8 text-center text-neutral-500">
                    No work orders found in this tab.
                  </td>
                </tr>
              ) : (
                filteredWos.map((wo) => {
                  const isExp = expandedId === wo.id;
                  const pct = wo.ordered > 0 ? Math.min(100, Math.round((wo.accepted / wo.ordered) * 100)) : 100;
                  return (
                    <Fragment key={wo.id}>
                      <tr className="hover:bg-neutral-50 cursor-pointer" onClick={() => setExpandedId(isExp ? null : wo.id)}>
                        <td className="py-2.5 px-3 text-neutral-500">
                          {isExp ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                        </td>
                        <td className="py-2.5 px-3 font-mono font-semibold text-neutral-900 whitespace-nowrap">
                          {wo.woNumber}
                          {wo.revision > 1 && <span className="ml-1.5 text-xs text-red-700">Rev {wo.revision}</span>}
                        </td>
                        <td className="py-2.5 px-3 text-neutral-800">{wo.manufacturerName}</td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums font-medium">{wo.ordered}</td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums">{wo.accepted}</td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums font-medium">{wo.pending}</td>
                        <td className="py-2.5 px-3">
                          <div className="w-full h-2 bg-neutral-200 rounded overflow-hidden">
                            <div className="h-full bg-emerald-600" style={{ width: `${pct}%` }} />
                          </div>
                        </td>
                        <td className="py-2.5 px-3 font-mono text-xs whitespace-nowrap">
                          <span className={wo.isLate ? 'text-red-700 font-semibold' : 'text-neutral-700'}>
                            {wo.expectedDate}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-xs whitespace-nowrap">
                          <span className={wo.isLate ? 'text-red-700 font-semibold' : 'text-neutral-800 font-medium'}>
                            {wo.status}
                            {wo.isLate ? ', Late' : ''}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                          <div className="inline-flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => generateWorkOrderPdf(wo)}
                              className="text-xs font-medium text-neutral-700 hover:text-neutral-900 flex items-center gap-1"
                            >
                              <FileDown className="w-3.5 h-3.5" />
                              PDF
                            </button>
                            <button
                              type="button"
                              onClick={() => downloadAuthFile(`/api/work-orders/${wo.id}/export/excel`, `${wo.woNumber}.xlsx`)}
                              className="text-xs font-medium text-neutral-700 hover:text-neutral-900 flex items-center gap-1"
                            >
                              <FileSpreadsheet className="w-3.5 h-3.5" />
                              Excel
                            </button>
                            {canAssign && wo.status === 'Draft' && (
                              <button
                                type="button"
                                onClick={() => markAsSent(wo)}
                                className="text-xs font-medium text-[#926314] hover:underline flex items-center gap-1"
                              >
                                <Send className="w-3 h-3" />
                                Mark Sent
                              </button>
                            )}
                            {canReceive && !['Draft', 'Completed', 'Cancelled'].includes(wo.status) && wo.pending > 0 && (
                              <button
                                type="button"
                                onClick={() => setReceiveWo(wo)}
                                className="text-xs font-medium text-emerald-700 hover:underline flex items-center gap-1"
                              >
                                <PackageCheck className="w-3.5 h-3.5" />
                                Receive
                              </button>
                            )}
                            {canReceive && wo.undistributed > 0 && (
                              <button
                                type="button"
                                onClick={() => {
                                  const q = wo.lines
                                    .filter((l) => l.qtyUndistributed > 0)
                                    .map((l) => ({ variationId: l.variationId, woId: wo.id }));
                                  setDistQueue(q);
                                }}
                                className="text-xs font-medium text-[#926314] hover:underline"
                              >
                                Distribute ({wo.undistributed})
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>

                      {isExp && (
                        <tr className="bg-neutral-50">
                          <td colSpan={10} className="px-6 py-4 space-y-3">
                            <div className="flex flex-wrap items-center justify-between gap-3 text-xs bg-white border border-neutral-200 rounded px-3 py-2.5">
                              <div className="flex flex-wrap items-center gap-4">
                                <span>
                                  Sent Date: <strong className="font-mono">{wo.sentDate || 'Not sent yet'}</strong>
                                </span>
                                <span>
                                  Rejected: <strong className="font-mono">{wo.rejected}</strong>
                                </span>
                                <span>
                                  Awaiting QC: <strong className="font-mono">{wo.awaitingQc}</strong>
                                </span>
                                {wo.belowMoqReason && (
                                  <span className="text-amber-800">Below MOQ Reason: {wo.belowMoqReason}</span>
                                )}
                              </div>
                              <div className="flex flex-wrap items-center gap-2">
                                {canAssign && wo.status === 'Sent' && (
                                  <button
                                    type="button"
                                    onClick={() => updateWoStatusOrDate(wo, 'In Progress')}
                                    className="px-2.5 py-1 border border-neutral-300 rounded hover:bg-neutral-50 font-medium"
                                  >
                                    Mark In Progress
                                  </button>
                                )}
                                {canAssign && !['Completed', 'Cancelled'].includes(wo.status) && (
                                  <>
                                    <label className="flex items-center gap-1.5">
                                      <span>Exp Date:</span>
                                      <input
                                        type="date"
                                        defaultValue={wo.expectedDate}
                                        onBlur={(e) => {
                                          if (e.target.value && e.target.value !== wo.expectedDate) {
                                            updateWoStatusOrDate(wo, undefined, e.target.value);
                                          }
                                        }}
                                        className="px-2 py-0.5 font-mono border border-neutral-300 rounded"
                                      />
                                    </label>
                                    <button
                                      type="button"
                                      onClick={() => openRevise(wo)}
                                      className="px-2.5 py-1 border border-neutral-300 rounded hover:bg-neutral-50 font-medium"
                                    >
                                      {wo.status === 'Draft' ? 'Edit Draft' : 'Revise WO'}
                                    </button>
                                  </>
                                )}
                              </div>
                            </div>

                            <table className="w-full text-xs border border-neutral-200 bg-white">
                              <thead>
                                <tr className="bg-neutral-100 text-neutral-700 text-left">
                                  <th className="py-1.5 px-2.5 font-medium">Design</th>
                                  <th className="py-1.5 px-2.5 font-medium">Variation</th>
                                  <th className="py-1.5 px-2.5 font-medium text-right">Demand</th>
                                  <th className="py-1.5 px-2.5 font-medium text-right">From Stock</th>
                                  <th className="py-1.5 px-2.5 font-medium text-right">Extra (MOQ)</th>
                                  <th className="py-1.5 px-2.5 font-medium text-right">To Vendor</th>
                                  <th className="py-1.5 px-2.5 font-medium text-right">Accepted</th>
                                  <th className="py-1.5 px-2.5 font-medium text-right">Rejected</th>
                                  <th className="py-1.5 px-2.5 font-medium text-right">Pending</th>
                                  <th className="py-1.5 px-2.5 font-medium">Linked Clients</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-neutral-200">
                                {wo.lines.map((l) => (
                                  <tr key={l.id}>
                                    <td className="py-1.5 px-2.5">
                                      <div className="flex items-center gap-2">
                                        <ProductImage src={l.photoUrl} alt={l.sku} sizeClass="w-7 h-7" zoomable />
                                        <span className="font-medium">
                                          {l.designCode} {l.designName}
                                        </span>
                                      </div>
                                    </td>
                                    <td className="py-1.5 px-2.5 font-mono">
                                      {l.finish}, {l.size} {l.karat ? `(${l.karat})` : ''}
                                    </td>
                                    <td className="py-1.5 px-2.5 text-right font-mono tabular-nums">{l.qtyDemand}</td>
                                    <td className="py-1.5 px-2.5 text-right font-mono tabular-nums">{l.qtyFromStock}</td>
                                    <td className="py-1.5 px-2.5 text-right font-mono tabular-nums">{l.qtyExtraMoq}</td>
                                    <td className="py-1.5 px-2.5 text-right font-mono tabular-nums font-semibold">{l.qtyToVendor}</td>
                                    <td className="py-1.5 px-2.5 text-right font-mono tabular-nums text-emerald-700">{l.qtyAccepted}</td>
                                    <td className="py-1.5 px-2.5 text-right font-mono tabular-nums text-red-700">{l.qtyRejected}</td>
                                    <td className="py-1.5 px-2.5 text-right font-mono tabular-nums font-semibold">{l.qtyPending}</td>
                                    <td className="py-1.5 px-2.5 text-neutral-600">
                                      {l.clients.map((c) => `${c.client_name} (${c.qty_linked})`).join(', ') || 'Free Stock'}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Step 4 Assign Wizard Modal */}
      {showAssign && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white border border-neutral-200 rounded max-w-5xl w-full max-h-[92vh] overflow-y-auto p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-neutral-200 pb-3">
              <div>
                <h2 className="text-base font-semibold text-neutral-900">Assign to Manufacturer (Create Work Order)</h2>
                <p className="text-xs text-neutral-500">Combine multiple client orders, apply free stock, and review MOQ automatically.</p>
              </div>
              <button type="button" onClick={() => setShowAssign(false)} className="p-1 text-neutral-500 hover:text-neutral-900">
                <X className="w-4 h-4" />
              </button>
            </div>

            {assignError && (
              <div className="px-3 py-2 text-sm text-red-700 bg-red-50 border border-red-200 rounded">{assignError}</div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-medium text-neutral-700 mb-1">Manufacturer</label>
                <select
                  value={mfgId}
                  onChange={(e) => {
                    const id = Number(e.target.value);
                    setMfgId(id);
                    const m = manufacturers.find((x) => x.id === id);
                    if (m) {
                      const d = new Date();
                      d.setDate(d.getDate() + m.lead_days);
                      setExpectedDate(d.toISOString().slice(0, 10));
                    }
                  }}
                  className="w-full px-3 py-2 text-sm border border-neutral-300 rounded bg-white"
                >
                  {manufacturers.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name} (MOQ: {m.moq_per_design}/design · {m.lead_days}d)
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-neutral-700 mb-1">Expected Delivery Date</label>
                <input
                  type="date"
                  value={expectedDate}
                  onChange={(e) => setExpectedDate(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono border border-neutral-300 rounded"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-neutral-700 mb-1">Notes to Manufacturer</label>
                <input
                  type="text"
                  value={woNotes}
                  onChange={(e) => setWoNotes(e.target.value)}
                  placeholder="Finish instructions, gauge, etc."
                  className="w-full px-3 py-2 text-sm border border-neutral-300 rounded"
                />
              </div>
            </div>

            {/* Unassigned Lines Selection */}
            <div>
              <h3 className="text-xs font-semibold text-neutral-700 mb-1.5">1. Unassigned Client Order Lines</h3>
              {pool.length === 0 ? (
                <div className="p-4 border border-neutral-200 rounded text-sm text-neutral-500 text-center">
                  No unassigned client order lines waiting right now.
                </div>
              ) : (
                <div className="border border-neutral-200 rounded overflow-x-auto max-h-56 overflow-y-auto">
                  <table className="w-full text-xs border-collapse">
                    <thead>
                      <tr className="bg-neutral-100 text-neutral-700 text-left sticky top-0">
                        <th className="py-1.5 px-2.5 w-8">Pick</th>
                        <th className="py-1.5 px-2.5">Design / SKU</th>
                        <th className="py-1.5 px-2.5">Client & Order</th>
                        <th className="py-1.5 px-2.5">Client Delivery</th>
                        <th className="py-1.5 px-2.5 text-right">Unassigned</th>
                        <th className="py-1.5 px-2.5 text-right w-24">Assign Qty</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-neutral-200">
                      {pool.map((l) => {
                        const qty = selectedLines[l.orderLineId] || 0;
                        return (
                          <tr key={l.orderLineId} className={qty > 0 ? 'bg-amber-50/40' : ''}>
                            <td className="py-1.5 px-2.5 text-center">
                              <input
                                type="checkbox"
                                checked={qty > 0}
                                onChange={(e) =>
                                  setSelectedLines((prev) => ({
                                    ...prev,
                                    [l.orderLineId]: e.target.checked ? l.qtyUnassigned : 0,
                                  }))
                                }
                                className="w-3.5 h-3.5 accent-neutral-900"
                              />
                            </td>
                            <td className="py-1.5 px-2.5">
                              <div className="flex items-center gap-2">
                                <ProductImage src={l.photoUrl} alt={l.sku} sizeClass="w-7 h-7" />
                                <div>
                                  <span className="font-semibold text-neutral-900">{l.designCode}</span>{' '}
                                  <span className="text-neutral-700">{l.finish}, {l.size}</span>
                                </div>
                              </div>
                            </td>
                            <td className="py-1.5 px-2.5">
                              <span className="font-medium text-neutral-900">{l.clientName}</span>{' '}
                              <span className="font-mono text-neutral-500">({l.orderNumber})</span>
                            </td>
                            <td className="py-1.5 px-2.5 font-mono">{l.deliveryDate}</td>
                            <td className="py-1.5 px-2.5 text-right font-mono tabular-nums">{l.qtyUnassigned}</td>
                            <td className="py-1.5 px-2.5 text-right">
                              <NumericInput
                                min={0}
                                max={l.qtyUnassigned}
                                value={qty}
                                onChange={(val) =>
                                  setSelectedLines((prev) => ({
                                    ...prev,
                                    [l.orderLineId]: val,
                                  }))
                                }
                                className="w-16 px-2 py-0.5 text-right font-mono border border-neutral-300 rounded bg-white focus:outline-none focus:border-neutral-900"
                              />
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Step 4 Stock + MOQ Summary Table (Page 3 exact plain table style) */}
            {assignPreview.rows.length > 0 && (
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold text-neutral-700">
                    2. Review Stock Deduction & MOQ ({activeMfg?.name}, MOQ {assignPreview.moq} per design)
                  </h3>
                  <label className="flex items-center gap-1.5 text-xs text-neutral-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={belowMoqAgreed}
                      onChange={(e) => setBelowMoqAgreed(e.target.checked)}
                      className="w-3.5 h-3.5 accent-neutral-900"
                    />
                    Below MOQ (vendor agreed)
                  </label>
                </div>

                {belowMoqAgreed && (
                  <input
                    type="text"
                    value={belowMoqReason}
                    onChange={(e) => setBelowMoqReason(e.target.value)}
                    placeholder="Reason for sending below MOQ (required)..."
                    className="w-full px-3 py-1.5 text-sm border border-neutral-300 rounded"
                  />
                )}

                <div className="border border-neutral-200 rounded overflow-x-auto">
                  <table className="w-full text-sm border-collapse">
                    <thead>
                      <tr className="bg-[#1F2937] text-white text-left">
                        <th className="py-2 px-3 font-medium">Design</th>
                        <th className="py-2 px-3 font-medium text-right">Demand</th>
                        <th className="py-2 px-3 font-medium text-center">Use Stock</th>
                        <th className="py-2 px-3 font-medium text-right">From Stock</th>
                        <th className="py-2 px-3 font-medium text-right">To Manufacture</th>
                        <th className="py-2 px-3 font-medium text-right">Extra (MOQ)</th>
                        <th className="py-2 px-3 font-medium text-right">To Vendor</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-neutral-200">
                      {assignPreview.rows.map((r) => (
                        <tr key={r.variationId}>
                          <td className="py-2 px-3">
                            <span className="font-mono font-semibold text-[#926314] mr-1.5">{r.designCode}</span>
                            <span className="text-neutral-900">{r.finish}, {r.size}</span>
                            <span className="text-xs text-neutral-500 ml-2">(Avail: {r.stockAvailable})</span>
                          </td>
                          <td className="py-2 px-3 text-right font-mono tabular-nums">{r.demand}</td>
                          <td className="py-2 px-3 text-center">
                            <input
                              type="checkbox"
                              disabled={r.stockAvailable === 0}
                              checked={r.useStock}
                              onChange={(e) =>
                                setUseStockByVar((prev) => ({ ...prev, [r.variationId]: e.target.checked }))
                              }
                              className="w-3.5 h-3.5 accent-neutral-900"
                            />
                          </td>
                          <td className="py-2 px-3 text-right font-mono tabular-nums">{r.fromStock}</td>
                          <td className="py-2 px-3 text-right font-mono tabular-nums">{r.toManufacture}</td>
                          <td className="py-2 px-3 text-right">
                            <NumericInput
                              min={0}
                              disabled={belowMoqAgreed}
                              value={r.extraMoq}
                              onChange={(val) =>
                                setExtraMoqOverride((prev) => ({
                                  ...prev,
                                  [r.variationId]: val,
                                }))
                              }
                              className="w-16 px-2 py-0.5 text-right font-mono tabular-nums border border-neutral-300 rounded disabled:bg-neutral-100 focus:outline-none focus:border-neutral-900"
                            />
                          </td>
                          <td className="py-2 px-3 text-right font-mono tabular-nums font-semibold text-neutral-900">
                            {r.toVendor}
                          </td>
                        </tr>
                      ))}
                      <tr className="bg-amber-50/70 font-semibold">
                        <td className="py-2 px-3">Total</td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums">
                          {assignPreview.rows.reduce((a, b) => a + b.demand, 0)}
                        </td>
                        <td />
                        <td className="py-2 px-3 text-right font-mono tabular-nums">
                          {assignPreview.rows.reduce((a, b) => a + b.fromStock, 0)}
                        </td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums">
                          {assignPreview.rows.reduce((a, b) => a + b.toManufacture, 0)}
                        </td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums">
                          {assignPreview.rows.reduce((a, b) => a + b.extraMoq, 0)}
                        </td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums">
                          {assignPreview.rows.reduce((a, b) => a + b.toVendor, 0)}
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            <div className="flex justify-end gap-2 pt-3 border-t border-neutral-200">
              <button
                type="button"
                onClick={() => setShowAssign(false)}
                className="px-4 py-2 text-sm border border-neutral-300 rounded"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={savingWo}
                onClick={() => submitWorkOrder('draft')}
                className="px-4 py-2 text-sm font-medium border border-neutral-900 text-neutral-900 hover:bg-neutral-50 rounded disabled:opacity-50"
              >
                Save as Draft
              </button>
              <button
                type="button"
                disabled={savingWo}
                onClick={() => submitWorkOrder('sent')}
                className="px-4 py-2 text-sm font-medium text-white bg-neutral-900 hover:bg-neutral-800 rounded disabled:opacity-50"
              >
                {savingWo ? 'Saving...' : 'Save and Mark as Sent'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Revise WO Modal */}
      {reviseWo && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white border border-neutral-200 rounded max-w-2xl w-full p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-neutral-200 pb-3">
              <h3 className="text-base font-semibold text-neutral-900">
                {reviseWo.status === 'Draft' ? `Edit Draft ${reviseWo.woNumber}` : `Revise ${reviseWo.woNumber} (Creates Rev ${reviseWo.revision + 1})`}
              </h3>
              <button type="button" onClick={() => setReviseWo(null)} className="p-1 text-neutral-500">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-neutral-700 mb-1">Expected Delivery Date</label>
                <input
                  type="date"
                  value={reviseDate}
                  onChange={(e) => setReviseDate(e.target.value)}
                  className="w-full px-3 py-1.5 text-sm font-mono border border-neutral-300 rounded"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-neutral-700 mb-1">Notes to Manufacturer</label>
                <input
                  type="text"
                  value={reviseNotes}
                  onChange={(e) => setReviseNotes(e.target.value)}
                  className="w-full px-3 py-1.5 text-sm border border-neutral-300 rounded"
                />
              </div>
            </div>
            <div className="border border-neutral-200 rounded overflow-x-auto">
              <table className="w-full text-sm border-collapse">
                <thead>
                  <tr className="bg-[#1F2937] text-white text-left">
                    <th className="py-2 px-3">SKU</th>
                    <th className="py-2 px-3 text-right">Already Received</th>
                    <th className="py-2 px-3 text-right">Vendor Qty</th>
                    <th className="py-2 px-3">Line Notes</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-200">
                  {reviseWo.lines.map((l) => {
                    const minQty = l.qtyAccepted + l.qtyAwaitingQc;
                    return (
                      <tr key={l.id}>
                        <td className="py-2 px-3 font-mono text-xs">{l.sku}</td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums">{minQty}</td>
                        <td className="py-2 px-3 text-right">
                          <NumericInput
                            min={minQty}
                            value={reviseLines[l.id]?.qtyToVendor ?? l.qtyToVendor}
                            onChange={(val) =>
                              setReviseLines((prev) => ({
                                ...prev,
                                [l.id]: { ...prev[l.id], qtyToVendor: val },
                              }))
                            }
                            className="w-20 px-2 py-1 text-right font-mono border border-neutral-300 rounded focus:outline-none focus:border-neutral-900"
                          />
                        </td>
                        <td className="py-2 px-3">
                          <input
                            type="text"
                            value={reviseLines[l.id]?.notes ?? ''}
                            onChange={(e) =>
                              setReviseLines((prev) => ({
                                ...prev,
                                [l.id]: { ...prev[l.id], notes: e.target.value },
                              }))
                            }
                            className="w-full px-2 py-1 text-xs border border-neutral-300 rounded"
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setReviseWo(null)} className="px-4 py-2 text-sm border border-neutral-300 rounded">
                Cancel
              </button>
              <button type="button" onClick={submitRevise} className="px-4 py-2 text-sm font-medium text-white bg-neutral-900 rounded">
                Save Changes
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Step 7 Receive Modal */}
      {receiveWo && (
        <ReceiveGoodsModal
          wo={receiveWo}
          canShortClose={canShortClose}
          onClose={() => setReceiveWo(null)}
          onComplete={(acceptedList) => {
            const woId = receiveWo.id;
            setReceiveWo(null);
            loadWorkOrders();
            if (acceptedList.length > 0) {
              setDistQueue(acceptedList.map((a) => ({ variationId: a.variationId, woId })));
            }
          }}
        />
      )}

      {/* Step 8 Distribution Queue Modal */}
      {distQueue.length > 0 && (
        <DistributeModal
          variationId={distQueue[0].variationId}
          woId={distQueue[0].woId}
          onClose={() => {
            setDistQueue((prev) => prev.slice(1));
            loadWorkOrders();
          }}
          onSaved={() => {
            setDistQueue((prev) => prev.slice(1));
            loadWorkOrders();
          }}
        />
      )}

      {/* Vendor WIP PDF Upload & Stage Preview Modal */}
      {showWipModal && (
        <WipPdfUploadModal
          initialFile={initialWipFile}
          onClose={() => {
            setShowWipModal(false);
            setInitialWipFile(null);
          }}
          onConfirmed={({ updatedCount, updatedWoNumbers, fileName }) => {
            setShowWipModal(false);
            setInitialWipFile(null);
            setWipBanner(
              updatedCount > 0
                ? `Updated ${updatedCount} Work Order${updatedCount === 1 ? '' : 's'} (${updatedWoNumbers.join(', ')}) to In Progress from ${fileName}.`
                : `No Sent Work Orders needed updating from ${fileName}.`
            );
            loadWorkOrders();
          }}
        />
      )}

      {showDispatchModal && (
        <DispatchImportModal
          onClose={() => setShowDispatchModal(false)}
          onSuccess={() => {
            setShowDispatchModal(false);
            loadWorkOrders();
          }}
        />
      )}
    </div>
  );
}
