export type Role = 'admin' | 'salesman';

export interface AuthUser {
  id: number;
  username: string;
  displayName: string;
  role: Role;
}

export type PermissionsMap = Record<string, boolean>;

export interface VariationItem {
  id: number;
  designId: number;
  sku: string;
  finish: string;
  size: string;
  karat: string;
  approxWeight?: number;
  photoUrl: string;
  ownPhotoUrl?: string;
  onHand: number;
  reserved: number;
  available: number;
}

export interface DesignItem {
  id: number;
  designCode: string;
  name: string;
  category: string;
  description: string;
  status: 'Active' | 'Inactive';
  photos: string[];
  primaryPhoto: string;
  hasOrders: boolean;
  inStockTotal: number;
  onOrderTotal?: number;
  pendingDemandTotal?: number;
  variations: VariationItem[];
}

export interface ClientItem {
  id: number;
  name: string;
  phone: string;
  created_at?: string;
}

export interface OrderLineItem {
  id: number;
  orderId: number;
  variationId: number;
  sku: string;
  designId: number;
  designCode: string;
  designName: string;
  finish: string;
  size: string;
  karat: string;
  photoUrl: string;
  qtyOrdered: number;
  qtyUnassigned: number;
  qtyInWo: number;
  qtyReady: number;
  qtyDelivered: number;
  qtyShortClosed: number;
  lineStatus: string;
  linkedWOs: Array<{ woNumber: string; expectedDate: string; woStatus: string }>;
  approxWeight?: number;
  lineWeight?: number;
}

export interface OrderItem {
  id: number;
  orderNumber: string;
  clientId: number;
  clientName: string;
  clientPhone: string;
  orderDate: string;
  deliveryDate: string;
  notes: string;
  status: 'Open' | 'Completed' | 'Cancelled';
  stageBadge: string;
  hasDraftWo: boolean;
  isLate: boolean;
  isFullyUnassigned: boolean;
  cancelReason: string;
  reopenReason: string;
  takenBy: string;
  createdAt: string;
  totalOrdered: number;
  totalUnassigned: number;
  totalInWo: number;
  totalReady: number;
  totalDelivered: number;
  totalWeight?: number;
  lines: OrderLineItem[];
}

export interface DemandWoRef {
  woNumber: string;
  manufacturerName: string;
  woStatus: string;
}

export interface DemandClientDetail {
  orderId?: number;
  clientId: number;
  clientName: string;
  orderNumber: string;
  orderLineId: number;
  orderDate?: string;
  qty: number;
  assigned?: number;
  unassigned: number;
  deliveryDate: string;
  variationId?: number;
  sku: string;
  finish: string;
  size: string;
  karat: string;
  weight?: number;
  linkedWos?: DemandWoRef[];
}

export interface DemandVariationRow {
  variationId: number;
  sku: string;
  finish: string;
  size: string;
  karat: string;
  photoUrl: string;
  qty: number;
  assigned?: number;
  weight?: number;
  clientsCount: number;
  unassigned: number;
  stockAvailable: number;
  toArrange: number;
  earliestDeliveryDate?: string;
  linkedWos?: DemandWoRef[];
  clientDetails: DemandClientDetail[];
}

export interface DemandDesignRow {
  designId: number;
  designCode: string;
  name: string;
  category?: string;
  photoUrl: string;
  qty: number;
  assigned?: number;
  weight?: number;
  clientsCount: number;
  unassigned: number;
  stockAvailable: number;
  toArrange: number;
  earliestDeliveryDate?: string;
  remark: string;
  linkedWos?: DemandWoRef[];
  variations: DemandVariationRow[];
  clientDetails: DemandClientDetail[];
}

export interface DemandSummaryData {
  range: { preset: string; fromDate: string; toDate: string };
  summary: {
    totalOrders: number;
    totalClients: number;
    totalPieces: number;
    unassignedPieces: number;
    totalWeight?: number;
  };
  designs: DemandDesignRow[];
}

export interface ManufacturerItem {
  id: number;
  name: string;
  lead_days: number;
  moq_per_design: number;
  active: number;
}

export interface AssignPoolLine {
  orderLineId: number;
  orderId: number;
  orderNumber: string;
  orderDate?: string;
  deliveryDate: string;
  clientId: number;
  clientName: string;
  variationId: number;
  sku: string;
  finish: string;
  size: string;
  karat: string;
  photoUrl: string;
  stockAvailable: number;
  designId: number;
  designCode: string;
  designName: string;
  category?: string;
  qtyUnassigned: number;
}

export interface WorkOrderLineItem {
  id: number;
  woId: number;
  variationId: number;
  sku: string;
  designId: number;
  designCode: string;
  designName: string;
  category?: string;
  finish: string;
  size: string;
  karat: string;
  photoUrl: string;
  qtyDemand: number;
  qtyFromStock: number;
  qtyExtraMoq: number;
  qtyToVendor: number;
  qtyReceived: number;
  qtyAccepted: number;
  qtyRejected: number;
  qtyAwaitingQc: number;
  qtyUndistributed: number;
  qtyShortClosed: number;
  qtyPending: number;
  qtyWip: number;
  wipPlanDate: string;
  lastWipDate: string;
  wipStage: string;
  notes: string;
  clients: Array<{ wo_line_id: number; qty_linked: number; order_number: string; client_name: string }>;
  approxWeight?: number;
}

export interface WorkOrderReceipt {
  id: number;
  wo_id: number;
  wo_line_id: number;
  variation_id: number;
  receipt_date: string;
  challan_no: string;
  qty_received: number;
  qty_accepted: number;
  qty_rejected: number;
  reject_reason: string;
  qc_status: string;
  received_by: string;
  created_at: string;
}

export interface WorkOrderItem {
  id: number;
  woNumber: string;
  manufacturerId: number;
  manufacturerName: string;
  assignDate: string;
  expectedDate: string;
  sentDate: string;
  status: string;
  revision: number;
  notes: string;
  belowMoqReason: string;
  createdBy: string;
  createdAt: string;
  ordered: number;
  received: number;
  accepted: number;
  rejected: number;
  awaitingQc: number;
  pending: number;
  undistributed: number;
  wipTotal: number;
  isLate: boolean;
  lines: WorkOrderLineItem[];
  receipts: WorkOrderReceipt[];
}

export interface DistributionCandidate {
  orderLineId: number;
  orderNumber: string;
  clientId: number;
  clientName: string;
  deliveryDate: string;
  qtyOrdered: number;
  qtyReady: number;
  qtyDelivered: number;
  wanted: number;
  isLinkedToWo: boolean;
  autoSuggestion: number;
}

export interface DistributionContext {
  variation: {
    id: number;
    sku: string;
    designCode: string;
    designName: string;
    finish: string;
    size: string;
    karat: string;
    photoUrl: string;
    onHand: number;
    reserved: number;
    available: number;
  };
  candidates: DistributionCandidate[];
}

export interface ReadyClientGroup {
  clientId: number;
  clientName: string;
  clientPhone: string;
  totalReady: number;
  lines: Array<{
    orderLineId: number;
    orderId: number;
    orderNumber: string;
    deliveryDate: string;
    variationId: number;
    sku: string;
    designCode: string;
    designName: string;
    finish: string;
    size: string;
    karat: string;
    photoUrl: string;
    qtyOrdered: number;
    qtyReady: number;
    qtyDelivered: number;
  }>;
}

export interface InventoryItem {
  variationId: number;
  designId: number;
  designCode: string;
  designName: string;
  category: string;
  designStatus: string;
  sku: string;
  finish: string;
  size: string;
  karat: string;
  photoUrl: string;
  onHand: number;
  reserved: number;
  available: number;
  approxWeight?: number;
  onOrder?: number;
  pendingDemand?: number;
}

export interface DashboardData {
  cards: {
    todayOrders: number;
    totalPending: number;
    totalWip: number;
    unassignedWeight?: number;
  };
  categories?: string[];
  materialBreakdown: Array<{
    stage: string;
    pieces: number;
    targetTab: string;
    targetFilter?: string;
  }>;
  totalOpen: number;
  needsAttention: Array<{
    type: string;
    label: string;
    detail: string;
    days: number;
    targetTab: string;
    targetFilter?: string;
  }>;
}

export type WipPdfMatchStatus =
  | 'matched_sent'
  | 'already_in_progress'
  | 'draft_wo'
  | 'in_catalog_no_wo'
  | 'not_in_catalog';

export interface WipPdfParsedRow {
  rowIndex: number;
  srNo: string;
  planDate: string;
  modelNo: string;
  pdfSize: string;
  pdfQty: number;
  pageNumber: number;
  matchStatus: WipPdfMatchStatus;
  matchLabel: string;
  matchNote: string;
  woId: number | null;
  woNumber: string;
  woStatus: string;
  woLineId: number | null;
  woSku: string;
  woSize: string;
  woFinish: string;
  woQty: number;
}

export interface WipPdfWoSummary {
  woId: number;
  woNumber: string;
  manufacturerName: string;
  expectedDate: string;
  sentDate: string;
  status: string;
  matchedLinesCount: number;
  totalWoLines: number;
  pdfMatchedQty: number;
  woOrderedQty: number;
  matchedModels: string[];
}

export interface WipPdfPreviewResponse {
  fileName: string;
  totalPages: number;
  summary: {
    totalPdfRows: number;
    totalPdfQty: number;
    matchedSentRows: number;
    matchedSentWosCount: number;
    alreadyInProgressRows: number;
    draftWoRows: number;
    unmatchedCatalogRows: number;
    unknownModelRows: number;
  };
  matchedWorkOrders: WipPdfWoSummary[];
  rows: WipPdfParsedRow[];
}

export interface ExcelCatalogPreviewRow {
  rowKey: string;
  sheetName: string;
  excelRow: number;
  action: 'update_existing' | 'create_new';
  designCode: string;
  resolvedName: string;
  resolvedCategory: string;
  resolvedSize: string;
  resolvedFinish: string;
  karat: string;
  approxWeight: number | null;
  stockQty: number | null;
  hasEmbeddedPhoto: boolean;
  previewImageDataUrl: string;
  existingDesignId: number | null;
  existingVariationId: number | null;
  existingSku: string;
  existingPhotoUrl: string;
  existingOnHand: number | null;
  existingReserved: number;
}

export interface ExcelCatalogPreviewResponse {
  fileName: string;
  summary: {
    totalRows: number;
    withPhotoCount: number;
    updateExistingCount: number;
    createNewCount: number;
    withStockCount: number;
  };
  rows: ExcelCatalogPreviewRow[];
}


