import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Calendar,
  Check,
  ChevronDown,
  ChevronRight,
  FileDown,
  FileSpreadsheet,
  Filter,
  RotateCcw,
  Search,
  X,
} from 'lucide-react';
import { apiFetch, downloadAuthFile } from '../api';
import type {
  AssignPoolLine,
  DemandClientDetail,
  DemandDesignRow,
  DemandSummaryData,
  DemandWoRef,
  ManufacturerItem,
} from '../types';
import { generateDemandSummaryPdf } from '../utils/pdfGenerator';
import {
  DateRangePickerPopover,
  SingleDateInput,
  computePresetDates,
  formatRangeLabel,
  type QuickDatePreset,
} from './DatePickers';
import { NumericInput } from './NumericInput';
import { ProductImage } from './ProductImage';

interface DemandSummaryViewProps {
  isAdmin: boolean;
  canViewWeight: boolean;
  canAssign: boolean;
  onAssignSelected?: (designIds: number[]) => void;
  onOpenWorkOrders?: () => void;
}

type DatePreset = 'today' | 'yesterday' | 'last7' | 'month' | 'all' | 'custom';
type ConditionFilter =
  | 'unassigned'
  | 'assigned'
  | 'needs_prod'
  | 'stock_covered'
  | 'today_orders'
  | 'multi_client'
  | 'all';
type SortKey = 'code_asc' | 'unassigned_desc' | 'clients_desc' | 'qty_desc';
type WoGroupingMode = 'consolidated' | 'by_category' | 'by_client';
type StockPolicy = 'none' | 'auto';

function addDaysIso(dateIso: string, days: number): string {
  const d = new Date(`${dateIso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function mergeWoRefs(refs: DemandWoRef[]): DemandWoRef[] {
  const map = new Map<string, DemandWoRef>();
  for (const r of refs) map.set(r.woNumber, r);
  return Array.from(map.values());
}

export function DemandSummaryView({
  isAdmin,
  canViewWeight,
  canAssign,
  onOpenWorkOrders,
}: DemandSummaryViewProps) {
  const todayStr = useMemo(() => new Date().toISOString().slice(0, 10), []);

  const [preset, setPreset] = useState<DatePreset>('last7');
  const [quickUiPreset, setQuickUiPreset] = useState<QuickDatePreset>('last7');
  const [fromDate, setFromDate] = useState(() => addDaysIso(new Date().toISOString().slice(0, 10), -6));
  const [toDate, setToDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [showCustomPicker, setShowCustomPicker] = useState(false);
  const customDateBtnRef = useRef<HTMLButtonElement | null>(null);
  const [data, setData] = useState<DemandSummaryData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [successBanner, setSuccessBanner] = useState<{ message: string; woNumbers: string[] } | null>(null);

  // Filters & sorting (Unassigned only by default)
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [clientFilter, setClientFilter] = useState('all');
  const [finishFilter, setFinishFilter] = useState('all');
  const [conditionFilter, setConditionFilter] = useState<ConditionFilter>('unassigned');
  const [sortBy, setSortBy] = useState<SortKey>('code_asc');

  // Table expansion, variation-level selection, remarks & details modal
  const [expandedDesigns, setExpandedDesigns] = useState<Set<number>>(new Set());
  const [selectedVariations, setSelectedVariations] = useState<Set<number>>(new Set());
  const [remarkDrafts, setRemarkDrafts] = useState<Record<number, string>>({});
  const [savingRemarkId, setSavingRemarkId] = useState<number | null>(null);
  const [whoModal, setWhoModal] = useState<{ title: string; clients: DemandClientDetail[] } | null>(null);

  // Integrated Assign Modal state
  const [showAssignModal, setShowAssignModal] = useState(false);
  const [assignModalTitle, setAssignModalTitle] = useState('Assign to Manufacturer (Create Work Order)');
  const [manufacturers, setManufacturers] = useState<ManufacturerItem[]>([]);
  const [pool, setPool] = useState<AssignPoolLine[]>([]);
  const [scopedPoolIds, setScopedPoolIds] = useState<Set<number> | null>(null);
  const [showAllPoolLines, setShowAllPoolLines] = useState(false);
  const [mfgId, setMfgId] = useState<number>(0);
  const [assignDate, setAssignDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [woNotes, setWoNotes] = useState('');
  const [woGrouping, setWoGrouping] = useState<WoGroupingMode>('consolidated');
  const [stockPolicy, setStockPolicy] = useState<StockPolicy>('none');
  const [showReviewStockMoq, setShowReviewStockMoq] = useState(false);
  const [selectedLines, setSelectedLines] = useState<Record<number, number>>({});
  const [useStockByVar, setUseStockByVar] = useState<Record<number, boolean>>({});
  const [extraMoqOverride, setExtraMoqOverride] = useState<Record<number, number>>({});
  const [belowMoqAgreed, setBelowMoqAgreed] = useState(false);
  const [belowMoqReason, setBelowMoqReason] = useState('');
  const [savingWo, setSavingWo] = useState(false);
  const [assignError, setAssignError] = useState('');

  async function loadSummary(nextPreset = preset, nextFrom = fromDate, nextTo = toDate) {
    setLoading(true);
    setError('');
    try {
      const qs = new URLSearchParams({ preset: nextPreset, from: nextFrom, to: nextTo });
      const res = await apiFetch<DemandSummaryData>(`/api/demand-summary?${qs.toString()}`);
      setData(res);
      const rMap: Record<number, string> = {};
      for (const d of res.designs) rMap[d.designId] = d.remark || '';
      setRemarkDrafts(rMap);
      setSelectedVariations(new Set());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load assign orders view');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (preset !== 'custom') {
      loadSummary(preset, fromDate, toDate);
    }
  }, [preset]);

  function handlePresetClick(key: DatePreset) {
    if (key === 'custom') {
      setShowCustomPicker((v) => !v);
      return;
    }
    setShowCustomPicker(false);
    setQuickUiPreset(key);
    const { from, to } = computePresetDates(key);
    setFromDate(from);
    setToDate(to);
    setPreset(key);
  }

  function handleRangePopoverApply(from: string, to: string, pickedPreset: QuickDatePreset) {
    setQuickUiPreset(pickedPreset);
    setFromDate(from);
    setToDate(to);
    if (
      pickedPreset === 'today' ||
      pickedPreset === 'yesterday' ||
      pickedPreset === 'last7' ||
      pickedPreset === 'month' ||
      pickedPreset === 'all'
    ) {
      if (preset === pickedPreset) {
        loadSummary(pickedPreset, from, to);
      } else {
        setPreset(pickedPreset);
      }
    } else {
      setPreset('custom');
      loadSummary('custom', from, to);
    }
  }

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

  const filterOptions = useMemo(() => {
    const categories = new Set<string>();
    const clients = new Map<number, string>();
    const finishes = new Set<string>();
    if (data) {
      for (const d of data.designs) {
        if (d.category) categories.add(d.category);
        for (const v of d.variations) {
          if (v.finish) finishes.add(v.finish);
        }
        for (const c of d.clientDetails) {
          clients.set(c.clientId, c.clientName);
        }
      }
    }
    return {
      categories: Array.from(categories).sort((a, b) => a.localeCompare(b)),
      clients: Array.from(clients.entries())
        .map(([id, name]) => ({ id, name }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      finishes: Array.from(finishes).sort((a, b) => a.localeCompare(b)),
    };
  }, [data]);

  function matchesClientContext(c: DemandClientDetail, qLower: string): boolean {
    if (clientFilter !== 'all' && String(c.clientId) !== clientFilter) return false;
    if (finishFilter !== 'all' && c.finish !== finishFilter) return false;
    if (!qLower) return true;
    return (
      c.clientName.toLowerCase().includes(qLower) ||
      c.orderNumber.toLowerCase().includes(qLower) ||
      c.sku.toLowerCase().includes(qLower) ||
      c.finish.toLowerCase().includes(qLower)
    );
  }

  const { filteredDesigns, conditionCounts, todayUnassignedSummary } = useMemo(() => {
    const emptyCounts: Record<ConditionFilter, number> = {
      unassigned: 0,
      assigned: 0,
      needs_prod: 0,
      stock_covered: 0,
      today_orders: 0,
      multi_client: 0,
      all: 0,
    };
    if (!data) {
      return {
        filteredDesigns: [] as DemandDesignRow[],
        conditionCounts: emptyCounts,
        todayUnassignedSummary: { pieces: 0, lineIds: [] as number[] },
      };
    }

    const qLower = searchQuery.trim().toLowerCase();
    const todayLineIds: number[] = [];
    let todayUnassignedPieces = 0;

    for (const d of data.designs) {
      for (const c of d.clientDetails) {
        if (c.orderDate === todayStr && c.unassigned > 0) {
          todayLineIds.push(c.orderLineId);
          todayUnassignedPieces += c.unassigned;
        }
      }
    }

    // Apply search + category + client + finish first
    const scopedDesigns: DemandDesignRow[] = [];
    for (const d of data.designs) {
      if (categoryFilter !== 'all' && (d.category || '') !== categoryFilter) continue;

      const designSelfMatchesSearch =
        !qLower ||
        d.designCode.toLowerCase().includes(qLower) ||
        d.name.toLowerCase().includes(qLower) ||
        (d.category || '').toLowerCase().includes(qLower) ||
        (d.linkedWos || []).some(
          (w) =>
            w.woNumber.toLowerCase().includes(qLower) || w.manufacturerName.toLowerCase().includes(qLower)
        );

      const matchedVariations = d.variations
        .map((v) => {
          if (finishFilter !== 'all' && v.finish !== finishFilter) return null;
          const varSelfMatchesSearch =
            designSelfMatchesSearch ||
            v.sku.toLowerCase().includes(qLower) ||
            v.finish.toLowerCase().includes(qLower) ||
            v.size.toLowerCase().includes(qLower) ||
            (v.linkedWos || []).some(
              (w) =>
                w.woNumber.toLowerCase().includes(qLower) || w.manufacturerName.toLowerCase().includes(qLower)
            );

          const matchedClients = v.clientDetails.filter((c) => {
            if (clientFilter !== 'all' && String(c.clientId) !== clientFilter) return false;
            if (!qLower) return true;
            return varSelfMatchesSearch || matchesClientContext(c, qLower);
          });

          if (matchedClients.length === 0) return null;

          const useScopedTotals = clientFilter !== 'all' || (!varSelfMatchesSearch && Boolean(qLower));
          const qty = useScopedTotals ? matchedClients.reduce((s, c) => s + c.qty, 0) : v.qty;
          const unassigned = useScopedTotals ? matchedClients.reduce((s, c) => s + c.unassigned, 0) : v.unassigned;
          const assigned = useScopedTotals
            ? matchedClients.reduce((s, c) => s + (c.assigned ?? Math.max(0, c.qty - c.unassigned)), 0)
            : v.assigned ?? Math.max(0, v.qty - v.unassigned);
          const clientsCount = new Set(matchedClients.map((c) => c.clientId)).size;
          const toArrange = Math.max(0, unassigned - v.stockAvailable);
          const linkedWos = mergeWoRefs(matchedClients.flatMap((c) => c.linkedWos || []));

          return {
            ...v,
            qty,
            assigned,
            unassigned,
            clientsCount,
            toArrange,
            linkedWos: linkedWos.length > 0 ? linkedWos : v.linkedWos || [],
            clientDetails: matchedClients,
          };
        })
        .filter((v): v is NonNullable<typeof v> => v !== null);

      if (matchedVariations.length === 0) continue;

      const allDesignClients = matchedVariations.flatMap((v) => v.clientDetails);
      const designClientsCount = new Set(allDesignClients.map((c) => c.clientId)).size;
      const qty = matchedVariations.reduce((s, v) => s + v.qty, 0);
      const unassigned = matchedVariations.reduce((s, v) => s + v.unassigned, 0);
      const assigned = matchedVariations.reduce((s, v) => s + (v.assigned ?? 0), 0);
      const stockAvailable = matchedVariations.reduce((s, v) => s + v.stockAvailable, 0);
      const toArrange = matchedVariations.reduce((s, v) => s + v.toArrange, 0);
      const linkedWos = mergeWoRefs(matchedVariations.flatMap((v) => v.linkedWos || []));

      scopedDesigns.push({
        ...d,
        qty,
        assigned,
        unassigned,
        stockAvailable,
        toArrange,
        clientsCount: designClientsCount,
        linkedWos,
        variations: matchedVariations,
        clientDetails: allDesignClients,
      });
    }

    const hasTodayOrder = (d: DemandDesignRow) =>
      d.clientDetails.some((c) => c.orderDate === todayStr && c.unassigned > 0);

    emptyCounts.all = scopedDesigns.length;
    for (const d of scopedDesigns) {
      if (d.unassigned > 0) emptyCounts.unassigned += 1;
      if ((d.assigned ?? 0) > 0) emptyCounts.assigned += 1;
      if (d.toArrange > 0) emptyCounts.needs_prod += 1;
      if (d.unassigned > 0 && d.toArrange === 0) emptyCounts.stock_covered += 1;
      if (hasTodayOrder(d)) emptyCounts.today_orders += 1;
      if (d.clientsCount >= 2 && d.unassigned > 0) emptyCounts.multi_client += 1;
    }

    // Slice design/variation rows cleanly according to active tab so Assigned vs Unassigned stay completely clean!
    const slicedDesigns: DemandDesignRow[] = [];
    for (const d of scopedDesigns) {
      if (conditionFilter === 'unassigned' || conditionFilter === 'needs_prod' || conditionFilter === 'stock_covered' || conditionFilter === 'today_orders' || conditionFilter === 'multi_client') {
        if (d.unassigned <= 0) continue;
        if (conditionFilter === 'needs_prod' && d.toArrange <= 0) continue;
        if (conditionFilter === 'stock_covered' && d.toArrange > 0) continue;
        if (conditionFilter === 'today_orders' && !hasTodayOrder(d)) continue;
        if (conditionFilter === 'multi_client' && d.clientsCount < 2) continue;

        // Show only variations & client lines that still have unassigned pieces
        const openVars = d.variations
          .map((v) => {
            const openClients = v.clientDetails.filter((c) => {
              if (c.unassigned <= 0) return false;
              if (conditionFilter === 'today_orders' && c.orderDate !== todayStr) return false;
              return true;
            });
            if (openClients.length === 0) return null;
            const openQty = openClients.reduce((s, c) => s + c.qty, 0);
            const openUnassigned = openClients.reduce((s, c) => s + c.unassigned, 0);
            return {
              ...v,
              qty: openQty,
              unassigned: openUnassigned,
              clientsCount: new Set(openClients.map((c) => c.clientId)).size,
              toArrange: Math.max(0, openUnassigned - v.stockAvailable),
              clientDetails: openClients,
            };
          })
          .filter((v): v is NonNullable<typeof v> => v !== null);

        if (openVars.length === 0) continue;
        const openClientDetails = openVars.flatMap((v) => v.clientDetails);
        slicedDesigns.push({
          ...d,
          qty: openVars.reduce((s, v) => s + v.qty, 0),
          unassigned: openVars.reduce((s, v) => s + v.unassigned, 0),
          stockAvailable: openVars.reduce((s, v) => s + v.stockAvailable, 0),
          toArrange: openVars.reduce((s, v) => s + v.toArrange, 0),
          clientsCount: new Set(openClientDetails.map((c) => c.clientId)).size,
          variations: openVars,
          clientDetails: openClientDetails,
        });
      } else if (conditionFilter === 'assigned') {
        if ((d.assigned ?? 0) <= 0) continue;
        const assignedVars = d.variations
          .map((v) => {
            const aClients = v.clientDetails.filter((c) => (c.assigned ?? Math.max(0, c.qty - c.unassigned)) > 0);
            if (aClients.length === 0) return null;
            const aQty = aClients.reduce((s, c) => s + (c.assigned ?? Math.max(0, c.qty - c.unassigned)), 0);
            return {
              ...v,
              assigned: aQty,
              clientsCount: new Set(aClients.map((c) => c.clientId)).size,
              linkedWos: mergeWoRefs(aClients.flatMap((c) => c.linkedWos || [])),
              clientDetails: aClients,
            };
          })
          .filter((v): v is NonNullable<typeof v> => v !== null);

        if (assignedVars.length === 0) continue;
        const aClientsAll = assignedVars.flatMap((v) => v.clientDetails);
        slicedDesigns.push({
          ...d,
          assigned: assignedVars.reduce((s, v) => s + (v.assigned ?? 0), 0),
          clientsCount: new Set(aClientsAll.map((c) => c.clientId)).size,
          linkedWos: mergeWoRefs(assignedVars.flatMap((v) => v.linkedWos || [])),
          variations: assignedVars,
          clientDetails: aClientsAll,
        });
      } else {
        slicedDesigns.push(d);
      }
    }

    slicedDesigns.sort((a, b) => {
      if (sortBy === 'unassigned_desc') return b.unassigned - a.unassigned || a.designCode.localeCompare(b.designCode);
      if (sortBy === 'clients_desc') return b.clientsCount - a.clientsCount || b.qty - a.qty;
      if (sortBy === 'qty_desc') return b.qty - a.qty || a.designCode.localeCompare(b.designCode);
      return a.designCode.localeCompare(b.designCode);
    });

    return {
      filteredDesigns: slicedDesigns,
      conditionCounts: emptyCounts,
      todayUnassignedSummary: { pieces: todayUnassignedPieces, lineIds: todayLineIds },
    };
  }, [data, searchQuery, categoryFilter, clientFilter, finishFilter, conditionFilter, sortBy, todayStr]);

  const filteredSummary = useMemo(() => {
    const orderSet = new Set<string>();
    const clientSet = new Set<number>();
    let totalPieces = 0;
    let totalAssigned = 0;
    let totalUnassigned = 0;
    let totalStock = 0;
    let totalToArrange = 0;
    let totalWeight = 0;

    for (const d of filteredDesigns) {
      totalPieces += d.qty;
      totalAssigned += d.assigned ?? 0;
      totalUnassigned += d.unassigned;
      totalStock += d.stockAvailable;
      totalToArrange += d.toArrange;
      for (const c of d.clientDetails) {
        orderSet.add(c.orderNumber);
        clientSet.add(c.clientId);
        if (typeof c.weight === 'number') totalWeight += c.weight;
      }
    }
    return {
      totalOrders: orderSet.size,
      totalClients: clientSet.size,
      totalPieces,
      totalAssigned,
      unassignedPieces: totalUnassigned,
      totalStock,
      totalToArrange,
      totalWeight: Math.round(totalWeight * 100) / 100,
    };
  }, [filteredDesigns]);

  const isAssignedTab = conditionFilter === 'assigned';

  const hasActiveFilters =
    searchQuery.trim() !== '' ||
    categoryFilter !== 'all' ||
    clientFilter !== 'all' ||
    finishFilter !== 'all' ||
    conditionFilter !== 'unassigned' ||
    sortBy !== 'code_asc';

  function resetAllFilters() {
    setSearchQuery('');
    setCategoryFilter('all');
    setClientFilter('all');
    setFinishFilter('all');
    setConditionFilter('unassigned');
    setSortBy('code_asc');
  }

  function toggleExpand(id: number) {
    setExpandedDesigns((prev) => {
      const n = new Set(prev);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  }

  function toggleDesignSelection(d: DemandDesignRow) {
    const unassignedVarIds = d.variations.filter((v) => v.unassigned > 0).map((v) => v.variationId);
    if (unassignedVarIds.length === 0) return;
    const allSelected = unassignedVarIds.every((vid) => selectedVariations.has(vid));
    setSelectedVariations((prev) => {
      const n = new Set(prev);
      for (const vid of unassignedVarIds) {
        if (allSelected) n.delete(vid);
        else n.add(vid);
      }
      return n;
    });
  }

  function toggleVariationSelection(variationId: number) {
    setSelectedVariations((prev) => {
      const n = new Set(prev);
      if (n.has(variationId)) n.delete(variationId);
      else n.add(variationId);
      return n;
    });
  }

  const allVisibleUnassignedVarIds = useMemo(() => {
    const ids: number[] = [];
    for (const d of filteredDesigns) {
      for (const v of d.variations) {
        if (v.unassigned > 0) ids.push(v.variationId);
      }
    }
    return ids;
  }, [filteredDesigns]);

  const allVisibleSelected =
    allVisibleUnassignedVarIds.length > 0 && allVisibleUnassignedVarIds.every((id) => selectedVariations.has(id));

  function toggleSelectAllVisible() {
    setSelectedVariations((prev) => {
      const n = new Set(prev);
      if (allVisibleSelected) {
        for (const id of allVisibleUnassignedVarIds) n.delete(id);
      } else {
        for (const id of allVisibleUnassignedVarIds) n.add(id);
      }
      return n;
    });
  }

  function selectByQuickCondition(kind: 'needs_prod' | 'today_orders' | 'multi_client') {
    const next = new Set<number>();
    for (const d of filteredDesigns) {
      if (kind === 'multi_client' && d.clientsCount < 2) continue;
      for (const v of d.variations) {
        if (v.unassigned <= 0) continue;
        if (kind === 'needs_prod' && v.toArrange <= 0) continue;
        if (kind === 'today_orders' && !v.clientDetails.some((c) => c.unassigned > 0 && c.orderDate === todayStr)) {
          continue;
        }
        next.add(v.variationId);
      }
    }
    setSelectedVariations(next);
  }

  async function openAssignModalWithLines(targetOrderLineIds: number[], title: string) {
    setAssignError('');
    try {
      const res = await apiFetch<{ manufacturers: ManufacturerItem[]; pool: AssignPoolLine[] }>('/api/assign/pool');
      setManufacturers(res.manufacturers);
      setPool(res.pool);
      const firstMfg = res.manufacturers[0];
      if (firstMfg) setMfgId(firstMfg.id);

      const targetSet = new Set(targetOrderLineIds);
      setScopedPoolIds(targetSet.size > 0 ? targetSet : null);
      setShowAllPoolLines(targetSet.size === 0);

      const initSel: Record<number, number> = {};
      const initUseStock: Record<number, boolean> = {};
      for (const l of res.pool) {
        // Optional Section 2 stays 0 by default until explicitly enabled/filled by user!
        initUseStock[l.variationId] = false;
        if (targetSet.has(l.orderLineId)) {
          initSel[l.orderLineId] = l.qtyUnassigned;
        }
      }
      setSelectedLines(initSel);
      setUseStockByVar(initUseStock);
      setExtraMoqOverride({});
      setBelowMoqAgreed(false);
      setBelowMoqReason('');
      setAssignDate(todayStr);
      setWoNotes('');
      setWoGrouping('consolidated');
      setStockPolicy('none');
      setShowReviewStockMoq(false);
      setAssignModalTitle(title);
      setShowAssignModal(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load unassigned orders pool');
    }
  }

  function getOrderLineIdsForSelection(onlySelected: boolean): number[] {
    const ids = new Set<number>();
    for (const d of filteredDesigns) {
      for (const v of d.variations) {
        if (onlySelected && !selectedVariations.has(v.variationId)) continue;
        for (const c of v.clientDetails) {
          if (c.unassigned > 0) ids.add(c.orderLineId);
        }
      }
    }
    return Array.from(ids);
  }

  function handleOpenAssignSelected() {
    const lineIds = getOrderLineIdsForSelection(true);
    if (lineIds.length === 0) {
      setError('Select at least one variation with unassigned pieces.');
      return;
    }
    openAssignModalWithLines(lineIds, `Assign Selected (${selectedVariations.size} Variations)`);
  }

  function handleOpenAssignFiltered() {
    const lineIds = getOrderLineIdsForSelection(false);
    if (lineIds.length === 0) {
      setError('No unassigned order lines match the current filters.');
      return;
    }
    const label = preset === 'today' ? "Assign Today's Orders" : 'Assign Filtered Orders';
    openAssignModalWithLines(lineIds, `${label} (${filteredSummary.unassignedPieces} pcs)`);
  }

  function handleOpenAssignToday() {
    if (todayUnassignedSummary.lineIds.length === 0) {
      setError("No unassigned pieces found in today's orders.");
      return;
    }
    openAssignModalWithLines(
      todayUnassignedSummary.lineIds,
      `Assign Today's Orders (${todayUnassignedSummary.pieces} pcs)`
    );
  }

  const visibleModalPool = useMemo(() => {
    if (showAllPoolLines || !scopedPoolIds) return pool;
    return pool.filter((l) => scopedPoolIds.has(l.orderLineId));
  }, [pool, scopedPoolIds, showAllPoolLines]);

  const activeMfg = useMemo(() => manufacturers.find((m) => m.id === mfgId) || null, [manufacturers, mfgId]);

  function applyStockPolicy(policy: StockPolicy) {
    setStockPolicy(policy);
    setUseStockByVar((prev) => {
      const next = { ...prev };
      for (const l of pool) {
        next[l.variationId] = policy === 'auto';
      }
      return next;
    });
  }

  function applyModalLineCondition(mode: 'all' | 'today' | 'clear') {
    setSelectedLines((prev) => {
      const next = { ...prev };
      for (const l of visibleModalPool) {
        if (mode === 'clear') {
          next[l.orderLineId] = 0;
        } else if (mode === 'all') {
          next[l.orderLineId] = l.qtyUnassigned;
        } else if (mode === 'today') {
          next[l.orderLineId] = l.orderDate === todayStr ? l.qtyUnassigned : 0;
        }
      }
      return next;
    });
  }

  const assignPreview = useMemo(() => {
    const varMap = new Map<
      number,
      {
        variationId: number;
        designId: number;
        designCode: string;
        designName: string;
        category: string;
        sku: string;
        finish: string;
        size: string;
        photoUrl: string;
        stockAvailable: number;
        demand: number;
        allocations: Array<{ orderLineId: number; qty: number; clientId: number; clientName: string }>;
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
          category: line.category || 'Jewelry',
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
      entry.allocations.push({
        orderLineId: line.orderLineId,
        qty: q,
        clientId: line.clientId,
        clientName: line.clientName,
      });
    }

    const items = Array.from(varMap.values()).map((it) => {
      // Optional stock deduction: only deducted if user enabled it (via Auto-Deduct or checkbox inside Section 2)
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

    const finalRows = items.map((it) => {
      const designSum = designTotals.get(it.designId) || 0;
      let suggestedExtra = 0;
      if (designSum > 0 && designSum < moq && designFirstVar.get(it.designId) === it.variationId) {
        suggestedExtra = moq - designSum;
      }
      const hasOverride = it.variationId in extraMoqOverride;
      // Optional Section 2 Extra MOQ stays 0 unless explicitly filled or Auto-Fill MOQ clicked
      const extraMoq =
        belowMoqAgreed || woGrouping === 'by_client'
          ? 0
          : hasOverride
          ? extraMoqOverride[it.variationId]
          : 0;
      const toVendor = it.toManufacture + extraMoq;
      return { ...it, suggestedExtra, extraMoq, toVendor };
    });

    let woCount = finalRows.length > 0 ? 1 : 0;
    if (finalRows.length > 0 && woGrouping === 'by_category') {
      woCount = new Set(finalRows.map((r) => r.category)).size;
    } else if (finalRows.length > 0 && woGrouping === 'by_client') {
      woCount = new Set(finalRows.flatMap((r) => r.allocations.map((a) => a.clientId))).size;
    }

    return { rows: finalRows, moq, woCount };
  }, [pool, selectedLines, useStockByVar, extraMoqOverride, activeMfg, belowMoqAgreed, woGrouping]);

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
      const createdWoNumbers: string[] = [];

      if (woGrouping === 'consolidated') {
        const res = await apiFetch<{ id: number; woNumber: string }>('/api/work-orders', {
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
              clientAllocations: r.allocations.map((a) => ({ orderLineId: a.orderLineId, qty: a.qty })),
            })),
          }),
        });
        createdWoNumbers.push(res.woNumber);
      } else if (woGrouping === 'by_category') {
        const byCat = new Map<string, typeof assignPreview.rows>();
        for (const r of assignPreview.rows) {
          const list = byCat.get(r.category) || [];
          list.push(r);
          byCat.set(r.category, list);
        }
        for (const [cat, rows] of byCat.entries()) {
          const res = await apiFetch<{ id: number; woNumber: string }>('/api/work-orders', {
            method: 'POST',
            body: JSON.stringify({
              manufacturerId: mfgId,
              assignDate,
              notes: [woNotes.trim(), `Category: ${cat}`].filter(Boolean).join(' · '),
              belowMoqReason: belowMoqAgreed ? belowMoqReason.trim() : '',
              saveMode,
              items: rows.map((r) => ({
                variationId: r.variationId,
                qtyFromStock: r.fromStock,
                qtyExtraMoq: r.extraMoq,
                clientAllocations: r.allocations.map((a) => ({ orderLineId: a.orderLineId, qty: a.qty })),
              })),
            }),
          });
          createdWoNumbers.push(res.woNumber);
        }
      } else {
        const byClient = new Map<
          number,
          { clientName: string; lines: Map<number, { variationId: number; stockAvail: number; useStock: boolean; allocs: Array<{ orderLineId: number; qty: number }> }> }
        >();
        for (const r of assignPreview.rows) {
          for (const a of r.allocations) {
            let cg = byClient.get(a.clientId);
            if (!cg) {
              cg = { clientName: a.clientName, lines: new Map() };
              byClient.set(a.clientId, cg);
            }
            let vl = cg.lines.get(r.variationId);
            if (!vl) {
              vl = { variationId: r.variationId, stockAvail: r.stockAvailable, useStock: r.useStock, allocs: [] };
              cg.lines.set(r.variationId, vl);
            }
            vl.allocs.push({ orderLineId: a.orderLineId, qty: a.qty });
          }
        }
        const remainingStock = new Map<number, number>();
        for (const r of assignPreview.rows) remainingStock.set(r.variationId, r.stockAvailable);

        for (const cg of byClient.values()) {
          const itemsPayload = Array.from(cg.lines.values()).map((vl) => {
            const clientQty = vl.allocs.reduce((s, a) => s + a.qty, 0);
            const avail = remainingStock.get(vl.variationId) || 0;
            const fromStock = vl.useStock ? Math.min(avail, clientQty) : 0;
            remainingStock.set(vl.variationId, Math.max(0, avail - fromStock));
            return {
              variationId: vl.variationId,
              qtyFromStock: fromStock,
              qtyExtraMoq: 0,
              clientAllocations: vl.allocs,
            };
          });

          const res = await apiFetch<{ id: number; woNumber: string }>('/api/work-orders', {
            method: 'POST',
            body: JSON.stringify({
              manufacturerId: mfgId,
              assignDate,
              notes: [woNotes.trim(), `Client: ${cg.clientName}`].filter(Boolean).join(' · '),
              belowMoqReason: belowMoqAgreed ? belowMoqReason.trim() : '',
              saveMode,
              items: itemsPayload,
            }),
          });
          createdWoNumbers.push(res.woNumber);
        }
      }

      setShowAssignModal(false);
      setSuccessBanner({
        message: `${createdWoNumbers.length === 1 ? 'Work Order' : `${createdWoNumbers.length} Work Orders`} (${createdWoNumbers.join(', ')}) ${
          saveMode === 'sent' ? 'created and marked as Sent' : 'saved as Draft'
        } for ${activeMfg?.name || 'Manufacturer'}.`,
        woNumbers: createdWoNumbers,
      });
      await loadSummary();
    } catch (err) {
      setAssignError(err instanceof Error ? err.message : 'Failed to create work order');
      const poolRes = await apiFetch<{ manufacturers: ManufacturerItem[]; pool: AssignPoolLine[] }>('/api/assign/pool').catch(
        () => null
      );
      if (poolRes) setPool(poolRes.pool);
    } finally {
      setSavingWo(false);
    }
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

  function handlePrintFilteredPdf() {
    if (!data) return;
    generateDemandSummaryPdf({
      ...data,
      summary: {
        ...data.summary,
        totalOrders: filteredSummary.totalOrders,
        totalClients: filteredSummary.totalClients,
        totalPieces: filteredSummary.totalPieces,
        unassignedPieces: filteredSummary.unassignedPieces,
      },
      designs: filteredDesigns,
    });
  }

  return (
    <div className="space-y-4">
      {/* Row 1: Date Range Presets + Export & Quick Today Action */}
      <div className="surface-card p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg border border-slate-200/70">
              {(
                [
                  ['today', 'Today'],
                  ['yesterday', 'Yesterday'],
                  ['last7', 'Last 7 Days'],
                  ['month', 'This Month'],
                  ['all', 'All Dates'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => handlePresetClick(key)}
                  className={`px-3 py-1.5 text-xs rounded-md whitespace-nowrap shrink-0 active:scale-[0.98] ${
                    preset === key
                      ? 'bg-slate-900 text-white font-bold shadow-xs'
                      : 'text-slate-600 font-medium hover:text-slate-900'
                  }`}
                >
                  {label}
                </button>
              ))}
              <button
                ref={customDateBtnRef}
                type="button"
                onClick={() => handlePresetClick('custom')}
                className={`px-3 py-1.5 text-xs rounded-md whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 active:scale-[0.98] ${
                  preset === 'custom'
                    ? 'bg-slate-900 text-white font-bold shadow-xs'
                    : 'text-slate-600 font-medium hover:text-slate-900'
                }`}
              >
                <Calendar className={`w-3.5 h-3.5 ${preset === 'custom' ? 'text-amber-300' : 'text-[#9A6B16]'}`} />
                {preset === 'custom'
                  ? quickUiPreset === 'last30'
                    ? 'Last 30 Days'
                    : quickUiPreset === 'last90'
                    ? 'Last 90 Days'
                    : quickUiPreset === 'lastMonth'
                    ? 'Last Month'
                    : formatRangeLabel(fromDate, toDate, 'Custom')
                  : 'Custom'}
              </button>
            </div>

            <DateRangePickerPopover
              open={showCustomPicker}
              onClose={() => setShowCustomPicker(false)}
              anchorRef={customDateBtnRef}
              fromDate={fromDate}
              toDate={toDate}
              activePreset={quickUiPreset}
              allowAllTime
              preferredAlign="left"
              onApply={handleRangePopoverApply}
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {data && (
              <>
                <button
                  type="button"
                  onClick={handlePrintFilteredPdf}
                  className="px-3 py-1.5 text-xs font-semibold border border-slate-300 rounded-lg hover:bg-slate-50 flex items-center gap-1.5 whitespace-nowrap shrink-0 active:scale-[0.98]"
                >
                  <FileDown className="w-3.5 h-3.5" />
                  Print PDF
                </button>
                <button
                  type="button"
                  onClick={handleDownloadExcel}
                  className="px-3 py-1.5 text-xs font-semibold border border-slate-300 rounded-lg hover:bg-slate-50 flex items-center gap-1.5 whitespace-nowrap shrink-0 active:scale-[0.98]"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5" />
                  Download Excel
                </button>
              </>
            )}

            {canAssign && preset !== 'today' && todayUnassignedSummary.pieces > 0 && (
              <button
                type="button"
                onClick={handleOpenAssignToday}
                className="px-3.5 py-1.5 text-xs font-semibold text-slate-900 bg-amber-50 border border-amber-300 hover:bg-amber-100 rounded-lg flex items-center gap-1.5 whitespace-nowrap shrink-0 active:scale-[0.98]"
              >
                Assign Today&apos;s Orders ({todayUnassignedSummary.pieces} pcs)
              </button>
            )}

            {canAssign && !isAssignedTab && selectedVariations.size > 0 && (
              <button
                type="button"
                onClick={handleOpenAssignSelected}
                className="px-3.5 py-1.5 text-xs font-semibold text-white bg-[#9A6B16] hover:bg-[#7e5610] rounded-lg flex items-center gap-1.5 shadow-xs whitespace-nowrap shrink-0 active:scale-[0.98]"
              >
                Assign Selected ({selectedVariations.size})
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            )}

            {canAssign && !isAssignedTab && selectedVariations.size === 0 && filteredSummary.unassignedPieces > 0 && (
              <button
                type="button"
                onClick={handleOpenAssignFiltered}
                className="px-3.5 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg flex items-center gap-1.5 shadow-xs whitespace-nowrap shrink-0 active:scale-[0.98]"
              >
                {preset === 'today'
                  ? `Assign Today's Orders (${filteredSummary.unassignedPieces} pcs)`
                  : `Assign All Filtered (${filteredSummary.unassignedPieces} pcs)`}
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Row 2: Search, Category, Client, Finish, Sort */}
        <div className="pt-2.5 border-t border-neutral-100 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5">
          <div className="lg:col-span-2 relative">
            <Search className="w-3.5 h-3.5 text-neutral-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search design code, SKU, client, order #, or WO #..."
              className="w-full pl-8 pr-7 py-1.5 text-xs border border-neutral-300 rounded bg-white focus:outline-none focus:border-neutral-900"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-neutral-400 hover:text-neutral-700"
                aria-label="Clear search"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <select
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            className="px-2.5 py-1.5 text-xs border border-neutral-300 rounded bg-white focus:outline-none focus:border-neutral-900"
          >
            <option value="all">All Categories</option>
            {filterOptions.categories.map((cat) => (
              <option key={cat} value={cat}>
                {cat}
              </option>
            ))}
          </select>

          <select
            value={clientFilter}
            onChange={(e) => setClientFilter(e.target.value)}
            className="px-2.5 py-1.5 text-xs border border-neutral-300 rounded bg-white focus:outline-none focus:border-neutral-900"
          >
            <option value="all">All Clients</option>
            {filterOptions.clients.map((cl) => (
              <option key={cl.id} value={String(cl.id)}>
                {cl.name}
              </option>
            ))}
          </select>

          <select
            value={finishFilter}
            onChange={(e) => setFinishFilter(e.target.value)}
            className="px-2.5 py-1.5 text-xs border border-neutral-300 rounded bg-white focus:outline-none focus:border-neutral-900"
          >
            <option value="all">All Finishes</option>
            {filterOptions.finishes.map((fn) => (
              <option key={fn} value={fn}>
                {fn}
              </option>
            ))}
          </select>

          <div className="flex items-center gap-2">
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortKey)}
              className="w-full px-2.5 py-1.5 text-xs border border-neutral-300 rounded bg-white focus:outline-none focus:border-neutral-900"
            >
              <option value="code_asc">Sort: Design Code</option>
              <option value="unassigned_desc">Sort: Most Unassigned</option>
              <option value="clients_desc">Sort: Most Clients</option>
              <option value="qty_desc">Sort: Highest Qty</option>
            </select>
            {hasActiveFilters && (
              <button
                type="button"
                onClick={resetAllFilters}
                title="Reset filters"
                className="px-2.5 py-1.5 text-xs font-medium text-neutral-700 border border-neutral-300 rounded hover:bg-neutral-50 flex items-center gap-1 whitespace-nowrap shrink-0"
              >
                <RotateCcw className="w-3 h-3" />
                Reset
              </button>
            )}
          </div>
        </div>

        {/* Row 3: Condition Filter Tabs (Unassigned by default + Consolidated Assigned Tab) */}
        <div className="pt-2.5 border-t border-neutral-100 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1 p-1 bg-neutral-100 rounded">
            {(
              [
                ['unassigned', `Unassigned (${conditionCounts.unassigned})`],
                ['assigned', `Assigned Consolidated (${conditionCounts.assigned})`],
                ['needs_prod', `Needs Production (${conditionCounts.needs_prod})`],
                ['stock_covered', `Stock Covered (${conditionCounts.stock_covered})`],
                ['today_orders', `Today's Orders (${conditionCounts.today_orders})`],
                ['multi_client', `Multi-Client 2+ (${conditionCounts.multi_client})`],
                ['all', `All (${conditionCounts.all})`],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => {
                  setConditionFilter(key);
                  setSelectedVariations(new Set());
                }}
                className={`px-2.5 py-1 text-xs font-medium rounded whitespace-nowrap shrink-0 transition-colors ${
                  conditionFilter === key
                    ? 'bg-white text-neutral-900 border border-neutral-200'
                    : 'text-neutral-600 hover:text-neutral-900'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {canAssign && !isAssignedTab && filteredDesigns.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="text-neutral-500 flex items-center gap-1 whitespace-nowrap">
                <Filter className="w-3 h-3" />
                Quick pick:
              </span>
              <button
                type="button"
                onClick={toggleSelectAllVisible}
                disabled={allVisibleUnassignedVarIds.length === 0}
                className="px-2.5 py-1 font-medium border border-neutral-300 rounded hover:bg-neutral-50 disabled:opacity-40 whitespace-nowrap shrink-0"
              >
                {allVisibleSelected ? 'Deselect Visible' : 'Select All Unassigned'}
              </button>
              <button
                type="button"
                onClick={() => selectByQuickCondition('needs_prod')}
                disabled={conditionCounts.needs_prod === 0}
                className="px-2.5 py-1 font-medium border border-neutral-300 rounded hover:bg-neutral-50 disabled:opacity-40 whitespace-nowrap shrink-0"
              >
                Needs Production
              </button>
              <button
                type="button"
                onClick={() => selectByQuickCondition('today_orders')}
                disabled={conditionCounts.today_orders === 0}
                className="px-2.5 py-1 font-medium border border-neutral-300 rounded hover:bg-neutral-50 disabled:opacity-40 whitespace-nowrap shrink-0"
              >
                Today&apos;s Only
              </button>
              {selectedVariations.size > 0 && (
                <button
                  type="button"
                  onClick={() => setSelectedVariations(new Set())}
                  className="px-2 py-1 text-neutral-600 hover:text-neutral-900 underline whitespace-nowrap shrink-0"
                >
                  Clear ({selectedVariations.size})
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Success Banner after inline WO creation */}
      {successBanner && (
        <div className="px-4 py-3 text-sm text-emerald-900 bg-emerald-50 border border-emerald-200 rounded flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Check className="w-4 h-4 text-emerald-700 shrink-0" />
            <span>{successBanner.message}</span>
          </div>
          <div className="flex items-center gap-3 shrink-0">
            {onOpenWorkOrders && (
              <button
                type="button"
                onClick={onOpenWorkOrders}
                className="px-3 py-1 text-xs font-medium text-white bg-emerald-800 hover:bg-emerald-900 rounded whitespace-nowrap"
              >
                View in Work Orders
              </button>
            )}
            <button
              type="button"
              onClick={() => setSuccessBanner(null)}
              className="text-xs font-medium text-emerald-800 hover:underline"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Summary Strip */}
      {data && (
        <div className="surface-card px-4 py-3 flex flex-wrap items-center justify-between gap-4 text-sm">
          <div className="flex flex-wrap items-center gap-6">
            <div>
              <span className="text-slate-500 font-medium">Orders: </span>
              <span className="font-mono font-extrabold tabular-nums text-slate-900">{filteredSummary.totalOrders}</span>
            </div>
            <div>
              <span className="text-slate-500 font-medium">Clients: </span>
              <span className="font-mono font-extrabold tabular-nums text-slate-900">{filteredSummary.totalClients}</span>
            </div>
            <div>
              <span className="text-slate-500 font-medium">{isAssignedTab ? 'Assigned Pieces: ' : 'Total Pieces: '}</span>
              <span className="font-mono font-extrabold tabular-nums text-slate-900">
                {isAssignedTab ? filteredSummary.totalAssigned : filteredSummary.totalPieces}
              </span>
            </div>
            {canViewWeight && (
              <div>
                <span className="text-slate-500 font-medium">Total Weight: </span>
                <span className="font-mono font-extrabold tabular-nums text-slate-900">
                  {filteredSummary.totalWeight.toFixed(2)} gm
                </span>
              </div>
            )}
            {!isAssignedTab && (
              <>
                <div>
                  <span className="text-slate-500 font-medium">Unassigned: </span>
                  <span className="font-mono font-extrabold tabular-nums text-red-700">{filteredSummary.unassignedPieces}</span>
                </div>
                <div>
                  <span className="text-slate-500 font-medium">To Arrange: </span>
                  <span className="font-mono font-extrabold tabular-nums text-[#9A6B16]">{filteredSummary.totalToArrange}</span>
                </div>
              </>
            )}
          </div>

          <div className="text-xs text-slate-500 font-mono font-semibold tabular-nums">
            {data.range.fromDate === '2000-01-01' ? 'All Dates' : `${data.range.fromDate} → ${data.range.toDate}`}
          </div>
        </div>
      )}

      {error && (
        <div className="px-4 py-2.5 text-sm font-medium text-red-700 bg-red-50 border border-red-200 rounded-xl flex items-center justify-between gap-2">
          <span>{error}</span>
          <button type="button" onClick={() => setError('')} className="text-xs font-bold underline shrink-0">
            Dismiss
          </button>
        </div>
      )}

      {/* Design-wise & Variation-wise Table */}
      <div className="table-shell animate-fade-up">
        <div className="overflow-x-auto">
          <table className="w-full text-sm border-collapse">
            <thead>
              <tr className="bg-slate-900 text-white text-left">
                {canAssign && !isAssignedTab && (
                  <th className="py-3 px-3 w-10 text-center">
                    <input
                      type="checkbox"
                      checked={allVisibleSelected}
                      disabled={allVisibleUnassignedVarIds.length === 0}
                      onChange={toggleSelectAllVisible}
                      aria-label="Select all visible unassigned designs"
                      className="w-4 h-4 accent-white cursor-pointer"
                    />
                  </th>
                )}
                <th className="py-3 px-2 w-8" />
                <th className="py-3 px-3 font-semibold">Design / Variation</th>
                <th className="py-3 px-3 font-semibold w-16">Image</th>
                <th className="py-3 px-3 font-semibold text-right">{isAssignedTab ? 'Assigned' : 'Qty'}</th>
                <th className="py-3 px-3 font-semibold text-right">Clients</th>
                {isAssignedTab ? (
                  <th className="py-3 px-3 font-semibold">Assigned To (Work Orders)</th>
                ) : (
                  <>
                    <th className="py-3 px-3 font-semibold text-right">Unassigned</th>
                    <th className="py-3 px-3 font-semibold text-right">Stock</th>
                    <th className="py-3 px-3 font-semibold text-right">To Arrange</th>
                  </>
                )}
                <th className="py-3 px-3 font-semibold min-w-[180px]">Remarks</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200/80">
              {loading ? (
                <tr>
                  <td colSpan={canAssign && !isAssignedTab ? 10 : isAssignedTab ? 7 : 9} className="py-8 text-center text-neutral-500">
                    Loading orders for assignment...
                  </td>
                </tr>
              ) : !data || filteredDesigns.length === 0 ? (
                <tr>
                  <td colSpan={canAssign && !isAssignedTab ? 10 : isAssignedTab ? 7 : 9} className="py-8 text-center text-neutral-500 space-y-2">
                    <div>
                      {isAssignedTab
                        ? 'No assigned orders found in this date range.'
                        : conditionFilter === 'unassigned' && conditionCounts.assigned > 0
                        ? `All ${conditionCounts.assigned} design(s) in this period are already assigned. Switch to "Assigned Consolidated" to inspect them.`
                        : data && data.designs.length > 0
                        ? 'No designs match your current filters.'
                        : 'No orders found for this period. Try switching to All Dates.'}
                    </div>
                    <div className="flex items-center justify-center gap-2">
                      {conditionFilter === 'unassigned' && conditionCounts.assigned > 0 && (
                        <button
                          type="button"
                          onClick={() => setConditionFilter('assigned')}
                          className="px-3 py-1.5 text-xs font-medium text-white bg-neutral-900 rounded hover:bg-neutral-800"
                        >
                          View Assigned Consolidated ({conditionCounts.assigned})
                        </button>
                      )}
                      {hasActiveFilters && (
                        <button
                          type="button"
                          onClick={resetAllFilters}
                          className="px-3 py-1.5 text-xs font-medium text-neutral-900 border border-neutral-300 rounded hover:bg-neutral-50"
                        >
                          Reset Filters
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ) : (
                <>
                  {filteredDesigns.map((d) => {
                    const isExp = expandedDesigns.has(d.designId);
                    const unassignedVars = d.variations.filter((v) => v.unassigned > 0);
                    const designChecked =
                      unassignedVars.length > 0 && unassignedVars.every((v) => selectedVariations.has(v.variationId));
                    const designPartial =
                      !designChecked && unassignedVars.some((v) => selectedVariations.has(v.variationId));

                    return (
                      <Fragment key={d.designId}>
                        <tr className="hover:bg-neutral-50">
                          {canAssign && !isAssignedTab && (
                            <td className="py-2.5 px-3 text-center">
                              <input
                                type="checkbox"
                                disabled={unassignedVars.length === 0}
                                checked={designChecked}
                                ref={(el) => {
                                  if (el) el.indeterminate = designPartial;
                                }}
                                onChange={() => toggleDesignSelection(d)}
                                className="w-4 h-4 accent-neutral-900 cursor-pointer"
                              />
                            </td>
                          )}
                          <td className="py-2.5 px-2 text-neutral-500 cursor-pointer" onClick={() => toggleExpand(d.designId)}>
                            {isExp ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                          </td>
                          <td className="py-2.5 px-3 cursor-pointer" onClick={() => toggleExpand(d.designId)}>
                            <div className="font-semibold text-neutral-900">
                              <span className="font-mono text-[#926314] mr-2">{d.designCode}</span>
                              {d.name}
                            </div>
                            <div className="text-xs text-neutral-500 mt-0.5 flex flex-wrap items-center gap-1.5">
                              <span>{d.category || 'Jewelry'}</span>
                              <span aria-hidden="true">·</span>
                              <span>
                                {d.variations.length} variation{d.variations.length === 1 ? '' : 's'}
                              </span>
                            </div>
                          </td>
                          <td className="py-2 px-3">
                            <ProductImage src={d.photoUrl} alt={d.name} sizeClass="w-9 h-9" zoomable />
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                            <button
                              type="button"
                              onClick={() => setWhoModal({ title: `${d.designCode} ${d.name} — Client Orders`, clients: d.clientDetails })}
                              className="text-neutral-900 font-semibold underline decoration-neutral-300 hover:decoration-neutral-900"
                            >
                              {isAssignedTab ? d.assigned ?? 0 : d.qty}
                            </button>
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums text-neutral-700">{d.clientsCount}</td>
                          {isAssignedTab ? (
                            <td className="py-2.5 px-3 text-xs text-neutral-700">
                              {(d.linkedWos || []).length > 0
                                ? (d.linkedWos || []).map((w) => `${w.woNumber} · ${w.manufacturerName} (${w.woStatus})`).join(' / ')
                                : '-'}
                            </td>
                          ) : (
                            <>
                              <td
                                className={`py-2.5 px-3 text-right font-mono tabular-nums font-semibold ${
                                  d.unassigned > 0 ? 'text-neutral-900' : 'text-neutral-400'
                                }`}
                              >
                                {d.unassigned}
                              </td>
                              <td className="py-2.5 px-3 text-right font-mono tabular-nums text-neutral-700">{d.stockAvailable}</td>
                              <td
                                className={`py-2.5 px-3 text-right font-mono tabular-nums font-semibold ${
                                  d.toArrange > 0 ? 'text-red-700' : 'text-neutral-700'
                                }`}
                              >
                                {d.toArrange}
                              </td>
                            </>
                          )}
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
                                {savingRemarkId === d.designId && <span className="text-[11px] text-neutral-400">...</span>}
                              </div>
                            ) : (
                              <span className="text-xs text-neutral-600">{d.remark || '-'}</span>
                            )}
                          </td>
                        </tr>

                        {isExp &&
                          d.variations.map((v) => (
                            <tr key={v.variationId} className="bg-neutral-50/80 text-xs">
                              {canAssign && !isAssignedTab && (
                                <td className="py-2 px-3 text-center">
                                  <input
                                    type="checkbox"
                                    disabled={v.unassigned === 0}
                                    checked={selectedVariations.has(v.variationId)}
                                    onChange={() => toggleVariationSelection(v.variationId)}
                                    className="w-3.5 h-3.5 accent-neutral-900 cursor-pointer"
                                  />
                                </td>
                              )}
                              <td />
                              <td className="py-2 px-3 pl-8 text-neutral-700">
                                <span>
                                  {v.karat ? `${v.karat}, ` : ''}
                                  {v.finish}, {v.size}
                                </span>
                                <span className="ml-2 font-mono text-neutral-400">{v.sku}</span>
                              </td>
                              <td className="py-1.5 px-3">
                                <ProductImage src={v.photoUrl} alt={v.sku} sizeClass="w-7 h-7" zoomable />
                              </td>
                              <td className="py-2 px-3 text-right font-mono tabular-nums">
                                <button
                                  type="button"
                                  onClick={() => setWhoModal({ title: `${v.sku} — Client Orders`, clients: v.clientDetails })}
                                  className="underline decoration-neutral-300 hover:decoration-neutral-900"
                                >
                                  {isAssignedTab ? v.assigned ?? 0 : v.qty}
                                </button>
                              </td>
                              <td className="py-2 px-3 text-right font-mono tabular-nums text-neutral-600">{v.clientsCount}</td>
                              {isAssignedTab ? (
                                <td className="py-2 px-3 text-xs text-neutral-600">
                                  {(v.linkedWos || []).length > 0
                                    ? (v.linkedWos || []).map((w) => `${w.woNumber} · ${w.manufacturerName} (${w.woStatus})`).join(' / ')
                                    : '-'}
                                </td>
                              ) : (
                                <>
                                  <td className="py-2 px-3 text-right font-mono tabular-nums">{v.unassigned}</td>
                                  <td className="py-2 px-3 text-right font-mono tabular-nums">{v.stockAvailable}</td>
                                  <td
                                    className={`py-2 px-3 text-right font-mono tabular-nums font-semibold ${
                                      v.toArrange > 0 ? 'text-red-700' : 'text-neutral-700'
                                    }`}
                                  >
                                    {v.toArrange}
                                  </td>
                                </>
                              )}
                              <td />
                            </tr>
                          ))}
                      </Fragment>
                    );
                  })}

                  <tr className="bg-amber-50/70 font-semibold">
                    {canAssign && !isAssignedTab && <td />}
                    <td />
                    <td className="py-2.5 px-3 text-neutral-900">Total ({filteredDesigns.length} designs)</td>
                    <td />
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                      {isAssignedTab ? filteredSummary.totalAssigned : filteredSummary.totalPieces}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums">{filteredSummary.totalClients}</td>
                    {isAssignedTab ? (
                      <td className="py-2.5 px-3 text-xs text-neutral-600">Consolidated assigned view</td>
                    ) : (
                      <>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums">{filteredSummary.unassignedPieces}</td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums">{filteredSummary.totalStock}</td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-red-700">
                          {filteredSummary.totalToArrange}
                        </td>
                      </>
                    )}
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
        <div className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-xs flex items-center justify-center p-4 animate-backdrop-in" onClick={() => setWhoModal(null)}>
          <div className="bg-white border border-slate-200 rounded-xl shadow-xl max-w-2xl w-full p-5 space-y-4 animate-modal-in" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="text-base font-bold text-slate-900">{whoModal.title}</h3>
              <button type="button" onClick={() => setWhoModal(null)} className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-lg">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="border border-slate-200 rounded-xl overflow-x-auto max-h-80">
              <table className="w-full text-sm border-collapse">
                <thead>
                  <tr className="bg-slate-900 text-white text-left">
                    <th className="py-2.5 px-3 font-semibold">Client</th>
                    <th className="py-2.5 px-3 font-semibold">Order No</th>
                    <th className="py-2.5 px-3 font-semibold">Order Date</th>
                    <th className="py-2.5 px-3 font-semibold">Variation</th>
                    <th className="py-2.5 px-3 font-semibold text-right">Qty</th>
                    <th className="py-2.5 px-3 font-semibold text-right">Unassigned</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {whoModal.clients.map((c, i) => (
                    <tr key={i}>
                      <td className="py-2 px-3 font-semibold text-slate-900">{c.clientName}</td>
                      <td className="py-2 px-3 font-mono text-xs text-slate-700 font-semibold">{c.orderNumber}</td>
                      <td className="py-2 px-3 font-mono text-xs text-slate-600">{c.orderDate || '-'}</td>
                      <td className="py-2 px-3 text-xs text-slate-700">
                        {c.finish}, {c.size}
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums font-bold">{c.qty}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-600">{c.unassigned}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Integrated Assign to Manufacturer Modal */}
      {showAssignModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-xs flex items-center justify-center p-4 animate-backdrop-in">
          <div className="bg-white border border-slate-200 rounded-xl shadow-xl max-w-5xl w-full max-h-[92vh] overflow-y-auto p-5 space-y-4 animate-modal-in">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h2 className="text-base font-bold text-slate-900">{assignModalTitle}</h2>
                <p className="text-xs text-slate-500">
                  Assign in one consolidated Work Order or split automatically by Category or Client.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowAssignModal(false)}
                className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {assignError && (
              <div className="px-3 py-2 text-sm text-red-700 bg-red-50 border border-red-200 rounded">{assignError}</div>
            )}

            {/* Manufacturer + Assign Date + Notes (NO Expected Delivery Date) */}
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

            {/* Assignment Options & Conditions */}
            <div className="p-3 bg-neutral-50 border border-neutral-200 rounded flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="flex flex-wrap items-center gap-3">
                <div className="flex items-center gap-1.5">
                  <span className="font-medium text-neutral-700">WO Grouping:</span>
                  <div className="flex items-center gap-1 p-0.5 bg-white border border-neutral-200 rounded">
                    {(
                      [
                        ['consolidated', 'Single WO'],
                        ['by_category', 'Split by Category'],
                        ['by_client', 'Split by Client'],
                      ] as const
                    ).map(([mode, label]) => (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => setWoGrouping(mode)}
                        className={`px-2.5 py-1 font-medium rounded whitespace-nowrap shrink-0 ${
                          woGrouping === mode ? 'bg-neutral-900 text-white' : 'text-neutral-600 hover:text-neutral-900'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex items-center gap-1.5">
                  <span className="font-medium text-neutral-700">Stock Rule:</span>
                  <div className="flex items-center gap-1 p-0.5 bg-white border border-neutral-200 rounded">
                    <button
                      type="button"
                      onClick={() => applyStockPolicy('none')}
                      className={`px-2.5 py-1 font-medium rounded whitespace-nowrap shrink-0 ${
                        stockPolicy === 'none' ? 'bg-neutral-900 text-white' : 'text-neutral-600 hover:text-neutral-900'
                      }`}
                    >
                      0 Stock Used (Default)
                    </button>
                    <button
                      type="button"
                      onClick={() => applyStockPolicy('auto')}
                      className={`px-2.5 py-1 font-medium rounded whitespace-nowrap shrink-0 ${
                        stockPolicy === 'auto' ? 'bg-neutral-900 text-white' : 'text-neutral-600 hover:text-neutral-900'
                      }`}
                    >
                      Auto-Deduct Stock
                    </button>
                  </div>
                </div>
              </div>

              {scopedPoolIds && (
                <label className="flex items-center gap-1.5 text-neutral-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={showAllPoolLines}
                    onChange={(e) => setShowAllPoolLines(e.target.checked)}
                    className="w-3.5 h-3.5 accent-neutral-900"
                  />
                  Show all waiting order lines ({pool.length})
                </label>
              )}
            </div>

            {/* Section 1: Order Lines (Order Date only, NO Delivery column) */}
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                <h3 className="text-xs font-semibold text-neutral-700">
                  1. Order Lines to Assign ({visibleModalPool.length} shown)
                </h3>
                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                  <button
                    type="button"
                    onClick={() => applyModalLineCondition('all')}
                    className="px-2 py-0.5 border border-neutral-300 rounded hover:bg-neutral-50"
                  >
                    Select All
                  </button>
                  <button
                    type="button"
                    onClick={() => applyModalLineCondition('today')}
                    className="px-2 py-0.5 border border-neutral-300 rounded hover:bg-neutral-50"
                  >
                    Today&apos;s Only
                  </button>
                  <button
                    type="button"
                    onClick={() => applyModalLineCondition('clear')}
                    className="px-2 py-0.5 border border-neutral-300 rounded hover:bg-neutral-50 text-neutral-600"
                  >
                    Clear
                  </button>
                </div>
              </div>

              {visibleModalPool.length === 0 ? (
                <div className="p-4 border border-neutral-200 rounded text-sm text-neutral-500 text-center">
                  No matching unassigned client order lines available.
                </div>
              ) : (
                <div className="border border-neutral-200 rounded overflow-x-auto max-h-60 overflow-y-auto">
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
                      {visibleModalPool.map((l) => {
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
                                  <span className="text-neutral-700">
                                    {l.finish}, {l.size}
                                  </span>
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

            {/* Section 2: Collapsible Stock Deduction & MOQ (Always 0 unless user opens & fills it!) */}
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
                    <span className="text-xs text-neutral-500">· Optional (0 unless filled)</span>
                  </div>
                  <div className="flex items-center gap-3 text-xs text-neutral-600 font-mono tabular-nums">
                    <span>
                      To Vendor:{' '}
                      <strong className="text-neutral-900">
                        {assignPreview.rows.reduce((a, b) => a + b.toVendor, 0)}
                      </strong>
                    </span>
                    <span className="font-sans text-neutral-500">
                      {showReviewStockMoq ? 'Hide' : 'Open to review / fill'}
                    </span>
                  </div>
                </button>

                {showReviewStockMoq && (
                  <div className="p-3 pt-2 border-t border-neutral-200 bg-white space-y-2.5 rounded-b">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <button
                          type="button"
                          onClick={() => applyStockPolicy('auto')}
                          className="px-2.5 py-1 border border-neutral-300 rounded hover:bg-neutral-50 font-medium"
                        >
                          Use Available Stock
                        </button>
                        <button
                          type="button"
                          disabled={belowMoqAgreed || woGrouping === 'by_client'}
                          onClick={() => {
                            const next: Record<number, number> = {};
                            for (const r of assignPreview.rows) {
                              if (r.suggestedExtra > 0) next[r.variationId] = r.suggestedExtra;
                            }
                            setExtraMoqOverride(next);
                          }}
                          className="px-2.5 py-1 border border-neutral-300 rounded hover:bg-neutral-50 font-medium disabled:opacity-40"
                        >
                          Auto-Fill MOQ ({assignPreview.moq}/design)
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            applyStockPolicy('none');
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
                                <span className="text-neutral-900">
                                  {r.finish}, {r.size}
                                </span>
                                <span className="text-xs text-neutral-500 ml-2">(Avail: {r.stockAvailable})</span>
                              </td>
                              <td className="py-2 px-3 text-right font-mono tabular-nums">{r.demand}</td>
                              <td className="py-2 px-3 text-center">
                                <input
                                  type="checkbox"
                                  disabled={r.stockAvailable === 0}
                                  checked={r.useStock}
                                  onChange={(e) => {
                                    setStockPolicy('auto');
                                    setUseStockByVar((prev) => ({ ...prev, [r.variationId]: e.target.checked }));
                                  }}
                                  className="w-3.5 h-3.5 accent-neutral-900"
                                />
                              </td>
                              <td className="py-2 px-3 text-right font-mono tabular-nums">{r.fromStock}</td>
                              <td className="py-2 px-3 text-right font-mono tabular-nums">{r.toManufacture}</td>
                              <td className="py-2 px-3 text-right">
                                <NumericInput
                                  min={0}
                                  disabled={belowMoqAgreed || woGrouping === 'by_client'}
                                  value={woGrouping === 'by_client' ? 0 : r.extraMoq}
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

            <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-neutral-200">
              <div className="text-xs text-neutral-500">
                {assignPreview.woCount > 0 ? (
                  <span>
                    Will create <strong className="text-neutral-900">{assignPreview.woCount}</strong> Work Order
                    {assignPreview.woCount === 1 ? '' : 's'} for{' '}
                    <strong className="text-neutral-900">
                      {assignPreview.rows.reduce((a, b) => a + b.demand, 0)}
                    </strong>{' '}
                    client pieces.
                  </span>
                ) : (
                  'Select at least one order line to assign.'
                )}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowAssignModal(false)}
                  className="px-4 py-2 text-sm border border-neutral-300 rounded"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={savingWo || assignPreview.rows.length === 0}
                  onClick={() => submitWorkOrder('draft')}
                  className="px-4 py-2 text-sm font-medium border border-neutral-900 text-neutral-900 hover:bg-neutral-50 rounded disabled:opacity-50"
                >
                  Save as Draft
                </button>
                <button
                  type="button"
                  disabled={savingWo || assignPreview.rows.length === 0}
                  onClick={() => submitWorkOrder('sent')}
                  className="px-4 py-2 text-sm font-medium text-white bg-neutral-900 hover:bg-neutral-800 rounded disabled:opacity-50"
                >
                  {savingWo ? 'Saving...' : 'Save and Mark as Sent'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
