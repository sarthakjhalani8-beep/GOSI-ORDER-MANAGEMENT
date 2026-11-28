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

function addDaysIso(baseDateStr: string, days: number): string {
  const d = new Date(baseDateStr + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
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
  if (designCount > 0) return;

  const today = new Date().toISOString().slice(0, 10);
  const yesterday = addDaysIso(today, -1);
  const threeDaysAgo = addDaysIso(today, -3);
  const fiveDaysAgo = addDaysIso(today, -5);
  const tenDaysAgo = addDaysIso(today, -10);
  const nowIso = new Date().toISOString();

  runInTransaction(() => {
    // Manufacturers
    const insertMfg = db.prepare(
      'INSERT INTO manufacturers (name, lead_days, moq_per_design, active) VALUES (?, ?, ?, 1)'
    );
    const mfgOwn = Number(insertMfg.run('Own Factory', 7, 1).lastInsertRowid);
    const mfgV1 = Number(insertMfg.run('Vendor 1', 10, 25).lastInsertRowid);
    const mfgV2 = Number(insertMfg.run('Vendor 2', 12, 15).lastInsertRowid);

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

    // Variations
    const insertVar = db.prepare(
      `INSERT INTO variations (design_id, sku, finish, size, karat, approx_weight, photo_url, on_hand, reserved, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    const vLP_Y = Number(insertVar.run(dLP, 'LP101-YG-STD', 'Yellow', 'STD', '', 8.4, '', 0, 0, nowIso).lastInsertRowid);
    const vLP_R = Number(insertVar.run(dLP, 'LP101-RG-STD', 'Rose', 'STD', '', 8.4, '', 4, 0, nowIso).lastInsertRowid);
    const vLP_W = Number(insertVar.run(dLP, 'LP101-WG-STD', 'White', 'STD', '', 8.6, '', 2, 0, nowIso).lastInsertRowid);

    const vNK_Y = Number(insertVar.run(dNK, 'NK220-YG-STD', 'Yellow', 'STD', '', 16.5, '', 0, 0, nowIso).lastInsertRowid);
    const vNK_R = Number(insertVar.run(dNK, 'NK220-RG-STD', 'Rose', 'STD', '', 16.5, '', 3, 0, nowIso).lastInsertRowid);

    const vRG_Y14 = Number(insertVar.run(dRG, 'RG305-YG-14', 'Yellow', '14', '', 4.8, '', 12, 7, nowIso).lastInsertRowid);
    const vRG_R16 = Number(insertVar.run(dRG, 'RG305-RG-16', 'Rose', '16', '', 5.1, '', 6, 0, nowIso).lastInsertRowid);

    const vER_Y = Number(insertVar.run(dER, 'ER412-YG-STD', 'Yellow', 'STD', '', 11.2, '', 8, 6, nowIso).lastInsertRowid);
    const vER_R = Number(insertVar.run(dER, 'ER412-RG-STD', 'Rose', 'STD', '', 11.2, '', 0, 0, nowIso).lastInsertRowid);

    const vBG_Y24 = Number(insertVar.run(dBG, 'BG508-YG-2.4', 'Yellow', '2.4', '', 24.0, '', 5, 0, nowIso).lastInsertRowid);
    const vBG_W26 = Number(insertVar.run(dBG, 'BG508-WG-2.6', 'White', '2.6', '', 25.2, '', 1, 0, nowIso).lastInsertRowid);

    // Demand remark example from Page 2
    db.prepare('INSERT INTO demand_remarks (design_id, remark, updated_at) VALUES (?, ?, ?)').run(
      dLP,
      'Rose finish urgent',
      nowIso
    );

    // Clients
    const insertClient = db.prepare('INSERT INTO clients (name, phone, created_at) VALUES (?, ?, ?)');
    const cRavi = Number(insertClient.run('Ravi Jewellers', '+91 98201 44110', nowIso).lastInsertRowid);
    const cMehta = Number(insertClient.run('Mehta and Sons', '+91 98204 77231', nowIso).lastInsertRowid);
    const cSharma = Number(insertClient.run('Sharma Gems', '+91 98112 30985', nowIso).lastInsertRowid);
    const cKalyan = Number(insertClient.run('Patel Ornaments', '+91 98795 11209', nowIso).lastInsertRowid);

    const insertOrder = db.prepare(
      `INSERT INTO orders (order_number, client_id, order_date, delivery_date, notes, status, taken_by, created_at)
       VALUES (?, ?, ?, ?, ?, 'Open', ?, ?)`
    );
    const insertLine = db.prepare(
      `INSERT INTO order_lines (order_id, variation_id, qty_ordered, qty_in_wo, qty_ready, qty_delivered, qty_short_closed, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?)`
    );

    // Today's Unassigned Orders matching PDF Page 2 & 3 example (LP101: 23 Yellow + 10 Rose = 33, NK220: 12 = 45 total unassigned!)
    const o101 = Number(
      insertOrder.run(
        'ORD-000101',
        cRavi,
        today,
        addDaysIso(today, 14),
        'WhatsApp: Please book 15 pcs LP101 Yellow and 6 pcs NK220 Yellow.',
        'salesman',
        nowIso
      ).lastInsertRowid
    );
    insertLine.run(o101, vLP_Y, 15, 0, 0, 0, nowIso);
    insertLine.run(o101, vNK_Y, 6, 0, 0, 0, nowIso);

    const o102 = Number(
      insertOrder.run(
        'ORD-000102',
        cMehta,
        today,
        addDaysIso(today, 15),
        'WhatsApp: 8 pcs LP101 Yellow + 6 pcs LP101 Rose STD.',
        'salesman',
        nowIso
      ).lastInsertRowid
    );
    insertLine.run(o102, vLP_Y, 8, 0, 0, 0, nowIso);
    insertLine.run(o102, vLP_R, 6, 0, 0, 0, nowIso);

    const o103 = Number(
      insertOrder.run(
        'ORD-000103',
        cSharma,
        today,
        addDaysIso(today, 15),
        'WhatsApp: 4 pcs LP101 Rose and 6 pcs NK220 Yellow.',
        'salesman',
        nowIso
      ).lastInsertRowid
    );
    insertLine.run(o103, vLP_R, 4, 0, 0, 0, nowIso);
    insertLine.run(o103, vNK_Y, 6, 0, 0, 0, nowIso);

    // Older Unassigned Order (>2 days old -> triggers Needs Attention!)
    const o104 = Number(
      insertOrder.run(
        'ORD-000104',
        cKalyan,
        threeDaysAgo,
        addDaysIso(today, 12),
        'WhatsApp: Need 5 pcs Royal Filigree Bangle 2.4 Yellow.',
        'salesman',
        nowIso
      ).lastInsertRowid
    );
    insertLine.run(o104, vBG_Y24, 5, 0, 0, 0, nowIso);

    // Orders already With Manufacturer / Partly Ready / Ready to Deliver (matching Page 4 & 5 & 6)
    const o105 = Number(
      insertOrder.run(
        'ORD-000105',
        cRavi,
        tenDaysAgo,
        addDaysIso(today, 5),
        'WhatsApp: 10 pcs Peacock Jhumka Yellow + 7 pcs Kundan Ring 14 Yellow.',
        'salesman',
        nowIso
      ).lastInsertRowid
    );
    const l105_er = Number(insertLine.run(o105, vER_Y, 10, 4, 6, 0, nowIso).lastInsertRowid);
    insertLine.run(o105, vRG_Y14, 7, 0, 7, 0, nowIso); // Ready to deliver (7 pcs)!

    const o106 = Number(
      insertOrder.run(
        'ORD-000106',
        cMehta,
        fiveDaysAgo,
        yesterday, // Late client order!
        'WhatsApp: Urgent 20 pcs Peacock Jhumka Rose.',
        'salesman',
        nowIso
      ).lastInsertRowid
    );
    const l106_er = Number(insertLine.run(o106, vER_R, 20, 20, 0, 0, nowIso).lastInsertRowid);

    // Work Orders matching Page 4 & Page 6
    const insertWO = db.prepare(
      `INSERT INTO work_orders (wo_number, manufacturer_id, expected_date, sent_date, status, revision, notes, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, 1, ?, 'admin', ?)`
    );
    const insertWOLine = db.prepare(
      `INSERT INTO work_order_lines (wo_id, variation_id, qty_demand, qty_from_stock, qty_extra_moq, qty_to_vendor, qty_received, qty_accepted, qty_rejected, qty_awaiting_qc, qty_undistributed, qty_short_closed, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, ?)`
    );
    const insertLink = db.prepare('INSERT INTO wo_client_links (wo_line_id, order_line_id, qty_linked) VALUES (?, ?, ?)');

    // WO-000001: Partly Received (Own Factory)
    const wo1 = Number(
      insertWO.run('WO-000001', mfgOwn, addDaysIso(today, 3), fiveDaysAgo, 'Partly Received', 'Priority temple polish', nowIso).lastInsertRowid
    );
    const wl1 = Number(insertWOLine.run(wo1, vER_Y, 10, 0, 0, 10, 6, 6, 0, 'Check ghungroo soldering').lastInsertRowid);
    insertLink.run(wl1, l105_er, 10);

    // WO-000002: Late Work Order (Vendor 2)
    const wo2 = Number(
      insertWO.run('WO-000002', mfgV2, addDaysIso(today, -5), tenDaysAgo, 'In Progress', 'Rose gold plating batch', nowIso).lastInsertRowid
    );
    const wl2 = Number(insertWOLine.run(wo2, vER_R, 20, 0, 0, 20, 0, 0, 0, 'Standard rose finish').lastInsertRowid);
    insertLink.run(wl2, l106_er, 20);

    // WO-000003: Draft not sent (Vendor 1)
    const o107 = Number(
      insertOrder.run(
        'ORD-000107',
        cSharma,
        yesterday,
        addDaysIso(today, 14),
        'WhatsApp: 15 pcs Kundan Ring 16 Rose.',
        'salesman',
        nowIso
      ).lastInsertRowid
    );
    const l107_rg = Number(insertLine.run(o107, vRG_R16, 15, 15, 0, 0, nowIso).lastInsertRowid);
    const wo3 = Number(
      insertWO.run('WO-000003', mfgV1, addDaysIso(today, 10), '', 'Draft', 'Confirm size 16 gauge', nowIso).lastInsertRowid
    );
    const wl3 = Number(insertWOLine.run(wo3, vRG_R16, 15, 0, 10, 25, 0, 0, 0, '').lastInsertRowid);
    insertLink.run(wl3, l107_rg, 15);

    // Seed one receipt for WO-000001
    db.prepare(
      `INSERT INTO wo_receipts (wo_id, wo_line_id, variation_id, receipt_date, challan_no, qty_received, qty_accepted, qty_rejected, reject_reason, qc_status, received_by, created_at)
       VALUES (?, ?, ?, ?, 'CH-408', 6, 6, 0, '', 'Completed', 'salesman', ?)`
    ).run(wo1, wl1, vER_Y, yesterday, nowIso);

    logActivity('admin', 'admin', 'System Initialized', 'System', 'Gosi Jewels', 'Initial catalog, orders, and work orders seeded.');
  });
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
