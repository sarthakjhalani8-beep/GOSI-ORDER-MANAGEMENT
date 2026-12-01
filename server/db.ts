import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const BACKUP_DIR = path.resolve(process.cwd(), 'backups');
const UPLOAD_DIR = path.resolve(process.cwd(), 'uploads');

for (const dir of [DATA_DIR, BACKUP_DIR, UPLOAD_DIR]) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

export const DB_PATH = path.join(DATA_DIR, 'gosi_jewels.sqlite');
export const db = new DatabaseSync(DB_PATH);

db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

export const DEFAULT_PERMISSIONS: Record<string, boolean> = {
  view_catalog: true,
  create_edit_unassigned_order: true,
  view_all_orders: true,
  view_demand_summary: true,
  assign_work_order: true,
  receive_qc_distribute: true,
  mark_delivery: true,
  view_inventory: true,
  stock_adjustment: false,
  cancel_short_close_order: false,
  manage_catalog: false,
  view_weight: false,
  view_analytics: false,
  manage_settings: false,
};

export function initSchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('admin', 'salesman')),
      password_hash TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS manufacturers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      lead_days INTEGER NOT NULL DEFAULT 10,
      moq_per_design INTEGER NOT NULL DEFAULT 1,
      active INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS designs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      design_code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      category TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'Active' CHECK(status IN ('Active', 'Inactive')),
      photos_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS variations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      design_id INTEGER NOT NULL REFERENCES designs(id) ON DELETE CASCADE,
      sku TEXT NOT NULL UNIQUE,
      finish TEXT NOT NULL,
      size TEXT NOT NULL,
      karat TEXT NOT NULL DEFAULT '',
      approx_weight REAL NOT NULL DEFAULT 0,
      photo_url TEXT NOT NULL DEFAULT '',
      on_hand INTEGER NOT NULL DEFAULT 0,
      reserved INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS clients (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      phone TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_number TEXT NOT NULL UNIQUE,
      client_id INTEGER NOT NULL REFERENCES clients(id),
      order_date TEXT NOT NULL,
      delivery_date TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'Open' CHECK(status IN ('Open', 'Completed', 'Cancelled')),
      cancel_reason TEXT NOT NULL DEFAULT '',
      reopen_reason TEXT NOT NULL DEFAULT '',
      taken_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS order_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      variation_id INTEGER NOT NULL REFERENCES variations(id),
      qty_ordered INTEGER NOT NULL,
      qty_in_wo INTEGER NOT NULL DEFAULT 0,
      qty_ready INTEGER NOT NULL DEFAULT 0,
      qty_delivered INTEGER NOT NULL DEFAULT 0,
      qty_short_closed INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS demand_remarks (
      design_id INTEGER PRIMARY KEY REFERENCES designs(id) ON DELETE CASCADE,
      remark TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS work_orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      wo_number TEXT NOT NULL UNIQUE,
      manufacturer_id INTEGER NOT NULL REFERENCES manufacturers(id),
      expected_date TEXT NOT NULL,
      sent_date TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'Draft' CHECK(status IN ('Draft', 'Sent', 'In Progress', 'Partly Received', 'Completed', 'Cancelled')),
      revision INTEGER NOT NULL DEFAULT 1,
      notes TEXT NOT NULL DEFAULT '',
      below_moq_reason TEXT NOT NULL DEFAULT '',
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS work_order_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      wo_id INTEGER NOT NULL REFERENCES work_orders(id) ON DELETE CASCADE,
      variation_id INTEGER NOT NULL REFERENCES variations(id),
      qty_demand INTEGER NOT NULL,
      qty_from_stock INTEGER NOT NULL DEFAULT 0,
      qty_extra_moq INTEGER NOT NULL DEFAULT 0,
      qty_to_vendor INTEGER NOT NULL,
      qty_received INTEGER NOT NULL DEFAULT 0,
      qty_accepted INTEGER NOT NULL DEFAULT 0,
      qty_rejected INTEGER NOT NULL DEFAULT 0,
      qty_awaiting_qc INTEGER NOT NULL DEFAULT 0,
      qty_undistributed INTEGER NOT NULL DEFAULT 0,
      qty_short_closed INTEGER NOT NULL DEFAULT 0,
      notes TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS wo_client_links (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      wo_line_id INTEGER NOT NULL REFERENCES work_order_lines(id) ON DELETE CASCADE,
      order_line_id INTEGER NOT NULL REFERENCES order_lines(id) ON DELETE CASCADE,
      qty_linked INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS wo_receipts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      wo_id INTEGER NOT NULL REFERENCES work_orders(id) ON DELETE CASCADE,
      wo_line_id INTEGER NOT NULL REFERENCES work_order_lines(id) ON DELETE CASCADE,
      variation_id INTEGER NOT NULL REFERENCES variations(id),
      receipt_date TEXT NOT NULL,
      challan_no TEXT NOT NULL DEFAULT '',
      qty_received INTEGER NOT NULL,
      qty_accepted INTEGER NOT NULL DEFAULT 0,
      qty_rejected INTEGER NOT NULL DEFAULT 0,
      reject_reason TEXT NOT NULL DEFAULT '',
      qc_status TEXT NOT NULL DEFAULT 'Completed' CHECK(qc_status IN ('Completed', 'Awaiting QC')),
      received_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS deliveries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      delivery_note_no TEXT NOT NULL DEFAULT '',
      order_id INTEGER NOT NULL REFERENCES orders(id),
      order_line_id INTEGER NOT NULL REFERENCES order_lines(id),
      variation_id INTEGER NOT NULL REFERENCES variations(id),
      client_id INTEGER NOT NULL REFERENCES clients(id),
      qty INTEGER NOT NULL,
      delivery_date TEXT NOT NULL,
      courier_note TEXT NOT NULL DEFAULT '',
      delivered_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS activity_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL,
      user_role TEXT NOT NULL,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_ref TEXT NOT NULL,
      details TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS wip_snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      report_date TEXT NOT NULL,
      file_name TEXT NOT NULL,
      uploaded_by TEXT NOT NULL,
      total_rows INTEGER NOT NULL,
      total_qty INTEGER NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS wip_snapshot_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      snapshot_id INTEGER NOT NULL REFERENCES wip_snapshots(id) ON DELETE CASCADE,
      model_no TEXT NOT NULL,
      pdf_size TEXT NOT NULL,
      qty INTEGER NOT NULL,
      plan_date TEXT NOT NULL DEFAULT '',
      diff_status TEXT NOT NULL DEFAULT 'new',
      matched_wo_line_id INTEGER REFERENCES work_order_lines(id)
    );

    CREATE TABLE IF NOT EXISTS dispatch_imports (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      dispatch_date TEXT NOT NULL,
      manufacturer_id INTEGER NOT NULL REFERENCES manufacturers(id),
      file_name TEXT NOT NULL,
      total_qty INTEGER NOT NULL,
      total_net_wt REAL NOT NULL DEFAULT 0,
      total_gross_wt REAL NOT NULL DEFAULT 0,
      imported_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `);

  // Safe column migrations for existing databases
  const migrations = [
    "ALTER TABLE work_order_lines ADD COLUMN qty_wip INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE work_order_lines ADD COLUMN wip_plan_date TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE work_order_lines ADD COLUMN last_wip_date TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE work_order_lines ADD COLUMN wip_stage TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE wo_receipts ADD COLUMN batch_no TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE wo_receipts ADD COLUMN net_weight REAL NOT NULL DEFAULT 0",
    "ALTER TABLE wo_receipts ADD COLUMN gross_weight REAL NOT NULL DEFAULT 0",
    "ALTER TABLE wo_receipts ADD COLUMN karat TEXT NOT NULL DEFAULT ''"
  ];
  for (const m of migrations) {
    try {
      db.exec(m);
    } catch {
      // Column already exists
    }
  }
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  if (!salt || !keyHex) return false;
  const keyBuf = Buffer.from(keyHex, 'hex');
  const derived = crypto.scryptSync(password, salt, 64);
  if (keyBuf.length !== derived.length) return false;
  return crypto.timingSafeEqual(keyBuf, derived);
}

export function runInTransaction<T>(fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function logActivity(
  username: string,
  userRole: string,
  action: string,
  entityType: string,
  entityRef: string,
  details: string
) {
  db.prepare(
    `INSERT INTO activity_log (username, user_role, action, entity_type, entity_ref, details, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(username, userRole, action, entityType, entityRef, details, new Date().toISOString());
}

export function getSetting<T>(key: string, fallback: T): T {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
  if (!row) return fallback;
  try {
    return JSON.parse(row.value) as T;
  } catch {
    return fallback;
  }
}

export function setSetting(key: string, value: unknown) {
  db.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  ).run(key, JSON.stringify(value));
}

export function buildSku(designCode: string, karat: string, finish: string, size: string): string {
  const finishMap: Record<string, string> = {
    yellow: 'YG',
    rose: 'RG',
    white: 'WG',
  };
  const fCode = finishMap[finish.trim().toLowerCase()] || finish.trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 3);
  const sCode = size.trim().toUpperCase().replace(/[^A-Z0-9.]/g, '');
  const kCode = karat.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  const parts = [designCode.trim().toUpperCase()];
  if (kCode) parts.push(kCode);
  parts.push(fCode, sCode || 'STD');
  return parts.join('-');
}

export interface WorkspaceSnapshot {
  version: number;
  updatedAt: string;
  designs: Array<Record<string, unknown>>;
  variations: Array<Record<string, unknown>>;
  clients: Array<Record<string, unknown>>;
  orders: Array<Record<string, unknown>>;
  order_lines: Array<Record<string, unknown>>;
  demand_remarks: Array<Record<string, unknown>>;
  work_orders: Array<Record<string, unknown>>;
  work_order_lines: Array<Record<string, unknown>>;
  wo_client_links: Array<Record<string, unknown>>;
  wo_receipts: Array<Record<string, unknown>>;
  deliveries: Array<Record<string, unknown>>;
  manufacturers: Array<Record<string, unknown>>;
  settings: Array<Record<string, unknown>>;
}

export const LATEST_SNAPSHOT_FILE = path.join(BACKUP_DIR, 'latest_workspace.json');

export function exportWorkspaceSnapshot(): WorkspaceSnapshot {
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    designs: db.prepare('SELECT * FROM designs ORDER BY id ASC').all() as Array<Record<string, unknown>>,
    variations: db.prepare('SELECT * FROM variations ORDER BY id ASC').all() as Array<Record<string, unknown>>,
    clients: db.prepare('SELECT * FROM clients ORDER BY id ASC').all() as Array<Record<string, unknown>>,
    orders: db.prepare('SELECT * FROM orders ORDER BY id ASC').all() as Array<Record<string, unknown>>,
    order_lines: db.prepare('SELECT * FROM order_lines ORDER BY id ASC').all() as Array<Record<string, unknown>>,
    demand_remarks: db.prepare('SELECT * FROM demand_remarks ORDER BY design_id ASC').all() as Array<Record<string, unknown>>,
    work_orders: db.prepare('SELECT * FROM work_orders ORDER BY id ASC').all() as Array<Record<string, unknown>>,
    work_order_lines: db.prepare('SELECT * FROM work_order_lines ORDER BY id ASC').all() as Array<Record<string, unknown>>,
    wo_client_links: db.prepare('SELECT * FROM wo_client_links ORDER BY id ASC').all() as Array<Record<string, unknown>>,
    wo_receipts: db.prepare('SELECT * FROM wo_receipts ORDER BY id ASC').all() as Array<Record<string, unknown>>,
    deliveries: db.prepare('SELECT * FROM deliveries ORDER BY id ASC').all() as Array<Record<string, unknown>>,
    manufacturers: db.prepare('SELECT * FROM manufacturers ORDER BY id ASC').all() as Array<Record<string, unknown>>,
    settings: db.prepare('SELECT * FROM settings ORDER BY key ASC').all() as Array<Record<string, unknown>>,
  };
}

export function checkpointAndSnapshot(): WorkspaceSnapshot {
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  } catch {
    // Non-fatal WAL checkpoint
  }
  const snap = exportWorkspaceSnapshot();
  try {
    const tmpFile = `${LATEST_SNAPSHOT_FILE}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(snap, null, 2), 'utf-8');
    fs.renameSync(tmpFile, LATEST_SNAPSHOT_FILE);
  } catch {
    // Non-fatal snapshot write
  }
  return snap;
}

export function getWorkspaceCounts() {
  const count = (tbl: string) => (db.prepare(`SELECT COUNT(*) as cnt FROM ${tbl}`).get() as { cnt: number }).cnt;
  return {
    designs: count('designs'),
    variations: count('variations'),
    clients: count('clients'),
    orders: count('orders'),
    orderLines: count('order_lines'),
    workOrders: count('work_orders'),
    workOrderLines: count('work_order_lines'),
    deliveries: count('deliveries'),
    manufacturers: count('manufacturers'),
  };
}

function resetSqliteSequences() {
  const tables = [
    'manufacturers',
    'designs',
    'variations',
    'clients',
    'orders',
    'order_lines',
    'work_orders',
    'work_order_lines',
    'wo_client_links',
    'wo_receipts',
    'deliveries',
  ];
  for (const tbl of tables) {
    try {
      const row = db.prepare(`SELECT COALESCE(MAX(id), 0) as max_id FROM ${tbl}`).get() as { max_id: number };
      const existing = db.prepare('SELECT name FROM sqlite_sequence WHERE name = ?').get(tbl) as { name: string } | undefined;
      if (existing) {
        db.prepare('UPDATE sqlite_sequence SET seq = ? WHERE name = ?').run(row.max_id, tbl);
      } else if (row.max_id > 0) {
        db.prepare('INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)').run(tbl, row.max_id);
      }
    } catch {
      // Ignore if sqlite_sequence is not yet populated
    }
  }
}

export function hydrateDatabaseFromSnapshot(
  rawState: Partial<WorkspaceSnapshot> | null | undefined,
  options: { mode?: 'if_empty' | 'merge' } = {}
): { hydrated: boolean; reason?: string; counts: ReturnType<typeof getWorkspaceCounts> } {
  const mode = options.mode === 'merge' ? 'merge' : 'if_empty';
  if (!rawState || typeof rawState !== 'object') {
    return { hydrated: false, reason: 'empty_payload', counts: getWorkspaceCounts() };
  }

  const ordersArr = Array.isArray(rawState.orders) ? rawState.orders : [];
  const orderLinesArr = Array.isArray(rawState.order_lines) ? rawState.order_lines : [];
  const clientsArr = Array.isArray(rawState.clients) ? rawState.clients : [];
  const designsArr = Array.isArray(rawState.designs) ? rawState.designs : [];
  const variationsArr = Array.isArray(rawState.variations) ? rawState.variations : [];
  const demandRemarksArr = Array.isArray(rawState.demand_remarks) ? rawState.demand_remarks : [];
  const workOrdersArr = Array.isArray(rawState.work_orders) ? rawState.work_orders : [];
  const woLinesArr = Array.isArray(rawState.work_order_lines) ? rawState.work_order_lines : [];
  const woLinksArr = Array.isArray(rawState.wo_client_links) ? rawState.wo_client_links : [];
  const woReceiptsArr = Array.isArray(rawState.wo_receipts) ? rawState.wo_receipts : [];
  const deliveriesArr = Array.isArray(rawState.deliveries) ? rawState.deliveries : [];
  const mfgsArr = Array.isArray(rawState.manufacturers) ? rawState.manufacturers : [];

  const hasIncomingOperationalData =
    ordersArr.length > 0 ||
    workOrdersArr.length > 0 ||
    deliveriesArr.length > 0 ||
    clientsArr.length > 4 ||
    designsArr.length > 0 ||
    variationsArr.some((v) => Number(v.on_hand) > 0);

  if (!hasIncomingOperationalData) {
    return { hydrated: false, reason: 'nothing_to_restore', counts: getWorkspaceCounts() };
  }

  const outcome = runInTransaction(() => {
    if (mode === 'if_empty') {
      const localOrders = (db.prepare('SELECT COUNT(*) as cnt FROM orders').get() as { cnt: number }).cnt;
      const localWos = (db.prepare('SELECT COUNT(*) as cnt FROM work_orders').get() as { cnt: number }).cnt;
      const localDeliveries = (db.prepare('SELECT COUNT(*) as cnt FROM deliveries').get() as { cnt: number }).cnt;
      if (localOrders > 0 || localWos > 0 || localDeliveries > 0) {
        return { hydrated: false, reason: 'local_non_empty' };
      }
    }

    const now = new Date().toISOString();
    const mfgIdMap = new Map<number, number>();
    const clientIdMap = new Map<number, number>();
    const designIdMap = new Map<number, number>();
    const variationIdMap = new Map<number, number>();
    const orderIdMap = new Map<number, number>();
    const orderLineIdMap = new Map<number, number>();
    const woIdMap = new Map<number, number>();
    const woLineIdMap = new Map<number, number>();

    // 1. Manufacturers
    for (const rawM of mfgsArr) {
      const oldId = Number(rawM.id) || 0;
      const name = String(rawM.name || '').trim();
      if (!name) continue;
      const leadDays = Math.max(1, Math.floor(Number(rawM.lead_days) || 10));
      const moq = Math.max(1, Math.floor(Number(rawM.moq_per_design) || 1));
      const active = rawM.active === 0 ? 0 : 1;

      const byName = db.prepare('SELECT id FROM manufacturers WHERE LOWER(TRIM(name)) = LOWER(TRIM(?))').get(name) as
        | { id: number }
        | undefined;
      if (byName) {
        db.prepare('UPDATE manufacturers SET lead_days = ?, moq_per_design = ?, active = ? WHERE id = ?').run(
          leadDays,
          moq,
          active,
          byName.id
        );
        if (oldId > 0) mfgIdMap.set(oldId, byName.id);
      } else {
        const idFree = oldId > 0 && !db.prepare('SELECT id FROM manufacturers WHERE id = ?').get(oldId);
        let newId: number;
        if (idFree) {
          db.prepare('INSERT INTO manufacturers (id, name, lead_days, moq_per_design, active) VALUES (?, ?, ?, ?, ?)').run(
            oldId,
            name,
            leadDays,
            moq,
            active
          );
          newId = oldId;
        } else {
          const r = db
            .prepare('INSERT INTO manufacturers (name, lead_days, moq_per_design, active) VALUES (?, ?, ?, ?)')
            .run(name, leadDays, moq, active);
          newId = Number(r.lastInsertRowid);
        }
        if (oldId > 0) mfgIdMap.set(oldId, newId);
      }
    }

    const fallbackMfgRow = db.prepare('SELECT id FROM manufacturers ORDER BY id ASC LIMIT 1').get() as
      | { id: number }
      | undefined;
    const ensureFallbackMfg = () => {
      if (fallbackMfgRow) return fallbackMfgRow.id;
      const r = db.prepare('INSERT INTO manufacturers (name, lead_days, moq_per_design, active) VALUES (?, 7, 1, 1)').run('Own Factory');
      return Number(r.lastInsertRowid);
    };

    // 2. Clients
    for (const rawC of clientsArr) {
      const oldId = Number(rawC.id) || 0;
      const name = String(rawC.name || '').trim();
      const phone = String(rawC.phone || '').trim();
      const createdAt = String(rawC.created_at || now);
      if (!name) continue;

      const byMatch = db
        .prepare('SELECT id FROM clients WHERE LOWER(TRIM(name)) = LOWER(TRIM(?)) AND TRIM(phone) = TRIM(?)')
        .get(name, phone) as { id: number } | undefined;
      if (byMatch) {
        if (oldId > 0) clientIdMap.set(oldId, byMatch.id);
      } else {
        const byId = oldId > 0 ? (db.prepare('SELECT id, name, phone FROM clients WHERE id = ?').get(oldId) as { id: number; name: string; phone: string } | undefined) : undefined;
        let newId: number;
        if (oldId > 0 && !byId) {
          db.prepare('INSERT INTO clients (id, name, phone, created_at) VALUES (?, ?, ?, ?)').run(oldId, name, phone, createdAt);
          newId = oldId;
        } else {
          const r = db.prepare('INSERT INTO clients (name, phone, created_at) VALUES (?, ?, ?)').run(name, phone, createdAt);
          newId = Number(r.lastInsertRowid);
        }
        if (oldId > 0) clientIdMap.set(oldId, newId);
      }
    }

    // 3. Designs
    for (const rawD of designsArr) {
      const oldId = Number(rawD.id) || 0;
      const designCode = String(rawD.design_code || '').trim().toUpperCase();
      if (!designCode) continue;
      const name = String(rawD.name || `Design ${designCode}`).trim();
      const category = String(rawD.category || 'Pendant').trim();
      const description = String(rawD.description || '').trim();
      const status = rawD.status === 'Inactive' ? 'Inactive' : 'Active';
      const photosJson =
        typeof rawD.photos_json === 'string'
          ? rawD.photos_json
          : JSON.stringify(Array.isArray(rawD.photos) ? rawD.photos : []);
      const createdAt = String(rawD.created_at || now);

      const byCode = db
        .prepare('SELECT id FROM designs WHERE UPPER(TRIM(design_code)) = ?')
        .get(designCode) as { id: number } | undefined;
      if (byCode) {
        db.prepare('UPDATE designs SET name = ?, category = ?, description = ?, status = ?, photos_json = ? WHERE id = ?').run(
          name,
          category,
          description,
          status,
          photosJson,
          byCode.id
        );
        if (oldId > 0) designIdMap.set(oldId, byCode.id);
      } else {
        const idFree = oldId > 0 && !db.prepare('SELECT id FROM designs WHERE id = ?').get(oldId);
        let newId: number;
        if (idFree) {
          db.prepare(
            'INSERT INTO designs (id, design_code, name, category, description, status, photos_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
          ).run(oldId, designCode, name, category, description, status, photosJson, createdAt);
          newId = oldId;
        } else {
          const r = db
            .prepare(
              'INSERT INTO designs (design_code, name, category, description, status, photos_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
            )
            .run(designCode, name, category, description, status, photosJson, createdAt);
          newId = Number(r.lastInsertRowid);
        }
        if (oldId > 0) designIdMap.set(oldId, newId);
      }
    }

    // 4. Variations
    for (const rawV of variationsArr) {
      const oldId = Number(rawV.id) || 0;
      const oldDesignId = Number(rawV.design_id) || 0;
      const targetDesignId = designIdMap.get(oldDesignId) || oldDesignId;
      const sku = String(rawV.sku || '').trim().toUpperCase();
      if (!sku || !targetDesignId) continue;
      const designExists = db.prepare('SELECT id FROM designs WHERE id = ?').get(targetDesignId);
      if (!designExists) continue;

      const finish = String(rawV.finish || 'Yellow').trim();
      const size = String(rawV.size || 'STD').trim();
      const karat = String(rawV.karat || '').trim();
      const approxWeight = Number(rawV.approx_weight) || 0;
      const photoUrl = String(rawV.photo_url || '').trim();
      const onHand = Math.max(0, Math.floor(Number(rawV.on_hand) || 0));
      const reserved = Math.max(0, Math.floor(Number(rawV.reserved) || 0));
      const createdAt = String(rawV.created_at || now);

      const bySku = db.prepare('SELECT id FROM variations WHERE UPPER(TRIM(sku)) = ?').get(sku) as { id: number } | undefined;
      if (bySku) {
        db.prepare(
          'UPDATE variations SET finish = ?, size = ?, karat = ?, approx_weight = ?, photo_url = ?, on_hand = ?, reserved = ? WHERE id = ?'
        ).run(finish, size, karat, approxWeight, photoUrl, onHand, reserved, bySku.id);
        if (oldId > 0) variationIdMap.set(oldId, bySku.id);
      } else {
        const idFree = oldId > 0 && !db.prepare('SELECT id FROM variations WHERE id = ?').get(oldId);
        let newId: number;
        if (idFree) {
          db.prepare(
            'INSERT INTO variations (id, design_id, sku, finish, size, karat, approx_weight, photo_url, on_hand, reserved, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
          ).run(oldId, targetDesignId, sku, finish, size, karat, approxWeight, photoUrl, onHand, reserved, createdAt);
          newId = oldId;
        } else {
          const r = db
            .prepare(
              'INSERT INTO variations (design_id, sku, finish, size, karat, approx_weight, photo_url, on_hand, reserved, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
            )
            .run(targetDesignId, sku, finish, size, karat, approxWeight, photoUrl, onHand, reserved, createdAt);
          newId = Number(r.lastInsertRowid);
        }
        if (oldId > 0) variationIdMap.set(oldId, newId);
      }
    }

    // 5. Demand Remarks
    for (const rawDr of demandRemarksArr) {
      const oldDesignId = Number(rawDr.design_id) || 0;
      const targetDesignId = designIdMap.get(oldDesignId) || oldDesignId;
      if (!targetDesignId || !db.prepare('SELECT id FROM designs WHERE id = ?').get(targetDesignId)) continue;
      db.prepare(
        `INSERT INTO demand_remarks (design_id, remark, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(design_id) DO UPDATE SET remark = excluded.remark, updated_at = excluded.updated_at`
      ).run(targetDesignId, String(rawDr.remark || ''), String(rawDr.updated_at || now));
    }

    // 6. Orders
    for (const rawO of ordersArr) {
      const oldId = Number(rawO.id) || 0;
      const orderNumber = String(rawO.order_number || '').trim();
      if (!orderNumber) continue;

      const existing = db.prepare('SELECT id FROM orders WHERE order_number = ?').get(orderNumber) as { id: number } | undefined;
      if (existing) {
        if (oldId > 0) orderIdMap.set(oldId, existing.id);
        continue;
      }

      const oldClientId = Number(rawO.client_id) || 0;
      let targetClientId = clientIdMap.get(oldClientId);
      if (!targetClientId && db.prepare('SELECT id FROM clients WHERE id = ?').get(oldClientId)) {
        targetClientId = oldClientId;
      }
      if (!targetClientId) {
        const cName = String(rawO.client_name || 'Client').trim();
        const cPhone = String(rawO.client_phone || '').trim();
        const foundClient = db
          .prepare('SELECT id FROM clients WHERE LOWER(TRIM(name)) = LOWER(TRIM(?)) LIMIT 1')
          .get(cName) as { id: number } | undefined;
        if (foundClient) {
          targetClientId = foundClient.id;
        } else {
          const ins = db.prepare('INSERT INTO clients (name, phone, created_at) VALUES (?, ?, ?)').run(cName, cPhone, now);
          targetClientId = Number(ins.lastInsertRowid);
        }
      }

      const orderDate = String(rawO.order_date || now.slice(0, 10));
      const deliveryDate = String(rawO.delivery_date || orderDate);
      const notes = String(rawO.notes || '');
      const status = rawO.status === 'Completed' || rawO.status === 'Cancelled' ? rawO.status : 'Open';
      const cancelReason = String(rawO.cancel_reason || '');
      const reopenReason = String(rawO.reopen_reason || '');
      const takenBy = String(rawO.taken_by || 'Workspace');
      const createdAt = String(rawO.created_at || now);

      const idFree = oldId > 0 && !db.prepare('SELECT id FROM orders WHERE id = ?').get(oldId);
      let newOrderId: number;
      if (idFree) {
        db.prepare(
          `INSERT INTO orders (id, order_number, client_id, order_date, delivery_date, notes, status, cancel_reason, reopen_reason, taken_by, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(oldId, orderNumber, targetClientId, orderDate, deliveryDate, notes, status, cancelReason, reopenReason, takenBy, createdAt);
        newOrderId = oldId;
      } else {
        const r = db
          .prepare(
            `INSERT INTO orders (order_number, client_id, order_date, delivery_date, notes, status, cancel_reason, reopen_reason, taken_by, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(orderNumber, targetClientId, orderDate, deliveryDate, notes, status, cancelReason, reopenReason, takenBy, createdAt);
        newOrderId = Number(r.lastInsertRowid);
      }
      if (oldId > 0) orderIdMap.set(oldId, newOrderId);
    }

    // 7. Order Lines
    for (const rawOl of orderLinesArr) {
      const oldId = Number(rawOl.id) || 0;
      const oldOrderId = Number(rawOl.order_id) || 0;
      const oldVarId = Number(rawOl.variation_id) || 0;
      const targetOrderId = orderIdMap.get(oldOrderId) || oldOrderId;
      let targetVarId = variationIdMap.get(oldVarId) || oldVarId;

      if (rawOl.sku && !db.prepare('SELECT id FROM variations WHERE id = ?').get(targetVarId)) {
        const bySku = db
          .prepare('SELECT id FROM variations WHERE UPPER(TRIM(sku)) = ?')
          .get(String(rawOl.sku).trim().toUpperCase()) as { id: number } | undefined;
        if (bySku) targetVarId = bySku.id;
      }

      if (!db.prepare('SELECT id FROM orders WHERE id = ?').get(targetOrderId)) continue;
      if (!db.prepare('SELECT id FROM variations WHERE id = ?').get(targetVarId)) continue;

      const existingOl =
        oldId > 0
          ? (db
              .prepare('SELECT id FROM order_lines WHERE order_id = ? AND id = ?')
              .get(targetOrderId, oldId) as { id: number } | undefined)
          : undefined;
      if (existingOl) {
        orderLineIdMap.set(oldId, existingOl.id);
        continue;
      }

      const qtyOrdered = Math.max(1, Math.floor(Number(rawOl.qty_ordered) || 1));
      const qtyInWo = Math.max(0, Math.floor(Number(rawOl.qty_in_wo) || 0));
      const qtyReady = Math.max(0, Math.floor(Number(rawOl.qty_ready) || 0));
      const qtyDelivered = Math.max(0, Math.floor(Number(rawOl.qty_delivered) || 0));
      const qtyShortClosed = Math.max(0, Math.floor(Number(rawOl.qty_short_closed) || 0));
      const createdAt = String(rawOl.created_at || now);

      const idFree = oldId > 0 && !db.prepare('SELECT id FROM order_lines WHERE id = ?').get(oldId);
      let newOlId: number;
      if (idFree) {
        db.prepare(
          `INSERT INTO order_lines (id, order_id, variation_id, qty_ordered, qty_in_wo, qty_ready, qty_delivered, qty_short_closed, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(oldId, targetOrderId, targetVarId, qtyOrdered, qtyInWo, qtyReady, qtyDelivered, qtyShortClosed, createdAt);
        newOlId = oldId;
      } else {
        const r = db
          .prepare(
            `INSERT INTO order_lines (order_id, variation_id, qty_ordered, qty_in_wo, qty_ready, qty_delivered, qty_short_closed, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(targetOrderId, targetVarId, qtyOrdered, qtyInWo, qtyReady, qtyDelivered, qtyShortClosed, createdAt);
        newOlId = Number(r.lastInsertRowid);
      }
      if (oldId > 0) orderLineIdMap.set(oldId, newOlId);
    }

    // 8. Work Orders
    const allowedWoStatuses = new Set(['Draft', 'Sent', 'In Progress', 'Partly Received', 'Completed', 'Cancelled']);
    for (const rawWo of workOrdersArr) {
      const oldId = Number(rawWo.id) || 0;
      const woNumber = String(rawWo.wo_number || '').trim();
      if (!woNumber) continue;

      const existing = db.prepare('SELECT id FROM work_orders WHERE wo_number = ?').get(woNumber) as { id: number } | undefined;
      if (existing) {
        if (oldId > 0) woIdMap.set(oldId, existing.id);
        continue;
      }

      const oldMfgId = Number(rawWo.manufacturer_id) || 0;
      const targetMfgId =
        mfgIdMap.get(oldMfgId) ||
        (db.prepare('SELECT id FROM manufacturers WHERE id = ?').get(oldMfgId) ? oldMfgId : ensureFallbackMfg());
      const expectedDate = String(rawWo.expected_date || now.slice(0, 10));
      const sentDate = String(rawWo.sent_date || '');
      const status = allowedWoStatuses.has(String(rawWo.status)) ? String(rawWo.status) : 'Sent';
      const revision = Math.max(1, Math.floor(Number(rawWo.revision) || 1));
      const notes = String(rawWo.notes || '');
      const belowMoqReason = String(rawWo.below_moq_reason || '');
      const createdBy = String(rawWo.created_by || 'Workspace');
      const createdAt = String(rawWo.created_at || now);

      const idFree = oldId > 0 && !db.prepare('SELECT id FROM work_orders WHERE id = ?').get(oldId);
      let newWoId: number;
      if (idFree) {
        db.prepare(
          `INSERT INTO work_orders (id, wo_number, manufacturer_id, expected_date, sent_date, status, revision, notes, below_moq_reason, created_by, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(oldId, woNumber, targetMfgId, expectedDate, sentDate, status, revision, notes, belowMoqReason, createdBy, createdAt);
        newWoId = oldId;
      } else {
        const r = db
          .prepare(
            `INSERT INTO work_orders (wo_number, manufacturer_id, expected_date, sent_date, status, revision, notes, below_moq_reason, created_by, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(woNumber, targetMfgId, expectedDate, sentDate, status, revision, notes, belowMoqReason, createdBy, createdAt);
        newWoId = Number(r.lastInsertRowid);
      }
      if (oldId > 0) woIdMap.set(oldId, newWoId);
    }

    // 9. Work Order Lines
    for (const rawWol of woLinesArr) {
      const oldId = Number(rawWol.id) || 0;
      const oldWoId = Number(rawWol.wo_id) || 0;
      const oldVarId = Number(rawWol.variation_id) || 0;
      const targetWoId = woIdMap.get(oldWoId) || oldWoId;
      let targetVarId = variationIdMap.get(oldVarId) || oldVarId;

      if (rawWol.sku && !db.prepare('SELECT id FROM variations WHERE id = ?').get(targetVarId)) {
        const bySku = db
          .prepare('SELECT id FROM variations WHERE UPPER(TRIM(sku)) = ?')
          .get(String(rawWol.sku).trim().toUpperCase()) as { id: number } | undefined;
        if (bySku) targetVarId = bySku.id;
      }
      if (!db.prepare('SELECT id FROM work_orders WHERE id = ?').get(targetWoId)) continue;
      if (!db.prepare('SELECT id FROM variations WHERE id = ?').get(targetVarId)) continue;

      const existingWol =
        oldId > 0
          ? (db
              .prepare('SELECT id FROM work_order_lines WHERE wo_id = ? AND id = ?')
              .get(targetWoId, oldId) as { id: number } | undefined)
          : undefined;
      if (existingWol) {
        woLineIdMap.set(oldId, existingWol.id);
        continue;
      }

      const qtyDemand = Math.max(0, Math.floor(Number(rawWol.qty_demand) || 0));
      const qtyFromStock = Math.max(0, Math.floor(Number(rawWol.qty_from_stock) || 0));
      const qtyExtraMoq = Math.max(0, Math.floor(Number(rawWol.qty_extra_moq) || 0));
      const qtyToVendor = Math.max(0, Math.floor(Number(rawWol.qty_to_vendor) || 0));
      const qtyReceived = Math.max(0, Math.floor(Number(rawWol.qty_received) || 0));
      const qtyAccepted = Math.max(0, Math.floor(Number(rawWol.qty_accepted) || 0));
      const qtyRejected = Math.max(0, Math.floor(Number(rawWol.qty_rejected) || 0));
      const qtyAwaitingQc = Math.max(0, Math.floor(Number(rawWol.qty_awaiting_qc) || 0));
      const qtyUndistributed = Math.max(0, Math.floor(Number(rawWol.qty_undistributed) || 0));
      const qtyShortClosed = Math.max(0, Math.floor(Number(rawWol.qty_short_closed) || 0));
      const qtyWip = Math.max(0, Math.floor(Number(rawWol.qty_wip) || 0));
      const wipPlanDate = String(rawWol.wip_plan_date || '');
      const lastWipDate = String(rawWol.last_wip_date || '');
      const wipStage = String(rawWol.wip_stage || '').slice(0, 64);
      const notes = String(rawWol.notes || '');

      const idFree = oldId > 0 && !db.prepare('SELECT id FROM work_order_lines WHERE id = ?').get(oldId);
      let newWolId: number;
      if (idFree) {
        db.prepare(
          `INSERT INTO work_order_lines (id, wo_id, variation_id, qty_demand, qty_from_stock, qty_extra_moq, qty_to_vendor, qty_received, qty_accepted, qty_rejected, qty_awaiting_qc, qty_undistributed, qty_short_closed, notes, qty_wip, wip_plan_date, last_wip_date, wip_stage)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          oldId,
          targetWoId,
          targetVarId,
          qtyDemand,
          qtyFromStock,
          qtyExtraMoq,
          qtyToVendor,
          qtyReceived,
          qtyAccepted,
          qtyRejected,
          qtyAwaitingQc,
          qtyUndistributed,
          qtyShortClosed,
          notes,
          qtyWip,
          wipPlanDate,
          lastWipDate,
          wipStage
        );
        newWolId = oldId;
      } else {
        const r = db
          .prepare(
            `INSERT INTO work_order_lines (wo_id, variation_id, qty_demand, qty_from_stock, qty_extra_moq, qty_to_vendor, qty_received, qty_accepted, qty_rejected, qty_awaiting_qc, qty_undistributed, qty_short_closed, notes, qty_wip, wip_plan_date, last_wip_date, wip_stage)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            targetWoId,
            targetVarId,
            qtyDemand,
            qtyFromStock,
            qtyExtraMoq,
            qtyToVendor,
            qtyReceived,
            qtyAccepted,
            qtyRejected,
            qtyAwaitingQc,
            qtyUndistributed,
            qtyShortClosed,
            notes,
            qtyWip,
            wipPlanDate,
            lastWipDate,
            wipStage
          );
        newWolId = Number(r.lastInsertRowid);
      }
      if (oldId > 0) woLineIdMap.set(oldId, newWolId);
    }

    // 10. WO Client Links
    for (const rawWcl of woLinksArr) {
      const targetWoLineId = woLineIdMap.get(Number(rawWcl.wo_line_id) || 0) || Number(rawWcl.wo_line_id) || 0;
      const targetOrderLineId = orderLineIdMap.get(Number(rawWcl.order_line_id) || 0) || Number(rawWcl.order_line_id) || 0;
      const qtyLinked = Math.max(1, Math.floor(Number(rawWcl.qty_linked) || 0));
      if (!targetWoLineId || !targetOrderLineId || qtyLinked <= 0) continue;
      if (!db.prepare('SELECT id FROM work_order_lines WHERE id = ?').get(targetWoLineId)) continue;
      if (!db.prepare('SELECT id FROM order_lines WHERE id = ?').get(targetOrderLineId)) continue;

      const existsLink = db
        .prepare('SELECT id FROM wo_client_links WHERE wo_line_id = ? AND order_line_id = ?')
        .get(targetWoLineId, targetOrderLineId);
      if (!existsLink) {
        db.prepare('INSERT INTO wo_client_links (wo_line_id, order_line_id, qty_linked) VALUES (?, ?, ?)').run(
          targetWoLineId,
          targetOrderLineId,
          qtyLinked
        );
      }
    }

    // 11. WO Receipts
    for (const rawR of woReceiptsArr) {
      const oldId = Number(rawR.id) || 0;
      const targetWoId = woIdMap.get(Number(rawR.wo_id) || 0) || Number(rawR.wo_id) || 0;
      const targetWoLineId = woLineIdMap.get(Number(rawR.wo_line_id) || 0) || Number(rawR.wo_line_id) || 0;
      const targetVarId = variationIdMap.get(Number(rawR.variation_id) || 0) || Number(rawR.variation_id) || 0;
      if (!db.prepare('SELECT id FROM work_orders WHERE id = ?').get(targetWoId)) continue;
      if (!db.prepare('SELECT id FROM work_order_lines WHERE id = ?').get(targetWoLineId)) continue;
      if (!db.prepare('SELECT id FROM variations WHERE id = ?').get(targetVarId)) continue;
      if (oldId > 0 && db.prepare('SELECT id FROM wo_receipts WHERE id = ?').get(oldId)) continue;

      const receiptDate = String(rawR.receipt_date || now.slice(0, 10));
      const challanNo = String(rawR.challan_no || '');
      const qtyReceived = Math.max(0, Math.floor(Number(rawR.qty_received) || 0));
      const qtyAccepted = Math.max(0, Math.floor(Number(rawR.qty_accepted) || 0));
      const qtyRejected = Math.max(0, Math.floor(Number(rawR.qty_rejected) || 0));
      const rejectReason = String(rawR.reject_reason || '');
      const qcStatus = rawR.qc_status === 'Awaiting QC' ? 'Awaiting QC' : 'Completed';
      const receivedBy = String(rawR.received_by || 'Workspace');
      const batchNo = String(rawR.batch_no || '');
      const netWeight = Number(rawR.net_weight) || 0;
      const grossWeight = Number(rawR.gross_weight) || 0;
      const karat = String(rawR.karat || '');
      const createdAt = String(rawR.created_at || now);

      const idFree = oldId > 0 && !db.prepare('SELECT id FROM wo_receipts WHERE id = ?').get(oldId);
      if (idFree) {
        db.prepare(
          `INSERT INTO wo_receipts (id, wo_id, wo_line_id, variation_id, receipt_date, challan_no, qty_received, qty_accepted, qty_rejected, reject_reason, qc_status, received_by, batch_no, net_weight, gross_weight, karat, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          oldId,
          targetWoId,
          targetWoLineId,
          targetVarId,
          receiptDate,
          challanNo,
          qtyReceived,
          qtyAccepted,
          qtyRejected,
          rejectReason,
          qcStatus,
          receivedBy,
          batchNo,
          netWeight,
          grossWeight,
          karat,
          createdAt
        );
      } else {
        db.prepare(
          `INSERT INTO wo_receipts (wo_id, wo_line_id, variation_id, receipt_date, challan_no, qty_received, qty_accepted, qty_rejected, reject_reason, qc_status, received_by, batch_no, net_weight, gross_weight, karat, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          targetWoId,
          targetWoLineId,
          targetVarId,
          receiptDate,
          challanNo,
          qtyReceived,
          qtyAccepted,
          qtyRejected,
          rejectReason,
          qcStatus,
          receivedBy,
          batchNo,
          netWeight,
          grossWeight,
          karat,
          createdAt
        );
      }
    }

    // 12. Deliveries
    for (const rawDel of deliveriesArr) {
      const oldId = Number(rawDel.id) || 0;
      const targetOrderId = orderIdMap.get(Number(rawDel.order_id) || 0) || Number(rawDel.order_id) || 0;
      const targetOlId = orderLineIdMap.get(Number(rawDel.order_line_id) || 0) || Number(rawDel.order_line_id) || 0;
      const targetVarId = variationIdMap.get(Number(rawDel.variation_id) || 0) || Number(rawDel.variation_id) || 0;
      const targetClientId = clientIdMap.get(Number(rawDel.client_id) || 0) || Number(rawDel.client_id) || 0;
      if (!db.prepare('SELECT id FROM orders WHERE id = ?').get(targetOrderId)) continue;
      if (!db.prepare('SELECT id FROM order_lines WHERE id = ?').get(targetOlId)) continue;
      if (!db.prepare('SELECT id FROM variations WHERE id = ?').get(targetVarId)) continue;
      if (!db.prepare('SELECT id FROM clients WHERE id = ?').get(targetClientId)) continue;
      if (oldId > 0 && db.prepare('SELECT id FROM deliveries WHERE id = ?').get(oldId)) continue;

      const idFree = oldId > 0 && !db.prepare('SELECT id FROM deliveries WHERE id = ?').get(oldId);
      const qty = Math.max(1, Math.floor(Number(rawDel.qty) || 1));
      if (idFree) {
        db.prepare(
          `INSERT INTO deliveries (id, delivery_note_no, order_id, order_line_id, variation_id, client_id, qty, delivery_date, courier_note, delivered_by, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          oldId,
          String(rawDel.delivery_note_no || ''),
          targetOrderId,
          targetOlId,
          targetVarId,
          targetClientId,
          qty,
          String(rawDel.delivery_date || now.slice(0, 10)),
          String(rawDel.courier_note || ''),
          String(rawDel.delivered_by || 'Workspace'),
          String(rawDel.created_at || now)
        );
      } else {
        db.prepare(
          `INSERT INTO deliveries (delivery_note_no, order_id, order_line_id, variation_id, client_id, qty, delivery_date, courier_note, delivered_by, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          String(rawDel.delivery_note_no || ''),
          targetOrderId,
          targetOlId,
          targetVarId,
          targetClientId,
          qty,
          String(rawDel.delivery_date || now.slice(0, 10)),
          String(rawDel.courier_note || ''),
          String(rawDel.delivered_by || 'Workspace'),
          String(rawDel.created_at || now)
        );
      }
    }

    resetSqliteSequences();
    return { hydrated: true };
  });

  if (outcome.hydrated) {
    checkpointAndSnapshot();
  }
  return { ...outcome, counts: getWorkspaceCounts() };
}

export function seedInitialData() {
  initSchema();

  const existingPermissions = db.prepare('SELECT value FROM settings WHERE key = ?').get('permissions');
  if (!existingPermissions) {
    setSetting('permissions', DEFAULT_PERMISSIONS);
  }
  const existingDeliveryMode = db.prepare('SELECT value FROM settings WHERE key = ?').get('delivery_mode');
  if (!existingDeliveryMode) {
    setSetting('delivery_mode', 'simple');
  }
  const existingCompany = db.prepare('SELECT value FROM settings WHERE key = ?').get('company_name');
  if (!existingCompany) {
    setSetting('company_name', 'Gosi Jewels');
  }

  const designCount = (db.prepare('SELECT COUNT(*) as cnt FROM designs').get() as { cnt: number }).cnt;
  if (designCount === 0) {
    const nowIso = new Date().toISOString();

    runInTransaction(() => {
      // Manufacturers
      const insertMfg = db.prepare(
        'INSERT INTO manufacturers (name, lead_days, moq_per_design, active) VALUES (?, ?, ?, 1)'
      );
      insertMfg.run('Own Factory', 7, 1);
      insertMfg.run('Vendor 1', 10, 25);
      insertMfg.run('Vendor 2', 12, 15);

      // Designs with generated catalog photos
      const insertDesign = db.prepare(
        `INSERT INTO designs (design_code, name, category, description, status, photos_json, created_at)
         VALUES (?, ?, ?, ?, 'Active', ?, ?)`
      );
      const dLP = Number(
        insertDesign.run(
          'LP101',
          'Laxmi Pendant',
          'Pendant',
          'Traditional temple-crafted Laxmi motif pendant with fine granulation border.',
          JSON.stringify(['/src/assets/images/laxmi_pendant_gold_1795769476788.jpg']),
          nowIso
        ).lastInsertRowid
      );
      const dNK = Number(
        insertDesign.run(
          'NK220',
          'Lotus Necklace',
          'Necklace',
          'Delicate handcrafted lotus centerpiece necklace on polished link chain.',
          JSON.stringify(['/src/assets/images/lotus_necklace_gold_1795769476454.jpg']),
          nowIso
        ).lastInsertRowid
      );
      const dRG = Number(
        insertDesign.run(
          'RG305',
          'Kundan Solitaire Ring',
          'Ring',
          'Bezel-set teardrop Kundan ring with hand-engraved shank.',
          JSON.stringify(['/src/assets/images/kundan_solitaire_ring_1795769478374.jpg']),
          nowIso
        ).lastInsertRowid
      );
      const dER = Number(
        insertDesign.run(
          'ER412',
          'Peacock Jhumka Earrings',
          'Earring',
          'Traditional peacock top stud with filigree bell drop and pearl ghungroo.',
          JSON.stringify(['/src/assets/images/peacock_jhumka_earrings_1795769479919.jpg']),
          nowIso
        ).lastInsertRowid
      );
      const dBG = Number(
        insertDesign.run(
          'BG508',
          'Royal Filigree Bangle',
          'Bangle',
          'Hinged oval filigree kada bangle with floral rosette accent.',
          JSON.stringify(['/src/assets/images/royal_filigree_bangle_1795769479062.jpg']),
          nowIso
        ).lastInsertRowid
      );

      // Variations (clean zero stock)
      const insertVar = db.prepare(
        `INSERT INTO variations (design_id, sku, finish, size, karat, approx_weight, photo_url, on_hand, reserved, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?)`
      );

      insertVar.run(dLP, 'LP101-YG-STD', 'Yellow', 'STD', '', 8.4, '', nowIso);
      insertVar.run(dLP, 'LP101-RG-STD', 'Rose', 'STD', '', 8.4, '', nowIso);
      insertVar.run(dLP, 'LP101-WG-STD', 'White', 'STD', '', 8.6, '', nowIso);

      insertVar.run(dNK, 'NK220-YG-STD', 'Yellow', 'STD', '', 16.5, '', nowIso);
      insertVar.run(dNK, 'NK220-RG-STD', 'Rose', 'STD', '', 16.5, '', nowIso);

      insertVar.run(dRG, 'RG305-YG-14', 'Yellow', '14', '', 4.8, '', nowIso);
      insertVar.run(dRG, 'RG305-RG-16', 'Rose', '16', '', 5.1, '', nowIso);

      insertVar.run(dER, 'ER412-YG-STD', 'Yellow', 'STD', '', 11.2, '', nowIso);
      insertVar.run(dER, 'ER412-RG-STD', 'Rose', 'STD', '', 11.2, '', nowIso);

      insertVar.run(dBG, 'BG508-YG-2.4', 'Yellow', '2.4', '', 24.0, '', nowIso);
      insertVar.run(dBG, 'BG508-WG-2.6', 'White', '2.6', '', 25.2, '', nowIso);

      // Clients
      const insertClient = db.prepare('INSERT INTO clients (name, phone, created_at) VALUES (?, ?, ?)');
      insertClient.run('Ravi Jewellers', '+91 98201 44110', nowIso);
      insertClient.run('Mehta and Sons', '+91 98204 77231', nowIso);
      insertClient.run('Sharma Gems', '+91 98112 30985', nowIso);
      insertClient.run('Patel Ornaments', '+91 98795 11209', nowIso);
    });
  }

  // Auto-restore persisted workspace snapshot if operational tables are empty on boot
  try {
    const counts = getWorkspaceCounts();
    if (counts.orders === 0 && counts.workOrders === 0 && counts.deliveries === 0 && fs.existsSync(LATEST_SNAPSHOT_FILE)) {
      const raw = fs.readFileSync(LATEST_SNAPSHOT_FILE, 'utf-8');
      const parsed = JSON.parse(raw) as Partial<WorkspaceSnapshot>;
      hydrateDatabaseFromSnapshot(parsed, { mode: 'if_empty' });
    }
  } catch {
    // Non-fatal auto-restore guard
  }
}

export function performDailyBackupSnapshot(): string {
  const today = new Date().toISOString().slice(0, 10);
  const backupFile = path.join(BACKUP_DIR, `backup_${today}.json`);
  const lastBackup = getSetting<string>('last_backup_date', '');
  if (lastBackup === today && fs.existsSync(backupFile)) {
    return backupFile;
  }

  const snapshot = {
    backedUpAt: new Date().toISOString(),
    designs: db.prepare('SELECT * FROM designs').all(),
    variations: db.prepare('SELECT * FROM variations').all(),
    clients: db.prepare('SELECT * FROM clients').all(),
    orders: db.prepare('SELECT * FROM orders').all(),
    order_lines: db.prepare('SELECT * FROM order_lines').all(),
    work_orders: db.prepare('SELECT * FROM work_orders').all(),
    work_order_lines: db.prepare('SELECT * FROM work_order_lines').all(),
    wo_client_links: db.prepare('SELECT * FROM wo_client_links').all(),
    wo_receipts: db.prepare('SELECT * FROM wo_receipts').all(),
    deliveries: db.prepare('SELECT * FROM deliveries').all(),
    manufacturers: db.prepare('SELECT * FROM manufacturers').all(),
    settings: db.prepare('SELECT * FROM settings').all(),
  };

  fs.writeFileSync(backupFile, JSON.stringify(snapshot, null, 2), 'utf-8');
  setSetting('last_backup_date', today);
  setSetting('last_backup_at', snapshot.backedUpAt);
  return backupFile;
}
