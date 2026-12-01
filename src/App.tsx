import { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import {
  BarChart3,
  Boxes,
  ClipboardList,
  Factory,
  FileSpreadsheet,
  Gem,
  History,
  LayoutDashboard,
  Menu,
  PlusSquare,
  Settings,
  Truck,
  X,
} from 'lucide-react';
import { apiFetch, setActiveRole } from './api';
import { ActivityLogView } from './components/ActivityLogView';
import { AnalyticsView } from './components/AnalyticsView';
import { CatalogView } from './components/CatalogView';
import { DashboardView } from './components/DashboardView';
import { DeliveryView } from './components/DeliveryView';
import { DemandSummaryView } from './components/DemandSummaryView';
import { useFirebase, type WorkspaceSnapshotPayload } from './components/FirebaseContext';
import { InventoryView } from './components/InventoryView';
import { createEmptyBasket, OrderEntryView, type DraftBasket } from './components/OrderEntryView';
import { OrdersListView } from './components/OrdersListView';
import { SettingsView } from './components/SettingsView';
import { SidebarNav, type NavCategory, type NavSubItem, type SidebarOrderPrefs } from './components/SidebarNav';
import { WorkOrdersView } from './components/WorkOrdersView';
import { ManufacturerLedgerView } from './components/ManufacturerLedgerView';
import type { AuthUser, DesignItem, OrderItem, PermissionsMap, Role, VariationItem } from './types';

const WORKSPACE_CACHE_KEY = 'gosi_workspace_persisted_v1';

function snapshotHasOperationalData(snap: Partial<WorkspaceSnapshotPayload> | null | undefined): boolean {
  if (!snap || typeof snap !== 'object') return false;
  const orders = Array.isArray(snap.orders) ? snap.orders.length : 0;
  const wos = Array.isArray(snap.work_orders) ? snap.work_orders.length : 0;
  const deliveries = Array.isArray(snap.deliveries) ? snap.deliveries.length : 0;
  return orders > 0 || wos > 0 || deliveries > 0;
}

function readLocalWorkspaceCache(): WorkspaceSnapshotPayload | null {
  try {
    const raw = window.localStorage.getItem(WORKSPACE_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as WorkspaceSnapshotPayload;
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeLocalWorkspaceCache(snap: WorkspaceSnapshotPayload) {
  try {
    window.localStorage.setItem(WORKSPACE_CACHE_KEY, JSON.stringify(snap));
  } catch {
    // Ignore storage quota errors
  }
}

const NAV_CATEGORIES: NavCategory[] = [
  {
    id: 'overview',
    label: 'Overview & Reports',
    items: [
      {
        id: 'dashboard',
        label: 'Dashboard',
        icon: LayoutDashboard,
        isVisible: (isAdmin) => isAdmin,
      },
      {
        id: 'analytics',
        label: 'Analytics',
        icon: BarChart3,
        isVisible: (isAdmin, permissions) => isAdmin || Boolean(permissions.view_analytics),
      },
    ],
  },
  {
    id: 'sales',
    label: 'Sales & Orders',
    items: [
      {
        id: 'new-order',
        label: 'New Order',
        icon: PlusSquare,
        isVisible: (isAdmin, permissions) => isAdmin || Boolean(permissions.create_edit_unassigned_order),
      },
      {
        id: 'orders',
        label: 'Orders',
        icon: ClipboardList,
        isVisible: (isAdmin, permissions) =>
          isAdmin || Boolean(permissions.view_all_orders || permissions.create_edit_unassigned_order),
      },
      {
        id: 'demand',
        label: 'Assign Orders',
        icon: FileSpreadsheet,
        isVisible: (isAdmin, permissions) => isAdmin || Boolean(permissions.view_demand_summary),
      },
      {
        id: 'catalog',
        label: 'Catalog',
        icon: Gem,
        isVisible: (isAdmin, permissions) => isAdmin || Boolean(permissions.view_catalog),
      },
    ],
  },
  {
    id: 'production',
    label: 'Production & Delivery',
    items: [
      {
        id: 'work-orders',
        label: 'Work Orders',
        icon: Factory,
        isVisible: (isAdmin, permissions) =>
          isAdmin ||
          Boolean(permissions.assign_work_order || permissions.receive_qc_distribute || permissions.view_all_orders),
      },
      {
        id: 'inventory',
        label: 'Inventory',
        icon: Boxes,
        isVisible: (isAdmin, permissions) => isAdmin || Boolean(permissions.view_inventory),
      },
      {
        id: 'delivery',
        label: 'Ready to Deliver',
        icon: Truck,
        isVisible: (isAdmin, permissions) =>
          isAdmin || Boolean(permissions.mark_delivery || permissions.view_all_orders),
      },
      {
        id: 'manufacturer-ledger',
        label: 'Manufacturer Ledger',
        icon: Factory,
        isVisible: (isAdmin, permissions) =>
          isAdmin || Boolean(permissions.assign_work_order || permissions.view_all_orders),
      },
    ],
  },
  {
    id: 'admin',
    label: 'Administration',
    items: [
      {
        id: 'activity',
        label: 'Activity Log',
        icon: History,
        isVisible: (isAdmin) => isAdmin,
      },
      {
        id: 'settings',
        label: 'Settings',
        icon: Settings,
        isVisible: (isAdmin) => isAdmin,
      },
    ],
  },
];

const SIDEBAR_STORAGE_KEY = 'gosi_sidebar_expanded_categories';
const SIDEBAR_ORDER_STORAGE_KEY = 'gosi_sidebar_order_v1';

function getDefaultSidebarOrder(): SidebarOrderPrefs {
  return {
    categoryOrder: NAV_CATEGORIES.map((c) => c.id),
    itemOrder: Object.fromEntries(NAV_CATEGORIES.map((c) => [c.id, c.items.map((i) => i.id)])),
  };
}

function reconcileOrderList(saved: unknown, defaults: string[]): string[] {
  const validSet = new Set(defaults);
  const seen = new Set<string>();
  const result: string[] = [];
  if (Array.isArray(saved)) {
    for (const rawId of saved) {
      if (typeof rawId === 'string' && validSet.has(rawId) && !seen.has(rawId)) {
        seen.add(rawId);
        result.push(rawId);
      }
    }
  }
  for (const id of defaults) {
    if (!seen.has(id)) {
      result.push(id);
    }
  }
  return result;
}

function getInitialSidebarOrder(): SidebarOrderPrefs {
  const defaults = getDefaultSidebarOrder();
  try {
    const raw = window.localStorage.getItem(SIDEBAR_ORDER_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<SidebarOrderPrefs>;
    const categoryOrder = reconcileOrderList(parsed.categoryOrder, defaults.categoryOrder);
    const itemOrder: Record<string, string[]> = {};
    for (const cat of NAV_CATEGORIES) {
      itemOrder[cat.id] = reconcileOrderList(parsed.itemOrder?.[cat.id], defaults.itemOrder[cat.id]);
    }
    return { categoryOrder, itemOrder };
  } catch {
    return defaults;
  }
}

function mergeVisibleOrder(fullIds: string[], nextVisibleIds: string[]): string[] {
  const visibleSet = new Set(nextVisibleIds);
  let ptr = 0;
  return fullIds.map((id) => (visibleSet.has(id) ? nextVisibleIds[ptr++] : id));
}

function findCategoryIdForTab(tabId: string): string | undefined {
  return NAV_CATEGORIES.find((cat) => cat.items.some((item) => item.id === tabId))?.id;
}

function getInitialExpandedCategories(): Record<string, boolean> {
  const defaults: Record<string, boolean> = {
    overview: true,
    sales: true,
    production: true,
    admin: false,
  };
  try {
    const raw = window.localStorage.getItem(SIDEBAR_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      for (const cat of NAV_CATEGORIES) {
        if (typeof parsed[cat.id] === 'boolean') {
          defaults[cat.id] = parsed[cat.id] as boolean;
        }
      }
    }
  } catch {
    // Ignore storage read errors
  }
  return defaults;
}

export default function App() {
  const [roleMode, setRoleMode] = useState<Role>('admin');
  const [user, setUser] = useState<AuthUser | null>(null);
  const [permissions, setPermissions] = useState<PermissionsMap>({});
  const [activeTab, setActiveTab] = useState<string>('dashboard');
  const [tabFilter, setTabFilter] = useState<string | undefined>(undefined);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [expandedCategories, setExpandedCategories] = useState<Record<string, boolean>>(getInitialExpandedCategories);
  const [sidebarOrder, setSidebarOrder] = useState<SidebarOrderPrefs>(getInitialSidebarOrder);
  const [dataEpoch, setDataEpoch] = useState(0);
  const {
    firebaseUser,
    firebaseReady,
    authBusy,
    firebaseError,
    userPreferences,
    signIn,
    signOutUser,
    saveUserPreferencesToFirestore,
    syncWorkspaceSnapshotToFirestore,
    loadWorkspaceSnapshotFromFirestore,
  } = useFirebase();

  const firebaseUserRef = useRef(firebaseUser);
  firebaseUserRef.current = firebaseUser;
  const syncQueueRef = useRef<Promise<void>>(Promise.resolve());
  const cloudSyncedUidRef = useRef<string | null>(null);

  // Order Entry multi-client draft baskets (kept alive across tab navigation)
  const [baskets, setBaskets] = useState<DraftBasket[]>(() => [createEmptyBasket(1)]);
  const [activeBasketId, setActiveBasketId] = useState<string>(() => baskets[0].id);
  const [preselectedDesign, setPreselectedDesign] = useState<{ design: DesignItem; variation?: VariationItem } | null>(null);

  // Demand Summary -> Step 4 Assign handoff
  const [assignDesignIds, setAssignDesignIds] = useState<number[] | null>(null);

  async function loadRoleSession(nextRole: Role) {
    setActiveRole(nextRole);
    setRoleMode(nextRole);
    try {
      const me = await apiFetch<{ user: AuthUser; permissions: PermissionsMap }>('/api/auth/me');
      setUser(me.user);
      setPermissions(me.permissions);
    } catch {
      setUser({
        id: 0,
        username: nextRole,
        displayName: nextRole === 'admin' ? 'Admin (Head Office)' : 'Salesman',
        role: nextRole,
      });
    }
  }

  function enqueueSyncTask(task: () => Promise<void>) {
    syncQueueRef.current = syncQueueRef.current.then(task).catch((err) => {
      console.warn('Workspace persistence task warning:', err);
    });
    return syncQueueRef.current;
  }

  useEffect(() => {
    void loadRoleSession('admin');

    // Hydrate from browser backup only if SQLite has no operational records yet
    void enqueueSyncTask(async () => {
      const localSnap = await apiFetch<WorkspaceSnapshotPayload>('/api/sync/export');
      if (!snapshotHasOperationalData(localSnap)) {
        const cached = readLocalWorkspaceCache();
        if (cached && (snapshotHasOperationalData(cached) || cached.clients.length > 4 || cached.variations.some((v) => Number(v.on_hand) > 0))) {
          const res = await apiFetch<{ hydrated: boolean }>('/api/sync/hydrate', {
            method: 'POST',
            body: JSON.stringify({ state: cached, mode: 'if_empty' }),
          });
          if (res.hydrated) {
            const refreshed = await apiFetch<WorkspaceSnapshotPayload>('/api/sync/export');
            writeLocalWorkspaceCache(refreshed);
            setDataEpoch((e) => e + 1);
            return;
          }
        }
      }
      writeLocalWorkspaceCache(localSnap);
    });
  }, []);

  // Reconcile SQLite workspace with Firestore when signed in with a verified Google account
  useEffect(() => {
    if (!firebaseReady) return;
    if (!firebaseUser || !firebaseUser.emailVerified) {
      cloudSyncedUidRef.current = null;
      return;
    }
    if (cloudSyncedUidRef.current === firebaseUser.uid) return;
    cloudSyncedUidRef.current = firebaseUser.uid;

    void enqueueSyncTask(async () => {
      const localSnap = await apiFetch<WorkspaceSnapshotPayload>('/api/sync/export');
      const cloudSnap = await loadWorkspaceSnapshotFromFirestore().catch(() => null);

      const localHasOps = snapshotHasOperationalData(localSnap);
      const cloudHasData = Boolean(
        cloudSnap &&
          (snapshotHasOperationalData(cloudSnap) ||
            cloudSnap.clients.length > 4 ||
            cloudSnap.variations.some((v) => Number(v.on_hand) > 0)),
      );

      if (!localHasOps && cloudHasData && cloudSnap) {
        const res = await apiFetch<{ hydrated: boolean }>('/api/sync/hydrate', {
          method: 'POST',
          body: JSON.stringify({ state: cloudSnap, mode: 'if_empty' }),
        });
        if (res.hydrated) {
          const refreshed = await apiFetch<WorkspaceSnapshotPayload>('/api/sync/export');
          writeLocalWorkspaceCache(refreshed);
          setDataEpoch((e) => e + 1);
        }
        return;
      }

      if (cloudHasData && cloudSnap) {
        const localOrderNums = new Set(localSnap.orders.map((o) => String(o.order_number)));
        const localWoNums = new Set(localSnap.work_orders.map((w) => String(w.wo_number)));
        const localClientKeys = new Set(
          localSnap.clients.map((c) => `${String(c.name || '').trim().toLowerCase()}___${String(c.phone || '').trim()}`),
        );

        const cloudHasMissing =
          cloudSnap.orders.some((o) => !localOrderNums.has(String(o.order_number))) ||
          cloudSnap.work_orders.some((w) => !localWoNums.has(String(w.wo_number))) ||
          cloudSnap.clients.some(
            (c) => !localClientKeys.has(`${String(c.name || '').trim().toLowerCase()}___${String(c.phone || '').trim()}`),
          );

        if (cloudHasMissing) {
          const mergeRes = await apiFetch<{ hydrated: boolean }>('/api/sync/hydrate', {
            method: 'POST',
            body: JSON.stringify({ state: cloudSnap, mode: 'merge' }),
          });
          if (mergeRes.hydrated) {
            const merged = await apiFetch<WorkspaceSnapshotPayload>('/api/sync/export');
            writeLocalWorkspaceCache(merged);
            setDataEpoch((e) => e + 1);
            await syncWorkspaceSnapshotToFirestore(merged);
            return;
          }
        }
      }

      if (localHasOps || localSnap.clients.length > 4 || localSnap.designs.length > 0) {
        await syncWorkspaceSnapshotToFirestore(localSnap);
      }
    });
  }, [firebaseReady, firebaseUser]);

  // Capture every successful CREATE / UPDATE / DELETE mutation into browser backup + Firestore
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const handleMutated = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        void enqueueSyncTask(async () => {
          const latest = await apiFetch<WorkspaceSnapshotPayload>('/api/sync/export');
          writeLocalWorkspaceCache(latest);
          const currentUser = firebaseUserRef.current;
          if (currentUser && currentUser.emailVerified) {
            await syncWorkspaceSnapshotToFirestore(latest);
          }
        });
      }, 200);
    };

    window.addEventListener('gosi:data-mutated', handleMutated);
    return () => {
      window.removeEventListener('gosi:data-mutated', handleMutated);
      if (timer) clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem(SIDEBAR_STORAGE_KEY, JSON.stringify(expandedCategories));
    } catch {
      // Ignore storage write errors
    }
  }, [expandedCategories]);

  useEffect(() => {
    try {
      window.localStorage.setItem(SIDEBAR_ORDER_STORAGE_KEY, JSON.stringify(sidebarOrder));
    } catch {
      // Ignore storage write errors
    }
  }, [sidebarOrder]);

  useEffect(() => {
    if (!userPreferences) return;
    const defaults = getDefaultSidebarOrder();
    const nextCategoryOrder = reconcileOrderList(userPreferences.categoryOrder, defaults.categoryOrder);
    const nextItemOrder: Record<string, string[]> = {};
    for (const cat of NAV_CATEGORIES) {
      nextItemOrder[cat.id] = reconcileOrderList(userPreferences.itemOrder?.[cat.id], defaults.itemOrder[cat.id]);
    }
    setSidebarOrder({ categoryOrder: nextCategoryOrder, itemOrder: nextItemOrder });

    setExpandedCategories((prev) => {
      const merged = { ...prev };
      for (const cat of NAV_CATEGORIES) {
        if (typeof userPreferences.expandedCategories?.[cat.id] === 'boolean') {
          merged[cat.id] = userPreferences.expandedCategories[cat.id];
        }
      }
      return merged;
    });

    if (userPreferences.preferredRole && userPreferences.preferredRole !== roleMode) {
      void loadRoleSession(userPreferences.preferredRole);
    }
  }, [userPreferences]);

  function persistPreferencesToCloud(
    nextOrder: SidebarOrderPrefs,
    nextExpanded: Record<string, boolean>,
    nextRole: Role,
  ) {
    if (!firebaseUser || !firebaseUser.emailVerified) return;
    void saveUserPreferencesToFirestore({
      categoryOrder: nextOrder.categoryOrder,
      itemOrder: nextOrder.itemOrder,
      expandedCategories: nextExpanded,
      preferredRole: nextRole,
    }).catch(() => {
      // Errors are surfaced cleanly by FirebaseContext
    });
  }

  async function refreshPermissions() {
    await loadRoleSession(roleMode);
  }

  const isAdmin = roleMode === 'admin';
  const canViewWeight = Boolean(isAdmin || permissions.view_weight);

  const visibleCategories = useMemo(() => {
    if (!user) return [];
    const categoryById = new Map(NAV_CATEGORIES.map((c) => [c.id, c]));
    return sidebarOrder.categoryOrder
      .map((catId) => categoryById.get(catId))
      .filter((cat): cat is NavCategory => Boolean(cat))
      .map((category) => {
        const itemById = new Map(category.items.map((item) => [item.id, item]));
        const orderedIds = sidebarOrder.itemOrder[category.id] || category.items.map((i) => i.id);
        const orderedItems = orderedIds
          .map((itemId) => itemById.get(itemId))
          .filter((item): item is NavSubItem => item !== undefined)
          .filter((item) => item.isVisible(isAdmin, permissions));
        return {
          ...category,
          items: orderedItems,
        };
      })
      .filter((category) => category.items.length > 0);
  }, [user, isAdmin, permissions, sidebarOrder]);

  const isCustomSidebarOrder = useMemo(() => {
    const defaults = getDefaultSidebarOrder();
    if (sidebarOrder.categoryOrder.join(',') !== defaults.categoryOrder.join(',')) return true;
    return NAV_CATEGORIES.some(
      (cat) => (sidebarOrder.itemOrder[cat.id] || []).join(',') !== defaults.itemOrder[cat.id].join(','),
    );
  }, [sidebarOrder]);

  const flatNavItems = useMemo(
    () =>
      visibleCategories.flatMap((category) =>
        category.items.map((item) => ({
          ...item,
          categoryId: category.id,
          categoryLabel: category.label,
        })),
      ),
    [visibleCategories],
  );

  useEffect(() => {
    if (flatNavItems.length > 0 && !flatNavItems.some((n) => n.id === activeTab)) {
      const fallback = flatNavItems[0];
      setActiveTab(fallback.id);
      setExpandedCategories((prev) => (prev[fallback.categoryId] ? prev : { ...prev, [fallback.categoryId]: true }));
    }
  }, [flatNavItems, activeTab]);

  function toggleCategory(categoryId: string) {
    setExpandedCategories((prev) => {
      const next = {
        ...prev,
        [categoryId]: !prev[categoryId],
      };
      persistPreferencesToCloud(sidebarOrder, next, roleMode);
      return next;
    });
  }

  function handleReorderCategories(nextVisibleCategoryIds: string[]) {
    setSidebarOrder((prev) => {
      const next = {
        ...prev,
        categoryOrder: mergeVisibleOrder(prev.categoryOrder, nextVisibleCategoryIds),
      };
      persistPreferencesToCloud(next, expandedCategories, roleMode);
      return next;
    });
  }

  function handleReorderItems(categoryId: string, nextVisibleItemIds: string[]) {
    setSidebarOrder((prev) => {
      const currentFull = prev.itemOrder[categoryId] || [];
      const next = {
        ...prev,
        itemOrder: {
          ...prev.itemOrder,
          [categoryId]: mergeVisibleOrder(currentFull, nextVisibleItemIds),
        },
      };
      persistPreferencesToCloud(next, expandedCategories, roleMode);
      return next;
    });
  }

  function handleResetSidebarOrder() {
    const defaults = getDefaultSidebarOrder();
    setSidebarOrder(defaults);
    persistPreferencesToCloud(defaults, expandedCategories, roleMode);
  }

  function handleNavigate(tab: string, filter?: string) {
    setTabFilter(filter);
    setActiveTab(tab);
    const parentCategoryId = findCategoryIdForTab(tab);
    if (parentCategoryId) {
      setExpandedCategories((prev) => (prev[parentCategoryId] ? prev : { ...prev, [parentCategoryId]: true }));
    }
    setMobileNavOpen(false);
  }

  function handleEditOrder(order: OrderItem) {
    const existingTab = baskets.find((b) => b.editingOrderId === order.id);
    if (existingTab) {
      setActiveBasketId(existingTab.id);
      handleNavigate('new-order');
      return;
    }
    const editBasket: DraftBasket = {
      id: `edit-${order.id}-${Date.now()}`,
      label: `Edit ${order.orderNumber}`,
      editingOrderId: order.id,
      editingOrderNumber: order.orderNumber,
      clientId: order.clientId,
      clientName: order.clientName,
      clientPhone: order.clientPhone,
      orderDate: order.orderDate,
      deliveryDate: order.deliveryDate,
      notes: order.notes,
      appendToOrderId: null,
      existingUnassignedOrder: null,
      items: order.lines.map((l) => ({
        variationId: l.variationId,
        sku: l.sku,
        designCode: l.designCode,
        designName: l.designName,
        finish: l.finish,
        size: l.size,
        karat: l.karat,
        photoUrl: l.photoUrl,
        stockAvailable: 0,
        qty: l.qtyOrdered,
      })),
    };
    setBaskets((prev) => [...prev, editBasket]);
    setActiveBasketId(editBasket.id);
    handleNavigate('new-order');
  }

  if (!user) {
    return (
      <div className="min-h-screen bg-[#F8F9FA] flex items-center justify-center text-sm text-neutral-500">
        Loading Gosi Jewels Order System...
      </div>
    );
  }

  const currentNav = flatNavItems.find((n) => n.id === activeTab);

  const RoleSwitcher = (
    <div className="w-full space-y-2.5">
      <div className="space-y-1.5">
        <div className="text-xs font-bold text-slate-600">Active View Mode</div>
        <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-lg">
          <button
            type="button"
            onClick={() => {
              void loadRoleSession('admin');
              persistPreferencesToCloud(sidebarOrder, expandedCategories, 'admin');
            }}
            className={`py-1.5 px-2 text-xs rounded-md transition-all whitespace-nowrap active:scale-[0.98] ${
              roleMode === 'admin'
                ? 'bg-white text-slate-900 font-bold border border-slate-200 shadow-xs'
                : 'text-slate-600 font-semibold hover:text-slate-900'
            }`}
          >
            Admin
          </button>
          <button
            type="button"
            onClick={() => {
              void loadRoleSession('salesman');
              persistPreferencesToCloud(sidebarOrder, expandedCategories, 'salesman');
            }}
            className={`py-1.5 px-2 text-xs rounded-md transition-all whitespace-nowrap active:scale-[0.98] ${
              roleMode === 'salesman'
                ? 'bg-white text-slate-900 font-bold border border-slate-200 shadow-xs'
                : 'text-slate-600 font-semibold hover:text-slate-900'
            }`}
          >
            Salesman
          </button>
        </div>
      </div>

      <div className="pt-2 border-t border-slate-200 space-y-1.5">
        {firebaseUser ? (
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-slate-700 truncate" title={firebaseUser.email || ''}>
              {firebaseUser.displayName || firebaseUser.email}
            </span>
            <button
              type="button"
              disabled={authBusy}
              onClick={signOutUser}
              className="text-xs font-semibold text-slate-600 hover:text-slate-900 hover:underline whitespace-nowrap shrink-0 disabled:opacity-50"
            >
              Sign out
            </button>
          </div>
        ) : (
          <button
            type="button"
            disabled={authBusy}
            onClick={signIn}
            className="w-full py-2 px-3 text-xs font-semibold text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 hover:border-slate-400 rounded-lg whitespace-nowrap disabled:opacity-50 active:scale-[0.98] shadow-xs"
          >
            {authBusy ? 'Signing in...' : 'Sign in with Google'}
          </button>
        )}
        {firebaseError && <div className="text-xs text-red-700 break-words">{firebaseError}</div>}
      </div>
    </div>
  );

  const SidebarNavTree = (
    <SidebarNav
      categories={visibleCategories}
      expandedCategories={expandedCategories}
      activeTab={activeTab}
      isCustomOrder={isCustomSidebarOrder}
      onToggleCategory={toggleCategory}
      onNavigate={(tabId) => handleNavigate(tabId)}
      onReorderCategories={handleReorderCategories}
      onReorderItems={handleReorderItems}
      onResetOrder={handleResetSidebarOrder}
    />
  );

  return (
    <MotionConfig reducedMotion="user">
    <div className="min-h-screen bg-[#F6F7F9] flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:flex-col lg:w-64 lg:h-screen lg:sticky lg:top-0 bg-white border-r border-slate-200/90 shrink-0">
        <div className="h-14 px-5 flex items-center gap-2.5 border-b border-slate-200/90 shrink-0">
          <div className="w-7 h-7 rounded-lg bg-amber-50 border border-amber-200/90 flex items-center justify-center shrink-0">
            <Gem className="w-4 h-4 text-[#9A6B16]" />
          </div>
          <span className="font-display text-base font-extrabold tracking-tight text-slate-900 whitespace-nowrap">
            Gosi Jewels
          </span>
        </div>

        {SidebarNavTree}

        <div className="p-3 border-t border-slate-200/90 shrink-0 bg-white">{RoleSwitcher}</div>
      </aside>

      {/* Mobile Drawer Sidebar */}
      <AnimatePresence>
        {mobileNavOpen && (
          <div className="fixed inset-0 z-50 lg:hidden flex">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.16 }}
              className="fixed inset-0 bg-slate-900/40 backdrop-blur-[1px]"
              onClick={() => setMobileNavOpen(false)}
            />
            <motion.aside
              initial={{ x: '-100%' }}
              animate={{ x: 0 }}
              exit={{ x: '-100%' }}
              transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
              className="relative w-64 max-w-[85vw] bg-white h-[100dvh] flex flex-col border-r border-slate-200 z-10 shadow-xl"
            >
              <div className="h-14 px-4 flex items-center justify-between border-b border-slate-200 shrink-0">
                <div className="flex items-center gap-2">
                  <div className="w-7 h-7 rounded-lg bg-amber-50 border border-amber-200/90 flex items-center justify-center shrink-0">
                    <Gem className="w-4 h-4 text-[#9A6B16]" />
                  </div>
                  <span className="font-display text-base font-extrabold text-slate-900 whitespace-nowrap">Gosi Jewels</span>
                </div>
                <button
                  type="button"
                  onClick={() => setMobileNavOpen(false)}
                  className="p-2 text-slate-600 hover:bg-slate-100 rounded-lg"
                  aria-label="Close menu"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              {SidebarNavTree}
              <div className="p-3 border-t border-slate-200 shrink-0 bg-white">{RoleSwitcher}</div>
            </motion.aside>
          </div>
        )}
      </AnimatePresence>

      {/* Main Content */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="h-14 bg-white/95 backdrop-blur-sm border-b border-slate-200/90 px-4 lg:px-6 flex items-center justify-between gap-6 sticky top-0 z-20">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              className="lg:hidden p-1.5 text-slate-700 hover:bg-slate-100 rounded-lg"
              aria-label="Open menu"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="text-slate-500 font-medium hidden sm:inline whitespace-nowrap">Gosi Jewels</span>
              {currentNav && (
                <>
                  <span className="text-slate-300 hidden md:inline">/</span>
                  <span className="text-slate-500 font-medium hidden md:inline whitespace-nowrap">
                    {currentNav.categoryLabel}
                  </span>
                </>
              )}
              <span className="text-slate-300 hidden sm:inline">/</span>
              <h1 className="font-display text-base font-bold text-slate-900 truncate">
                {currentNav?.label || 'Workspace'}
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-4 shrink-0">
            <span className="hidden sm:inline text-xs font-medium text-slate-500 whitespace-nowrap">
              {firebaseUser ? firebaseUser.displayName || firebaseUser.email : user.displayName} ·{' '}
              <span className="capitalize font-semibold text-slate-700">{user.role}</span>
            </span>
            {(isAdmin || permissions.create_edit_unassigned_order) && activeTab !== 'new-order' && (
              <button
                type="button"
                onClick={() => handleNavigate('new-order')}
                className="px-4 py-1.5 text-xs font-bold text-white bg-slate-900 hover:bg-slate-800 rounded-lg whitespace-nowrap shrink-0 active:scale-[0.98] shadow-xs"
              >
                + New Order
              </button>
            )}
          </div>
        </header>

        <main className="flex-1 p-4 lg:p-6 max-w-[1440px] w-full mx-auto">
          <AnimatePresence mode="wait">
            <motion.div
              key={activeTab}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
            >
          {activeTab === 'dashboard' && isAdmin && <DashboardView key={`dash-${dataEpoch}`} onNavigate={handleNavigate} />}

          {activeTab === 'catalog' && (
            <CatalogView
              key={`${roleMode}-${dataEpoch}`}
              isAdmin={isAdmin}
              canManageCatalog={Boolean(isAdmin || permissions.manage_catalog)}
              canViewWeight={canViewWeight}
              canCreateOrder={Boolean(isAdmin || permissions.create_edit_unassigned_order)}
              onAddToOrder={(design, variation) => {
                setPreselectedDesign({ design, variation });
                handleNavigate('new-order');
              }}
            />
          )}

          {activeTab === 'new-order' && (
            <OrderEntryView
              key={`entry-${dataEpoch}`}
              baskets={baskets}
              activeBasketId={activeBasketId}
              onChangeBaskets={(next, activeId) => {
                setBaskets(next);
                setActiveBasketId(activeId);
              }}
              preselectedDesign={preselectedDesign}
              onClearPreselected={() => setPreselectedDesign(null)}
              onOrderSaved={() => {}}
            />
          )}

          {activeTab === 'orders' && (
            <OrdersListView
              key={`${roleMode}-${dataEpoch}`}
              isAdmin={isAdmin}
              canViewWeight={canViewWeight}
              canEditUnassigned={Boolean(isAdmin || permissions.create_edit_unassigned_order)}
              canCancelOrder={Boolean(isAdmin || permissions.cancel_short_close_order)}
              initialFilter={tabFilter}
              onEditOrder={handleEditOrder}
            />
          )}

          {activeTab === 'demand' && (
            <DemandSummaryView
              key={`${roleMode}-${dataEpoch}`}
              isAdmin={isAdmin}
              canViewWeight={canViewWeight}
              canAssign={Boolean(isAdmin || permissions.assign_work_order)}
              onAssignSelected={(designIds) => {
                setAssignDesignIds(designIds);
                handleNavigate('work-orders');
              }}
              onOpenWorkOrders={() => handleNavigate('work-orders')}
            />
          )}

          {activeTab === 'work-orders' && (
            <WorkOrdersView
              key={`${roleMode}-${dataEpoch}`}
              canAssign={Boolean(isAdmin || permissions.assign_work_order)}
              canReceive={Boolean(isAdmin || permissions.receive_qc_distribute)}
              canShortClose={Boolean(isAdmin || permissions.cancel_short_close_order)}
              initialFilter={tabFilter}
              assignDesignIds={assignDesignIds}
              onClearAssignIds={() => setAssignDesignIds(null)}
            />
          )}

          {activeTab === 'delivery' && (
            <DeliveryView key={`${roleMode}-${dataEpoch}`} canMarkDelivery={Boolean(isAdmin || permissions.mark_delivery)} />
          )}

          {activeTab === 'manufacturer-ledger' && <ManufacturerLedgerView key={`ledger-${dataEpoch}`} />}

          {activeTab === 'inventory' && (
            <InventoryView
              key={`${roleMode}-${dataEpoch}`}
              isAdmin={isAdmin}
              canViewWeight={canViewWeight}
              canAdjustStock={Boolean(isAdmin || permissions.stock_adjustment)}
              canManageCatalog={Boolean(isAdmin || permissions.manage_catalog)}
              canDistribute={Boolean(isAdmin || permissions.receive_qc_distribute)}
            />
          )}

          {activeTab === 'analytics' && (isAdmin || permissions.view_analytics) && <AnalyticsView key={`analytics-${dataEpoch}`} />}

          {activeTab === 'activity' && isAdmin && <ActivityLogView key={`activity-${dataEpoch}`} />}

          {activeTab === 'settings' && isAdmin && <SettingsView onSettingsUpdated={refreshPermissions} />}
            </motion.div>
          </AnimatePresence>
        </main>
      </div>
    </div>
    </MotionConfig>
  );
}
