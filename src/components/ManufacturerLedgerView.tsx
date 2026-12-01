import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Calendar,
  ChevronDown,
  ChevronRight,
  Factory,
  FileDown,
  Filter,
  Layers,
  LayoutList,
  ListChecks,
  RotateCcw,
  Search,
} from 'lucide-react';
import { apiFetch } from '../api';
import { generateManufacturerLedgerPdf } from '../utils/pdfGenerator';
import {
  DateRangePickerPopover,
  SingleDateInput,
  computePresetDates,
  formatRangeLabel,
  type QuickDatePreset,
} from './DatePickers';
import { ProductImage } from './ProductImage';

interface VendorSummary {
  id: number;
  name: string;
  lead_days: number;
  moq_per_design: number;
  woCount: number;
  openWoCount: number;
  lateWoCount: number;
  totalOrdered: number;
  totalWip: number;
  totalReceived: number;
  totalRejected: number;
  totalPending: number;
  lastOrderDate: string;
}

interface LinkedClientInfo {
  client_name: string;
  order_number: string;
  qty_linked: number;
}

interface LedgerRow {
  wo_id: number;
  wo_number: string;
  sent_date: string;
  expected_date: string;
  created_date: string;
  effective_date: string;
  wo_status: string;
  wo_revision: number;
  wo_notes: string;
  manufacturer_id: number;
  manufacturer_name: string;
  wo_line_id: number;
  qty_demand: number;
  qty_from_stock: number;
  qty_extra_moq: number;
  qty_to_vendor: number;
  qty_received: number;
  qty_accepted: number;
  qty_rejected: number;
  qty_short_closed: number;
  qty_wip: number;
  qty_pending: number;
  line_notes: string;
  variation_id: number;
  design_id: number;
  design_code: string;
  design_name: string;
  category: string;
  sku: string;
  finish: string;
  size: string;
  karat: string;
  approx_weight: number;
  photo_url: string;
  is_late: boolean;
  clients: LinkedClientInfo[];
}

type ViewTab = 'consolidated' | 'work-orders' | 'lines';
type ConsolidateGroupBy = 'design' | 'sku';

export function ManufacturerLedgerView() {
  const [vendorSummaries, setVendorSummaries] = useState<VendorSummary[]>([]);
  // null = prompt user to select a vendor first; 0 = all vendors combined; >0 = specific vendor id
  const [selectedMfgId, setSelectedMfgId] = useState<number | null>(null);

  const [viewTab, setViewTab] = useState<ViewTab>('consolidated');
  const [groupBy, setGroupBy] = useState<ConsolidateGroupBy>('design');

  const [showFilters, setShowFilters] = useState(false);
  const [showCustomPicker, setShowCustomPicker] = useState(false);
  const customDateBtnRef = useRef<HTMLButtonElement | null>(null);

  const [datePreset, setDatePreset] = useState<QuickDatePreset>('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [statusFilter, setStatusFilter] = useState('All');
  const [category, setCategory] = useState('');
  const [size, setSize] = useState('');
  const [finish, setFinish] = useState('');
  const [search, setSearch] = useState('');

  const [rows, setRows] = useState<LedgerRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [expandedConsolidated, setExpandedConsolidated] = useState<Set<string>>(new Set());
  const [expandedWos, setExpandedWos] = useState<Set<number>>(new Set());

  function applyDatePreset(preset: QuickDatePreset) {
    if (preset === 'custom') {
      setShowCustomPicker((v) => !v);
      return;
    }
    setShowCustomPicker(false);
    setDatePreset(preset);
    const { from, to } = computePresetDates(preset);
    setDateFrom(from);
    setDateTo(to);
  }

  async function loadLedger(mfgIdOverride?: number | null) {
    const activeId = mfgIdOverride !== undefined ? mfgIdOverride : selectedMfgId;
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams();
      if (activeId !== null && activeId > 0) {
        params.set('manufacturerId', String(activeId));
      }
      if (dateFrom) params.set('dateFrom', dateFrom);
      if (dateTo) params.set('dateTo', dateTo);
      if (statusFilter !== 'All') params.set('status', statusFilter);
      if (category) params.set('category', category);
      if (size) params.set('size', size);
      if (finish) params.set('finish', finish);

      const res = await apiFetch<{
        manufacturers: Array<{ id: number; name: string }>;
        vendorSummaries: VendorSummary[];
        rows: LedgerRow[];
      }>(`/api/manufacturers/ledger?${params.toString()}`);

      setVendorSummaries(res.vendorSummaries || []);
      setRows(res.rows || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load manufacturer ledger');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadLedger();
  }, [selectedMfgId, dateFrom, dateTo, statusFilter, category, size, finish]);

  // Client-side instant search across WO#, design code/name, SKU, and linked clients
  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((r) => {
      const hitBasic =
        r.wo_number.toLowerCase().includes(q) ||
        r.design_code.toLowerCase().includes(q) ||
        r.design_name.toLowerCase().includes(q) ||
        r.sku.toLowerCase().includes(q) ||
        r.category.toLowerCase().includes(q);
      const hitClient = r.clients.some(
        (c) => c.client_name.toLowerCase().includes(q) || c.order_number.toLowerCase().includes(q)
      );
      return hitBasic || hitClient;
    });
  }, [rows, search]);

  const categories = useMemo(
    () => Array.from(new Set(rows.map((r) => r.category).filter(Boolean))).sort(),
    [rows]
  );
  const sizes = useMemo(
    () => Array.from(new Set(rows.map((r) => r.size).filter(Boolean))).sort(),
    [rows]
  );
  const finishes = useMemo(
    () => Array.from(new Set(rows.map((r) => r.finish).filter(Boolean))).sort(),
    [rows]
  );

  // Selected vendor KPIs based on filteredRows
  const totals = useMemo(() => {
    const woSet = new Set<number>();
    const openWoSet = new Set<number>();
    let ordered = 0;
    let wip = 0;
    let received = 0;
    let pending = 0;

    for (const r of filteredRows) {
      woSet.add(r.wo_id);
      if (!['Completed', 'Cancelled'].includes(r.wo_status)) {
        openWoSet.add(r.wo_id);
      }
      ordered += r.qty_to_vendor || 0;
      wip += r.qty_wip || 0;
      received += r.qty_accepted || 0;
      pending += r.qty_pending || 0;
    }

    const fulfillmentPct = ordered > 0 ? Math.min(100, Math.round((received / ordered) * 100)) : 0;
    return {
      woCount: woSet.size,
      openWoCount: openWoSet.size,
      ordered,
      wip,
      received,
      pending,
      fulfillmentPct,
    };
  }, [filteredRows]);

  // Consolidated grouping (either by Design or by SKU)
  const consolidatedGroups = useMemo(() => {
    const map = new Map<
      string,
      {
        key: string;
        design_code: string;
        design_name: string;
        category: string;
        photo_url: string;
        skuLabel: string;
        specsLabel: string;
        ordered: number;
        wip: number;
        received: number;
        pending: number;
        woNumbers: Set<string>;
        lastDate: string;
        lines: LedgerRow[];
      }
    >();

    for (const r of filteredRows) {
      const key = groupBy === 'design' ? `design:${r.design_code}` : `sku:${r.sku}`;
      let entry = map.get(key);
      if (!entry) {
        entry = {
          key,
          design_code: r.design_code,
          design_name: r.design_name,
          category: r.category,
          photo_url: r.photo_url,
          skuLabel: groupBy === 'design' ? `${r.category}` : r.sku,
          specsLabel:
            groupBy === 'design'
              ? ''
              : `${r.category} · ${r.size} · ${r.finish}${r.karat ? ` · ${r.karat}` : ''}`,
          ordered: 0,
          wip: 0,
          received: 0,
          pending: 0,
          woNumbers: new Set<string>(),
          lastDate: r.effective_date || '',
          lines: [],
        };
        map.set(key, entry);
      }
      if (!entry.photo_url && r.photo_url) entry.photo_url = r.photo_url;
      entry.ordered += r.qty_to_vendor || 0;
      entry.wip += r.qty_wip || 0;
      entry.received += r.qty_accepted || 0;
      entry.pending += r.qty_pending || 0;
      entry.woNumbers.add(r.wo_number);
      if (r.effective_date && r.effective_date > entry.lastDate) {
        entry.lastDate = r.effective_date;
      }
      entry.lines.push(r);
    }

    return Array.from(map.values()).sort((a, b) => b.ordered - a.ordered);
  }, [filteredRows, groupBy]);

  // Individual Work Orders grouping
  const workOrderGroups = useMemo(() => {
    const map = new Map<
      number,
      {
        wo_id: number;
        wo_number: string;
        wo_revision: number;
        sent_date: string;
        created_date: string;
        expected_date: string;
        effective_date: string;
        wo_status: string;
        wo_notes: string;
        manufacturer_name: string;
        is_late: boolean;
        ordered: number;
        wip: number;
        received: number;
        pending: number;
        lines: LedgerRow[];
      }
    >();

    for (const r of filteredRows) {
      let wo = map.get(r.wo_id);
      if (!wo) {
        wo = {
          wo_id: r.wo_id,
          wo_number: r.wo_number,
          wo_revision: r.wo_revision,
          sent_date: r.sent_date,
          created_date: r.created_date,
          expected_date: r.expected_date,
          effective_date: r.effective_date,
          wo_status: r.wo_status,
          wo_notes: r.wo_notes,
          manufacturer_name: r.manufacturer_name,
          is_late: false,
          ordered: 0,
          wip: 0,
          received: 0,
          pending: 0,
          lines: [],
        };
        map.set(r.wo_id, wo);
      }
      wo.ordered += r.qty_to_vendor || 0;
      wo.wip += r.qty_wip || 0;
      wo.received += r.qty_accepted || 0;
      wo.pending += r.qty_pending || 0;
      if (r.is_late) wo.is_late = true;
      wo.lines.push(r);
    }

    return Array.from(map.values());
  }, [filteredRows]);

  // Auto-expand first 3 WOs when switching to individual WOs tab or changing vendor
  useEffect(() => {
    setExpandedWos(new Set(workOrderGroups.slice(0, 3).map((w) => w.wo_id)));
  }, [selectedMfgId, workOrderGroups.length]);

  const activeVendorSummary =
    selectedMfgId !== null && selectedMfgId > 0
      ? vendorSummaries.find((v) => v.id === selectedMfgId) || null
      : null;

  const activeMfgName =
    selectedMfgId === 0
      ? 'All Vendors'
      : activeVendorSummary?.name || 'Select Vendor';

  const activeFilterCount =
    (dateFrom || dateTo ? 1 : 0) +
    (statusFilter !== 'All' ? 1 : 0) +
    (category ? 1 : 0) +
    (size ? 1 : 0) +
    (finish ? 1 : 0) +
    (search.trim() ? 1 : 0);

  const hasActiveFilters = activeFilterCount > 0;

  function clearFilters() {
    setDatePreset('all');
    setDateFrom('');
    setDateTo('');
    setStatusFilter('All');
    setCategory('');
    setSize('');
    setFinish('');
    setSearch('');
  }

  function toggleConsolidatedExpand(key: string) {
    setExpandedConsolidated((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function toggleWoExpand(woId: number) {
    setExpandedWos((prev) => {
      const next = new Set(prev);
      if (next.has(woId)) next.delete(woId);
      else next.add(woId);
      return next;
    });
  }

  return (
    <div className="space-y-4">
      {/* Step 1: Select Vendor Directory */}
      <div className="surface-card p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-lg bg-amber-50 border border-amber-200/80 flex items-center justify-center shrink-0">
              <Factory className="w-4 h-4 text-[#9A6B16]" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900 tracking-tight">1. Select Vendor</h2>
              <p className="text-xs text-slate-500">
                Choose a vendor to view all orders given to them—both consolidated together and individually by Work Order.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setSelectedMfgId(selectedMfgId === 0 ? null : 0)}
              className={`px-3 py-1.5 text-xs font-semibold rounded-lg border whitespace-nowrap transition-colors active:scale-[0.98] ${
                selectedMfgId === 0
                  ? 'bg-slate-900 text-white border-slate-900 shadow-xs'
                  : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
              }`}
            >
              Compare All Vendors
            </button>
            {selectedMfgId !== null && (
              <button
                type="button"
                onClick={() =>
                  generateManufacturerLedgerPdf(
                    activeMfgName,
                    `${dateFrom || 'All Time'} to ${dateTo || 'Today'}`,
                    filteredRows
                  )
                }
                disabled={filteredRows.length === 0}
                className="px-3.5 py-1.5 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 shadow-xs active:scale-[0.98] disabled:opacity-50 flex items-center gap-1.5 whitespace-nowrap"
              >
                <FileDown className="w-4 h-4" />
                Download Vendor PDF
              </button>
            )}
          </div>
        </div>

        {/* Vendor Cards Grid */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 pt-1">
          {vendorSummaries.map((v) => {
            const isSelected = selectedMfgId === v.id;
            const pct = v.totalOrdered > 0 ? Math.min(100, Math.round((v.totalReceived / v.totalOrdered) * 100)) : 0;
            return (
              <button
                key={v.id}
                type="button"
                onClick={() => setSelectedMfgId(v.id)}
                className={`text-left p-3.5 rounded-xl border transition-all hover:-translate-y-0.5 hover:shadow-md ${
                  isSelected
                    ? 'border-slate-900 bg-slate-50/90 ring-1 ring-slate-900 shadow-sm'
                    : 'border-slate-200 bg-white hover:border-slate-300'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-sm font-bold text-slate-900 truncate">{v.name}</div>
                    <div className="text-xs text-slate-500 mt-0.5 tabular-nums">
                      Lead {v.lead_days}d · MOQ {v.moq_per_design}/design
                      {v.lastOrderDate ? ` · Last ${v.lastOrderDate}` : ''}
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="text-xs font-mono font-semibold text-neutral-900 tabular-nums">
                      {v.woCount} {v.woCount === 1 ? 'WO' : 'WOs'}
                    </div>
                    {v.lateWoCount > 0 && (
                      <div className="text-[11px] font-medium text-red-700 tabular-nums">
                        {v.lateWoCount} late
                      </div>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-4 gap-2 mt-3 pt-2.5 border-t border-neutral-200/80 text-xs">
                  <div>
                    <div className="text-[11px] text-neutral-500">Ordered</div>
                    <div className="font-mono font-semibold text-neutral-900 tabular-nums">{v.totalOrdered}</div>
                  </div>
                  <div>
                    <div className="text-[11px] text-neutral-500">In WIP</div>
                    <div className="font-mono font-semibold text-amber-700 tabular-nums">{v.totalWip}</div>
                  </div>
                  <div>
                    <div className="text-[11px] text-neutral-500">Received</div>
                    <div className="font-mono font-semibold text-emerald-700 tabular-nums">{v.totalReceived}</div>
                  </div>
                  <div>
                    <div className="text-[11px] text-neutral-500">Pending</div>
                    <div className="font-mono font-semibold text-neutral-900 tabular-nums">{v.totalPending}</div>
                  </div>
                </div>

                <div className="mt-2.5 flex items-center gap-2">
                  <div className="flex-1 h-1.5 bg-neutral-200 rounded overflow-hidden">
                    <div className="h-full bg-emerald-600 transition-all" style={{ width: `${pct}%` }} />
                  </div>
                  <span className="text-[11px] font-mono text-neutral-500 tabular-nums">{pct}%</span>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Empty prompt if no vendor selected yet */}
      {selectedMfgId === null ? (
        <div className="surface-card border-dashed p-10 text-center space-y-2 animate-fade-up">
          <Factory className="w-8 h-8 text-slate-400 mx-auto" />
          <div className="text-sm font-bold text-slate-900">Select a vendor above to begin</div>
          <p className="text-xs text-slate-500 max-w-md mx-auto">
            Click any vendor card above to inspect every order placed with them—consolidated by Design/SKU as well as split individually by Work Order.
          </p>
        </div>
      ) : (
        <>
          {/* Step 2: Active Vendor Workspace */}
          <div className="surface-card p-4 space-y-3 animate-fade-up">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-xs font-medium text-slate-500">Selected Vendor</div>
                <div className="flex items-center gap-3 mt-0.5">
                  <h3 className="text-base font-bold text-slate-900">{activeMfgName}</h3>
                  {activeVendorSummary && (
                    <span className="text-xs text-neutral-500 tabular-nums">
                      Lead time {activeVendorSummary.lead_days} days · MOQ {activeVendorSummary.moq_per_design} pcs/design
                    </span>
                  )}
                </div>
              </div>

              {/* Date Presets + Filter Toggle Icon */}
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg border border-slate-200/70">
                  {(
                    [
                      ['all', 'All Time'],
                      ['today', 'Today'],
                      ['last7', 'Last 7 Days'],
                      ['month', 'This Month'],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => applyDatePreset(key)}
                      className={`px-2.5 py-1.5 text-xs rounded-md whitespace-nowrap transition-colors ${
                        datePreset === key
                          ? 'bg-white text-slate-900 font-bold border border-slate-200 shadow-xs'
                          : 'text-slate-600 font-medium hover:text-slate-900'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                  <button
                    ref={customDateBtnRef}
                    type="button"
                    onClick={() => applyDatePreset('custom')}
                    className={`px-2.5 py-1.5 text-xs rounded-md whitespace-nowrap inline-flex items-center gap-1.5 transition-colors ${
                      !['all', 'today', 'last7', 'month'].includes(datePreset)
                        ? 'bg-white text-slate-900 font-bold border border-slate-200 shadow-xs'
                        : 'text-slate-600 font-medium hover:text-slate-900'
                    }`}
                  >
                    <Calendar className="w-3.5 h-3.5 text-[#9A6B16]" />
                    {datePreset === 'yesterday'
                      ? 'Yesterday'
                      : datePreset === 'last30'
                      ? 'Last 30 Days'
                      : datePreset === 'last90'
                      ? 'Last 90 Days'
                      : datePreset === 'lastMonth'
                      ? 'Last Month'
                      : datePreset === 'custom' && (dateFrom || dateTo)
                      ? formatRangeLabel(dateFrom, dateTo, 'Custom')
                      : 'Custom'}
                  </button>
                </div>

                <DateRangePickerPopover
                  open={showCustomPicker}
                  onClose={() => setShowCustomPicker(false)}
                  anchorRef={customDateBtnRef}
                  fromDate={dateFrom}
                  toDate={dateTo}
                  activePreset={datePreset}
                  allowAllTime
                  preferredAlign="right"
                  onApply={(from, to, nextPreset) => {
                    setDatePreset(nextPreset);
                    setDateFrom(from);
                    setDateTo(to);
                  }}
                />

                <button
                  type="button"
                  onClick={() => setShowFilters((v) => !v)}
                  aria-expanded={showFilters}
                  className={`px-3 py-2 text-xs font-semibold rounded-lg border flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-all active:scale-[0.98] ${
                    showFilters || activeFilterCount > 0
                      ? 'border-slate-900 bg-slate-900 text-white shadow-xs'
                      : 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50'
                  }`}
                >
                  <Filter className="w-3.5 h-3.5" />
                  Filters{activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}
                </button>
              </div>
            </div>

            {/* Collapsible Segregation Filters Panel */}
            <AnimatePresence initial={false}>
              {showFilters && (
                <motion.div
                  initial={{ opacity: 0, y: -6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4 }}
                  transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
                  className="pt-3 border-t border-slate-200 space-y-2.5"
                >
                  <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 lg:grid-cols-7 gap-2.5">
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">From Date (Given)</label>
                      <SingleDateInput
                        value={dateFrom}
                        allowClear
                        placeholder="dd/mm/yyyy"
                        onChange={(val) => {
                          setDatePreset(val || dateTo ? 'custom' : 'all');
                          setDateFrom(val);
                        }}
                      />
                    </div>

                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">To Date (Given)</label>
                      <SingleDateInput
                        value={dateTo}
                        allowClear
                        placeholder="dd/mm/yyyy"
                        onChange={(val) => {
                          setDatePreset(dateFrom || val ? 'custom' : 'all');
                          setDateTo(val);
                        }}
                      />
                    </div>

                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">WO Status</label>
                      <select
                        value={statusFilter}
                        onChange={(e) => setStatusFilter(e.target.value)}
                        className="w-full text-xs border border-slate-300 rounded-lg px-2.5 py-1.5 bg-white font-medium"
                      >
                        <option value="All">All Statuses</option>
                        <option value="Draft">Draft</option>
                        <option value="Sent">Sent</option>
                        <option value="In Progress">In Progress</option>
                        <option value="Partly Received">Partly Received</option>
                        <option value="Completed">Completed</option>
                      </select>
                    </div>

                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">Category</label>
                      <select
                        value={category}
                        onChange={(e) => setCategory(e.target.value)}
                        className="w-full text-xs border border-slate-300 rounded-lg px-2.5 py-1.5 bg-white font-medium"
                      >
                        <option value="">All Categories</option>
                        {categories.map((c) => (
                          <option key={c} value={c}>
                            {c}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">Size</label>
                      <select
                        value={size}
                        onChange={(e) => setSize(e.target.value)}
                        className="w-full text-xs border border-slate-300 rounded-lg px-2.5 py-1.5 bg-white font-medium"
                      >
                        <option value="">All Sizes</option>
                        {sizes.map((s) => (
                          <option key={s} value={s}>
                            {s}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">Finish</label>
                      <select
                        value={finish}
                        onChange={(e) => setFinish(e.target.value)}
                        className="w-full text-xs border border-slate-300 rounded-lg px-2.5 py-1.5 bg-white font-medium"
                      >
                        <option value="">All Finishes</option>
                        {finishes.map((f) => (
                          <option key={f} value={f}>
                            {f}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">Search Design / WO / Client</label>
                      <div className="relative">
                        <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                        <input
                          type="text"
                          value={search}
                          onChange={(e) => setSearch(e.target.value)}
                          placeholder="WO#, code, client..."
                          className="w-full pl-7.5 pr-2 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
                        />
                      </div>
                    </div>
                  </div>

                  {hasActiveFilters && (
                    <div className="flex justify-end">
                      <button
                        type="button"
                        onClick={clearFilters}
                        className="text-xs font-semibold text-slate-600 hover:text-slate-900 flex items-center gap-1"
                      >
                        <RotateCcw className="w-3 h-3" />
                        Clear filters
                      </button>
                    </div>
                  )}
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          {/* KPI Summary Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
            <div className="surface-card p-3.5 hover:-translate-y-0.5 hover:shadow-md transition-all">
              <div className="text-xs font-medium text-slate-500">Work Orders</div>
              <div className="text-2xl font-extrabold font-mono tabular-nums text-slate-900 mt-1">{totals.woCount}</div>
              <div className="text-[11px] font-medium text-slate-500 tabular-nums">{totals.openWoCount} open</div>
            </div>
            <div className="surface-card p-3.5 hover:-translate-y-0.5 hover:shadow-md transition-all">
              <div className="text-xs font-medium text-slate-500">Total Ordered</div>
              <div className="text-2xl font-extrabold font-mono tabular-nums text-slate-900 mt-1">{totals.ordered}</div>
              <div className="text-[11px] font-medium text-slate-500">pcs assigned</div>
            </div>
            <div className="surface-card p-3.5 hover:-translate-y-0.5 hover:shadow-md transition-all">
              <div className="text-xs font-medium text-slate-500">Currently in WIP</div>
              <div className="text-2xl font-extrabold font-mono tabular-nums text-[#9A6B16] mt-1">{totals.wip}</div>
              <div className="text-[11px] font-medium text-slate-500">in production</div>
            </div>
            <div className="surface-card p-3.5 hover:-translate-y-0.5 hover:shadow-md transition-all">
              <div className="text-xs font-medium text-slate-500">Received / Accepted</div>
              <div className="text-2xl font-extrabold font-mono tabular-nums text-emerald-700 mt-1">{totals.received}</div>
              <div className="text-[11px] font-medium text-slate-500 tabular-nums">{totals.fulfillmentPct}% fulfilled</div>
            </div>
            <div className="surface-card p-3.5 hover:-translate-y-0.5 hover:shadow-md transition-all">
              <div className="text-xs font-medium text-slate-500">Pending Balance</div>
              <div className="text-2xl font-extrabold font-mono tabular-nums text-slate-900 mt-1">{totals.pending}</div>
              <div className="w-full h-1.5 bg-slate-200 rounded-full overflow-hidden mt-2">
                <div className="h-full bg-emerald-600 transition-all duration-300" style={{ width: `${totals.fulfillmentPct}%` }} />
              </div>
            </div>
          </div>

          {error && <div className="p-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-xl">{error}</div>}

          {/* Consolidated vs Individual View Switcher */}
          <div className="surface-card p-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg">
              <button
                type="button"
                onClick={() => setViewTab('consolidated')}
                className={`px-3 py-1.5 text-xs font-semibold rounded-md flex items-center gap-1.5 whitespace-nowrap ${
                  viewTab === 'consolidated'
                    ? 'bg-slate-900 text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Layers className="w-3.5 h-3.5" />
                Consolidated Summary ({consolidatedGroups.length})
              </button>
              <button
                type="button"
                onClick={() => setViewTab('work-orders')}
                className={`px-3 py-1.5 text-xs font-semibold rounded-md flex items-center gap-1.5 whitespace-nowrap ${
                  viewTab === 'work-orders'
                    ? 'bg-slate-900 text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <ListChecks className="w-3.5 h-3.5" />
                Individual Work Orders ({workOrderGroups.length})
              </button>
              <button
                type="button"
                onClick={() => setViewTab('lines')}
                className={`px-3 py-1.5 text-xs font-semibold rounded-md flex items-center gap-1.5 whitespace-nowrap ${
                  viewTab === 'lines'
                    ? 'bg-slate-900 text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <LayoutList className="w-3.5 h-3.5" />
                All Line Items ({filteredRows.length})
              </button>
            </div>

            {viewTab === 'consolidated' && (
              <div className="flex items-center gap-1.5 text-xs">
                <span className="text-neutral-500">Group by:</span>
                <div className="flex items-center gap-1 p-0.5 bg-neutral-100 rounded">
                  <button
                    type="button"
                    onClick={() => setGroupBy('design')}
                    className={`px-2.5 py-1 rounded text-xs font-medium ${
                      groupBy === 'design' ? 'bg-white text-neutral-900 border border-neutral-200' : 'text-neutral-600'
                    }`}
                  >
                    Design
                  </button>
                  <button
                    type="button"
                    onClick={() => setGroupBy('sku')}
                    className={`px-2.5 py-1 rounded text-xs font-medium ${
                      groupBy === 'sku' ? 'bg-white text-neutral-900 border border-neutral-200' : 'text-neutral-600'
                    }`}
                  >
                    SKU / Size
                  </button>
                </div>
              </div>
            )}

            {viewTab === 'work-orders' && workOrderGroups.length > 0 && (
              <div className="flex items-center gap-2 text-xs">
                <button
                  type="button"
                  onClick={() => setExpandedWos(new Set(workOrderGroups.map((w) => w.wo_id)))}
                  className="text-neutral-700 hover:text-neutral-900 underline"
                >
                  Expand All
                </button>
                <span className="text-neutral-300">|</span>
                <button
                  type="button"
                  onClick={() => setExpandedWos(new Set())}
                  className="text-neutral-700 hover:text-neutral-900 underline"
                >
                  Collapse All
                </button>
              </div>
            )}
          </div>

          {/* VIEW 1: CONSOLIDATED SUMMARY */}
          {viewTab === 'consolidated' && (
            <div className="table-shell animate-fade-up">
              <div className="overflow-x-auto">
                <table className="w-full text-sm border-collapse">
                  <thead>
                    <tr className="bg-slate-900 text-white text-left">
                      <th className="py-2.5 px-3 w-8" />
                      <th className="py-2.5 px-3 font-semibold">Photo</th>
                      <th className="py-2.5 px-3 font-semibold">
                        {groupBy === 'design' ? 'Design' : 'Design / SKU'}
                      </th>
                      <th className="py-2.5 px-3 font-semibold">Details</th>
                      <th className="py-2.5 px-3 font-semibold">Work Orders</th>
                      <th className="py-2.5 px-3 font-semibold text-right">Ordered</th>
                      <th className="py-2.5 px-3 font-semibold text-right">In WIP</th>
                      <th className="py-2.5 px-3 font-semibold text-right">Received</th>
                      <th className="py-2.5 px-3 font-semibold text-right">Pending</th>
                      <th className="py-2.5 px-3 font-semibold w-28">Progress</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-neutral-200">
                    {loading ? (
                      <tr>
                        <td colSpan={10} className="py-8 text-center text-neutral-500">
                          Loading consolidated ledger...
                        </td>
                      </tr>
                    ) : consolidatedGroups.length === 0 ? (
                      <tr>
                        <td colSpan={10} className="py-8 text-center text-neutral-500">
                          No orders found for {activeMfgName} matching the selected filters.
                        </td>
                      </tr>
                    ) : (
                      consolidatedGroups.map((g) => {
                        const isExp = expandedConsolidated.has(g.key);
                        const pct = g.ordered > 0 ? Math.min(100, Math.round((g.received / g.ordered) * 100)) : 0;
                        const woList = Array.from(g.woNumbers);
                        return (
                          <Fragment key={g.key}>
                            <tr
                              className="hover:bg-neutral-50 cursor-pointer"
                              onClick={() => toggleConsolidatedExpand(g.key)}
                            >
                              <td className="py-2.5 px-3 text-neutral-500">
                                {isExp ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                              </td>
                              <td className="py-2 px-3 w-16" onClick={(e) => e.stopPropagation()}>
                                <ProductImage src={g.photo_url} alt={g.design_code} sizeClass="w-12 h-12" zoomable />
                              </td>
                              <td className="py-2.5 px-3">
                                <div className="font-semibold text-neutral-900">
                                  <span className="font-mono text-[#926314] mr-1.5">{g.design_code}</span>
                                  {g.design_name}
                                </div>
                                {groupBy === 'sku' && (
                                  <div className="text-xs font-mono text-neutral-500">{g.skuLabel}</div>
                                )}
                              </td>
                              <td className="py-2.5 px-3 text-xs text-neutral-600">
                                {groupBy === 'design' ? (
                                  <span>
                                    {g.category} · {new Set(g.lines.map((l) => l.sku)).size} variation(s)
                                  </span>
                                ) : (
                                  <span>{g.specsLabel}</span>
                                )}
                                {g.lastDate && (
                                  <div className="text-[11px] text-neutral-400 mt-0.5 font-mono">
                                    Last: {g.lastDate}
                                  </div>
                                )}
                              </td>
                              <td className="py-2.5 px-3 text-xs text-neutral-700">
                                <div className="font-medium tabular-nums">{woList.length} WO(s)</div>
                                <div className="text-[11px] font-mono text-neutral-500 truncate max-w-[180px]">
                                  {woList.join(', ')}
                                </div>
                              </td>
                              <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-neutral-900">
                                {g.ordered}
                              </td>
                              <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-amber-700">
                                {g.wip}
                              </td>
                              <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-emerald-700">
                                {g.received}
                              </td>
                              <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-neutral-900">
                                {g.pending}
                              </td>
                              <td className="py-2.5 px-3">
                                <div className="flex items-center gap-2">
                                  <div className="flex-1 h-1.5 bg-neutral-200 rounded overflow-hidden">
                                    <div className="h-full bg-emerald-600" style={{ width: `${pct}%` }} />
                                  </div>
                                  <span className="text-[11px] font-mono text-neutral-500 tabular-nums">{pct}%</span>
                                </div>
                              </td>
                            </tr>

                            {isExp && (
                              <tr className="bg-neutral-50">
                                <td colSpan={10} className="px-6 py-3">
                                  <div className="text-xs font-semibold text-neutral-700 mb-2">
                                    Individual Work Order Batches for {g.design_code}
                                  </div>
                                  <table className="w-full text-xs border border-neutral-200 bg-white">
                                    <thead>
                                      <tr className="bg-neutral-100 text-neutral-700 text-left">
                                        <th className="py-1.5 px-2.5 font-medium">WO No</th>
                                        {selectedMfgId === 0 && <th className="py-1.5 px-2.5 font-medium">Vendor</th>}
                                        <th className="py-1.5 px-2.5 font-medium">Date Given</th>
                                        <th className="py-1.5 px-2.5 font-medium">SKU / Specs</th>
                                        <th className="py-1.5 px-2.5 font-medium text-right">Ordered</th>
                                        <th className="py-1.5 px-2.5 font-medium text-right">In WIP</th>
                                        <th className="py-1.5 px-2.5 font-medium text-right">Received</th>
                                        <th className="py-1.5 px-2.5 font-medium text-right">Pending</th>
                                        <th className="py-1.5 px-2.5 font-medium">Linked Clients</th>
                                        <th className="py-1.5 px-2.5 font-medium">Status</th>
                                      </tr>
                                    </thead>
                                    <tbody className="divide-y divide-neutral-200">
                                      {g.lines.map((l) => (
                                        <tr key={l.wo_line_id}>
                                          <td className="py-1.5 px-2.5 font-mono font-semibold text-neutral-900">
                                            {l.wo_number}
                                          </td>
                                          {selectedMfgId === 0 && (
                                            <td className="py-1.5 px-2.5 text-neutral-700">{l.manufacturer_name}</td>
                                          )}
                                          <td className="py-1.5 px-2.5 font-mono text-neutral-600">
                                            {l.sent_date || `${l.created_date} (Draft)`}
                                          </td>
                                          <td className="py-1.5 px-2.5 text-neutral-700">
                                            <span className="font-mono text-neutral-900">{l.sku}</span> · {l.size} ·{' '}
                                            {l.finish}
                                            {l.karat ? ` · ${l.karat}` : ''}
                                          </td>
                                          <td className="py-1.5 px-2.5 text-right font-mono tabular-nums font-medium">
                                            {l.qty_to_vendor}
                                          </td>
                                          <td className="py-1.5 px-2.5 text-right font-mono tabular-nums text-amber-700">
                                            {l.qty_wip}
                                          </td>
                                          <td className="py-1.5 px-2.5 text-right font-mono tabular-nums text-emerald-700">
                                            {l.qty_accepted}
                                          </td>
                                          <td className="py-1.5 px-2.5 text-right font-mono tabular-nums font-semibold">
                                            {l.qty_pending}
                                          </td>
                                          <td className="py-1.5 px-2.5 text-neutral-600">
                                            {l.clients.length > 0
                                              ? l.clients.map((c) => `${c.client_name} (${c.qty_linked})`).join(', ')
                                              : l.qty_extra_moq > 0
                                              ? `Stock / MOQ (${l.qty_extra_moq})`
                                              : 'Stock'}
                                          </td>
                                          <td className="py-1.5 px-2.5">
                                            <span className={l.is_late ? 'text-red-700 font-semibold' : 'text-neutral-700'}>
                                              {l.wo_status}
                                              {l.is_late ? ' · Late' : ''}
                                            </span>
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
          )}

          {/* VIEW 2: INDIVIDUAL WORK ORDERS (ALAG ALAG) */}
          {viewTab === 'work-orders' && (
            <div className="space-y-3 animate-fade-up">
              {loading ? (
                <div className="surface-card p-8 text-center text-sm text-slate-500">
                  Loading work orders...
                </div>
              ) : workOrderGroups.length === 0 ? (
                <div className="surface-card p-8 text-center text-sm text-slate-500">
                  No individual work orders found for {activeMfgName} matching the selected filters.
                </div>
              ) : (
                workOrderGroups.map((wo) => {
                  const isExp = expandedWos.has(wo.wo_id);
                  const pct = wo.ordered > 0 ? Math.min(100, Math.round((wo.received / wo.ordered) * 100)) : 0;
                  return (
                    <div key={wo.wo_id} className="table-shell">
                      <button
                        type="button"
                        onClick={() => toggleWoExpand(wo.wo_id)}
                        className="w-full px-4 py-3 flex flex-wrap items-center justify-between gap-3 hover:bg-slate-50/80 text-left"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          {isExp ? (
                            <ChevronDown className="w-4 h-4 text-neutral-500 shrink-0" />
                          ) : (
                            <ChevronRight className="w-4 h-4 text-neutral-500 shrink-0" />
                          )}
                          <div>
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-mono text-sm font-bold text-neutral-900">{wo.wo_number}</span>
                              {wo.wo_revision > 1 && (
                                <span className="text-xs font-medium text-red-700">Rev {wo.wo_revision}</span>
                              )}
                              {selectedMfgId === 0 && (
                                <span className="text-xs text-neutral-600">· {wo.manufacturer_name}</span>
                              )}
                              <span
                                className={`text-xs font-medium ${
                                  wo.is_late ? 'text-red-700' : 'text-neutral-700'
                                }`}
                              >
                                · {wo.wo_status}
                                {wo.is_late ? ' (Late)' : ''}
                              </span>
                            </div>
                            <div className="text-xs text-neutral-500 mt-0.5 tabular-nums">
                              {wo.sent_date ? `Given: ${wo.sent_date}` : `Created (Draft): ${wo.created_date}`}
                              {wo.expected_date ? ` · Expected: ${wo.expected_date}` : ''}
                              {` · ${wo.lines.length} line item(s)`}
                            </div>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-5 text-xs tabular-nums">
                          <div className="text-right">
                            <div className="text-[11px] text-neutral-500">Ordered</div>
                            <div className="font-mono font-semibold text-neutral-900">{wo.ordered}</div>
                          </div>
                          <div className="text-right">
                            <div className="text-[11px] text-neutral-500">In WIP</div>
                            <div className="font-mono font-semibold text-amber-700">{wo.wip}</div>
                          </div>
                          <div className="text-right">
                            <div className="text-[11px] text-neutral-500">Received</div>
                            <div className="font-mono font-semibold text-emerald-700">{wo.received}</div>
                          </div>
                          <div className="text-right">
                            <div className="text-[11px] text-neutral-500">Pending</div>
                            <div className="font-mono font-semibold text-neutral-900">{wo.pending}</div>
                          </div>
                          <div className="w-24 hidden sm:block">
                            <div className="h-1.5 bg-neutral-200 rounded overflow-hidden">
                              <div className="h-full bg-emerald-600" style={{ width: `${pct}%` }} />
                            </div>
                            <div className="text-[11px] font-mono text-neutral-500 text-right mt-0.5">{pct}%</div>
                          </div>
                        </div>
                      </button>

                      {isExp && (
                        <div className="border-t border-neutral-200 overflow-x-auto">
                          {wo.wo_notes && (
                            <div className="px-4 py-2 bg-neutral-50 border-b border-neutral-200 text-xs text-neutral-600">
                              WO Notes: {wo.wo_notes}
                            </div>
                          )}
                          <table className="w-full text-xs border-collapse">
                            <thead>
                              <tr className="bg-neutral-100 text-neutral-700 text-left">
                                <th className="py-2 px-3 font-medium">Photo</th>
                                <th className="py-2 px-3 font-medium">Design / SKU</th>
                                <th className="py-2 px-3 font-medium">Specs</th>
                                <th className="py-2 px-3 font-medium text-right">Client Demand</th>
                                <th className="py-2 px-3 font-medium text-right">Extra MOQ</th>
                                <th className="py-2 px-3 font-medium text-right">Ordered</th>
                                <th className="py-2 px-3 font-medium text-right">In WIP</th>
                                <th className="py-2 px-3 font-medium text-right">Received</th>
                                <th className="py-2 px-3 font-medium text-right">Pending</th>
                                <th className="py-2 px-3 font-medium">For Clients</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-neutral-200">
                              {wo.lines.map((l) => (
                                <tr key={l.wo_line_id} className="hover:bg-neutral-50">
                                  <td className="py-2 px-3 w-14">
                                    <ProductImage src={l.photo_url} alt={l.design_code} sizeClass="w-11 h-11" zoomable />
                                  </td>
                                  <td className="py-2 px-3">
                                    <div className="font-semibold text-neutral-900">
                                      <span className="font-mono text-[#926314] mr-1.5">{l.design_code}</span>
                                      {l.design_name}
                                    </div>
                                    <div className="font-mono text-neutral-500">{l.sku}</div>
                                  </td>
                                  <td className="py-2 px-3 text-neutral-700">
                                    <div>
                                      {l.category} · {l.size}
                                    </div>
                                    <div className="text-neutral-500">
                                      {l.finish}
                                      {l.karat ? ` · ${l.karat}` : ''}
                                    </div>
                                  </td>
                                  <td className="py-2 px-3 text-right font-mono tabular-nums text-neutral-700">
                                    {l.qty_demand}
                                  </td>
                                  <td className="py-2 px-3 text-right font-mono tabular-nums text-neutral-500">
                                    {l.qty_extra_moq}
                                  </td>
                                  <td className="py-2 px-3 text-right font-mono tabular-nums font-semibold text-neutral-900">
                                    {l.qty_to_vendor}
                                  </td>
                                  <td className="py-2 px-3 text-right font-mono tabular-nums font-semibold text-amber-700">
                                    {l.qty_wip}
                                  </td>
                                  <td className="py-2 px-3 text-right font-mono tabular-nums font-semibold text-emerald-700">
                                    {l.qty_accepted}
                                  </td>
                                  <td className="py-2 px-3 text-right font-mono tabular-nums font-semibold text-neutral-900">
                                    {l.qty_pending}
                                  </td>
                                  <td className="py-2 px-3 text-neutral-600">
                                    {l.clients.length > 0
                                      ? l.clients.map((c) => `${c.client_name} (${c.qty_linked})`).join(', ')
                                      : 'Buffer / Free Stock'}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          )}

          {/* VIEW 3: ALL LINE ITEMS (FLAT LEDGER) */}
          {viewTab === 'lines' && (
            <div className="table-shell animate-fade-up">
              <div className="overflow-x-auto">
                <table className="w-full text-sm border-collapse">
                  <thead>
                    <tr className="bg-slate-900 text-white text-left">
                      <th className="py-2.5 px-3 font-semibold">WO No</th>
                      {selectedMfgId === 0 && <th className="py-2.5 px-3 font-semibold">Vendor</th>}
                      <th className="py-2.5 px-3 font-semibold">Date Given</th>
                      <th className="py-2.5 px-3 font-semibold">Photo</th>
                      <th className="py-2.5 px-3 font-semibold">Design / SKU</th>
                      <th className="py-2.5 px-3 font-semibold">Specs</th>
                      <th className="py-2.5 px-3 font-semibold text-right">Ordered</th>
                      <th className="py-2.5 px-3 font-semibold text-right">In WIP</th>
                      <th className="py-2.5 px-3 font-semibold text-right">Received</th>
                      <th className="py-2.5 px-3 font-semibold text-right">Pending</th>
                      <th className="py-2.5 px-3 font-semibold">WO Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-neutral-200">
                    {loading ? (
                      <tr>
                        <td colSpan={selectedMfgId === 0 ? 11 : 10} className="py-8 text-center text-neutral-500">
                          Loading ledger...
                        </td>
                      </tr>
                    ) : filteredRows.length === 0 ? (
                      <tr>
                        <td colSpan={selectedMfgId === 0 ? 11 : 10} className="py-8 text-center text-neutral-500">
                          No work order ledger entries found for selected filters.
                        </td>
                      </tr>
                    ) : (
                      filteredRows.map((r) => (
                        <tr key={r.wo_line_id} className="hover:bg-neutral-50">
                          <td className="py-2.5 px-3 font-mono font-semibold text-neutral-900 whitespace-nowrap">
                            {r.wo_number}
                          </td>
                          {selectedMfgId === 0 && (
                            <td className="py-2.5 px-3 font-medium text-neutral-800">{r.manufacturer_name}</td>
                          )}
                          <td className="py-2.5 px-3 font-mono text-xs text-neutral-600 whitespace-nowrap">
                            {r.sent_date || `${r.created_date} (Draft)`}
                          </td>
                          <td className="py-2 px-3 w-14">
                            <ProductImage src={r.photo_url} alt={r.design_code} sizeClass="w-11 h-11" zoomable />
                          </td>
                          <td className="py-2.5 px-3">
                            <div className="font-semibold text-neutral-900">
                              <span className="font-mono text-[#926314] mr-1.5">{r.design_code}</span>
                              {r.design_name}
                            </div>
                            <div className="text-xs font-mono text-neutral-500">{r.sku}</div>
                          </td>
                          <td className="py-2.5 px-3 text-xs text-neutral-700">
                            <div>
                              {r.category} · {r.size}
                            </div>
                            <div className="text-neutral-500">
                              {r.finish} {r.karat ? `· ${r.karat}` : ''}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums font-medium text-neutral-900">
                            {r.qty_to_vendor}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-amber-700">
                            {r.qty_wip}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-emerald-700">
                            {r.qty_accepted}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-neutral-900">
                            {r.qty_pending}
                          </td>
                          <td className="py-2.5 px-3 text-xs">
                            <span className={r.is_late ? 'text-red-700 font-semibold' : 'font-medium text-neutral-800'}>
                              {r.wo_status}
                              {r.is_late ? ' · Late' : ''}
                            </span>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
