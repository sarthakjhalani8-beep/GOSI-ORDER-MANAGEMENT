import { useEffect, useMemo, useState } from 'react';
import {
  BarChart3,
  Boxes,
  ChevronDown,
  ChevronRight,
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
import { useFirebase } from './components/FirebaseContext';
import { InventoryView } from './components/InventoryView';
import { createEmptyBasket, OrderEntryView, type DraftBasket } from './components/OrderEntryView';
import { OrdersListView } from './components/OrdersListView';
import { SettingsView } from './components/SettingsView';
import { WorkOrdersView } from './components/WorkOrdersView';
import { ManufacturerLedgerView } from './components/ManufacturerLedgerView';
import type { AuthUser, DesignItem, OrderItem, PermissionsMap, Role, VariationItem } from './types';

interface NavSubItem {
  id: string;
  label: string;
  icon: typeof LayoutDashboard;
  isVisible: (isAdmin: boolean, permissions: PermissionsMap) => boolean;
}

interface NavCategory {
  id: string;
  label: string;
  items: NavSubItem[];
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
  const { firebaseUser, authBusy, firebaseError, signIn, signOutUser } = useFirebase();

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

  useEffect(() => {
    loadRoleSession('admin');
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem(SIDEBAR_STORAGE_KEY, JSON.stringify(expandedCategories));
    } catch {
      // Ignore storage write errors
    }
  }, [expandedCategories]);

  async function refreshPermissions() {
    await loadRoleSession(roleMode);
  }

  const isAdmin = roleMode === 'admin';
  const canViewWeight = Boolean(isAdmin || permissions.view_weight);

  const visibleCategories = useMemo(() => {
    if (!user) return [];
    return NAV_CATEGORIES.map((category) => ({
      ...category,
      items: category.items.filter((item) => item.isVisible(isAdmin, permissions)),
    })).filter((category) => category.items.length > 0);
  }, [user, isAdmin, permissions]);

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
    setExpandedCategories((prev) => ({
      ...prev,
      [categoryId]: !prev[categoryId],
    }));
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
        <div className="text-xs font-medium text-neutral-600">Active View Mode</div>
        <div className="grid grid-cols-2 gap-1 p-1 bg-neutral-100 rounded">
          <button
            type="button"
            onClick={() => loadRoleSession('admin')}
            className={`py-1.5 px-2 text-xs font-medium rounded transition-colors whitespace-nowrap ${
              roleMode === 'admin'
                ? 'bg-white text-neutral-900 border border-neutral-200'
                : 'text-neutral-600 hover:text-neutral-900'
            }`}
          >
            Admin
          </button>
          <button
            type="button"
            onClick={() => loadRoleSession('salesman')}
            className={`py-1.5 px-2 text-xs font-medium rounded transition-colors whitespace-nowrap ${
              roleMode === 'salesman'
                ? 'bg-white text-neutral-900 border border-neutral-200'
                : 'text-neutral-600 hover:text-neutral-900'
            }`}
          >
            Salesman
          </button>
        </div>
      </div>

      <div className="pt-2 border-t border-neutral-200 space-y-1.5">
        {firebaseUser ? (
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-neutral-700 truncate" title={firebaseUser.email || ''}>
              {firebaseUser.displayName || firebaseUser.email}
            </span>
            <button
              type="button"
              disabled={authBusy}
              onClick={signOutUser}
              className="text-xs font-medium text-neutral-600 hover:text-neutral-900 hover:underline whitespace-nowrap shrink-0 disabled:opacity-50"
            >
              Sign out
            </button>
          </div>
        ) : (
          <button
            type="button"
            disabled={authBusy}
            onClick={signIn}
            className="w-full py-1.5 px-2.5 text-xs font-medium text-neutral-800 bg-white border border-neutral-300 hover:bg-neutral-50 rounded whitespace-nowrap disabled:opacity-50"
          >
            {authBusy ? 'Signing in...' : 'Sign in with Google'}
          </button>
        )}
        {firebaseError && <div className="text-xs text-red-700 break-words">{firebaseError}</div>}
      </div>
    </div>
  );

  const SidebarNavTree = (
    <nav className="flex-1 min-h-0 p-3 space-y-2 overflow-y-auto" aria-label="Primary Navigation">
      {visibleCategories.map((category) => {
        const isExpanded = Boolean(expandedCategories[category.id]);
        const hasActiveChild = category.items.some((item) => item.id === activeTab);
        return (
          <div key={category.id} className="space-y-1">
            <button
              type="button"
              onClick={() => toggleCategory(category.id)}
              aria-expanded={isExpanded}
              className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 text-xs font-semibold rounded transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-900 ${
                hasActiveChild && !isExpanded
                  ? 'bg-neutral-100 text-neutral-900'
                  : 'text-neutral-700 hover:bg-neutral-100 hover:text-neutral-900'
              }`}
            >
              <span className="truncate">{category.label}</span>
              {isExpanded ? (
                <ChevronDown className="w-4 h-4 shrink-0 text-neutral-500" />
              ) : (
                <ChevronRight className="w-4 h-4 shrink-0 text-neutral-500" />
              )}
            </button>

            {isExpanded && (
              <div className="ml-3 pl-2.5 border-l border-neutral-200 space-y-0.5">
                {category.items.map((item) => {
                  const Icon = item.icon;
                  const isActive = activeTab === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => handleNavigate(item.id)}
                      className={`w-full flex items-center gap-2.5 px-2.5 py-2 text-sm font-medium rounded transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-900 ${
                        isActive
                          ? 'bg-neutral-900 text-white'
                          : 'text-neutral-700 hover:bg-neutral-100 hover:text-neutral-900'
                      }`}
                    >
                      <Icon className="w-4 h-4 shrink-0" />
                      <span className="truncate">{item.label}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
    </nav>
  );

  return (
    <div className="min-h-screen bg-[#F8F9FA] flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:flex-col lg:w-64 lg:h-screen lg:sticky lg:top-0 bg-white border-r border-neutral-200 shrink-0">
        <div className="h-14 px-5 flex items-center border-b border-neutral-200 shrink-0">
          <span className="font-display text-base font-bold tracking-tight text-neutral-900 whitespace-nowrap">
            Gosi Jewels
          </span>
        </div>

        {SidebarNavTree}

        <div className="p-3 border-t border-neutral-200 shrink-0 bg-white">{RoleSwitcher}</div>
      </aside>

      {/* Mobile Drawer Sidebar */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="fixed inset-0 bg-black/40" onClick={() => setMobileNavOpen(false)} />
          <aside className="relative w-64 max-w-[85vw] bg-white h-[100dvh] flex flex-col border-r border-neutral-200 z-10">
            <div className="h-14 px-4 flex items-center justify-between border-b border-neutral-200 shrink-0">
              <span className="font-display text-base font-bold text-neutral-900 whitespace-nowrap">Gosi Jewels</span>
              <button
                type="button"
                onClick={() => setMobileNavOpen(false)}
                className="p-2 text-neutral-600 hover:bg-neutral-100 rounded"
                aria-label="Close menu"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {SidebarNavTree}
            <div className="p-3 border-t border-neutral-200 shrink-0 bg-white">{RoleSwitcher}</div>
          </aside>
        </div>
      )}

      {/* Main Content */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="h-14 bg-white border-b border-neutral-200 px-4 lg:px-6 flex items-center justify-between gap-4 sticky top-0 z-20">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              className="lg:hidden p-1.5 text-neutral-700 hover:bg-neutral-100 rounded"
              aria-label="Open menu"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="text-neutral-500 hidden sm:inline whitespace-nowrap">Gosi Jewels</span>
              {currentNav && (
                <>
                  <span className="text-neutral-300 hidden md:inline">/</span>
                  <span className="text-neutral-500 hidden md:inline whitespace-nowrap">
                    {currentNav.categoryLabel}
                  </span>
                </>
              )}
              <span className="text-neutral-300 hidden sm:inline">/</span>
              <h1 className="font-semibold text-neutral-900 truncate">{currentNav?.label || 'Workspace'}</h1>
            </div>
          </div>

          <div className="flex items-center gap-4 shrink-0">
            <span className="hidden sm:inline text-xs text-neutral-500 whitespace-nowrap">
              {user.displayName} · <span className="capitalize">{user.role}</span>
            </span>
            {(isAdmin || permissions.create_edit_unassigned_order) && activeTab !== 'new-order' && (
              <button
                type="button"
                onClick={() => handleNavigate('new-order')}
                className="px-3.5 py-1.5 text-xs font-medium text-white bg-neutral-900 hover:bg-neutral-800 rounded whitespace-nowrap shrink-0"
              >
                + New Order
              </button>
            )}
          </div>
        </header>

        <main className="flex-1 p-4 lg:p-6 max-w-[1440px] w-full mx-auto">
          {activeTab === 'dashboard' && isAdmin && <DashboardView onNavigate={handleNavigate} />}

          {activeTab === 'catalog' && (
            <CatalogView
              key={roleMode}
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
              key={roleMode}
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
              key={roleMode}
              isAdmin={isAdmin}
              canViewWeight={canViewWeight}
              canAssign={Boolean(isAdmin || permissions.assign_work_order)}
              onAssignSelected={(designIds) => {
                setAssignDesignIds(designIds);
                handleNavigate('work-orders');
              }}
            />
          )}

          {activeTab === 'work-orders' && (
            <WorkOrdersView
              key={roleMode}
              canAssign={Boolean(isAdmin || permissions.assign_work_order)}
              canReceive={Boolean(isAdmin || permissions.receive_qc_distribute)}
              canShortClose={Boolean(isAdmin || permissions.cancel_short_close_order)}
              initialFilter={tabFilter}
              assignDesignIds={assignDesignIds}
              onClearAssignIds={() => setAssignDesignIds(null)}
            />
          )}

          {activeTab === 'delivery' && (
            <DeliveryView key={roleMode} canMarkDelivery={Boolean(isAdmin || permissions.mark_delivery)} />
          )}

          {activeTab === 'manufacturer-ledger' && <ManufacturerLedgerView />}

          {activeTab === 'inventory' && (
            <InventoryView
              key={roleMode}
              isAdmin={isAdmin}
              canViewWeight={canViewWeight}
              canAdjustStock={Boolean(isAdmin || permissions.stock_adjustment)}
              canManageCatalog={Boolean(isAdmin || permissions.manage_catalog)}
              canDistribute={Boolean(isAdmin || permissions.receive_qc_distribute)}
            />
          )}

          {activeTab === 'analytics' && (isAdmin || permissions.view_analytics) && <AnalyticsView />}

          {activeTab === 'activity' && isAdmin && <ActivityLogView />}

          {activeTab === 'settings' && isAdmin && <SettingsView onSettingsUpdated={refreshPermissions} />}
        </main>
      </div>
    </div>
  );
}
