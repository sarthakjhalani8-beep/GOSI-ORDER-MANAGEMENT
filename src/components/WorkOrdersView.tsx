import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Calendar,
  Check,
  ChevronDown,
  ChevronRight,
  FileDown,
  FileSpreadsheet,
  FileUp,
  Filter,
  Layers,
  PackageCheck,
  Plus,
  Search,
  Send,
  Trash2,
  X,
} from 'lucide-react';
import { apiFetch, downloadAuthFile } from '../api';
import type { AssignPoolLine, ManufacturerItem, WorkOrderItem, WorkOrderLineItem } from '../types';
import { generateWorkOrderPdf } from '../utils/pdfGenerator';
import { useFirebase } from './FirebaseContext';
import {
  DateRangePickerPopover,
  SingleDateInput,
  computePresetDates,
  formatRangeLabel,
  getTodayIso,
  type QuickDatePreset,
} from './DatePickers';
import { DispatchImportModal } from './DispatchImportModal';
import {
  JEWELLERY_PRODUCTION_STAGES,
  ManualWipModal,
  WO_WORKFLOW_STATUSES,
} from './ManualWipModal';
import { NumericInput } from './NumericInput';
import { ProductImage } from './ProductImage';
import { DistributeModal, ReceiveGoodsModal } from './ReceiveAndDistributeModal';
import { WipPdfUploadModal } from './WipPdfUploadModal';

interface WorkOrdersViewProps {
  canAssign: boolean;
  canReceive: boolean;
  canShortClose: boolean;
  initialFilter?: string;
  assignDesignIds: number[] | null;
  onClearAssignIds: () => void;
}

type ViewMode = 'individual' | 'vendor' | 'design' | 'client';
type DateBasis = 'assign' | 'expected' | 'wipPlan';
type ConditionFilter = 'all' | 'has_wip' | 'no_wip' | 'pending_only' | 'late_only' | 'undistributed';
type SortOption = 'newest' | 'oldest' | 'pending_desc' | 'wip_desc' | 'wo_asc';

const WO_TABS = ['All', 'Draft', 'Sent', 'In Progress', 'Partly Received', 'Late', 'Completed'] as const;

interface InlineLineDraft {
  qtyWip: number;
  wipStage: string;
  wipPlanDate: string;
  notes: string;
}

function summarizeStages(lines: WorkOrderLineItem[]): string {
  const counts = new Map<string, number>();
  for (const l of lines) {
    const st = l.wipStage?.trim();
    if (!st || st === 'Not Started') continue;
    counts.set(st, (counts.get(st) || 0) + (l.qtyWip > 0 ? l.qtyWip : l.qtyPending || l.qtyToVendor));
  }
  if (counts.size === 0) return '';
  return Array.from(counts.entries())
    .map(([stage, qty]) => `${stage} (${qty})`)
    .join(' · ');
}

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

  // View & Data Moulding state
  const [viewMode, setViewMode] = useState<ViewMode>('individual');
  const [activeTab, setActiveTab] = useState<string>(
    initialFilter && (WO_TABS as readonly string[]).includes(initialFilter)
      ? initialFilter
      : 'All'
  );
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [expandedVendorKey, setExpandedVendorKey] = useState<string | null>(null);
  const [expandedClientKey, setExpandedClientKey] = useState<string | null>(null);

  // Search & Multi-Condition Filter state
  const [searchQuery, setSearchQuery] = useState('');
  const [showFiltersDrawer, setShowFiltersDrawer] = useState(false);
  const [datePreset, setDatePreset] = useState<QuickDatePreset>('all');
  const [dateBasis, setDateBasis] = useState<DateBasis>('assign');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [showCustomPicker, setShowCustomPicker] = useState(false);
  const customDateBtnRef = useRef<HTMLButtonElement | null>(null);
  const [filterManufacturer, setFilterManufacturer] = useState<string>('all');
  const [filterCategory, setFilterCategory] = useState<string>('all');
  const [filterFinish, setFilterFinish] = useState<string>('all');
  const [filterSize, setFilterSize] = useState<string>('all');
  const [filterStage, setFilterStage] = useState<string>('all');
  const [filterCondition, setFilterCondition] = useState<ConditionFilter>('all');
  const [sortBy, setSortBy] = useState<SortOption>('newest');
  const [showExpectedDate, setShowExpectedDate] = useState(false);

  // Inline WIP & Stage Edit Drafts keyed by woLineId
  const [inlineDrafts, setInlineDrafts] = useState<Record<number, InlineLineDraft>>({});
  const [savingInlineLineId, setSavingInlineLineId] = useState<number | null>(null);
  const [savingInlineWoId, setSavingInlineWoId] = useState<number | null>(null);

  // Manual WIP & Stage Quick Modal
  const [manualWipTarget, setManualWipTarget] = useState<{ open: boolean; wo: WorkOrderItem | null }>({
    open: false,
    wo: null,
  });

  // Step 4 Assign Wizard state
  const [showAssign, setShowAssign] = useState(false);
  const [manufacturers, setManufacturers] = useState<ManufacturerItem[]>([]);
  const [pool, setPool] = useState<AssignPoolLine[]>([]);
  const [mfgId, setMfgId] = useState<number>(0);
  const [assignDate, setAssignDate] = useState(() => getTodayIso());
  const [woNotes, setWoNotes] = useState('');
  const [showReviewStockMoq, setShowReviewStockMoq] = useState(false);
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

  const { deleteWorkOrderFromFirestore } = useFirebase();
  const [deleteWoTarget, setDeleteWoTarget] = useState<WorkOrderItem | null>(null);
  const [deletingWo, setDeletingWo] = useState(false);

  // Step 7 & 8 Modals
  const [receiveWo, setReceiveWo] = useState<WorkOrderItem | null>(null);
  const [distQueue, setDistQueue] = useState<Array<{ variationId: number; woId?: number }>>([]);
  const [showWipModal, setShowWipModal] = useState(false);
  const [showDispatchModal, setShowDispatchModal] = useState(false);
  const [initialWipFile, setInitialWipFile] = useState<File | null>(null);
  const [wipBanner, setWipBanner] = useState('');
  const wipFileInputRef = useRef<HTMLInputElement | null>(null);

  const canEditWip = canAssign || canReceive;

  async function loadWorkOrders() {
    setLoading(true);
    setError('');
    try {
      const res = await apiFetch<{ workOrders: WorkOrderItem[] }>('/api/work-orders');
      setWorkOrders(res.workOrders);
      setInlineDrafts({});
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
    if (initialFilter && (WO_TABS as readonly string[]).includes(initialFilter)) {
      setActiveTab(initialFilter);
    } else if (initialFilter === 'Open') {
      setActiveTab('All');
    }
  }, [initialFilter]);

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

  function clearAllFilters() {
    setActiveTab('All');
    setSearchQuery('');
    applyDatePreset('all');
    setDateBasis('assign');
    setFilterManufacturer('all');
    setFilterCategory('all');
    setFilterFinish('all');
    setFilterSize('all');
    setFilterStage('all');
    setFilterCondition('all');
    setSortBy('newest');
  }

  // Unique dropdown filter options extracted from loaded work orders
  const filterOptions = useMemo(() => {
    const mfgs = new Set<string>();
    const categories = new Set<string>();
    const finishes = new Set<string>();
    const sizes = new Set<string>();
    const stages = new Set<string>(JEWELLERY_PRODUCTION_STAGES);

    for (const wo of workOrders) {
      if (wo.manufacturerName) mfgs.add(wo.manufacturerName);
      for (const l of wo.lines) {
        if (l.category) categories.add(l.category);
        if (l.finish) finishes.add(l.finish);
        if (l.size) sizes.add(l.size);
        if (l.wipStage?.trim()) stages.add(l.wipStage.trim());
      }
    }

    return {
      manufacturers: Array.from(mfgs).sort(),
      categories: Array.from(categories).sort(),
      finishes: Array.from(finishes).sort(),
      sizes: Array.from(sizes).sort(),
      stages: Array.from(stages),
    };
  }, [workOrders]);

  const activeFilterCount = useMemo(() => {
    let n = 0;
    if (datePreset !== 'all') n += 1;
    if (filterManufacturer !== 'all') n += 1;
    if (filterCategory !== 'all') n += 1;
    if (filterFinish !== 'all') n += 1;
    if (filterSize !== 'all') n += 1;
    if (filterStage !== 'all') n += 1;
    if (filterCondition !== 'all') n += 1;
    return n;
  }, [
    datePreset,
    filterManufacturer,
    filterCategory,
    filterFinish,
    filterSize,
    filterStage,
    filterCondition,
  ]);

  const hasLineLevelFilters =
    filterCategory !== 'all' ||
    filterFinish !== 'all' ||
    filterSize !== 'all' ||
    filterStage !== 'all';

  // Status tab counts (after non-tab filters so tabs always reflect active slice)
  const { filteredWos, statusCounts } = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();

    const matchesLine = (wo: WorkOrderItem, l: WorkOrderLineItem): boolean => {
      if (filterCategory !== 'all' && (l.category || 'Jewelry') !== filterCategory) return false;
      if (filterFinish !== 'all' && l.finish !== filterFinish) return false;
      if (filterSize !== 'all' && l.size !== filterSize) return false;
      if (filterStage !== 'all') {
        const st = l.wipStage?.trim() || 'Not Started';
        if (filterStage === '__none__' && st !== 'Not Started') return false;
        if (filterStage !== '__none__' && st !== filterStage) return false;
      }
      if (dateBasis === 'wipPlan' && (dateFrom || dateTo)) {
        const pd = l.wipPlanDate || '';
        if (!pd) return false;
        if (dateFrom && pd < dateFrom) return false;
        if (dateTo && pd > dateTo) return false;
      }
      return true;
    };

    const matchesSearch = (wo: WorkOrderItem, matchingLines: WorkOrderLineItem[]): boolean => {
      if (!q) return true;
      if (wo.woNumber.toLowerCase().includes(q)) return true;
      if (wo.manufacturerName.toLowerCase().includes(q)) return true;
      if (wo.status.toLowerCase().includes(q)) return true;
      if (wo.notes.toLowerCase().includes(q)) return true;
      for (const l of matchingLines) {
        if (l.designCode.toLowerCase().includes(q)) return true;
        if (l.designName.toLowerCase().includes(q)) return true;
        if (l.sku.toLowerCase().includes(q)) return true;
        if (l.wipStage?.toLowerCase().includes(q)) return true;
        if (
          l.clients.some(
            (c) =>
              c.client_name.toLowerCase().includes(q) ||
              c.order_number.toLowerCase().includes(q)
          )
        ) {
          return true;
        }
      }
      return false;
    };

    const baseFiltered: Array<WorkOrderItem & { matchedLines: WorkOrderLineItem[] }> = [];

    for (const wo of workOrders) {
      if (filterManufacturer !== 'all' && wo.manufacturerName !== filterManufacturer) continue;

      if (dateBasis !== 'wipPlan' && (dateFrom || dateTo)) {
        const targetDate =
          dateBasis === 'expected'
            ? wo.expectedDate
            : wo.assignDate || wo.sentDate || wo.createdAt.slice(0, 10);
        if (!targetDate) continue;
        if (dateFrom && targetDate < dateFrom) continue;
        if (dateTo && targetDate > dateTo) continue;
      }

      if (filterCondition === 'has_wip' && wo.wipTotal <= 0) continue;
      if (filterCondition === 'no_wip' && wo.wipTotal > 0) continue;
      if (filterCondition === 'pending_only' && wo.pending <= 0) continue;
      if (filterCondition === 'late_only' && !wo.isLate) continue;
      if (filterCondition === 'undistributed' && wo.undistributed <= 0) continue;

      const matchedLines = wo.lines.filter((l) => matchesLine(wo, l));
      if (
        (hasLineLevelFilters || (dateBasis === 'wipPlan' && (dateFrom || dateTo))) &&
        matchedLines.length === 0
      ) {
        continue;
      }

      const linesForSearch = matchedLines.length > 0 ? matchedLines : wo.lines;
      if (!matchesSearch(wo, linesForSearch)) continue;

      baseFiltered.push({ ...wo, matchedLines });
    }

    const counts: Record<string, number> = {
      All: baseFiltered.length,
      Draft: 0,
      Sent: 0,
      'In Progress': 0,
      'Partly Received': 0,
      Late: 0,
      Completed: 0,
    };
    for (const w of baseFiltered) {
      if (w.status in counts) counts[w.status] += 1;
      if (w.isLate) counts.Late += 1;
    }

    const tabFiltered = baseFiltered.filter((w) => {
      if (activeTab === 'All') return true;
      if (activeTab === 'Late') return w.isLate;
      return w.status === activeTab;
    });

    const sorted = [...tabFiltered].sort((a, b) => {
      const da = a.assignDate || a.createdAt.slice(0, 10);
      const db = b.assignDate || b.createdAt.slice(0, 10);
      if (sortBy === 'newest') {
        return db.localeCompare(da) || b.id - a.id;
      }
      if (sortBy === 'oldest') {
        return da.localeCompare(db) || a.id - b.id;
      }
      if (sortBy === 'pending_desc') {
        return b.pending - a.pending || b.id - a.id;
      }
      if (sortBy === 'wip_desc') {
        return b.wipTotal - a.wipTotal || b.id - a.id;
      }
      return a.woNumber.localeCompare(b.woNumber);
    });

    return { filteredWos: sorted, statusCounts: counts };
  }, [
    workOrders,
    searchQuery,
    filterManufacturer,
    filterCategory,
    filterFinish,
    filterSize,
    filterStage,
    filterCondition,
    dateBasis,
    dateFrom,
    dateTo,
    activeTab,
    sortBy,
    hasLineLevelFilters,
  ]);

  // Consolidated Views Data
  const kpiSummary = useMemo(() => {
    let ordered = 0;
    let wip = 0;
    let accepted = 0;
    let pending = 0;
    let lateCount = 0;
    for (const w of filteredWos) {
      ordered += w.ordered;
      wip += w.wipTotal;
      accepted += w.accepted;
      pending += w.pending;
      if (w.isLate) lateCount += 1;
    }
    return {
      woCount: filteredWos.length,
      ordered,
      wip,
      accepted,
      pending,
      lateCount,
    };
  }, [filteredWos]);

  const byVendorGroups = useMemo(() => {
    const map = new Map<
      string,
      {
        manufacturerName: string;
        manufacturerId: number;
        wos: typeof filteredWos;
        ordered: number;
        wip: number;
        accepted: number;
        pending: number;
        lateCount: number;
        latestAssignDate: string;
        allLines: WorkOrderLineItem[];
      }
    >();

    for (const wo of filteredWos) {
      const key = `${wo.manufacturerId}:${wo.manufacturerName}`;
      let g = map.get(key);
      if (!g) {
        g = {
          manufacturerName: wo.manufacturerName,
          manufacturerId: wo.manufacturerId,
          wos: [],
          ordered: 0,
          wip: 0,
          accepted: 0,
          pending: 0,
          lateCount: 0,
          latestAssignDate: wo.assignDate || '',
          allLines: [],
        };
        map.set(key, g);
      }
      g.wos.push(wo);
      g.ordered += wo.ordered;
      g.wip += wo.wipTotal;
      g.accepted += wo.accepted;
      g.pending += wo.pending;
      if (wo.isLate) g.lateCount += 1;
      if ((wo.assignDate || '') > g.latestAssignDate) {
        g.latestAssignDate = wo.assignDate || '';
      }
      g.allLines.push(...wo.matchedLines);
    }

    return Array.from(map.values()).sort((a, b) => b.pending - a.pending || b.ordered - a.ordered);
  }, [filteredWos]);

  const byDesignRows = useMemo(() => {
    const map = new Map<
      number,
      {
        variationId: number;
        designCode: string;
        designName: string;
        category: string;
        sku: string;
        finish: string;
        size: string;
        karat: string;
        photoUrl: string;
        ordered: number;
        wip: number;
        accepted: number;
        pending: number;
        stages: Map<string, number>;
        woRefs: Array<{ wo: WorkOrderItem; qtyPending: number; qtyWip: number }>;
        clients: Set<string>;
      }
    >();

    for (const wo of filteredWos) {
      for (const l of wo.matchedLines) {
        let entry = map.get(l.variationId);
        if (!entry) {
          entry = {
            variationId: l.variationId,
            designCode: l.designCode,
            designName: l.designName,
            category: l.category || 'Jewelry',
            sku: l.sku,
            finish: l.finish,
            size: l.size,
            karat: l.karat,
            photoUrl: l.photoUrl,
            ordered: 0,
            wip: 0,
            accepted: 0,
            pending: 0,
            stages: new Map<string, number>(),
            woRefs: [],
            clients: new Set<string>(),
          };
          map.set(l.variationId, entry);
        }
        entry.ordered += l.qtyToVendor;
        entry.wip += l.qtyWip || 0;
        entry.accepted += l.qtyAccepted;
        entry.pending += l.qtyPending;
        const st = l.wipStage?.trim();
        if (st && st !== 'Not Started') {
          entry.stages.set(st, (entry.stages.get(st) || 0) + (l.qtyWip > 0 ? l.qtyWip : l.qtyPending || l.qtyToVendor));
        }
        if (!entry.woRefs.some((r) => r.wo.id === wo.id)) {
          entry.woRefs.push({ wo, qtyPending: l.qtyPending, qtyWip: l.qtyWip || 0 });
        }
        for (const c of l.clients) {
          entry.clients.add(`${c.client_name} (${c.order_number})`);
        }
      }
    }

    return Array.from(map.values()).sort((a, b) => b.pending - a.pending || b.ordered - a.ordered);
  }, [filteredWos]);

  const byClientGroups = useMemo(() => {
    const map = new Map<
      string,
      {
        key: string;
        clientName: string;
        orderNumber: string;
        totalLinked: number;
        totalWipEst: number;
        totalPendingEst: number;
        items: Array<{
          wo: WorkOrderItem;
          line: WorkOrderLineItem;
          qtyLinked: number;
        }>;
      }
    >();

    for (const wo of filteredWos) {
      for (const l of wo.matchedLines) {
        if (l.clients.length === 0) {
          const key = 'Free Stock::MOQ';
          let g = map.get(key);
          if (!g) {
            g = {
              key,
              clientName: 'Free Stock / Extra MOQ',
              orderNumber: 'Internal',
              totalLinked: 0,
              totalWipEst: 0,
              totalPendingEst: 0,
              items: [],
            };
            map.set(key, g);
          }
          g.totalLinked += l.qtyToVendor;
          g.totalWipEst += l.qtyWip || 0;
          g.totalPendingEst += l.qtyPending;
          g.items.push({ wo, line: l, qtyLinked: l.qtyToVendor });
          continue;
        }

        for (const c of l.clients) {
          const key = `${c.client_name}::${c.order_number}`;
          let g = map.get(key);
          if (!g) {
            g = {
              key,
              clientName: c.client_name,
              orderNumber: c.order_number,
              totalLinked: 0,
              totalWipEst: 0,
              totalPendingEst: 0,
              items: [],
            };
            map.set(key, g);
          }
          const ratio = l.qtyToVendor > 0 ? Math.min(1, c.qty_linked / l.qtyToVendor) : 0;
          g.totalLinked += c.qty_linked;
          g.totalWipEst += Math.round((l.qtyWip || 0) * ratio);
          g.totalPendingEst += Math.round(l.qtyPending * ratio);
          g.items.push({ wo, line: l, qtyLinked: c.qty_linked });
        }
      }
    }

    return Array.from(map.values()).sort((a, b) => b.totalPendingEst - a.totalPendingEst || b.totalLinked - a.totalLinked);
  }, [filteredWos]);

  // Assign Wizard functions (Step 4)
  async function openAssignWizard(preselectDesignIds?: number[] | null) {
    setAssignError('');
    try {
      const res = await apiFetch<{ manufacturers: ManufacturerItem[]; pool: AssignPoolLine[] }>('/api/assign/pool');
      setManufacturers(res.manufacturers);
      setPool(res.pool);
      const firstMfg = res.manufacturers[0];
      if (firstMfg) {
        setMfgId(firstMfg.id);
      }
      setAssignDate(getTodayIso());
      setShowReviewStockMoq(false);
      const initSel: Record<number, number> = {};
      const initUseStock: Record<number, boolean> = {};
      for (const l of res.pool) {
        initUseStock[l.variationId] = false;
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
      const useStock = useStockByVar[it.variationId] === true;
      const fromStock = useStock ? Math.min(it.stockAvailable, it.demand) : 0;
      const toManufacture = it.demand - fromStock;
      return { ...it, useStock, fromStock, toManufacture };
    });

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
      let suggestedExtra = 0;
      if (designSum > 0 && designSum < moq && designFirstVar.get(it.designId) === it.variationId) {
        suggestedExtra = moq - designSum;
      }
      const hasOverride = it.variationId in extraMoqOverride;
      const extraMoq = belowMoqAgreed ? 0 : hasOverride ? extraMoqOverride[it.variationId] : 0;
      if (designSum > 0 && designSum + extraMoq < moq) {
        anyUnderMoq = true;
      }
      const toVendor = it.toManufacture + extraMoq;
      return { ...it, suggestedExtra, extraMoq, toVendor, designSum };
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
          assignDate,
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

  async function updateWoStatusOrDate(
    wo: WorkOrderItem,
    payload: { status?: string; expectedDate?: string; assignDate?: string }
  ) {
    setError('');
    try {
      await apiFetch(`/api/work-orders/${wo.id}/status`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      await loadWorkOrders();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update Work Order');
    }
  }

  function getLineDraft(l: WorkOrderLineItem): InlineLineDraft {
    return (
      inlineDrafts[l.id] || {
        qtyWip: l.qtyWip || 0,
        wipStage: l.wipStage || 'Not Started',
        wipPlanDate: l.wipPlanDate || '',
        notes: l.notes || '',
      }
    );
  }

  function updateLineDraft(l: WorkOrderLineItem, patch: Partial<InlineLineDraft>) {
    const base = getLineDraft(l);
    setInlineDrafts((prev) => ({
      ...prev,
      [l.id]: { ...base, ...patch },
    }));
  }

  function isLineDirty(l: WorkOrderLineItem): boolean {
    const d = inlineDrafts[l.id];
    if (!d) return false;
    const origStage = l.wipStage || 'Not Started';
    return (
      d.qtyWip !== (l.qtyWip || 0) ||
      d.wipStage !== origStage ||
      d.wipPlanDate !== (l.wipPlanDate || '') ||
      d.notes !== (l.notes || '')
    );
  }

  async function saveInlineLine(wo: WorkOrderItem, l: WorkOrderLineItem) {
    const d = getLineDraft(l);
    setSavingInlineLineId(l.id);
    setError('');
    try {
      await apiFetch(`/api/work-orders/${wo.id}/wip`, {
        method: 'PUT',
        body: JSON.stringify({
          autoAdvance: true,
          lines: [
            {
              woLineId: l.id,
              qtyWip: d.qtyWip,
              wipStage: d.wipStage === 'Not Started' ? '' : d.wipStage.trim(),
              wipPlanDate: d.wipPlanDate,
              notes: d.notes,
            },
          ],
        }),
      });
      setWipBanner(`Updated WIP & stage for ${l.designCode} (${l.finish}, ${l.size}) on ${wo.woNumber}.`);
      await loadWorkOrders();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save line WIP');
    } finally {
      setSavingInlineLineId(null);
    }
  }

  async function saveAllDirtyLinesInWo(wo: WorkOrderItem) {
    const dirtyLines = wo.lines.filter((l) => isLineDirty(l));
    if (dirtyLines.length === 0) return;
    setSavingInlineWoId(wo.id);
    setError('');
    try {
      await apiFetch(`/api/work-orders/${wo.id}/wip`, {
        method: 'PUT',
        body: JSON.stringify({
          autoAdvance: true,
          lines: dirtyLines.map((l) => {
            const d = getLineDraft(l);
            return {
              woLineId: l.id,
              qtyWip: d.qtyWip,
              wipStage: d.wipStage === 'Not Started' ? '' : d.wipStage.trim(),
              wipPlanDate: d.wipPlanDate,
              notes: d.notes,
            };
          }),
        }),
      });
      setWipBanner(`Saved ${dirtyLines.length} line edit(s) on ${wo.woNumber}.`);
      await loadWorkOrders();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save inline WIP updates');
    } finally {
      setSavingInlineWoId(null);
    }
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

  async function confirmDeleteWorkOrder() {
    if (!deleteWoTarget) return;
    setDeletingWo(true);
    setError('');
    try {
      await apiFetch(`/api/work-orders/${deleteWoTarget.id}`, { method: 'DELETE' });
      try {
        await deleteWorkOrderFromFirestore(deleteWoTarget.woNumber);
      } catch (cloudErr) {
        console.warn('Firestore work order delete warning:', cloudErr);
      }
      if (expandedId === deleteWoTarget.id) setExpandedId(null);
      setDeleteWoTarget(null);
      await loadWorkOrders();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete work order');
      setDeleteWoTarget(null);
    } finally {
      setDeletingWo(false);
    }
  }

  return (
    <div className="space-y-4">
      {/* Row 1: View Mould Switcher + Primary Actions */}
      <div className="surface-card p-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg border border-slate-200/70">
          {(
            [
              { id: 'individual', label: 'Individual WOs' },
              { id: 'vendor', label: 'By Vendor' },
              { id: 'design', label: 'By Design' },
              { id: 'client', label: 'By Client' },
            ] as const
          ).map((mode) => (
            <button
              key={mode.id}
              type="button"
              onClick={() => setViewMode(mode.id)}
              className={`px-3 py-1.5 text-xs rounded-md whitespace-nowrap shrink-0 active:scale-[0.98] ${
                viewMode === mode.id
                  ? 'bg-slate-900 text-white font-bold shadow-xs'
                  : 'text-slate-600 font-medium hover:text-slate-900 hover:bg-white/60'
              }`}
            >
              {mode.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canEditWip && (
            <>
              <button
                type="button"
                onClick={() => setManualWipTarget({ open: true, wo: filteredWos[0] || workOrders[0] || null })}
                className="px-3.5 py-2 text-xs font-semibold text-slate-900 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg flex items-center gap-1.5 whitespace-nowrap shrink-0 active:scale-[0.98]"
              >
                <Layers className="w-3.5 h-3.5 text-[#9A6B16]" />
                Update WIP Manually
              </button>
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
                className="px-3.5 py-2 text-xs font-semibold text-slate-900 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg flex items-center gap-1.5 whitespace-nowrap shrink-0 active:scale-[0.98]"
              >
                <FileUp className="w-3.5 h-3.5" />
                Upload WIP PDF
              </button>
              <button
                type="button"
                onClick={() => setShowDispatchModal(true)}
                className="px-3.5 py-2 text-xs font-semibold text-white bg-[#9A6B16] hover:bg-[#7e5610] rounded-lg flex items-center gap-1.5 shadow-xs whitespace-nowrap shrink-0 active:scale-[0.98]"
              >
                <FileUp className="w-3.5 h-3.5" />
                Upload Dispatch List
              </button>
            </>
          )}
          {canAssign && (
            <button
              type="button"
              onClick={() => openAssignWizard(null)}
              className="px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg flex items-center gap-1.5 shadow-xs whitespace-nowrap shrink-0 active:scale-[0.98]"
            >
              <Plus className="w-3.5 h-3.5" />
              New Work Order (Assign)
            </button>
          )}
        </div>
      </div>

      {/* Row 2: Status Tabs + Search + Date Presets + Multi-Filter Controls */}
      <div className="surface-card p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* Status Tabs */}
          <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg">
            {WO_TABS.map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setActiveTab(t)}
                className={`px-2.5 py-1 text-xs rounded-md whitespace-nowrap shrink-0 active:scale-[0.98] ${
                  activeTab === t
                    ? 'bg-white text-slate-900 font-bold border border-slate-200 shadow-xs'
                    : 'text-slate-600 font-medium hover:text-slate-900'
                }`}
              >
                {t} <span className="font-mono text-[11px] opacity-80">({statusCounts[t] ?? 0})</span>
              </button>
            ))}
          </div>

          {/* Live Search + Filter Drawer Button + Optional Expected Date Toggle */}
          <div className="flex flex-wrap items-center gap-2 flex-1 justify-end min-w-[260px]">
            <div className="relative flex-1 max-w-sm min-w-[200px]">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search WO#, vendor, design, SKU, client, stage..."
                className="w-full pl-8 pr-7 py-1.5 text-xs border border-slate-300 rounded-lg bg-white focus:outline-none focus:border-slate-900"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <label className="flex items-center gap-1.5 text-xs font-medium text-slate-700 cursor-pointer whitespace-nowrap px-2.5 py-1.5 border border-slate-200 rounded-lg bg-slate-50/70 hover:bg-slate-100/70">
              <input
                type="checkbox"
                checked={showExpectedDate}
                onChange={(e) => setShowExpectedDate(e.target.checked)}
                className="w-3.5 h-3.5 accent-slate-900"
              />
              Show Expected Date
            </label>

            <button
              type="button"
              onClick={() => setShowFiltersDrawer((v) => !v)}
              className={`px-3 py-1.5 text-xs font-semibold rounded-lg border flex items-center gap-1.5 whitespace-nowrap shrink-0 active:scale-[0.98] ${
                showFiltersDrawer || activeFilterCount > 0
                  ? 'border-slate-900 bg-slate-900 text-white shadow-xs'
                  : 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50'
              }`}
            >
              <Filter className="w-3.5 h-3.5" />
              Filters{activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}
            </button>
          </div>
        </div>

        {/* Date Filter Quick Strip */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold text-slate-600">Date Filter:</span>
            <select
              value={dateBasis}
              onChange={(e) => setDateBasis(e.target.value as DateBasis)}
              className="px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white text-xs font-medium text-slate-800"
            >
              <option value="assign">Assigned Date (Primary)</option>
              <option value="expected">Expected Date</option>
              <option value="wipPlan">WIP Plan Date</option>
            </select>
            <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg border border-slate-200/70">
              {(
                [
                  { id: 'all', label: 'All Dates' },
                  { id: 'today', label: 'Today' },
                  { id: 'last7', label: 'Last 7 Days' },
                  { id: 'month', label: 'This Month' },
                ] as const
              ).map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => applyDatePreset(p.id)}
                  className={`px-2.5 py-1 text-xs rounded-md whitespace-nowrap transition-colors ${
                    datePreset === p.id
                      ? 'bg-white text-slate-900 font-bold border border-slate-200 shadow-xs'
                      : 'text-slate-600 font-medium hover:text-slate-900'
                  }`}
                >
                  {p.label}
                </button>
              ))}
              <button
                ref={customDateBtnRef}
                type="button"
                onClick={() => applyDatePreset('custom')}
                className={`px-2.5 py-1 text-xs rounded-md whitespace-nowrap inline-flex items-center gap-1.5 transition-colors ${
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
                  ? formatRangeLabel(dateFrom, dateTo, 'Custom Range')
                  : 'Custom Range'}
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
              preferredAlign="left"
              onApply={(from, to, nextPreset) => {
                setDatePreset(nextPreset);
                setDateFrom(from);
                setDateTo(to);
              }}
            />
          </div>

          <div className="flex items-center gap-2">
            <span className="text-neutral-500">Sort:</span>
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortOption)}
              className="px-2 py-1 border border-neutral-300 rounded bg-white text-xs"
            >
              <option value="newest">Newest Assigned</option>
              <option value="oldest">Oldest Assigned</option>
              <option value="pending_desc">Highest Pending</option>
              <option value="wip_desc">Highest WIP</option>
              <option value="wo_asc">WO Number</option>
            </select>
            {(activeFilterCount > 0 || searchQuery || activeTab !== 'All') && (
              <button
                type="button"
                onClick={clearAllFilters}
                className="text-xs font-medium text-[#926314] hover:underline whitespace-nowrap"
              >
                Clear All
              </button>
            )}
          </div>
        </div>

        {/* Collapsible Multi-Condition Filter Drawer */}
        <AnimatePresence initial={false}>
          {showFiltersDrawer && (
            <motion.div
              initial={{ opacity: 0, y: -6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
              className="pt-3 border-t border-slate-200 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 text-xs"
            >
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Manufacturer / Vendor</label>
                <select
                  value={filterManufacturer}
                  onChange={(e) => setFilterManufacturer(e.target.value)}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white font-medium"
                >
                  <option value="all">All Manufacturers</option>
                  {filterOptions.manufacturers.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">Category</label>
                <select
                  value={filterCategory}
                  onChange={(e) => setFilterCategory(e.target.value)}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white font-medium"
                >
                  <option value="all">All Categories</option>
                  {filterOptions.categories.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">Finish</label>
                <select
                  value={filterFinish}
                  onChange={(e) => setFilterFinish(e.target.value)}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white font-medium"
                >
                  <option value="all">All Finishes</option>
                  {filterOptions.finishes.map((f) => (
                    <option key={f} value={f}>
                      {f}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">Size</label>
                <select
                  value={filterSize}
                  onChange={(e) => setFilterSize(e.target.value)}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white font-medium"
                >
                  <option value="all">All Sizes</option>
                  {filterOptions.sizes.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">Production Stage</label>
                <select
                  value={filterStage}
                  onChange={(e) => setFilterStage(e.target.value)}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white font-medium"
                >
                  <option value="all">All Stages</option>
                  <option value="__none__">No Stage Set</option>
                  {filterOptions.stages
                    .filter((st) => st !== 'Not Started')
                    .map((st) => (
                      <option key={st} value={st}>
                        {st}
                      </option>
                    ))}
                </select>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">Condition</label>
                <select
                  value={filterCondition}
                  onChange={(e) => setFilterCondition(e.target.value as ConditionFilter)}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white font-medium"
                >
                  <option value="all">All Conditions</option>
                  <option value="has_wip">Has WIP Entered</option>
                  <option value="no_wip">No WIP Entered</option>
                  <option value="pending_only">Pending &gt; 0</option>
                  <option value="late_only">Overdue / Late</option>
                  <option value="undistributed">Ready to Distribute</option>
                </select>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* Compact Single-Level KPI Summary Strip */}
      <div className="surface-card grid grid-cols-2 sm:grid-cols-5 divide-y sm:divide-y-0 sm:divide-x divide-slate-200/80">
        <div className="px-4 py-3">
          <div className="text-xs font-semibold text-slate-500">Work Orders</div>
          <div className="text-xl font-extrabold font-mono tabular-nums text-slate-900 mt-0.5">
            {kpiSummary.woCount}
            {kpiSummary.lateCount > 0 && (
              <span className="ml-2 text-xs font-sans font-bold text-red-700">
                {kpiSummary.lateCount} Late
              </span>
            )}
          </div>
        </div>
        <div className="px-4 py-3">
          <div className="text-xs font-semibold text-slate-500">Ordered to Vendor</div>
          <div className="text-xl font-extrabold font-mono tabular-nums text-slate-900 mt-0.5">{kpiSummary.ordered}</div>
        </div>
        <div className="px-4 py-3">
          <div className="text-xs font-semibold text-slate-500">Active WIP Pieces</div>
          <div className="text-xl font-extrabold font-mono tabular-nums text-[#9A6B16] mt-0.5">{kpiSummary.wip}</div>
        </div>
        <div className="px-4 py-3">
          <div className="text-xs font-semibold text-slate-500">Received / Accepted</div>
          <div className="text-xl font-extrabold font-mono tabular-nums text-emerald-700 mt-0.5">{kpiSummary.accepted}</div>
        </div>
        <div className="px-4 py-3">
          <div className="text-xs font-semibold text-slate-500">Pending Balance</div>
          <div className="text-xl font-extrabold font-mono tabular-nums text-slate-900 mt-0.5">{kpiSummary.pending}</div>
        </div>
      </div>

      {wipBanner && (
        <div className="px-4 py-2.5 text-sm font-medium text-emerald-900 bg-emerald-50 border border-emerald-200 rounded-xl flex items-center justify-between gap-2 animate-fade-up">
          <span>{wipBanner}</span>
          <button
            type="button"
            onClick={() => setWipBanner('')}
            className="text-xs font-bold text-emerald-900 hover:underline shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {error && <div className="px-4 py-2.5 text-sm font-medium text-red-700 bg-red-50 border border-red-200 rounded-xl">{error}</div>}

      {/* VIEW 1: INDIVIDUAL WORK ORDERS */}
      {viewMode === 'individual' && (
        <div className="table-shell animate-fade-up">
          <div className="overflow-x-auto">
            <table className="w-full text-sm border-collapse">
              <thead>
                <tr className="bg-slate-900 text-white text-left">
                  <th className="py-3 px-3 w-8" />
                  <th className="py-3 px-3 font-semibold">WO</th>
                  <th className="py-3 px-3 font-semibold">Manufacturer</th>
                  <th className="py-3 px-3 font-semibold">Assigned Date</th>
                  {showExpectedDate && <th className="py-3 px-3 font-semibold">Expected Date</th>}
                  <th className="py-3 px-3 font-semibold text-right">Ordered</th>
                  <th className="py-3 px-3 font-semibold text-right">WIP</th>
                  <th className="py-3 px-3 font-semibold text-right">Received</th>
                  <th className="py-3 px-3 font-semibold text-right">Pending</th>
                  <th className="py-3 px-3 font-semibold w-28">Progress</th>
                  <th className="py-3 px-3 font-semibold">Stage / Status</th>
                  <th className="py-3 px-3 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/80">
                {loading ? (
                  <tr>
                    <td colSpan={showExpectedDate ? 12 : 11} className="py-10 text-center text-slate-500">
                      Loading work orders...
                    </td>
                  </tr>
                ) : filteredWos.length === 0 ? (
                  <tr>
                    <td colSpan={showExpectedDate ? 12 : 11} className="py-10 text-center text-slate-500">
                      No work orders match your current filters.
                    </td>
                  </tr>
                ) : (
                  filteredWos.map((wo) => {
                    const isExp = expandedId === wo.id;
                    const pct = wo.ordered > 0 ? Math.min(100, Math.round((wo.accepted / wo.ordered) * 100)) : 100;
                    const primaryDate = wo.assignDate || wo.sentDate || wo.createdAt.slice(0, 10);
                    const stageSummary = summarizeStages(wo.matchedLines);
                    const dirtyCount = wo.matchedLines.filter((l) => isLineDirty(l)).length;
                    return (
                      <Fragment key={wo.id}>
                        <tr
                          className="hover:bg-slate-50/90 transition-colors cursor-pointer"
                          onClick={() => setExpandedId(isExp ? null : wo.id)}
                        >
                          <td className="py-2.5 px-3 text-neutral-500">
                            {isExp ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                          </td>
                          <td className="py-3 px-3 font-mono font-bold text-slate-900 whitespace-nowrap">
                            {wo.woNumber}
                            {wo.revision > 1 && <span className="ml-1.5 text-xs font-bold text-red-700">Rev {wo.revision}</span>}
                            {hasLineLevelFilters && (
                              <div className="text-[11px] font-sans font-normal text-slate-500">
                                {wo.matchedLines.length}/{wo.lines.length} lines
                              </div>
                            )}
                          </td>
                          <td className="py-3 px-3 font-semibold text-slate-900">{wo.manufacturerName}</td>
                          <td className="py-3 px-3 font-mono text-xs text-slate-700 whitespace-nowrap">
                            {primaryDate || '-'}
                          </td>
                          {showExpectedDate && (
                            <td className="py-3 px-3 font-mono text-xs whitespace-nowrap">
                              <span className={wo.isLate ? 'text-red-700 font-bold' : 'text-slate-600'}>
                                {wo.expectedDate}
                              </span>
                            </td>
                          )}
                          <td className="py-3 px-3 text-right font-mono tabular-nums font-bold text-slate-900">{wo.ordered}</td>
                          <td className="py-3 px-3 text-right font-mono tabular-nums">
                            <span className={wo.wipTotal > 0 ? 'font-bold text-[#9A6B16]' : 'text-slate-400'}>
                              {wo.wipTotal}
                            </span>
                            {stageSummary && (
                              <div className="text-[11px] font-sans text-slate-500 max-w-[160px] truncate ml-auto">
                                {stageSummary}
                              </div>
                            )}
                          </td>
                          <td className="py-3 px-3 text-right font-mono tabular-nums text-emerald-700 font-semibold">{wo.accepted}</td>
                          <td className="py-3 px-3 text-right font-mono tabular-nums font-bold text-slate-900">{wo.pending}</td>
                          <td className="py-3 px-3">
                            <div className="w-full h-2 bg-slate-200 rounded-full overflow-hidden">
                              <div className="h-full bg-emerald-600 transition-all duration-300" style={{ width: `${pct}%` }} />
                            </div>
                          </td>
                          <td className="py-2.5 px-3 text-xs whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                            {canEditWip && wo.status !== 'Cancelled' ? (
                              <div className="flex items-center gap-1.5">
                                <select
                                  value={wo.status}
                                  onChange={(e) => updateWoStatusOrDate(wo, { status: e.target.value })}
                                  className={`px-2 py-1 text-xs border border-neutral-300 rounded bg-white font-medium ${
                                    wo.isLate ? 'text-red-700 border-red-300' : 'text-neutral-800'
                                  }`}
                                >
                                  {WO_WORKFLOW_STATUSES.map((st) => (
                                    <option key={st} value={st}>
                                      {st}
                                    </option>
                                  ))}
                                </select>
                                {wo.isLate && <span className="text-red-700 font-semibold">Late</span>}
                              </div>
                            ) : (
                              <span className={wo.isLate ? 'text-red-700 font-semibold' : 'text-neutral-800 font-medium'}>
                                {wo.status}
                                {wo.isLate ? ' · Late' : ''}
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                            <div className="inline-flex items-center gap-2">
                              {canEditWip && wo.status !== 'Cancelled' && (
                                <button
                                  type="button"
                                  onClick={() => setManualWipTarget({ open: true, wo })}
                                  className="text-xs font-medium text-[#926314] hover:underline flex items-center gap-1"
                                  title="Fill WIP & Update Production Stages"
                                >
                                  <Layers className="w-3.5 h-3.5" />
                                  WIP
                                </button>
                              )}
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
                              {canAssign && wo.received === 0 && wo.awaitingQc === 0 && (
                                <button
                                  type="button"
                                  onClick={() => setDeleteWoTarget(wo)}
                                  className="text-xs font-medium text-red-600 hover:underline inline-flex items-center gap-0.5"
                                  title="Delete Work Order"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                  Delete
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>

                        {isExp && (
                          <tr className="bg-neutral-50">
                            <td colSpan={showExpectedDate ? 12 : 11} className="px-5 py-4 space-y-3">
                              {/* Expanded Controls Strip */}
                              <div className="flex flex-wrap items-center justify-between gap-3 text-xs bg-white border border-neutral-200 rounded px-3 py-2.5">
                                <div className="flex flex-wrap items-center gap-4">
                                  <div className="flex items-center gap-1.5">
                                    <span className="text-neutral-600">Assigned Date:</span>
                                    {canEditWip ? (
                                      <SingleDateInput
                                        compact
                                        value={primaryDate}
                                        onChange={(val) => {
                                          if (val && val !== primaryDate) {
                                            updateWoStatusOrDate(wo, { assignDate: val });
                                          }
                                        }}
                                        ariaLabel="Assigned Date"
                                        className="w-36"
                                      />
                                    ) : (
                                      <strong className="font-mono">{primaryDate || '-'}</strong>
                                    )}
                                  </div>
                                  <div className="flex items-center gap-1.5">
                                    <span className="text-neutral-600">Expected (Optional):</span>
                                    {canEditWip && !['Completed', 'Cancelled'].includes(wo.status) ? (
                                      <SingleDateInput
                                        compact
                                        allowClear
                                        value={wo.expectedDate}
                                        onChange={(val) => {
                                          if (val && val !== wo.expectedDate) {
                                            updateWoStatusOrDate(wo, { expectedDate: val });
                                          }
                                        }}
                                        ariaLabel="Expected Date"
                                        className="w-36"
                                      />
                                    ) : (
                                      <strong className="font-mono">{wo.expectedDate}</strong>
                                    )}
                                  </div>
                                  <span>
                                    Rejected: <strong className="font-mono tabular-nums">{wo.rejected}</strong>
                                  </span>
                                  <span>
                                    Awaiting QC: <strong className="font-mono tabular-nums">{wo.awaitingQc}</strong>
                                  </span>
                                  {wo.belowMoqReason && (
                                    <span className="text-amber-800">Below MOQ: {wo.belowMoqReason}</span>
                                  )}
                                </div>

                                <div className="flex flex-wrap items-center gap-2">
                                  {dirtyCount > 0 && canEditWip && (
                                    <button
                                      type="button"
                                      disabled={savingInlineWoId === wo.id}
                                      onClick={() => saveAllDirtyLinesInWo(wo)}
                                      className="px-2.5 py-1 bg-neutral-900 text-white rounded hover:bg-neutral-800 font-medium flex items-center gap-1 disabled:opacity-50"
                                    >
                                      <Check className="w-3.5 h-3.5" />
                                      {savingInlineWoId === wo.id ? 'Saving...' : `Save ${dirtyCount} Inline Edit(s)`}
                                    </button>
                                  )}
                                  {canEditWip && wo.status !== 'Cancelled' && (
                                    <button
                                      type="button"
                                      onClick={() => setManualWipTarget({ open: true, wo })}
                                      className="px-2.5 py-1 border border-neutral-300 rounded hover:bg-neutral-50 font-medium flex items-center gap-1"
                                    >
                                      <Layers className="w-3 h-3 text-[#926314]" />
                                      Full WIP Modal
                                    </button>
                                  )}
                                  {canAssign && !['Completed', 'Cancelled'].includes(wo.status) && (
                                    <button
                                      type="button"
                                      onClick={() => openRevise(wo)}
                                      className="px-2.5 py-1 border border-neutral-300 rounded hover:bg-neutral-50 font-medium"
                                    >
                                      {wo.status === 'Draft' ? 'Edit Draft' : 'Revise WO'}
                                    </button>
                                  )}
                                </div>
                              </div>

                              {/* Inline Editable Line Items Table */}
                              <div className="overflow-x-auto border border-neutral-200 bg-white rounded">
                                <table className="w-full text-xs border-collapse">
                                  <thead>
                                    <tr className="bg-neutral-100 text-neutral-700 text-left">
                                      <th className="py-2 px-2.5 font-medium">Design & SKU</th>
                                      <th className="py-2 px-2.5 font-medium text-right">To Vendor</th>
                                      <th className="py-2 px-2.5 font-medium text-right">Accepted</th>
                                      <th className="py-2 px-2.5 font-medium text-right">Pending</th>
                                      <th className="py-2 px-2.5 font-medium text-right w-20">WIP Qty</th>
                                      <th className="py-2 px-2.5 font-medium w-40">Production Stage</th>
                                      <th className="py-2 px-2.5 font-medium w-32">WIP Plan Date</th>
                                      <th className="py-2 px-2.5 font-medium">Line Note</th>
                                      <th className="py-2 px-2.5 font-medium">Linked Clients</th>
                                      {canEditWip && <th className="py-2 px-2.5 font-medium text-right">Save</th>}
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-neutral-200">
                                    {wo.matchedLines.map((l) => {
                                      const draft = getLineDraft(l);
                                      const dirty = isLineDirty(l);
                                      const isPresetStage = JEWELLERY_PRODUCTION_STAGES.includes(
                                        (draft.wipStage || 'Not Started') as (typeof JEWELLERY_PRODUCTION_STAGES)[number]
                                      );
                                      return (
                                        <tr key={l.id} className={dirty ? 'bg-amber-50/40' : ''}>
                                          <td className="py-2 px-2.5">
                                            <div className="flex items-center gap-2">
                                              <ProductImage src={l.photoUrl} alt={l.sku} sizeClass="w-7 h-7" zoomable />
                                              <div>
                                                <div className="font-medium text-neutral-900">
                                                  {l.designCode} {l.designName}
                                                </div>
                                                <div className="font-mono text-neutral-500">
                                                  {l.finish}, {l.size} {l.karat ? `(${l.karat})` : ''}
                                                </div>
                                              </div>
                                            </div>
                                          </td>
                                          <td className="py-2 px-2.5 text-right font-mono tabular-nums font-semibold">
                                            {l.qtyToVendor}
                                          </td>
                                          <td className="py-2 px-2.5 text-right font-mono tabular-nums text-emerald-700">
                                            {l.qtyAccepted}
                                          </td>
                                          <td className="py-2 px-2.5 text-right font-mono tabular-nums font-semibold">
                                            {l.qtyPending}
                                          </td>
                                          <td className="py-2 px-2.5 text-right">
                                            {canEditWip && wo.status !== 'Cancelled' ? (
                                              <NumericInput
                                                min={0}
                                                value={draft.qtyWip}
                                                onChange={(val) => updateLineDraft(l, { qtyWip: val })}
                                                className="w-16 px-2 py-1 text-right font-mono tabular-nums border border-neutral-300 rounded bg-white focus:outline-none focus:border-neutral-900"
                                              />
                                            ) : (
                                              <span className="font-mono tabular-nums">{l.qtyWip}</span>
                                            )}
                                          </td>
                                          <td className="py-2 px-2.5">
                                            {canEditWip && wo.status !== 'Cancelled' ? (
                                              <div className="space-y-1">
                                                <select
                                                  value={isPresetStage ? draft.wipStage || 'Not Started' : '__custom__'}
                                                  onChange={(e) => {
                                                    const v = e.target.value;
                                                    updateLineDraft(l, {
                                                      wipStage: v === '__custom__' ? (isPresetStage ? '' : draft.wipStage) : v,
                                                    });
                                                  }}
                                                  className="w-full px-2 py-1 border border-neutral-300 rounded bg-white text-xs"
                                                >
                                                  {JEWELLERY_PRODUCTION_STAGES.map((st) => (
                                                    <option key={st} value={st}>
                                                      {st}
                                                    </option>
                                                  ))}
                                                  <option value="__custom__">Custom...</option>
                                                </select>
                                                {!isPresetStage && (
                                                  <input
                                                    type="text"
                                                    maxLength={64}
                                                    value={draft.wipStage}
                                                    onChange={(e) => updateLineDraft(l, { wipStage: e.target.value })}
                                                    placeholder="Stage name..."
                                                    className="w-full px-2 py-1 border border-neutral-300 rounded text-xs"
                                                  />
                                                )}
                                              </div>
                                            ) : (
                                              <span>{l.wipStage || 'Not Started'}</span>
                                            )}
                                          </td>
                                          <td className="py-2 px-2.5">
                                            {canEditWip && wo.status !== 'Cancelled' ? (
                                              <SingleDateInput
                                                compact
                                                allowClear
                                                placeholder="Plan date"
                                                value={draft.wipPlanDate}
                                                onChange={(val) => updateLineDraft(l, { wipPlanDate: val })}
                                                className="w-34"
                                              />
                                            ) : (
                                              <span className="font-mono">{l.wipPlanDate || '-'}</span>
                                            )}
                                          </td>
                                          <td className="py-2 px-2.5">
                                            {canEditWip && wo.status !== 'Cancelled' ? (
                                              <input
                                                type="text"
                                                maxLength={500}
                                                value={draft.notes}
                                                onChange={(e) => updateLineDraft(l, { notes: e.target.value })}
                                                placeholder="Note..."
                                                className="w-28 px-2 py-1 border border-neutral-300 rounded bg-white text-xs"
                                              />
                                            ) : (
                                              <span className="text-neutral-600">{l.notes || '-'}</span>
                                            )}
                                          </td>
                                          <td className="py-2 px-2.5 text-neutral-600">
                                            {l.clients.map((c) => `${c.client_name} (${c.qty_linked})`).join(', ') || 'Free Stock'}
                                          </td>
                                          {canEditWip && (
                                            <td className="py-2 px-2.5 text-right whitespace-nowrap">
                                              {dirty ? (
                                                <button
                                                  type="button"
                                                  disabled={savingInlineLineId === l.id}
                                                  onClick={() => saveInlineLine(wo, l)}
                                                  className="px-2 py-1 bg-neutral-900 text-white rounded text-xs font-medium hover:bg-neutral-800 disabled:opacity-50"
                                                >
                                                  {savingInlineLineId === l.id ? '...' : 'Save'}
                                                </button>
                                              ) : (
                                                <span className="text-neutral-400">Saved</span>
                                              )}
                                            </td>
                                          )}
                                        </tr>
                                      );
                                    })}
                                  </tbody>
                                </table>
                              </div>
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

      {/* VIEW 2: CONSOLIDATED BY VENDOR / MANUFACTURER */}
      {viewMode === 'vendor' && (
        <div className="table-shell animate-fade-up">
          <div className="overflow-x-auto">
            <table className="w-full text-sm border-collapse">
              <thead>
                <tr className="bg-slate-900 text-white text-left">
                  <th className="py-3 px-3 w-8" />
                  <th className="py-3 px-3 font-semibold">Manufacturer / Vendor</th>
                  <th className="py-3 px-3 font-semibold text-right">Work Orders</th>
                  <th className="py-3 px-3 font-semibold">Latest Assigned</th>
                  <th className="py-3 px-3 font-semibold text-right">Ordered</th>
                  <th className="py-3 px-3 font-semibold text-right">WIP</th>
                  <th className="py-3 px-3 font-semibold text-right">Accepted</th>
                  <th className="py-3 px-3 font-semibold text-right">Pending</th>
                  <th className="py-3 px-3 font-semibold">Active Stages</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/80">
                {loading ? (
                  <tr>
                    <td colSpan={9} className="py-10 text-center text-slate-500">
                      Loading vendor consolidation...
                    </td>
                  </tr>
                ) : byVendorGroups.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="py-10 text-center text-slate-500">
                      No manufacturer work orders match your current filters.
                    </td>
                  </tr>
                ) : (
                  byVendorGroups.map((g) => {
                    const key = `${g.manufacturerId}:${g.manufacturerName}`;
                    const isExp = expandedVendorKey === key;
                    const stageStr = summarizeStages(g.allLines) || 'No stages reported yet';
                    return (
                      <Fragment key={key}>
                        <tr
                          className="hover:bg-slate-50/90 transition-colors cursor-pointer"
                          onClick={() => setExpandedVendorKey(isExp ? null : key)}
                        >
                          <td className="py-3 px-3 text-slate-500">
                            {isExp ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                          </td>
                          <td className="py-3 px-3 font-bold text-slate-900">
                            {g.manufacturerName}
                            {g.lateCount > 0 && (
                              <span className="ml-2 text-xs font-bold text-red-700">· {g.lateCount} Late</span>
                            )}
                          </td>
                          <td className="py-3 px-3 text-right font-mono tabular-nums font-semibold">{g.wos.length}</td>
                          <td className="py-3 px-3 font-mono text-xs text-slate-700">{g.latestAssignDate || '-'}</td>
                          <td className="py-3 px-3 text-right font-mono tabular-nums font-bold">{g.ordered}</td>
                          <td className="py-3 px-3 text-right font-mono tabular-nums text-[#9A6B16] font-bold">
                            {g.wip}
                          </td>
                          <td className="py-3 px-3 text-right font-mono tabular-nums text-emerald-700 font-semibold">{g.accepted}</td>
                          <td className="py-3 px-3 text-right font-mono tabular-nums font-bold text-slate-900">{g.pending}</td>
                          <td className="py-3 px-3 text-xs text-slate-600">{stageStr}</td>
                        </tr>
                        {isExp && (
                          <tr className="bg-slate-50/90">
                            <td colSpan={9} className="px-6 py-3 animate-fade-up">
                              <table className="w-full text-xs border border-slate-200 bg-white rounded-lg overflow-hidden">
                                <thead>
                                  <tr className="bg-slate-100 text-slate-700 text-left">
                                    <th className="py-2 px-2.5 font-semibold">WO</th>
                                    <th className="py-2 px-2.5 font-semibold">Assigned Date</th>
                                    {showExpectedDate && <th className="py-2 px-2.5 font-semibold">Expected Date</th>}
                                    <th className="py-2 px-2.5 font-semibold text-right">Ordered</th>
                                    <th className="py-2 px-2.5 font-semibold text-right">WIP</th>
                                    <th className="py-2 px-2.5 font-semibold text-right">Pending</th>
                                    <th className="py-2 px-2.5 font-semibold">Status</th>
                                    <th className="py-2 px-2.5 font-semibold text-right">Quick Action</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-200">
                                  {g.wos.map((wo) => (
                                    <tr key={wo.id}>
                                      <td className="py-1.5 px-2.5 font-mono font-bold text-slate-900">
                                        {wo.woNumber}
                                      </td>
                                      <td className="py-1.5 px-2.5 font-mono">
                                        {wo.assignDate || wo.sentDate || wo.createdAt.slice(0, 10)}
                                      </td>
                                      {showExpectedDate && (
                                        <td className="py-1.5 px-2.5 font-mono">{wo.expectedDate}</td>
                                      )}
                                      <td className="py-1.5 px-2.5 text-right font-mono tabular-nums">{wo.ordered}</td>
                                      <td className="py-1.5 px-2.5 text-right font-mono tabular-nums text-[#9A6B16] font-semibold">
                                        {wo.wipTotal}
                                      </td>
                                      <td className="py-1.5 px-2.5 text-right font-mono tabular-nums font-bold">
                                        {wo.pending}
                                      </td>
                                      <td className="py-1.5 px-2.5 font-medium">
                                        {wo.status}
                                        {wo.isLate ? ' · Late' : ''}
                                      </td>
                                      <td className="py-1.5 px-2.5 text-right whitespace-nowrap">
                                        <div className="inline-flex items-center gap-2">
                                          {canEditWip && wo.status !== 'Cancelled' && (
                                            <button
                                              type="button"
                                              onClick={() => setManualWipTarget({ open: true, wo })}
                                              className="text-[#9A6B16] font-semibold hover:underline"
                                            >
                                              Edit WIP / Stage
                                            </button>
                                          )}
                                          {canReceive &&
                                            !['Draft', 'Completed', 'Cancelled'].includes(wo.status) &&
                                            wo.pending > 0 && (
                                              <button
                                                type="button"
                                                onClick={() => setReceiveWo(wo)}
                                                className="text-emerald-700 font-semibold hover:underline"
                                              >
                                                Receive
                                              </button>
                                            )}
                                          <button
                                            type="button"
                                            onClick={() => {
                                              setViewMode('individual');
                                              setExpandedId(wo.id);
                                            }}
                                            className="text-slate-700 font-medium hover:underline"
                                          >
                                            Open WO
                                          </button>
                                        </div>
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

      {/* VIEW 3: CONSOLIDATED BY DESIGN / SKU */}
      {viewMode === 'design' && (
        <div className="table-shell animate-fade-up">
          <div className="overflow-x-auto">
            <table className="w-full text-sm border-collapse">
              <thead>
                <tr className="bg-slate-900 text-white text-left">
                  <th className="py-3 px-3 font-semibold">Design & Category</th>
                  <th className="py-3 px-3 font-semibold">Variation / SKU</th>
                  <th className="py-3 px-3 font-semibold text-right">Ordered</th>
                  <th className="py-3 px-3 font-semibold text-right">WIP</th>
                  <th className="py-3 px-3 font-semibold text-right">Accepted</th>
                  <th className="py-3 px-3 font-semibold text-right">Pending</th>
                  <th className="py-3 px-3 font-semibold">Production Stages</th>
                  <th className="py-3 px-3 font-semibold">Linked WOs</th>
                  <th className="py-3 px-3 font-semibold">Clients</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/80">
                {loading ? (
                  <tr>
                    <td colSpan={9} className="py-10 text-center text-slate-500">
                      Loading consolidated designs...
                    </td>
                  </tr>
                ) : byDesignRows.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="py-10 text-center text-slate-500">
                      No designs match your current filters.
                    </td>
                  </tr>
                ) : (
                  byDesignRows.map((row) => {
                    const stageSummary =
                      Array.from(row.stages.entries())
                        .map(([st, q]) => `${st} (${q})`)
                        .join(' · ') || 'Not Started';
                    return (
                      <tr key={row.variationId} className="hover:bg-slate-50/90 transition-colors">
                        <td className="py-3 px-3">
                          <div className="flex items-center gap-2.5">
                            <ProductImage src={row.photoUrl} alt={row.sku} sizeClass="w-8 h-8" zoomable />
                            <div>
                              <div className="font-bold text-slate-900">
                                {row.designCode} {row.designName}
                              </div>
                              <div className="text-xs text-slate-500">{row.category}</div>
                            </div>
                          </div>
                        </td>
                        <td className="py-3 px-3 text-xs font-mono text-slate-700">
                          {row.finish}, {row.size} {row.karat ? `· ${row.karat}` : ''}
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums font-bold text-slate-900">{row.ordered}</td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-[#9A6B16] font-bold">
                          {row.wip}
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-emerald-700 font-semibold">
                          {row.accepted}
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums font-bold text-slate-900">{row.pending}</td>
                        <td className="py-3 px-3 text-xs text-slate-700">{stageSummary}</td>
                        <td className="py-3 px-3 text-xs">
                          <div className="flex flex-wrap gap-x-2 gap-y-1">
                            {row.woRefs.map((ref) => (
                              <button
                                key={ref.wo.id}
                                type="button"
                                onClick={() =>
                                  canEditWip && ref.wo.status !== 'Cancelled'
                                    ? setManualWipTarget({ open: true, wo: ref.wo })
                                    : (setViewMode('individual'), setExpandedId(ref.wo.id))
                                }
                                className="font-mono font-bold text-[#9A6B16] hover:underline"
                              >
                                {ref.wo.woNumber}
                              </button>
                            ))}
                          </div>
                        </td>
                        <td className="py-3 px-3 text-xs text-slate-600">
                          {row.clients.size > 0 ? Array.from(row.clients).join(', ') : 'Free Stock'}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* VIEW 4: CONSOLIDATED BY CLIENT */}
      {viewMode === 'client' && (
        <div className="table-shell animate-fade-up">
          <div className="overflow-x-auto">
            <table className="w-full text-sm border-collapse">
              <thead>
                <tr className="bg-slate-900 text-white text-left">
                  <th className="py-3 px-3 w-8" />
                  <th className="py-3 px-3 font-semibold">Client Name</th>
                  <th className="py-3 px-3 font-semibold">Client Order #</th>
                  <th className="py-3 px-3 font-semibold text-right">SKU Lines</th>
                  <th className="py-3 px-3 font-semibold text-right">Allocated Qty</th>
                  <th className="py-3 px-3 font-semibold text-right">Est. WIP</th>
                  <th className="py-3 px-3 font-semibold text-right">Est. Pending</th>
                  <th className="py-3 px-3 font-semibold">Work Orders</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-200">
                {loading ? (
                  <tr>
                    <td colSpan={8} className="py-8 text-center text-neutral-500">
                      Loading client consolidation...
                    </td>
                  </tr>
                ) : byClientGroups.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-8 text-center text-neutral-500">
                      No client allocations match your current filters.
                    </td>
                  </tr>
                ) : (
                  byClientGroups.map((cg) => {
                    const isExp = expandedClientKey === cg.key;
                    const uniqueWos = Array.from(new Map(cg.items.map((it) => [it.wo.id, it.wo])).values());
                    return (
                      <Fragment key={cg.key}>
                        <tr
                          className="hover:bg-neutral-50 cursor-pointer"
                          onClick={() => setExpandedClientKey(isExp ? null : cg.key)}
                        >
                          <td className="py-2.5 px-3 text-neutral-500">
                            {isExp ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                          </td>
                          <td className="py-2.5 px-3 font-semibold text-neutral-900">{cg.clientName}</td>
                          <td className="py-2.5 px-3 font-mono text-xs text-neutral-700">{cg.orderNumber}</td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums">{cg.items.length}</td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums font-medium">{cg.totalLinked}</td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[#926314] font-semibold">
                            {cg.totalWipEst}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold">
                            {cg.totalPendingEst}
                          </td>
                          <td className="py-2.5 px-3 text-xs font-mono text-neutral-700">
                            {uniqueWos.map((w) => w.woNumber).join(', ')}
                          </td>
                        </tr>
                        {isExp && (
                          <tr className="bg-neutral-50">
                            <td colSpan={8} className="px-6 py-3">
                              <table className="w-full text-xs border border-neutral-200 bg-white">
                                <thead>
                                  <tr className="bg-neutral-100 text-neutral-700 text-left">
                                    <th className="py-1.5 px-2.5 font-medium">WO # & Vendor</th>
                                    <th className="py-1.5 px-2.5 font-medium">Assigned Date</th>
                                    <th className="py-1.5 px-2.5 font-medium">Design / SKU</th>
                                    <th className="py-1.5 px-2.5 font-medium text-right">Client Qty</th>
                                    <th className="py-1.5 px-2.5 font-medium text-right">Line WIP</th>
                                    <th className="py-1.5 px-2.5 font-medium">Production Stage</th>
                                    <th className="py-1.5 px-2.5 font-medium text-right">Action</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-neutral-200">
                                  {cg.items.map(({ wo, line, qtyLinked }, idx) => (
                                    <tr key={`${wo.id}-${line.id}-${idx}`}>
                                      <td className="py-1.5 px-2.5">
                                        <span className="font-mono font-semibold text-neutral-900">{wo.woNumber}</span>{' '}
                                        <span className="text-neutral-500">· {wo.manufacturerName}</span>
                                      </td>
                                      <td className="py-1.5 px-2.5 font-mono">
                                        {wo.assignDate || wo.sentDate || wo.createdAt.slice(0, 10)}
                                      </td>
                                      <td className="py-1.5 px-2.5">
                                        <span className="font-medium">{line.designCode}</span>{' '}
                                        <span className="font-mono text-neutral-600">
                                          {line.finish}, {line.size}
                                        </span>
                                      </td>
                                      <td className="py-1.5 px-2.5 text-right font-mono tabular-nums font-medium">
                                        {qtyLinked}
                                      </td>
                                      <td className="py-1.5 px-2.5 text-right font-mono tabular-nums text-[#926314]">
                                        {line.qtyWip}
                                      </td>
                                      <td className="py-1.5 px-2.5">{line.wipStage || 'Not Started'}</td>
                                      <td className="py-1.5 px-2.5 text-right">
                                        {canEditWip && wo.status !== 'Cancelled' ? (
                                          <button
                                            type="button"
                                            onClick={() => setManualWipTarget({ open: true, wo })}
                                            className="text-[#926314] font-medium hover:underline"
                                          >
                                            Edit WIP / Stage
                                          </button>
                                        ) : (
                                          <button
                                            type="button"
                                            onClick={() => {
                                              setViewMode('individual');
                                              setExpandedId(wo.id);
                                            }}
                                            className="text-neutral-700 hover:underline"
                                          >
                                            View WO
                                          </button>
                                        )}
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

      {/* Manual WIP & Stage Quick Modal */}
      {manualWipTarget.open && (
        <ManualWipModal
          workOrders={workOrders}
          initialWo={manualWipTarget.wo}
          onClose={() => setManualWipTarget({ open: false, wo: null })}
          onSaved={async (message) => {
            setManualWipTarget({ open: false, wo: null });
            setWipBanner(message);
            await loadWorkOrders();
          }}
        />
      )}

      {/* Step 4 Assign Wizard Modal */}
      {showAssign && (
        <div className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-xs flex items-center justify-center p-4 animate-backdrop-in">
          <div className="bg-white border border-slate-200 rounded-xl shadow-xl max-w-5xl w-full max-h-[92vh] overflow-y-auto p-5 space-y-4 animate-modal-in">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h2 className="text-base font-bold text-slate-900">Assign to Manufacturer (Create Work Order)</h2>
                <p className="text-xs text-slate-500">Combine multiple client orders, apply free stock, and review MOQ automatically.</p>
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
                  onChange={(e) => setMfgId(Number(e.target.value))}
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
                <label className="block text-xs font-medium text-neutral-700 mb-1">Assign Date</label>
                <SingleDateInput
                  value={assignDate}
                  onChange={setAssignDate}
                  ariaLabel="Assign Date"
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
                        <th className="py-1.5 px-2.5">Order Date</th>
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
                            <td className="py-1.5 px-2.5 font-mono text-neutral-600">{l.orderDate || '-'}</td>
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

            {/* Step 4 Stock + MOQ Summary (Optional, collapsed by default behind arrow toggle) */}
            {assignPreview.rows.length > 0 && (
              <div className="border border-neutral-200 rounded bg-neutral-50/60">
                <button
                  type="button"
                  onClick={() => setShowReviewStockMoq((v) => !v)}
                  aria-expanded={showReviewStockMoq}
                  className="w-full flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-left hover:bg-neutral-100/70 transition-colors rounded"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    {showReviewStockMoq ? (
                      <ChevronDown className="w-4 h-4 shrink-0 text-neutral-600" />
                    ) : (
                      <ChevronRight className="w-4 h-4 shrink-0 text-neutral-600" />
                    )}
                    <span className="text-xs font-semibold text-neutral-800">
                      2. Review Stock Deduction & MOQ ({activeMfg?.name}, MOQ {assignPreview.moq} per design)
                    </span>
                    <span className="text-xs text-neutral-500">· Optional</span>
                  </div>
                  <div className="flex items-center gap-3 text-xs text-neutral-600 font-mono tabular-nums">
                    <span>
                      To Vendor: <strong className="text-neutral-900">{assignPreview.rows.reduce((a, b) => a + b.toVendor, 0)}</strong>
                    </span>
                    <span className="font-sans text-neutral-500">{showReviewStockMoq ? 'Hide' : 'Open to review / fill'}</span>
                  </div>
                </button>

                {showReviewStockMoq && (
                  <div className="p-3 pt-2 border-t border-neutral-200 bg-white space-y-2.5 rounded-b">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <button
                          type="button"
                          onClick={() => {
                            const next: Record<number, boolean> = {};
                            for (const r of assignPreview.rows) next[r.variationId] = r.stockAvailable > 0;
                            setUseStockByVar((prev) => ({ ...prev, ...next }));
                          }}
                          className="px-2.5 py-1 border border-neutral-300 rounded hover:bg-neutral-50 font-medium"
                        >
                          Use Available Stock
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            const next: Record<number, number> = {};
                            for (const r of assignPreview.rows) {
                              if (r.suggestedExtra > 0) next[r.variationId] = r.suggestedExtra;
                            }
                            setExtraMoqOverride(next);
                          }}
                          className="px-2.5 py-1 border border-neutral-300 rounded hover:bg-neutral-50 font-medium"
                        >
                          Auto-Fill MOQ ({assignPreview.moq}/design)
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setUseStockByVar({});
                            setExtraMoqOverride({});
                          }}
                          className="px-2 py-1 text-neutral-600 hover:text-neutral-900 underline"
                        >
                          Reset to 0
                        </button>
                      </div>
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
        <div className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-xs flex items-center justify-center p-4 animate-backdrop-in">
          <div className="bg-white border border-slate-200 rounded-xl shadow-xl max-w-2xl w-full p-5 space-y-4 animate-modal-in">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="text-base font-bold text-slate-900">
                {reviseWo.status === 'Draft' ? `Edit Draft ${reviseWo.woNumber}` : `Revise ${reviseWo.woNumber} (Creates Rev ${reviseWo.revision + 1})`}
              </h3>
              <button type="button" onClick={() => setReviseWo(null)} className="p-1 text-neutral-500">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-neutral-700 mb-1">Expected Delivery Date</label>
                <SingleDateInput
                  value={reviseDate}
                  onChange={setReviseDate}
                  ariaLabel="Expected Delivery Date"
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

      {/* Delete Work Order Confirmation Modal */}
      {deleteWoTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-xs flex items-center justify-center p-4 animate-backdrop-in">
          <div className="bg-white border border-slate-200 rounded-xl shadow-xl max-w-md w-full p-5 space-y-4 animate-modal-in">
            <h3 className="text-base font-bold text-slate-900">
              Delete Work Order {deleteWoTarget.woNumber}?
            </h3>
            <p className="text-xs text-slate-600 leading-relaxed">
              This permanently removes work order <span className="font-mono font-bold">{deleteWoTarget.woNumber}</span> for{' '}
              <span className="font-bold">{deleteWoTarget.manufacturerName}</span> and returns linked client order lines back to Unassigned.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={deletingWo}
                onClick={() => setDeleteWoTarget(null)}
                className="px-3.5 py-2 text-xs font-semibold text-slate-700 bg-slate-100 rounded-lg hover:bg-slate-200 active:scale-[0.98] disabled:opacity-50"
              >
                Keep Work Order
              </button>
              <button
                type="button"
                disabled={deletingWo}
                onClick={confirmDeleteWorkOrder}
                className="px-3.5 py-2 text-xs font-semibold text-white bg-red-600 rounded-lg hover:bg-red-700 active:scale-[0.98] disabled:opacity-50"
              >
                {deletingWo ? 'Deleting...' : 'Delete Permanently'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
