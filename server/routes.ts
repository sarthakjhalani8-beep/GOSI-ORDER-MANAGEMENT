import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import ExcelJS from 'exceljs';
import express, { type Response } from 'express';
import {
  type AuthenticatedRequest,
  authenticateUser,
  canViewWeight,
  getEffectivePermissions,
  isAuthInitialized,
  requireAdmin,
  requireAuth,
  requirePermission,
  setupInitialAccounts,
} from './auth.ts';
import {
  DEFAULT_PERMISSIONS,
  buildSku,
  checkpointAndSnapshot,
  db,
  exportWorkspaceSnapshot,
  getSetting,
  getWorkspaceCounts,
  hashPassword,
  hydrateDatabaseFromSnapshot,
  logActivity,
  performDailyBackupSnapshot,
  runInTransaction,
  setSetting,
} from './db.ts';
import { parseVendorWipPdf, scoreSizeMatch } from './wipPdfParser.ts';
import { parseCatalogExcel } from './excelCatalogImporter.ts';
import { parseDispatchFile } from './dispatchParser.ts';

const UPLOAD_DIR = path.resolve(process.cwd(), 'uploads');
const BACKUP_DIR = path.resolve(process.cwd(), 'backups');

function sendError(res: Response, status: number, message: string) {
  res.status(status).json({ error: message });
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function addDaysIso(dateStr: string, days: number): string {
  const d = new Date(dateStr + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function daysBetween(olderIso: string, newerIso: string): number {
  const a = new Date(olderIso.slice(0, 10) + 'T00:00:00Z').getTime();
  const b = new Date(newerIso.slice(0, 10) + 'T00:00:00Z').getTime();
  return Math.max(0, Math.round((b - a) / (1000 * 60 * 60 * 24)));
}

function nextSequenceNumber(table: 'orders' | 'work_orders', column: string, prefix: string, startAt: number): string {
  const rows = db.prepare(`SELECT ${column} as num FROM ${table} ORDER BY id DESC LIMIT 1`).get() as { num: string } | undefined;
  let nextNum = startAt;
  if (rows?.num) {
    const match = rows.num.match(/(\d+)$/);
    if (match) nextNum = Number(match[1]) + 1;
  }
  return `${prefix}${String(nextNum).padStart(6, '0')}`;
}

export function createApiRouter() {
  const router = express.Router();

  // Persist WAL and JSON snapshot automatically after every mutating request
  router.use((req, res, next) => {
    if (
      ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) &&
      !req.path.startsWith('/auth/') &&
      !req.path.startsWith('/sync/')
    ) {
      res.on('finish', () => {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          checkpointAndSnapshot();
        }
      });
    }
    next();
  });

  // ---------------- SYNC & PERSISTENCE ----------------
  router.get('/sync/export', requireAuth, (_req, res) => {
    const state = exportWorkspaceSnapshot();
    res.json({
      ...state,
      counts: getWorkspaceCounts(),
    });
  });

  router.post('/sync/hydrate', requireAuth, (req, res) => {
    try {
      const { state, mode } = req.body || {};
      const result = hydrateDatabaseFromSnapshot(state, {
        mode: mode === 'merge' ? 'merge' : 'if_empty',
      });
      if (result.hydrated) {
        checkpointAndSnapshot();
      }
      res.json({ ok: true, ...result });
    } catch (err) {
      sendError(res, 400, err instanceof Error ? err.message : 'Failed to hydrate workspace data.');
    }
  });

  // ---------------- AUTH ----------------
  router.get('/auth/status', (_req, res) => {
    res.json(isAuthInitialized());
  });

  router.post('/auth/setup', (req, res) => {
    try {
      const { adminPassword, salesmanPassword } = req.body || {};
      const result = setupInitialAccounts(String(adminPassword || ''), String(salesmanPassword || ''));
      res.json({
        ...result,
        deliveryMode: getSetting<'simple' | 'detailed'>('delivery_mode', 'simple'),
      });
    } catch (err) {
      sendError(res, 400, err instanceof Error ? err.message : 'Setup failed');
    }
  });

  router.post('/auth/login', (req, res) => {
    const { username, password } = req.body || {};
    if (!username || !password) {
      sendError(res, 400, 'Username and password are required.');
      return;
    }
    const authResult = authenticateUser(String(username), String(password));
    if (!authResult) {
      sendError(res, 401, 'Invalid username or password.');
      return;
    }
    res.json({
      ...authResult,
      deliveryMode: getSetting<'simple' | 'detailed'>('delivery_mode', 'simple'),
    });
  });

  router.get('/auth/me', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json({
      user: req.user,
      permissions: req.permissions,
      deliveryMode: getSetting<'simple' | 'detailed'>('delivery_mode', 'simple'),
    });
  });

  // ---------------- DASHBOARD ----------------
  router.get('/dashboard', requireAuth, (req: AuthenticatedRequest, res) => {
    const today = todayIso();
    const showWeight = canViewWeight(req);
    const category = String(req.query.category || 'all');
    const catParams = category !== 'all' ? [category] : [];

    const todayOrders = (db.prepare('SELECT COUNT(*) as cnt FROM orders WHERE order_date = ? AND status != ?').get(today, 'Cancelled') as { cnt: number }).cnt;
    const lateOrders = (
      db.prepare("SELECT COUNT(*) as cnt FROM orders WHERE status = 'Open' AND delivery_date < ?").get(today) as { cnt: number }
    ).cnt;
    const stockAvailRow = db
      .prepare('SELECT COALESCE(SUM(MAX(0, on_hand - reserved)), 0) as avail FROM variations')
      .get() as { avail: number };

    const orderLineAgg = db
      .prepare(
        `SELECT
           COALESCE(SUM(MAX(0, ol.qty_ordered - ol.qty_in_wo - ol.qty_ready - ol.qty_delivered - ol.qty_short_closed)), 0) as unassigned,
           COALESCE(SUM(ol.qty_ready), 0) as ready_to_deliver
         FROM order_lines ol
         JOIN orders o ON o.id = ol.order_id
         WHERE o.status = 'Open'`
      )
      .get() as { unassigned: number; ready_to_deliver: number };

    const woPendingRow = db
      .prepare(
        `SELECT COALESCE(SUM(MAX(0, wol.qty_to_vendor - wol.qty_accepted - wol.qty_short_closed)), 0) as pending,
                COALESCE(SUM(wol.qty_wip), 0) as wip
         FROM work_order_lines wol
         JOIN work_orders wo ON wo.id = wol.wo_id
         JOIN variations v ON v.id = wol.variation_id
         JOIN designs d ON d.id = v.design_id
         WHERE wo.status NOT IN ('Completed', 'Cancelled') ${catParams.length ? 'AND d.category = ?' : ''}`
      )
      .get(...catParams) as { pending: number; wip: number };

    const attention: Array<{
      type: string;
      label: string;
      detail: string;
      days: number;
      targetTab: string;
      targetFilter?: string;
    }> = [];

    // Late Work Orders
    const lateWOs = db
      .prepare(
        `SELECT wo.id, wo.wo_number, wo.expected_date, m.name as manufacturer_name,
                COALESCE(SUM(MAX(0, wol.qty_to_vendor - wol.qty_accepted - wol.qty_short_closed)), 0) as pending_pcs
         FROM work_orders wo
         JOIN manufacturers m ON m.id = wo.manufacturer_id
         JOIN work_order_lines wol ON wol.wo_id = wo.id
         WHERE wo.status IN ('Sent', 'In Progress', 'Partly Received') AND wo.expected_date < ?
         GROUP BY wo.id
         HAVING pending_pcs > 0
         ORDER BY wo.expected_date ASC`
      )
      .all(today) as Array<{ id: number; wo_number: string; expected_date: string; manufacturer_name: string; pending_pcs: number }>;

    for (const wo of lateWOs) {
      attention.push({
        type: 'late_wo',
        label: 'Late work order',
        detail: `${wo.wo_number}, ${wo.manufacturer_name}, ${wo.pending_pcs} pieces pending`,
        days: daysBetween(wo.expected_date, today),
        targetTab: 'work-orders',
        targetFilter: 'Late',
      });
    }

    // Unassigned orders >= 2 days old
    const twoDaysAgo = addDaysIso(today, -2);
    const oldUnassigned = db
      .prepare(
        `SELECT o.order_number, o.order_date, c.name as client_name,
                COALESCE(SUM(MAX(0, ol.qty_ordered - ol.qty_in_wo - ol.qty_ready - ol.qty_delivered - ol.qty_short_closed)), 0) as unassigned_pcs
         FROM orders o
         JOIN clients c ON c.id = o.client_id
         JOIN order_lines ol ON ol.order_id = o.id
         WHERE o.status = 'Open' AND o.order_date <= ?
         GROUP BY o.id
         HAVING unassigned_pcs > 0
         ORDER BY o.order_date ASC`
      )
      .all(twoDaysAgo) as Array<{ order_number: string; order_date: string; client_name: string; unassigned_pcs: number }>;

    for (const ord of oldUnassigned) {
      attention.push({
        type: 'unassigned_order',
        label: 'Unassigned order',
        detail: `${ord.order_number}, ${ord.client_name} (${ord.unassigned_pcs} pcs)`,
        days: daysBetween(ord.order_date, today),
        targetTab: 'orders',
        targetFilter: 'Unassigned',
      });
    }

    // Draft WOs not sent
    const draftWOs = db
      .prepare(
        `SELECT wo.wo_number, wo.created_at, m.name as manufacturer_name
         FROM work_orders wo
         JOIN manufacturers m ON m.id = wo.manufacturer_id
         WHERE wo.status = 'Draft'
         ORDER BY wo.created_at ASC`
      )
      .all() as Array<{ wo_number: string; created_at: string; manufacturer_name: string }>;

    for (const dwo of draftWOs) {
      attention.push({
        type: 'draft_wo',
        label: 'Draft not sent',
        detail: `${dwo.wo_number}, ${dwo.manufacturer_name}`,
        days: daysBetween(dwo.created_at.slice(0, 10), today),
        targetTab: 'work-orders',
        targetFilter: 'Draft',
      });
    }

    // QC Pending receipts
    const qcPending = db
      .prepare(
        `SELECT r.id, wo.wo_number, v.sku, r.qty_received, r.receipt_date
         FROM wo_receipts r
         JOIN work_orders wo ON wo.id = r.wo_id
         JOIN variations v ON v.id = r.variation_id
         WHERE r.qc_status = 'Awaiting QC'
         ORDER BY r.receipt_date ASC`
      )
      .all() as Array<{ id: number; wo_number: string; sku: string; qty_received: number; receipt_date: string }>;

    for (const qc of qcPending) {
      attention.push({
        type: 'qc_pending',
        label: 'QC pending',
        detail: `${qc.wo_number}, ${qc.sku}, ${qc.qty_received} pcs awaiting inspection`,
        days: daysBetween(qc.receipt_date, today),
        targetTab: 'inventory',
      });
    }

    // Low stock designs (available <= 1 and has open demand)
    const lowStock = db
      .prepare(
        `SELECT d.design_code, d.name, SUM(MAX(0, v.on_hand - v.reserved)) as avail
         FROM designs d
         JOIN variations v ON v.design_id = d.id
         WHERE d.status = 'Active'
         GROUP BY d.id
         HAVING avail = 0`
      )
      .all() as Array<{ design_code: string; name: string; avail: number }>;

    for (const ls of lowStock.slice(0, 3)) {
      attention.push({
        type: 'low_stock',
        label: 'Zero free stock',
        detail: `${ls.design_code} ${ls.name}`,
        days: 0,
        targetTab: 'inventory',
      });
    }

    const totalOpen = orderLineAgg.unassigned + woPendingRow.pending + orderLineAgg.ready_to_deliver;

    let unassignedWeight = 0;
    if (showWeight) {
      const wRow = db
        .prepare(
          `SELECT COALESCE(SUM(MAX(0, ol.qty_ordered - ol.qty_in_wo - ol.qty_ready - ol.qty_delivered - ol.qty_short_closed) * v.approx_weight), 0) as w
           FROM order_lines ol
           JOIN orders o ON o.id = ol.order_id
           JOIN variations v ON v.id = ol.variation_id
           WHERE o.status = 'Open'`
        )
        .get() as { w: number };
      unassignedWeight = Math.round(wRow.w * 100) / 100;
    }

    res.json({
      cards: {
        todayOrders,
        totalPending: orderLineAgg.unassigned + woPendingRow.pending,
        totalWip: woPendingRow.wip,
        ...(showWeight ? { unassignedWeight } : {}),
      },
      materialBreakdown: [
        { stage: 'Unassigned (not given to anyone yet)', pieces: orderLineAgg.unassigned, targetTab: 'demand', targetFilter: 'unassigned' },
        { stage: 'With manufacturers (pending)', pieces: woPendingRow.pending, targetTab: 'work-orders', targetFilter: 'Open' },
        { stage: 'Ready to deliver', pieces: orderLineAgg.ready_to_deliver, targetTab: 'delivery' },
      ],
      totalOpen,
      needsAttention: attention,
    });
  });

  // ---------------- CATALOG ----------------
  router.get('/catalog', requirePermission('view_catalog'), (req: AuthenticatedRequest, res) => {
    const showWeight = canViewWeight(req);
    const isAdmin = req.user?.role === 'admin';

    const designs = db
      .prepare('SELECT id, design_code, name, category, description, status, photos_json, created_at FROM designs ORDER BY id DESC')
      .all() as Array<{
      id: number;
      design_code: string;
      name: string;
      category: string;
      description: string;
      status: 'Active' | 'Inactive';
      photos_json: string;
      created_at: string;
    }>;

    const variations = db
      .prepare('SELECT id, design_id, sku, finish, size, karat, approx_weight, photo_url, on_hand, reserved FROM variations ORDER BY id ASC')
      .all() as Array<{
      id: number;
      design_id: number;
      sku: string;
      finish: string;
      size: string;
      karat: string;
      approx_weight: number;
      photo_url: string;
      on_hand: number;
      reserved: number;
    }>;

    // Order counts per variation
    const demandMap = new Map<number, { pendingDemand: number; hasOrders: boolean }>();
    const demandRows = db
      .prepare(
        `SELECT ol.variation_id,
                COUNT(ol.id) as line_count,
                COALESCE(SUM(CASE WHEN o.status = 'Open' THEN MAX(0, ol.qty_ordered - ol.qty_delivered - ol.qty_short_closed) ELSE 0 END), 0) as pending_demand
         FROM order_lines ol
         JOIN orders o ON o.id = ol.order_id
         GROUP BY ol.variation_id`
      )
      .all() as Array<{ variation_id: number; line_count: number; pending_demand: number }>;
    for (const r of demandRows) {
      demandMap.set(r.variation_id, { pendingDemand: r.pending_demand, hasOrders: r.line_count > 0 });
    }

    const onOrderMap = new Map<number, number>();
    const woRows = db
      .prepare(
        `SELECT wol.variation_id,
                COALESCE(SUM(MAX(0, wol.qty_to_vendor - wol.qty_accepted - wol.qty_short_closed)), 0) as on_order
         FROM work_order_lines wol
         JOIN work_orders wo ON wo.id = wol.wo_id
         WHERE wo.status NOT IN ('Completed', 'Cancelled')
         GROUP BY wol.variation_id`
      )
      .all() as Array<{ variation_id: number; on_order: number }>;
    for (const r of woRows) {
      onOrderMap.set(r.variation_id, r.on_order);
    }

    const result = designs
      .filter((d) => isAdmin || d.status === 'Active')
      .map((d) => {
        const photos: string[] = (() => {
          try {
            return JSON.parse(d.photos_json);
          } catch {
            return [];
          }
        })();
        const primaryPhoto = photos[0] || '';
        const dVars = variations.filter((v) => v.design_id === d.id);
        let totalAvailable = 0;
        let totalOnOrder = 0;
        let totalPendingDemand = 0;
        let hasOrders = false;

        const mappedVars = dVars.map((v) => {
          const available = Math.max(0, v.on_hand - v.reserved);
          totalAvailable += available;
          const dm = demandMap.get(v.id);
          if (dm?.hasOrders) hasOrders = true;
          const pDemand = dm?.pendingDemand || 0;
          const onOrd = onOrderMap.get(v.id) || 0;
          totalPendingDemand += pDemand;
          totalOnOrder += onOrd;

          return {
            id: v.id,
            designId: v.design_id,
            sku: v.sku,
            finish: v.finish,
            size: v.size,
            karat: v.karat,
            ...(showWeight ? { approxWeight: v.approx_weight } : {}),
            photoUrl: v.photo_url || primaryPhoto,
            ownPhotoUrl: v.photo_url,
            onHand: v.on_hand,
            reserved: v.reserved,
            available,
          };
        });

        return {
          id: d.id,
          designCode: d.design_code,
          name: d.name,
          category: d.category,
          description: d.description,
          status: d.status,
          photos,
          primaryPhoto,
          hasOrders,
          inStockTotal: totalAvailable,
          ...(isAdmin ? { onOrderTotal: totalOnOrder, pendingDemandTotal: totalPendingDemand } : {}),
          variations: mappedVars,
        };
      });

    res.json({ designs: result });
  });

  router.post('/catalog/upload', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const allowed =
        req.user?.role === 'admin' ||
        Boolean(req.permissions?.manage_catalog) ||
        Boolean(req.permissions?.stock_adjustment);
      if (!allowed) {
        sendError(res, 403, 'You do not have permission to upload catalog photos.');
        return;
      }
      const { dataUrl } = req.body || {};
      if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) {
        sendError(res, 400, 'Invalid image upload format.');
        return;
      }
      const match = dataUrl.match(/^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=]+)$/);
      if (!match) {
        sendError(res, 400, 'Only PNG, JPEG, or WebP images are supported.');
        return;
      }
      const ext = match[1] === 'jpeg' ? 'jpg' : match[1];
      const buffer = Buffer.from(match[2], 'base64');
      if (buffer.length > 5 * 1024 * 1024) {
        sendError(res, 400, 'Image size must be under 5 MB.');
        return;
      }
      const filename = `design_${crypto.randomUUID()}.${ext}`;
      const targetPath = path.resolve(UPLOAD_DIR, filename);
      if (!targetPath.startsWith(UPLOAD_DIR + path.sep)) {
        sendError(res, 400, 'Invalid upload path.');
        return;
      }
      fs.writeFileSync(targetPath, buffer);
      res.json({ url: `/uploads/${filename}` });
    } catch {
      sendError(res, 500, 'Failed to save uploaded image.');
    }
  });

  router.post('/catalog/designs', requirePermission('manage_catalog'), (req: AuthenticatedRequest, res) => {
    try {
      const { designCode, name, category, description, photos, variations } = req.body || {};
      const code = String(designCode || '').trim().toUpperCase();
      if (!code || !name || !category) {
        sendError(res, 400, 'Design ID, name, and category are required.');
        return;
      }
      if (!Array.isArray(variations) || variations.length === 0) {
        sendError(res, 400, 'Add at least one variation.');
        return;
      }

      const designId = runInTransaction(() => {
        const now = new Date().toISOString();
        const safePhotos = Array.isArray(photos) ? photos.filter((p) => typeof p === 'string' && p.trim()) : [];
        const dRes = db
          .prepare(
            `INSERT INTO designs (design_code, name, category, description, status, photos_json, created_at)
             VALUES (?, ?, ?, ?, 'Active', ?, ?)`
          )
          .run(code, String(name).trim(), String(category).trim(), String(description || '').trim(), JSON.stringify(safePhotos), now);
        const newDesignId = Number(dRes.lastInsertRowid);

        const insVar = db.prepare(
          `INSERT INTO variations (design_id, sku, finish, size, karat, approx_weight, photo_url, on_hand, reserved, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?)`
        );
        for (const v of variations) {
          const finish = String(v.finish || 'Yellow').trim();
          const size = String(v.size || 'STD').trim();
          const karat = String(v.karat || '').trim();
          const weight = Number(v.approxWeight) || 0;
          const photoUrl = String(v.photoUrl || '').trim();
          const sku = buildSku(code, karat, finish, size);
          insVar.run(newDesignId, sku, finish, size, karat, weight, photoUrl, now);
        }

        logActivity(req.user!.username, req.user!.role, 'Design Created', 'Catalog', code, `Created ${code} (${name}) with ${variations.length} variations.`);
        return newDesignId;
      });

      res.json({ id: designId });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to create design';
      sendError(res, 400, msg.includes('UNIQUE') ? 'Design ID or SKU already exists.' : msg);
    }
  });

  router.put('/catalog/designs/:id', requirePermission('manage_catalog'), (req: AuthenticatedRequest, res) => {
    try {
      const id = Number(req.params.id);
      const existing = db.prepare('SELECT * FROM designs WHERE id = ?').get(id) as
        | { id: number; design_code: string; name: string; category: string; description: string; status: string; photos_json: string }
        | undefined;
      if (!existing) {
        sendError(res, 404, 'Design not found.');
        return;
      }

      const { designCode, name, category, description, status, photos } = req.body || {};
      const nextCode = String(designCode || existing.design_code).trim().toUpperCase();

      // Check if any order has used this design
      const orderUsed = (
        db
          .prepare(
            `SELECT COUNT(*) as cnt FROM order_lines ol
             JOIN variations v ON v.id = ol.variation_id
             WHERE v.design_id = ?`
          )
          .get(id) as { cnt: number }
      ).cnt;

      if (nextCode !== existing.design_code && orderUsed > 0) {
        sendError(res, 400, 'Design ID cannot be changed after the first order is placed.');
        return;
      }

      const nextStatus = status === 'Inactive' ? 'Inactive' : 'Active';
      const safePhotos = Array.isArray(photos)
        ? photos.filter((p) => typeof p === 'string' && p.trim())
        : JSON.parse(existing.photos_json);

      db.prepare(
        `UPDATE designs SET design_code = ?, name = ?, category = ?, description = ?, status = ?, photos_json = ? WHERE id = ?`
      ).run(
        nextCode,
        String(name || existing.name).trim(),
        String(category || existing.category).trim(),
        String(description ?? existing.description).trim(),
        nextStatus,
        JSON.stringify(safePhotos),
        id
      );

      logActivity(req.user!.username, req.user!.role, 'Design Updated', 'Catalog', nextCode, `Updated design ${nextCode} (status: ${nextStatus}).`);
      res.json({ ok: true });
    } catch (err) {
      sendError(res, 400, err instanceof Error ? err.message : 'Update failed');
    }
  });

  router.post('/catalog/designs/:id/variations', requirePermission('manage_catalog'), (req: AuthenticatedRequest, res) => {
    try {
      const designId = Number(req.params.id);
      const design = db.prepare('SELECT id, design_code FROM designs WHERE id = ?').get(designId) as
        | { id: number; design_code: string }
        | undefined;
      if (!design) {
        sendError(res, 404, 'Design not found.');
        return;
      }
      const { finish, size, karat, approxWeight, photoUrl } = req.body || {};
      const f = String(finish || 'Yellow').trim();
      const s = String(size || 'STD').trim();
      const k = String(karat || '').trim();
      const sku = buildSku(design.design_code, k, f, s);
      const now = new Date().toISOString();

      const r = db
        .prepare(
          `INSERT INTO variations (design_id, sku, finish, size, karat, approx_weight, photo_url, on_hand, reserved, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?)`
        )
        .run(designId, sku, f, s, k, Number(approxWeight) || 0, String(photoUrl || '').trim(), now);

      logActivity(req.user!.username, req.user!.role, 'Variation Added', 'Catalog', sku, `Added variation ${sku} to ${design.design_code}.`);
      res.json({ id: Number(r.lastInsertRowid), sku });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to add variation';
      sendError(res, 400, msg.includes('UNIQUE') ? 'This finish/size/karat variation SKU already exists.' : msg);
    }
  });

  router.put('/catalog/variations/:id', requirePermission('manage_catalog'), (req: AuthenticatedRequest, res) => {
    try {
      const id = Number(req.params.id);
      const existing = db
        .prepare(
          `SELECT v.*, d.design_code FROM variations v JOIN designs d ON d.id = v.design_id WHERE v.id = ?`
        )
        .get(id) as
        | { id: number; design_code: string; finish: string; size: string; karat: string; approx_weight: number; photo_url: string }
        | undefined;
      if (!existing) {
        sendError(res, 404, 'Variation not found.');
        return;
      }
      const { finish, size, karat, approxWeight, photoUrl } = req.body || {};
      const f = String(finish ?? existing.finish).trim();
      const s = String(size ?? existing.size).trim();
      const k = String(karat ?? existing.karat).trim();
      const sku = buildSku(existing.design_code, k, f, s);

      db.prepare(
        `UPDATE variations SET sku = ?, finish = ?, size = ?, karat = ?, approx_weight = ?, photo_url = ? WHERE id = ?`
      ).run(sku, f, s, k, Number(approxWeight ?? existing.approx_weight) || 0, String(photoUrl ?? existing.photo_url).trim(), id);

      logActivity(req.user!.username, req.user!.role, 'Variation Updated', 'Catalog', sku, `Updated variation ${sku}.`);
      res.json({ ok: true, sku });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to update variation';
      sendError(res, 400, msg.includes('UNIQUE') ? 'Another variation already has that SKU.' : msg);
    }
  });

  router.get('/catalog/excel/template', requireAuth, async (_req, res) => {
    try {
      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet('Catalog Upload');
      ws.columns = [
        { header: 'Design ID', key: 'designCode', width: 16 },
        { header: 'Photo', key: 'photo', width: 18 },
        { header: 'Design Name', key: 'name', width: 24 },
        { header: 'Category', key: 'category', width: 16 },
        { header: 'Size', key: 'size', width: 12 },
        { header: 'Finish', key: 'finish', width: 12 },
        { header: 'Karat', key: 'karat', width: 10 },
        { header: 'Weight (gm)', key: 'weight', width: 14 },
        { header: 'Stock Qty', key: 'stock', width: 12 },
      ];
      ws.getRow(1).font = { bold: true };
      ws.addRow({
        designCode: '20311',
        photo: '(Insert image in this cell)',
        name: 'Pendant 20311',
        category: 'Pendant',
        size: '60MM',
        finish: 'Yellow',
        karat: '',
        weight: 12.5,
        stock: 5,
      });

      const buffer = await wb.xlsx.writeBuffer();
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', 'attachment; filename="Gosi_Catalog_Inventory_Template.xlsx"');
      res.send(Buffer.from(buffer));
    } catch {
      sendError(res, 500, 'Failed to generate Excel template.');
    }
  });

  router.post('/catalog/excel/preview', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const allowed =
        req.user?.role === 'admin' ||
        Boolean(req.permissions?.manage_catalog) ||
        Boolean(req.permissions?.stock_adjustment);
      if (!allowed) {
        sendError(res, 403, 'You do not have permission to import catalog Excel sheets.');
        return;
      }

      const rawInput = typeof req.body?.fileBase64 === 'string' ? req.body.fileBase64.trim() : '';
      const fileName = typeof req.body?.fileName === 'string' ? req.body.fileName.trim().slice(0, 180) : 'catalog.xlsx';
      const defaultCategory = typeof req.body?.defaultCategory === 'string' ? req.body.defaultCategory.trim() : '';
      const defaultSize = typeof req.body?.defaultSize === 'string' ? req.body.defaultSize.trim().toUpperCase() : '';
      const defaultFinish = typeof req.body?.defaultFinish === 'string' ? req.body.defaultFinish.trim() : 'Yellow';

      if (!rawInput) {
        sendError(res, 400, 'Please select an Excel (.xlsx) file to upload.');
        return;
      }

      const base64Body = rawInput.replace(/^data:[^;]+;base64,/i, '').replace(/\s+/g, '');
      const excelBuffer = Buffer.from(base64Body, 'base64');
      if (excelBuffer.length === 0 || excelBuffer.length > 20 * 1024 * 1024) {
        sendError(res, 400, 'Invalid or oversized Excel file (max 20 MB).');
        return;
      }

      const parsedRows = await parseCatalogExcel(excelBuffer, {
        defaultCategory,
        defaultSize,
        defaultFinish,
      });
      if (parsedRows.length === 0) {
        sendError(res, 400, 'No rows with Design ID were found in this Excel workbook.');
        return;
      }

      const existingDesigns = db
        .prepare('SELECT id, design_code, name, category, photos_json FROM designs')
        .all() as Array<{ id: number; design_code: string; name: string; category: string; photos_json: string }>;
      const existingVars = db
        .prepare('SELECT id, design_id, sku, finish, size, karat, approx_weight, photo_url, on_hand, reserved FROM variations')
        .all() as Array<{
        id: number;
        design_id: number;
        sku: string;
        finish: string;
        size: string;
        karat: string;
        approx_weight: number;
        photo_url: string;
        on_hand: number;
        reserved: number;
      }>;

      const designByCode = new Map<string, (typeof existingDesigns)[number]>();
      for (const d of existingDesigns) {
        designByCode.set(d.design_code.trim().toUpperCase(), d);
      }

      let withPhotoCount = 0;
      let updateExistingCount = 0;
      let createNewCount = 0;
      let withStockCount = 0;

      const previewRows = parsedRows.map((row) => {
        const existingDesign = designByCode.get(row.designCode);
        const designVars = existingDesign ? existingVars.filter((v) => v.design_id === existingDesign.id) : [];

        const resolvedCategory = row.category || existingDesign?.category || defaultCategory || 'Pendant';
        const resolvedFinish = row.finish || defaultFinish || 'Yellow';
        const resolvedSize =
          row.size || defaultSize || (designVars.length === 1 ? designVars[0].size : 'STD');

        const matchedVar = existingDesign
          ? designVars.find(
              (v) =>
                v.size.trim().toUpperCase() === resolvedSize.trim().toUpperCase() &&
                v.finish.trim().toUpperCase() === resolvedFinish.trim().toUpperCase() &&
                v.karat.trim().toUpperCase() === row.karat.trim().toUpperCase()
            ) ||
            designVars.find((v) => v.size.trim().toUpperCase() === resolvedSize.trim().toUpperCase()) ||
            (!row.size && !defaultSize && designVars.length === 1 ? designVars[0] : undefined)
          : undefined;

        const existingPhotos: string[] = (() => {
          if (!existingDesign) return [];
          try {
            return JSON.parse(existingDesign.photos_json);
          } catch {
            return [];
          }
        })();

        const action: 'update_existing' | 'create_new' = existingDesign ? 'update_existing' : 'create_new';
        if (action === 'update_existing') updateExistingCount += 1;
        else createNewCount += 1;

        if (row.imageBuffer) withPhotoCount += 1;
        if (row.stockQty !== null) withStockCount += 1;

        const mime = row.imageExt === 'jpg' ? 'image/jpeg' : row.imageExt ? `image/${row.imageExt}` : '';
        const previewImageDataUrl =
          row.imageBuffer && mime ? `data:${mime};base64,${row.imageBuffer.toString('base64')}` : '';

        return {
          rowKey: row.rowKey,
          sheetName: row.sheetName,
          excelRow: row.excelRow,
          action,
          designCode: row.designCode,
          resolvedName: row.name || existingDesign?.name || `Design ${row.designCode}`,
          resolvedCategory,
          resolvedSize,
          resolvedFinish,
          karat: row.karat,
          approxWeight: row.approxWeight,
          stockQty: row.stockQty,
          hasEmbeddedPhoto: Boolean(row.imageBuffer),
          previewImageDataUrl,
          existingDesignId: existingDesign?.id || null,
          existingVariationId: matchedVar?.id || null,
          existingSku: matchedVar?.sku || '',
          existingPhotoUrl: matchedVar?.photo_url || existingPhotos[0] || '',
          existingOnHand: matchedVar?.on_hand ?? null,
          existingReserved: matchedVar?.reserved ?? 0,
        };
      });

      res.json({
        fileName,
        summary: {
          totalRows: previewRows.length,
          withPhotoCount,
          updateExistingCount,
          createNewCount,
          withStockCount,
        },
        rows: previewRows,
      });
    } catch (err) {
      sendError(res, 400, err instanceof Error ? err.message : 'Failed to parse Excel workbook.');
    }
  });

  router.post('/catalog/excel/confirm', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const allowed =
        req.user?.role === 'admin' ||
        Boolean(req.permissions?.manage_catalog) ||
        Boolean(req.permissions?.stock_adjustment);
      if (!allowed) {
        sendError(res, 403, 'You do not have permission to import catalog Excel sheets.');
        return;
      }

      const rawInput = typeof req.body?.fileBase64 === 'string' ? req.body.fileBase64.trim() : '';
      const fileName = typeof req.body?.fileName === 'string' ? req.body.fileName.trim().slice(0, 180) : 'catalog.xlsx';
      const defaultCategory = typeof req.body?.defaultCategory === 'string' ? req.body.defaultCategory.trim() : '';
      const defaultSize = typeof req.body?.defaultSize === 'string' ? req.body.defaultSize.trim().toUpperCase() : '';
      const defaultFinish = typeof req.body?.defaultFinish === 'string' ? req.body.defaultFinish.trim() : 'Yellow';
      const updatePhotos = req.body?.updatePhotos !== false;
      const updateDetails = req.body?.updateDetails !== false;
      const updateStock = req.body?.updateStock !== false;
      const selectedRowKeys = Array.isArray(req.body?.selectedRowKeys)
        ? new Set(req.body.selectedRowKeys.map((k: unknown) => String(k)))
        : null;

      if (!rawInput) {
        sendError(res, 400, 'Excel file payload is required.');
        return;
      }

      const base64Body = rawInput.replace(/^data:[^;]+;base64,/i, '').replace(/\s+/g, '');
      const excelBuffer = Buffer.from(base64Body, 'base64');
      if (excelBuffer.length === 0 || excelBuffer.length > 20 * 1024 * 1024) {
        sendError(res, 400, 'Invalid or oversized Excel file (max 20 MB).');
        return;
      }

      const parsedRows = await parseCatalogExcel(excelBuffer, {
        defaultCategory,
        defaultSize,
        defaultFinish,
      });

      const targetRows = selectedRowKeys ? parsedRows.filter((r) => selectedRowKeys.has(r.rowKey)) : parsedRows;
      if (targetRows.length === 0) {
        sendError(res, 400, 'No rows selected for import.');
        return;
      }

      const catalogDir = path.resolve(UPLOAD_DIR, 'catalog');
      if (!fs.existsSync(catalogDir)) {
        fs.mkdirSync(catalogDir, { recursive: true });
      }

      const counts = runInTransaction(() => {
        let createdCount = 0;
        let updatedCount = 0;
        let photosUpdatedCount = 0;
        const now = new Date().toISOString();

        for (const row of targetRows) {
          let savedPhotoUrl = '';
          if (updatePhotos && row.imageBuffer && row.imageExt) {
            const safeCode = row.designCode.replace(/[^A-Z0-9_-]/g, '').slice(0, 24) || 'ITEM';
            const filename = `excel_${safeCode}_${crypto.randomUUID().slice(0, 8)}.${row.imageExt}`;
            const targetPath = path.resolve(catalogDir, filename);
            if (!targetPath.startsWith(catalogDir + path.sep)) {
              throw new Error('Invalid image output path.');
            }
            fs.writeFileSync(targetPath, row.imageBuffer);
            savedPhotoUrl = `/uploads/catalog/${filename}`;
            photosUpdatedCount += 1;
          }

          const existingDesign = db
            .prepare('SELECT id, design_code, name, category, photos_json FROM designs WHERE UPPER(TRIM(design_code)) = ?')
            .get(row.designCode) as
            | { id: number; design_code: string; name: string; category: string; photos_json: string }
            | undefined;

          if (!existingDesign) {
            const resolvedCategory = row.category || defaultCategory || 'Pendant';
            const resolvedName = row.name || `Design ${row.designCode}`;
            const resolvedSize = row.size || defaultSize || 'STD';
            const resolvedFinish = row.finish || defaultFinish || 'Yellow';
            const initialPhotos = savedPhotoUrl ? [savedPhotoUrl] : [];

            const dRes = db
              .prepare(
                `INSERT INTO designs (design_code, name, category, description, status, photos_json, created_at)
                 VALUES (?, ?, ?, '', 'Active', ?, ?)`
              )
              .run(row.designCode, resolvedName, resolvedCategory, JSON.stringify(initialPhotos), now);
            const newDesignId = Number(dRes.lastInsertRowid);
            const sku = buildSku(row.designCode, row.karat, resolvedFinish, resolvedSize);
            const initialOnHand = updateStock && row.stockQty !== null ? Math.max(0, row.stockQty) : 0;

            db.prepare(
              `INSERT INTO variations (design_id, sku, finish, size, karat, approx_weight, photo_url, on_hand, reserved, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`
            ).run(
              newDesignId,
              sku,
              resolvedFinish,
              resolvedSize,
              row.karat,
              row.approxWeight ?? 0,
              savedPhotoUrl,
              initialOnHand,
              now
            );
            createdCount += 1;
          } else {
            const currentPhotos: string[] = (() => {
              try {
                return JSON.parse(existingDesign.photos_json);
              } catch {
                return [];
              }
            })();

            const nextPhotos = savedPhotoUrl
              ? [savedPhotoUrl, ...currentPhotos.filter((p) => p !== savedPhotoUrl)]
              : currentPhotos;
            const nextName = updateDetails && row.name ? row.name : existingDesign.name;
            const nextCategory =
              updateDetails && (row.category || defaultCategory)
                ? row.category || defaultCategory
                : existingDesign.category;

            db.prepare('UPDATE designs SET name = ?, category = ?, photos_json = ? WHERE id = ?').run(
              nextName,
              nextCategory,
              JSON.stringify(nextPhotos),
              existingDesign.id
            );

            const designVars = db
              .prepare('SELECT * FROM variations WHERE design_id = ?')
              .all(existingDesign.id) as Array<{
              id: number;
              sku: string;
              finish: string;
              size: string;
              karat: string;
              approx_weight: number;
              photo_url: string;
              on_hand: number;
              reserved: number;
            }>;

            const resolvedFinish = row.finish || defaultFinish || 'Yellow';
            const resolvedSize =
              row.size || defaultSize || (designVars.length === 1 ? designVars[0].size : 'STD');

            const matchedVar =
              designVars.find(
                (v) =>
                  v.size.trim().toUpperCase() === resolvedSize.trim().toUpperCase() &&
                  v.finish.trim().toUpperCase() === resolvedFinish.trim().toUpperCase() &&
                  v.karat.trim().toUpperCase() === row.karat.trim().toUpperCase()
              ) ||
              designVars.find((v) => v.size.trim().toUpperCase() === resolvedSize.trim().toUpperCase()) ||
              (!row.size && !defaultSize && designVars.length === 1 ? designVars[0] : undefined);

            if (matchedVar) {
              const nextVarPhoto = savedPhotoUrl || matchedVar.photo_url;
              const nextWeight =
                updateDetails && row.approxWeight !== null ? row.approxWeight : matchedVar.approx_weight;
              let nextOnHand = matchedVar.on_hand;
              if (updateStock && row.stockQty !== null) {
                if (row.stockQty < matchedVar.reserved) {
                  throw new Error(
                    `Cannot set stock for ${matchedVar.sku} (${row.stockQty}) lower than reserved (${matchedVar.reserved}).`
                  );
                }
                nextOnHand = row.stockQty;
              }
              db.prepare('UPDATE variations SET approx_weight = ?, photo_url = ?, on_hand = ? WHERE id = ?').run(
                nextWeight,
                nextVarPhoto,
                nextOnHand,
                matchedVar.id
              );
            } else {
              const sku = buildSku(existingDesign.design_code, row.karat, resolvedFinish, resolvedSize);
              const initialOnHand = updateStock && row.stockQty !== null ? Math.max(0, row.stockQty) : 0;
              db.prepare(
                `INSERT INTO variations (design_id, sku, finish, size, karat, approx_weight, photo_url, on_hand, reserved, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`
              ).run(
                existingDesign.id,
                sku,
                resolvedFinish,
                resolvedSize,
                row.karat,
                row.approxWeight ?? 0,
                savedPhotoUrl,
                initialOnHand,
                now
              );
            }
            updatedCount += 1;
          }
        }

        logActivity(
          req.user!.username,
          req.user!.role,
          'Catalog Excel Import',
          'Catalog',
          fileName,
          `Imported ${targetRows.length} rows (${createdCount} created, ${updatedCount} updated, ${photosUpdatedCount} photos saved).`
        );

        return { createdCount, updatedCount, photosUpdatedCount };
      });

      res.json({ ok: true, ...counts });
    } catch (err) {
      sendError(res, 400, err instanceof Error ? err.message : 'Excel import failed.');
    }
  });

  // ---------------- CLIENTS ----------------
  router.get('/clients', requireAuth, (req, res) => {
    const q = String(req.query.q || '').trim().toLowerCase();
    const rows = q
      ? db
          .prepare('SELECT id, name, phone, created_at FROM clients WHERE LOWER(name) LIKE ? OR phone LIKE ? ORDER BY name ASC')
          .all(`%${q}%`, `%${q}%`)
      : db.prepare('SELECT id, name, phone, created_at FROM clients ORDER BY name ASC').all();
    res.json({ clients: rows });
  });

  router.post('/clients', requirePermission('create_edit_unassigned_order'), (req: AuthenticatedRequest, res) => {
    const { name, phone } = req.body || {};
    const n = String(name || '').trim();
    const p = String(phone || '').trim();
    if (!n || !p) {
      sendError(res, 400, 'Client name and phone are required.');
      return;
    }
    const r = db.prepare('INSERT INTO clients (name, phone, created_at) VALUES (?, ?, ?)').run(n, p, new Date().toISOString());
    logActivity(req.user!.username, req.user!.role, 'Client Created', 'Client', n, `Added new client ${n} (${p}).`);
    res.json({ id: Number(r.lastInsertRowid), name: n, phone: p });
  });

  router.put('/clients/:id', requirePermission('create_edit_unassigned_order'), (req: AuthenticatedRequest, res) => {
    const clientId = Number(req.params.id);
    const existing = db.prepare('SELECT id, name, phone FROM clients WHERE id = ?').get(clientId) as
      | { id: number; name: string; phone: string }
      | undefined;
    if (!existing) {
      sendError(res, 404, 'Client not found.');
      return;
    }
    const n = String(req.body?.name ?? existing.name).trim();
    const p = String(req.body?.phone ?? existing.phone).trim();
    if (!n || !p) {
      sendError(res, 400, 'Client name and phone are required.');
      return;
    }
    db.prepare('UPDATE clients SET name = ?, phone = ? WHERE id = ?').run(n, p, clientId);
    logActivity(req.user!.username, req.user!.role, 'Client Updated', 'Client', n, `Updated client ${existing.name} -> ${n} (${p}).`);
    res.json({ id: clientId, name: n, phone: p });
  });

  router.delete('/clients/:id', requireAuth, (req: AuthenticatedRequest, res) => {
    const allowed = req.user!.role === 'admin' || Boolean(req.permissions?.create_edit_unassigned_order);
    if (!allowed) {
      sendError(res, 403, 'You do not have permission to delete clients.');
      return;
    }
    const clientId = Number(req.params.id);
    const existing = db.prepare('SELECT id, name FROM clients WHERE id = ?').get(clientId) as
      | { id: number; name: string }
      | undefined;
    if (!existing) {
      sendError(res, 404, 'Client not found.');
      return;
    }
    const ordCount = (db.prepare('SELECT COUNT(*) as cnt FROM orders WHERE client_id = ?').get(clientId) as { cnt: number }).cnt;
    if (ordCount > 0) {
      sendError(res, 400, `Cannot delete ${existing.name} because they have ${ordCount} existing order(s). Delete those orders first.`);
      return;
    }
    db.prepare('DELETE FROM clients WHERE id = ?').run(clientId);
    logActivity(req.user!.username, req.user!.role, 'Client Deleted', 'Client', existing.name, `Deleted client ${existing.name}.`);
    res.json({ ok: true });
  });

  router.get('/clients/:id/unassigned-order', requireAuth, (req, res) => {
    const clientId = Number(req.params.id);
    const existing = db
      .prepare(
        `SELECT o.id, o.order_number, o.order_date, o.delivery_date,
                COALESCE(SUM(MAX(0, ol.qty_ordered - ol.qty_in_wo - ol.qty_ready - ol.qty_delivered - ol.qty_short_closed)), 0) as unassigned_pcs
         FROM orders o
         JOIN order_lines ol ON ol.order_id = o.id
         WHERE o.client_id = ? AND o.status = 'Open'
         GROUP BY o.id
         HAVING unassigned_pcs > 0
         ORDER BY o.id DESC LIMIT 1`
      )
      .get(clientId) as { id: number; order_number: string; order_date: string; delivery_date: string; unassigned_pcs: number } | undefined;
    res.json({ existingOrder: existing || null });
  });

  // ---------------- ORDERS ----------------
  router.get('/orders', requireAuth, (req: AuthenticatedRequest, res) => {
    if (req.user!.role !== 'admin' && !req.permissions?.view_all_orders && !req.permissions?.create_edit_unassigned_order) {
      sendError(res, 403, 'You do not have permission to view orders.');
      return;
    }

    const showWeight = canViewWeight(req);
    const today = todayIso();

    const orders = db
      .prepare(
        `SELECT o.*, c.name as client_name, c.phone as client_phone
         FROM orders o
         JOIN clients c ON c.id = o.client_id
         ORDER BY o.id DESC`
      )
      .all() as Array<{
      id: number;
      order_number: string;
      client_id: number;
      client_name: string;
      client_phone: string;
      order_date: string;
      delivery_date: string;
      notes: string;
      status: 'Open' | 'Completed' | 'Cancelled';
      cancel_reason: string;
      reopen_reason: string;
      taken_by: string;
      created_at: string;
    }>;

    const lines = db
      .prepare(
        `SELECT ol.*, v.sku, v.finish, v.size, v.karat, v.approx_weight, v.photo_url as var_photo,
                d.id as design_id, d.design_code, d.name as design_name, d.photos_json
         FROM order_lines ol
         JOIN variations v ON v.id = ol.variation_id
         JOIN designs d ON d.id = v.design_id
         ORDER BY ol.id ASC`
      )
      .all() as Array<{
      id: number;
      order_id: number;
      variation_id: number;
      qty_ordered: number;
      qty_in_wo: number;
      qty_ready: number;
      qty_delivered: number;
      qty_short_closed: number;
      sku: string;
      finish: string;
      size: string;
      karat: string;
      approx_weight: number;
      var_photo: string;
      design_id: number;
      design_code: string;
      design_name: string;
      photos_json: string;
    }>;

    // Map each order_line to its active work orders
    const woLinks = db
      .prepare(
        `SELECT wcl.order_line_id, wo.wo_number, wo.expected_date, wo.status as wo_status
         FROM wo_client_links wcl
         JOIN work_order_lines wol ON wol.id = wcl.wo_line_id
         JOIN work_orders wo ON wo.id = wol.wo_id
         WHERE wo.status != 'Cancelled'`
      )
      .all() as Array<{ order_line_id: number; wo_number: string; expected_date: string; wo_status: string }>;

    const woLinkMap = new Map<number, Array<{ woNumber: string; expectedDate: string; woStatus: string }>>();
    for (const lk of woLinks) {
      const arr = woLinkMap.get(lk.order_line_id) || [];
      arr.push({ woNumber: lk.wo_number, expectedDate: lk.expected_date, woStatus: lk.wo_status });
      woLinkMap.set(lk.order_line_id, arr);
    }

    const mapped = orders.map((o) => {
      const oLines = lines.filter((l) => l.order_id === o.id);
      let totalOrdered = 0;
      let totalUnassigned = 0;
      let totalInWo = 0;
      let totalReady = 0;
      let totalDelivered = 0;
      let totalWeight = 0;
      let hasDraftWo = false;

      const mappedLines = oLines.map((l) => {
        const photos: string[] = (() => {
          try {
            return JSON.parse(l.photos_json);
          } catch {
            return [];
          }
        })();
        const qtyUnassigned = Math.max(0, l.qty_ordered - l.qty_in_wo - l.qty_ready - l.qty_delivered - l.qty_short_closed);
        totalOrdered += l.qty_ordered;
        totalUnassigned += qtyUnassigned;
        totalInWo += l.qty_in_wo;
        totalReady += l.qty_ready;
        totalDelivered += l.qty_delivered;
        totalWeight += l.qty_ordered * l.approx_weight;

        const linkedWOs = woLinkMap.get(l.id) || [];
        if (linkedWOs.some((w) => w.woStatus === 'Draft')) hasDraftWo = true;

        let lineStatus = 'Unassigned';
        if (o.status === 'Cancelled') {
          lineStatus = 'Cancelled';
        } else if (l.qty_delivered + l.qty_short_closed >= l.qty_ordered) {
          lineStatus = l.qty_delivered > 0 ? 'Delivered' : 'Short-closed';
        } else if (l.qty_delivered > 0 && l.qty_ready === 0 && l.qty_in_wo === 0 && qtyUnassigned === 0) {
          lineStatus = 'Partly Delivered';
        } else if (l.qty_ready > 0 && l.qty_in_wo === 0 && qtyUnassigned === 0) {
          lineStatus = 'Ready to Deliver';
        } else if (l.qty_ready > 0) {
          lineStatus = 'Partly Ready';
        } else if (l.qty_in_wo > 0) {
          lineStatus = 'With Manufacturer';
        }

        return {
          id: l.id,
          orderId: l.order_id,
          variationId: l.variation_id,
          sku: l.sku,
          designId: l.design_id,
          designCode: l.design_code,
          designName: l.design_name,
          finish: l.finish,
          size: l.size,
          karat: l.karat,
          photoUrl: l.var_photo || photos[0] || '',
          qtyOrdered: l.qty_ordered,
          qtyUnassigned,
          qtyInWo: l.qty_in_wo,
          qtyReady: l.qty_ready,
          qtyDelivered: l.qty_delivered,
          qtyShortClosed: l.qty_short_closed,
          lineStatus,
          linkedWOs,
          ...(showWeight ? { approxWeight: l.approx_weight, lineWeight: Math.round(l.qty_ordered * l.approx_weight * 100) / 100 } : {}),
        };
      });

      const isFullyUnassigned = o.status === 'Open' && totalInWo === 0 && totalReady === 0 && totalDelivered === 0;
      const isLate = o.status === 'Open' && o.delivery_date < today;

      let stageBadge = o.status === 'Completed' ? 'Completed' : o.status === 'Cancelled' ? 'Cancelled' : 'Pending';
      if (o.status === 'Open') {
        if (totalUnassigned === totalOrdered) stageBadge = 'Unassigned';
        else if (totalReady > 0 && totalInWo === 0 && totalUnassigned === 0) stageBadge = 'Ready to Deliver';
        else if (totalReady > 0) stageBadge = 'Partly Ready';
        else stageBadge = 'With Manufacturer';
      }

      return {
        id: o.id,
        orderNumber: o.order_number,
        clientId: o.client_id,
        clientName: o.client_name,
        clientPhone: o.client_phone,
        orderDate: o.order_date,
        deliveryDate: o.delivery_date,
        notes: o.notes,
        status: o.status,
        stageBadge,
        hasDraftWo,
        isLate,
        isFullyUnassigned,
        cancelReason: o.cancel_reason,
        reopenReason: o.reopen_reason,
        takenBy: o.taken_by,
        createdAt: o.created_at,
        totalOrdered,
        totalUnassigned,
        totalInWo,
        totalReady,
        totalDelivered,
        ...(showWeight ? { totalWeight: Math.round(totalWeight * 100) / 100 } : {}),
        lines: mappedLines,
      };
    });

    res.json({ orders: mapped });
  });

  router.post('/orders', requirePermission('create_edit_unassigned_order'), (req: AuthenticatedRequest, res) => {
    try {
      const { clientId, orderDate, deliveryDate, notes, items, appendToOrderId } = req.body || {};
      if (!clientId || !Array.isArray(items) || items.length === 0) {
        sendError(res, 400, 'Client and at least one item are required.');
        return;
      }

      const result = runInTransaction(() => {
        const now = new Date().toISOString();
        const oDate = String(orderDate || todayIso());
        const delivDate = String(deliveryDate || addDaysIso(oDate, 15));

        if (appendToOrderId) {
          const existing = db.prepare('SELECT id, order_number, status, notes FROM orders WHERE id = ?').get(Number(appendToOrderId)) as
            | { id: number; order_number: string; status: string; notes: string }
            | undefined;
          if (!existing || existing.status !== 'Open') {
            throw new Error('Selected existing order is no longer open.');
          }
          const combinedNotes = [existing.notes, String(notes || '').trim()].filter(Boolean).join('\n');
          db.prepare('UPDATE orders SET notes = ?, delivery_date = ? WHERE id = ?').run(combinedNotes, delivDate, existing.id);

          for (const item of items) {
            const varId = Number(item.variationId);
            const qty = Math.max(1, Math.floor(Number(item.qty) || 0));
            const existingLine = db
              .prepare('SELECT id, qty_ordered FROM order_lines WHERE order_id = ? AND variation_id = ?')
              .get(existing.id, varId) as { id: number; qty_ordered: number } | undefined;
            if (existingLine) {
              db.prepare('UPDATE order_lines SET qty_ordered = ? WHERE id = ?').run(existingLine.qty_ordered + qty, existingLine.id);
            } else {
              db.prepare(
                'INSERT INTO order_lines (order_id, variation_id, qty_ordered, created_at) VALUES (?, ?, ?, ?)'
              ).run(existing.id, varId, qty, now);
            }
          }
          logActivity(req.user!.username, req.user!.role, 'Order Appended', 'Order', existing.order_number, `Added ${items.length} line(s) to ${existing.order_number}.`);
          return { id: existing.id, orderNumber: existing.order_number };
        }

        const orderNumber = nextSequenceNumber('orders', 'order_number', 'ORD-', 101);
        const oRes = db
          .prepare(
            `INSERT INTO orders (order_number, client_id, order_date, delivery_date, notes, status, taken_by, created_at)
             VALUES (?, ?, ?, ?, ?, 'Open', ?, ?)`
          )
          .run(orderNumber, Number(clientId), oDate, delivDate, String(notes || '').trim(), req.user!.displayName, now);
        const orderId = Number(oRes.lastInsertRowid);

        const insLine = db.prepare('INSERT INTO order_lines (order_id, variation_id, qty_ordered, created_at) VALUES (?, ?, ?, ?)');
        for (const item of items) {
          const varId = Number(item.variationId);
          const qty = Math.max(1, Math.floor(Number(item.qty) || 0));
          insLine.run(orderId, varId, qty, now);
        }

        logActivity(req.user!.username, req.user!.role, 'Order Created', 'Order', orderNumber, `Created order ${orderNumber} with ${items.length} item line(s).`);
        return { id: orderId, orderNumber };
      });

      res.json(result);
    } catch (err) {
      sendError(res, 400, err instanceof Error ? err.message : 'Failed to save order');
    }
  });

  router.put('/orders/:id', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const orderId = Number(req.params.id);
      const isAdminUser = req.user!.role === 'admin';
      if (!isAdminUser && !req.permissions?.create_edit_unassigned_order) {
        sendError(res, 403, 'You do not have permission to edit orders.');
        return;
      }

      const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId) as
        | { id: number; order_number: string; client_id: number; status: string }
        | undefined;
      if (!order || order.status === 'Cancelled') {
        sendError(res, 400, 'Order not found or cancelled.');
        return;
      }
      if (order.status === 'Completed' && !isAdminUser) {
        sendError(res, 400, 'Only Admin can modify a completed order.');
        return;
      }

      const assignedCheck = db
        .prepare('SELECT COALESCE(SUM(qty_in_wo + qty_ready + qty_delivered), 0) as locked FROM order_lines WHERE order_id = ?')
        .get(orderId) as { locked: number };

      if (!isAdminUser && assignedCheck.locked > 0) {
        sendError(res, 403, 'This order is already assigned to a manufacturer. Only Head Office (Admin) can edit it.');
        return;
      }

      const { clientId, orderDate, deliveryDate, notes, items } = req.body || {};
      runInTransaction(() => {
        let nextClientId = order.client_id;
        if (clientId && Number(clientId) !== order.client_id) {
          if (assignedCheck.locked > 0 && !isAdminUser) {
            throw new Error('Cannot change client on an assigned order.');
          }
          const cExists = db.prepare('SELECT id FROM clients WHERE id = ?').get(Number(clientId));
          if (!cExists) throw new Error('Selected client not found.');
          nextClientId = Number(clientId);
        }

        db.prepare(
          'UPDATE orders SET client_id = ?, order_date = COALESCE(?, order_date), delivery_date = COALESCE(?, delivery_date), notes = ? WHERE id = ?'
        ).run(
          nextClientId,
          orderDate ? String(orderDate) : null,
          deliveryDate ? String(deliveryDate) : null,
          String(notes ?? '').trim(),
          orderId
        );

        if (Array.isArray(items)) {
          if (items.length === 0) {
            throw new Error('Order must contain at least one item.');
          }
          const now = new Date().toISOString();

          if (assignedCheck.locked === 0) {
            db.prepare('DELETE FROM order_lines WHERE order_id = ?').run(orderId);
            const ins = db.prepare('INSERT INTO order_lines (order_id, variation_id, qty_ordered, created_at) VALUES (?, ?, ?, ?)');
            for (const it of items) {
              const q = Math.max(1, Math.floor(Number(it.qty) || 0));
              ins.run(orderId, Number(it.variationId), q, now);
            }
          } else {
            // Admin editing an order with some lines already assigned/ready/delivered
            const existingLines = db
              .prepare(
                `SELECT ol.id, ol.variation_id, ol.qty_in_wo, ol.qty_ready, ol.qty_delivered, ol.qty_short_closed, v.sku
                 FROM order_lines ol JOIN variations v ON v.id = ol.variation_id
                 WHERE ol.order_id = ?`
              )
              .all(orderId) as Array<{
              id: number;
              variation_id: number;
              qty_in_wo: number;
              qty_ready: number;
              qty_delivered: number;
              qty_short_closed: number;
              sku: string;
            }>;

            const existingByVar = new Map(existingLines.map((l) => [l.variation_id, l]));
            const incomingByVar = new Map<number, number>();
            for (const it of items) {
              const varId = Number(it.variationId);
              const qty = Math.max(1, Math.floor(Number(it.qty) || 0));
              incomingByVar.set(varId, (incomingByVar.get(varId) || 0) + qty);
            }

            for (const ex of existingLines) {
              const locked = ex.qty_in_wo + ex.qty_ready + ex.qty_delivered + ex.qty_short_closed;
              const nextQty = incomingByVar.get(ex.variation_id);
              if (nextQty === undefined) {
                if (locked > 0) {
                  throw new Error(`Cannot remove ${ex.sku} because ${locked} pcs are already assigned, ready, or delivered.`);
                }
                db.prepare('DELETE FROM order_lines WHERE id = ?').run(ex.id);
              } else {
                if (nextQty < locked) {
                  throw new Error(`Cannot reduce ${ex.sku} below ${locked} pcs (already assigned/ready/delivered).`);
                }
                db.prepare('UPDATE order_lines SET qty_ordered = ? WHERE id = ?').run(nextQty, ex.id);
              }
            }

            const ins = db.prepare('INSERT INTO order_lines (order_id, variation_id, qty_ordered, created_at) VALUES (?, ?, ?, ?)');
            for (const [varId, qty] of incomingByVar.entries()) {
              if (!existingByVar.has(varId)) {
                ins.run(orderId, varId, qty, now);
              }
            }
          }

          const rem = (
            db
              .prepare(
                'SELECT COALESCE(SUM(MAX(0, qty_ordered - qty_delivered - qty_short_closed)), 0) as r FROM order_lines WHERE order_id = ?'
              )
              .get(orderId) as { r: number }
          ).r;
          db.prepare('UPDATE orders SET status = ? WHERE id = ?').run(rem === 0 ? 'Completed' : 'Open', orderId);
        }

        logActivity(req.user!.username, req.user!.role, 'Order Updated', 'Order', order.order_number, `Updated ${order.order_number}.`);
      });

      res.json({ ok: true });
    } catch (err) {
      sendError(res, 400, err instanceof Error ? err.message : 'Failed to update order');
    }
  });

  router.delete('/orders/:id', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const isAdminUser = req.user!.role === 'admin';
      const allowed =
        isAdminUser ||
        Boolean(req.permissions?.create_edit_unassigned_order) ||
        Boolean(req.permissions?.cancel_short_close_order);
      if (!allowed) {
        sendError(res, 403, 'You do not have permission to delete orders.');
        return;
      }

      const orderId = Number(req.params.id);
      const deleted = runInTransaction(() => {
        const order = db.prepare('SELECT id, order_number, status FROM orders WHERE id = ?').get(orderId) as
          | { id: number; order_number: string; status: string }
          | undefined;
        if (!order) {
          const err = new Error('Order not found.');
          (err as Error & { statusCode?: number }).statusCode = 404;
          throw err;
        }

        const lines = db
          .prepare('SELECT id, variation_id, qty_in_wo, qty_ready, qty_delivered FROM order_lines WHERE order_id = ?')
          .all(orderId) as Array<{
          id: number;
          variation_id: number;
          qty_in_wo: number;
          qty_ready: number;
          qty_delivered: number;
        }>;

        const hasDelivered = lines.some((l) => l.qty_delivered > 0);
        const hasAssignedOrReady = lines.some((l) => l.qty_in_wo > 0 || l.qty_ready > 0);

        if (hasDelivered && !isAdminUser) {
          const err = new Error('Only Admin can delete an order with delivered items.');
          (err as Error & { statusCode?: number }).statusCode = 403;
          throw err;
        }
        if (hasAssignedOrReady && !isAdminUser && !req.permissions?.cancel_short_close_order) {
          const err = new Error('Only Admin can delete an order already assigned to production.');
          (err as Error & { statusCode?: number }).statusCode = 403;
          throw err;
        }

        for (const l of lines) {
          if (l.qty_ready > 0) {
            db.prepare('UPDATE variations SET reserved = MAX(0, reserved - ?) WHERE id = ?').run(l.qty_ready, l.variation_id);
          }
          const links = db
            .prepare('SELECT id, wo_line_id, qty_linked FROM wo_client_links WHERE order_line_id = ?')
            .all(l.id) as Array<{ id: number; wo_line_id: number; qty_linked: number }>;
          for (const lk of links) {
            db.prepare('UPDATE work_order_lines SET qty_demand = MAX(0, qty_demand - ?) WHERE id = ?').run(
              lk.qty_linked,
              lk.wo_line_id
            );
          }
          db.prepare('DELETE FROM wo_client_links WHERE order_line_id = ?').run(l.id);
        }

        db.prepare('DELETE FROM deliveries WHERE order_id = ?').run(orderId);
        db.prepare('DELETE FROM order_lines WHERE order_id = ?').run(orderId);
        db.prepare('DELETE FROM orders WHERE id = ?').run(orderId);

        logActivity(
          req.user!.username,
          req.user!.role,
          'Order Deleted',
          'Order',
          order.order_number,
          `Permanently deleted order ${order.order_number}.`
        );
        return { orderNumber: order.order_number };
      });

      res.json({ ok: true, orderNumber: deleted.orderNumber });
    } catch (err) {
      const code = (err as Error & { statusCode?: number }).statusCode || 400;
      sendError(res, code, err instanceof Error ? err.message : 'Failed to delete order');
    }
  });

  router.post('/orders/:id/cancel', requirePermission('cancel_short_close_order'), (req: AuthenticatedRequest, res) => {
    try {
      const orderId = Number(req.params.id);
      const { reason } = req.body || {};
      const cleanReason = String(reason || '').trim();
      if (!cleanReason) {
        sendError(res, 400, 'Cancellation reason is required.');
        return;
      }

      runInTransaction(() => {
        const order = db.prepare('SELECT id, order_number, status FROM orders WHERE id = ?').get(orderId) as
          | { id: number; order_number: string; status: string }
          | undefined;
        if (!order || order.status !== 'Open') {
          throw new Error('Only open orders can be cancelled.');
        }
        const lines = db.prepare('SELECT id, variation_id, qty_ready, qty_delivered FROM order_lines WHERE order_id = ?').all(orderId) as Array<{
          id: number;
          variation_id: number;
          qty_ready: number;
          qty_delivered: number;
        }>;
        if (lines.some((l) => l.qty_delivered > 0)) {
          throw new Error('Order has already delivered items and cannot be cancelled.');
        }
        // Release any reserved stock back to available
        for (const l of lines) {
          if (l.qty_ready > 0) {
            db.prepare('UPDATE variations SET reserved = MAX(0, reserved - ?) WHERE id = ?').run(l.qty_ready, l.variation_id);
          }
        }
        db.prepare('UPDATE order_lines SET qty_ready = 0, qty_in_wo = 0 WHERE order_id = ?').run(orderId);
        db.prepare("UPDATE orders SET status = 'Cancelled', cancel_reason = ? WHERE id = ?").run(cleanReason, orderId);
        logActivity(req.user!.username, req.user!.role, 'Order Cancelled', 'Order', order.order_number, `Reason: ${cleanReason}`);
      });

      res.json({ ok: true });
    } catch (err) {
      sendError(res, 400, err instanceof Error ? err.message : 'Cancel failed');
    }
  });

  router.post('/orders/:id/reopen', requireAdmin, (req: AuthenticatedRequest, res) => {
    try {
      const orderId = Number(req.params.id);
      const { reason } = req.body || {};
      const cleanReason = String(reason || '').trim();
      if (!cleanReason) {
        sendError(res, 400, 'Reason is required to reopen a completed order.');
        return;
      }
      const order = db.prepare('SELECT id, order_number, status FROM orders WHERE id = ?').get(orderId) as
        | { id: number; order_number: string; status: string }
        | undefined;
      if (!order || order.status !== 'Completed') {
        sendError(res, 400, 'Only completed orders can be reopened.');
        return;
      }
      db.prepare("UPDATE orders SET status = 'Open', reopen_reason = ? WHERE id = ?").run(cleanReason, orderId);
      logActivity(req.user!.username, req.user!.role, 'Order Reopened', 'Order', order.order_number, `Reopened by Admin. Reason: ${cleanReason}`);
      res.json({ ok: true });
    } catch (err) {
      sendError(res, 400, err instanceof Error ? err.message : 'Reopen failed');
    }
  });

  // ---------------- DEMAND SUMMARY ----------------
  function computeDemandSummary(preset: string, customFrom: string, customTo: string, showWeight: boolean) {
    const today = todayIso();
    let fromDate = addDaysIso(today, -6);
    let toDate = today;
    if (preset === 'today') {
      fromDate = today;
      toDate = today;
    } else if (preset === 'yesterday') {
      fromDate = addDaysIso(today, -1);
      toDate = fromDate;
    } else if (preset === 'last7') {
      fromDate = addDaysIso(today, -6);
      toDate = today;
    } else if (preset === 'month') {
      fromDate = today.slice(0, 7) + '-01';
      toDate = today;
    } else if (preset === 'all') {
      fromDate = '2000-01-01';
      toDate = '2099-12-31';
    } else if (preset === 'custom' && customFrom && customTo) {
      fromDate = customFrom;
      toDate = customTo;
    }

    const rows = db
      .prepare(
        `SELECT o.id as order_id, o.order_number, o.order_date, o.delivery_date, o.client_id, c.name as client_name,
                ol.id as order_line_id, ol.variation_id, ol.qty_ordered, ol.qty_in_wo, ol.qty_ready, ol.qty_delivered, ol.qty_short_closed,
                v.sku, v.finish, v.size, v.karat, v.approx_weight, v.photo_url as var_photo, v.on_hand, v.reserved,
                d.id as design_id, d.design_code, d.name as design_name, d.category, d.photos_json,
                COALESCE(dr.remark, '') as remark
         FROM order_lines ol
         JOIN orders o ON o.id = ol.order_id
         JOIN clients c ON c.id = o.client_id
         JOIN variations v ON v.id = ol.variation_id
         JOIN designs d ON d.id = v.design_id
         LEFT JOIN demand_remarks dr ON dr.design_id = d.id
         WHERE o.status != 'Cancelled' AND o.order_date >= ? AND o.order_date <= ?
         ORDER BY d.design_code ASC, v.id ASC, o.delivery_date ASC`
      )
      .all(fromDate, toDate) as Array<{
      order_id: number;
      order_number: string;
      order_date: string;
      delivery_date: string;
      client_id: number;
      client_name: string;
      order_line_id: number;
      variation_id: number;
      qty_ordered: number;
      qty_in_wo: number;
      qty_ready: number;
      qty_delivered: number;
      qty_short_closed: number;
      sku: string;
      finish: string;
      size: string;
      karat: string;
      approx_weight: number;
      var_photo: string;
      on_hand: number;
      reserved: number;
      design_id: number;
      design_code: string;
      design_name: string;
      category: string;
      photos_json: string;
      remark: string;
    }>;

    const woLinkRows = db
      .prepare(
        `SELECT wcl.order_line_id, wo.wo_number, wo.status as wo_status, m.name as manufacturer_name
         FROM wo_client_links wcl
         JOIN work_order_lines wol ON wol.id = wcl.wo_line_id
         JOIN work_orders wo ON wo.id = wol.wo_id
         JOIN manufacturers m ON m.id = wo.manufacturer_id
         WHERE wo.status != 'Cancelled'`
      )
      .all() as Array<{ order_line_id: number; wo_number: string; wo_status: string; manufacturer_name: string }>;

    const lineWoMap = new Map<number, Array<{ woNumber: string; manufacturerName: string; woStatus: string }>>();
    for (const lk of woLinkRows) {
      const list = lineWoMap.get(lk.order_line_id) || [];
      if (!list.some((x) => x.woNumber === lk.wo_number)) {
        list.push({ woNumber: lk.wo_number, manufacturerName: lk.manufacturer_name, woStatus: lk.wo_status });
      }
      lineWoMap.set(lk.order_line_id, list);
    }

    const orderIds = new Set<number>();
    const clientIds = new Set<number>();
    let totalPieces = 0;
    let totalUnassigned = 0;
    let totalWeight = 0;

    type WoRef = { woNumber: string; manufacturerName: string; woStatus: string };

    type ClientDetail = {
      orderId: number;
      clientId: number;
      clientName: string;
      orderNumber: string;
      orderLineId: number;
      orderDate: string;
      qty: number;
      assigned: number;
      unassigned: number;
      deliveryDate: string;
      variationId: number;
      sku: string;
      finish: string;
      size: string;
      karat: string;
      weight?: number;
      linkedWos: WoRef[];
    };

    type VarEntry = {
      variationId: number;
      sku: string;
      finish: string;
      size: string;
      karat: string;
      photoUrl: string;
      qty: number;
      assigned: number;
      weight: number;
      clientsSet: Set<number>;
      unassigned: number;
      stockAvailable: number;
      earliestDeliveryDate: string;
      woMap: Map<string, WoRef>;
      clientDetails: ClientDetail[];
    };

    type DesignEntry = {
      designId: number;
      designCode: string;
      name: string;
      category: string;
      photoUrl: string;
      qty: number;
      assigned: number;
      weight: number;
      clientsSet: Set<number>;
      unassigned: number;
      stockAvailable: number;
      earliestDeliveryDate: string;
      remark: string;
      woMap: Map<string, WoRef>;
      variationsMap: Map<number, VarEntry>;
      clientDetails: ClientDetail[];
    };

    const designMap = new Map<number, DesignEntry>();
    const seenVariationStockForDesign = new Map<number, Set<number>>();

    for (const r of rows) {
      orderIds.add(r.order_id);
      clientIds.add(r.client_id);
      const unassigned = Math.max(0, r.qty_ordered - r.qty_in_wo - r.qty_ready - r.qty_delivered - r.qty_short_closed);
      const assigned = Math.max(0, r.qty_in_wo + r.qty_ready + r.qty_delivered);
      const avail = Math.max(0, r.on_hand - r.reserved);
      const lineWeight = r.qty_ordered * r.approx_weight;
      const lineWos = lineWoMap.get(r.order_line_id) || [];

      totalPieces += r.qty_ordered;
      totalUnassigned += unassigned;
      totalWeight += lineWeight;

      const photos: string[] = (() => {
        try {
          return JSON.parse(r.photos_json);
        } catch {
          return [];
        }
      })();
      const designPhoto = photos[0] || '';
      const varPhoto = r.var_photo || designPhoto;

      let dEntry = designMap.get(r.design_id);
      if (!dEntry) {
        dEntry = {
          designId: r.design_id,
          designCode: r.design_code,
          name: r.design_name,
          category: r.category || 'Jewelry',
          photoUrl: designPhoto,
          qty: 0,
          assigned: 0,
          weight: 0,
          clientsSet: new Set(),
          unassigned: 0,
          stockAvailable: 0,
          earliestDeliveryDate: '',
          remark: r.remark,
          woMap: new Map(),
          variationsMap: new Map(),
          clientDetails: [],
        };
        designMap.set(r.design_id, dEntry);
        seenVariationStockForDesign.set(r.design_id, new Set());
      }

      dEntry.qty += r.qty_ordered;
      dEntry.assigned += assigned;
      dEntry.weight += lineWeight;
      dEntry.clientsSet.add(r.client_id);
      dEntry.unassigned += unassigned;
      for (const w of lineWos) dEntry.woMap.set(w.woNumber, w);
      if (r.delivery_date && (!dEntry.earliestDeliveryDate || r.delivery_date < dEntry.earliestDeliveryDate)) {
        dEntry.earliestDeliveryDate = r.delivery_date;
      }

      const seenVars = seenVariationStockForDesign.get(r.design_id)!;
      if (!seenVars.has(r.variation_id)) {
        seenVars.add(r.variation_id);
        dEntry.stockAvailable += avail;
      }

      const cDetail: ClientDetail = {
        orderId: r.order_id,
        clientId: r.client_id,
        clientName: r.client_name,
        orderNumber: r.order_number,
        orderLineId: r.order_line_id,
        orderDate: r.order_date,
        qty: r.qty_ordered,
        assigned,
        unassigned,
        deliveryDate: r.delivery_date,
        variationId: r.variation_id,
        sku: r.sku,
        finish: r.finish,
        size: r.size,
        karat: r.karat,
        ...(showWeight ? { weight: Math.round(lineWeight * 100) / 100 } : {}),
        linkedWos: lineWos,
      };
      dEntry.clientDetails.push(cDetail);

      let vEntry = dEntry.variationsMap.get(r.variation_id);
      if (!vEntry) {
        vEntry = {
          variationId: r.variation_id,
          sku: r.sku,
          finish: r.finish,
          size: r.size,
          karat: r.karat,
          photoUrl: varPhoto,
          qty: 0,
          assigned: 0,
          weight: 0,
          clientsSet: new Set(),
          unassigned: 0,
          stockAvailable: avail,
          earliestDeliveryDate: '',
          woMap: new Map(),
          clientDetails: [],
        };
        dEntry.variationsMap.set(r.variation_id, vEntry);
      }
      vEntry.qty += r.qty_ordered;
      vEntry.assigned += assigned;
      vEntry.weight += lineWeight;
      vEntry.clientsSet.add(r.client_id);
      vEntry.unassigned += unassigned;
      for (const w of lineWos) vEntry.woMap.set(w.woNumber, w);
      if (r.delivery_date && (!vEntry.earliestDeliveryDate || r.delivery_date < vEntry.earliestDeliveryDate)) {
        vEntry.earliestDeliveryDate = r.delivery_date;
      }
      vEntry.clientDetails.push(cDetail);
    }

    const designs = Array.from(designMap.values()).map((d) => {
      const vars = Array.from(d.variationsMap.values()).map((v) => ({
        variationId: v.variationId,
        sku: v.sku,
        finish: v.finish,
        size: v.size,
        karat: v.karat,
        photoUrl: v.photoUrl,
        qty: v.qty,
        assigned: v.assigned,
        ...(showWeight ? { weight: Math.round(v.weight * 100) / 100 } : {}),
        clientsCount: v.clientsSet.size,
        unassigned: v.unassigned,
        stockAvailable: v.stockAvailable,
        toArrange: Math.max(0, v.unassigned - v.stockAvailable),
        earliestDeliveryDate: v.earliestDeliveryDate,
        linkedWos: Array.from(v.woMap.values()),
        clientDetails: v.clientDetails,
      }));
      const designToArrange = vars.reduce((acc, v) => acc + v.toArrange, 0);
      return {
        designId: d.designId,
        designCode: d.designCode,
        name: d.name,
        category: d.category,
        photoUrl: d.photoUrl,
        qty: d.qty,
        assigned: d.assigned,
        ...(showWeight ? { weight: Math.round(d.weight * 100) / 100 } : {}),
        clientsCount: d.clientsSet.size,
        unassigned: d.unassigned,
        stockAvailable: d.stockAvailable,
        toArrange: designToArrange,
        earliestDeliveryDate: d.earliestDeliveryDate,
        remark: d.remark,
        linkedWos: Array.from(d.woMap.values()),
        variations: vars,
        clientDetails: d.clientDetails,
      };
    });

    return {
      range: { preset, fromDate, toDate },
      summary: {
        totalOrders: orderIds.size,
        totalClients: clientIds.size,
        totalPieces,
        unassignedPieces: totalUnassigned,
        ...(showWeight ? { totalWeight: Math.round(totalWeight * 100) / 100 } : {}),
      },
      designs,
    };
  }

  router.get('/demand-summary', requirePermission('view_demand_summary'), (req: AuthenticatedRequest, res) => {
    const preset = String(req.query.preset || 'last7');
    const from = String(req.query.from || '');
    const to = String(req.query.to || '');
    res.json(computeDemandSummary(preset, from, to, canViewWeight(req)));
  });

  router.put('/demand-summary/remarks/:designId', requireAdmin, (req: AuthenticatedRequest, res) => {
    const designId = Number(req.params.designId);
    const remark = String(req.body?.remark || '').trim();
    db.prepare(
      `INSERT INTO demand_remarks (design_id, remark, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(design_id) DO UPDATE SET remark = excluded.remark, updated_at = excluded.updated_at`
    ).run(designId, remark, new Date().toISOString());
    logActivity(req.user!.username, req.user!.role, 'Demand Remark Updated', 'DemandSummary', `Design #${designId}`, remark || 'Cleared remark');
    res.json({ ok: true });
  });

  router.get('/demand-summary/export/excel', requirePermission('view_demand_summary'), async (req: AuthenticatedRequest, res) => {
    const preset = String(req.query.preset || 'last7');
    const from = String(req.query.from || '');
    const to = String(req.query.to || '');
    const data = computeDemandSummary(preset, from, to, canViewWeight(req));

    const wb = new ExcelJS.Workbook();
    // Sheet 1: Design-wise
    const s1 = wb.addWorksheet('Design-wise');
    s1.addRow(['Design ID', 'Design Name', 'Qty', 'Clients', 'Unassigned', 'Stock Available', 'To Arrange', 'Remarks']);
    for (const d of data.designs) {
      s1.addRow([d.designCode, d.name, d.qty, d.clientsCount, d.unassigned, d.stockAvailable, d.toArrange, d.remark]);
    }
    s1.addRow([
      'Total',
      '',
      data.designs.reduce((a, b) => a + b.qty, 0),
      data.summary.totalClients,
      data.designs.reduce((a, b) => a + b.unassigned, 0),
      data.designs.reduce((a, b) => a + b.stockAvailable, 0),
      data.designs.reduce((a, b) => a + b.toArrange, 0),
      '',
    ]);

    // Sheet 2: Variation-wise
    const hasKarat = data.designs.some((d) => d.variations.some((v) => v.karat.trim() !== ''));
    const s2 = wb.addWorksheet('Variation-wise');
    s2.addRow(
      hasKarat
        ? ['Design ID', 'Design Name', 'SKU', 'Karat', 'Finish', 'Size', 'Qty', 'Clients', 'Unassigned', 'Stock', 'To Arrange']
        : ['Design ID', 'Design Name', 'SKU', 'Finish', 'Size', 'Qty', 'Clients', 'Unassigned', 'Stock', 'To Arrange']
    );
    for (const d of data.designs) {
      for (const v of d.variations) {
        s2.addRow(
          hasKarat
            ? [d.designCode, d.name, v.sku, v.karat, v.finish, v.size, v.qty, v.clientsCount, v.unassigned, v.stockAvailable, v.toArrange]
            : [d.designCode, d.name, v.sku, v.finish, v.size, v.qty, v.clientsCount, v.unassigned, v.stockAvailable, v.toArrange]
        );
      }
    }

    // Sheet 3: Client-wise Detail
    const s3 = wb.addWorksheet('Client-wise Detail');
    s3.addRow(
      hasKarat
        ? ['Client', 'Order No', 'Delivery Date', 'Design ID', 'Design Name', 'SKU', 'Karat', 'Finish', 'Size', 'Qty', 'Unassigned']
        : ['Client', 'Order No', 'Delivery Date', 'Design ID', 'Design Name', 'SKU', 'Finish', 'Size', 'Qty', 'Unassigned']
    );
    for (const d of data.designs) {
      for (const c of d.clientDetails) {
        s3.addRow(
          hasKarat
            ? [c.clientName, c.orderNumber, c.deliveryDate, d.designCode, d.name, c.sku, c.karat, c.finish, c.size, c.qty, c.unassigned]
            : [c.clientName, c.orderNumber, c.deliveryDate, d.designCode, d.name, c.sku, c.finish, c.size, c.qty, c.unassigned]
        );
      }
    }

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="Gosi_Demand_Summary_${data.range.fromDate}.xlsx"`);
    await wb.xlsx.write(res);
    res.end();
  });

  // ---------------- ASSIGN POOL & WORK ORDERS ----------------
  router.get('/manufacturers', requireAuth, (_req, res) => {
    const list = db.prepare('SELECT id, name, lead_days, moq_per_design, active FROM manufacturers WHERE active = 1 ORDER BY id ASC').all();
    res.json({ manufacturers: list });
  });

  router.get('/assign/pool', requirePermission('assign_work_order'), (_req, res) => {
    const manufacturers = db.prepare('SELECT id, name, lead_days, moq_per_design FROM manufacturers WHERE active = 1 ORDER BY id ASC').all();
    const lines = db
      .prepare(
        `SELECT ol.id as order_line_id, ol.order_id, o.order_number, o.delivery_date, o.order_date,
                c.id as client_id, c.name as client_name,
                ol.variation_id, v.sku, v.finish, v.size, v.karat, v.photo_url as var_photo, v.on_hand, v.reserved,
                d.id as design_id, d.design_code, d.name as design_name, d.category, d.photos_json,
                (ol.qty_ordered - ol.qty_in_wo - ol.qty_ready - ol.qty_delivered - ol.qty_short_closed) as qty_unassigned
         FROM order_lines ol
         JOIN orders o ON o.id = ol.order_id
         JOIN clients c ON c.id = o.client_id
         JOIN variations v ON v.id = ol.variation_id
         JOIN designs d ON d.id = v.design_id
         WHERE o.status = 'Open'
           AND (ol.qty_ordered - ol.qty_in_wo - ol.qty_ready - ol.qty_delivered - ol.qty_short_closed) > 0
         ORDER BY o.delivery_date ASC, o.id ASC`
      )
      .all() as Array<{
      order_line_id: number;
      order_id: number;
      order_number: string;
      delivery_date: string;
      order_date: string;
      client_id: number;
      client_name: string;
      variation_id: number;
      sku: string;
      finish: string;
      size: string;
      karat: string;
      var_photo: string;
      on_hand: number;
      reserved: number;
      design_id: number;
      design_code: string;
      design_name: string;
      category: string;
      photos_json: string;
      qty_unassigned: number;
    }>;

    const pool = lines.map((l) => {
      const photos: string[] = (() => {
        try {
          return JSON.parse(l.photos_json);
        } catch {
          return [];
        }
      })();
      return {
        orderLineId: l.order_line_id,
        orderId: l.order_id,
        orderNumber: l.order_number,
        orderDate: l.order_date,
        deliveryDate: l.delivery_date,
        clientId: l.client_id,
        clientName: l.client_name,
        variationId: l.variation_id,
        sku: l.sku,
        finish: l.finish,
        size: l.size,
        karat: l.karat,
        photoUrl: l.var_photo || photos[0] || '',
        stockAvailable: Math.max(0, l.on_hand - l.reserved),
        designId: l.design_id,
        designCode: l.design_code,
        designName: l.design_name,
        category: l.category || 'Jewelry',
        qtyUnassigned: l.qty_unassigned,
      };
    });

    res.json({ manufacturers, pool });
  });

  router.post('/work-orders', requirePermission('assign_work_order'), (req: AuthenticatedRequest, res) => {
    try {
      const { manufacturerId, assignDate, expectedDate, notes, belowMoqReason, saveMode, items } = req.body || {};
      if (!manufacturerId || !Array.isArray(items) || items.length === 0) {
        sendError(res, 400, 'Manufacturer and at least one assignment item are required.');
        return;
      }

      const result = runInTransaction(() => {
        const mfg = db.prepare('SELECT id, name, lead_days FROM manufacturers WHERE id = ?').get(Number(manufacturerId)) as
          | { id: number; name: string; lead_days: number }
          | undefined;
        if (!mfg) throw new Error('Manufacturer not found.');

        const now = new Date().toISOString();
        const today = todayIso();
        const resolvedAssignDate =
          typeof assignDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(assignDate.trim()) ? assignDate.trim() : today;
        const resolvedExpectedDate =
          typeof expectedDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(expectedDate.trim())
            ? expectedDate.trim()
            : (() => {
                const d = new Date(`${resolvedAssignDate}T00:00:00Z`);
                d.setUTCDate(d.getUTCDate() + Math.max(0, Number(mfg.lead_days) || 0));
                return d.toISOString().slice(0, 10);
              })();
        const status = saveMode === 'sent' ? 'Sent' : 'Draft';
        const sentDate = saveMode === 'sent' ? resolvedAssignDate : '';
        const createdAt = resolvedAssignDate === today ? now : `${resolvedAssignDate}T${now.slice(11)}`;
        const woNumber = nextSequenceNumber('work_orders', 'wo_number', 'WO-', 1);

        // Verify all client allocations atomically first (prevents double-assign race condition!)
        for (const item of items) {
          const varId = Number(item.variationId);
          const vRow = db.prepare('SELECT id, sku, on_hand, reserved FROM variations WHERE id = ?').get(varId) as
            | { id: number; sku: string; on_hand: number; reserved: number }
            | undefined;
          if (!vRow) throw new Error('Variation not found.');

          const allocs: Array<{ orderLineId: number; qty: number }> = Array.isArray(item.clientAllocations) ? item.clientAllocations : [];
          let totalAllocatedFromClients = 0;

          for (const alloc of allocs) {
            const q = Math.floor(Number(alloc.qty) || 0);
            if (q <= 0) continue;
            const ol = db
              .prepare(
                `SELECT ol.id, ol.qty_ordered, ol.qty_in_wo, ol.qty_ready, ol.qty_delivered, ol.qty_short_closed, o.order_number
                 FROM order_lines ol JOIN orders o ON o.id = ol.order_id
                 WHERE ol.id = ? AND ol.variation_id = ? AND o.status = 'Open'`
              )
              .get(Number(alloc.orderLineId), varId) as
              | {
                  id: number;
                  qty_ordered: number;
                  qty_in_wo: number;
                  qty_ready: number;
                  qty_delivered: number;
                  qty_short_closed: number;
                  order_number: string;
                }
              | undefined;
            if (!ol) throw new Error('Selected order line is no longer available.');
            const unassigned = ol.qty_ordered - ol.qty_in_wo - ol.qty_ready - ol.qty_delivered - ol.qty_short_closed;
            if (q > unassigned) {
              const conflictErr = new Error(
                `${vRow.sku} in ${ol.order_number} only has ${unassigned} unassigned pieces left (another user may have just assigned it). Please refresh.`
              );
              (conflictErr as Error & { statusCode?: number }).statusCode = 409;
              throw conflictErr;
            }
            totalAllocatedFromClients += q;
          }

          if (totalAllocatedFromClients <= 0) {
            throw new Error(`No client quantity selected for ${vRow.sku}.`);
          }
          const avail = Math.max(0, vRow.on_hand - vRow.reserved);
          const fromStock = Math.min(avail, Math.max(0, Math.floor(Number(item.qtyFromStock) || 0)), totalAllocatedFromClients);
          item._verifiedTotal = totalAllocatedFromClients;
          item._verifiedFromStock = fromStock;
        }

        const woRes = db
          .prepare(
            `INSERT INTO work_orders (wo_number, manufacturer_id, expected_date, sent_date, status, revision, notes, below_moq_reason, created_by, created_at)
             VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`
          )
          .run(
            woNumber,
            mfg.id,
            resolvedExpectedDate,
            sentDate,
            status,
            String(notes || '').trim(),
            String(belowMoqReason || '').trim(),
            req.user!.displayName,
            createdAt
          );
        const woId = Number(woRes.lastInsertRowid);

        for (const item of items) {
          const varId = Number(item.variationId);
          const totalDemand = item._verifiedTotal as number;
          const fromStock = item._verifiedFromStock as number;
          const toManufacture = totalDemand - fromStock;
          const extraMoq = Math.max(0, Math.floor(Number(item.qtyExtraMoq) || 0));
          const toVendor = toManufacture + extraMoq;

          // Apply stock FIFO to client allocations first
          let stockLeft = fromStock;
          if (fromStock > 0) {
            db.prepare('UPDATE variations SET reserved = reserved + ? WHERE id = ?').run(fromStock, varId);
          }

          let woLineId = 0;
          if (toVendor > 0) {
            const wlRes = db
              .prepare(
                `INSERT INTO work_order_lines (wo_id, variation_id, qty_demand, qty_from_stock, qty_extra_moq, qty_to_vendor, notes)
                 VALUES (?, ?, ?, ?, ?, ?, ?)`
              )
              .run(woId, varId, toManufacture, fromStock, extraMoq, toVendor, String(item.notes || '').trim());
            woLineId = Number(wlRes.lastInsertRowid);
          }

          const allocs: Array<{ orderLineId: number; qty: number }> = item.clientAllocations;
          for (const alloc of allocs) {
            const q = Math.floor(Number(alloc.qty) || 0);
            if (q <= 0) continue;
            const takeStock = Math.min(stockLeft, q);
            stockLeft -= takeStock;
            const sendToWo = q - takeStock;
            if (takeStock > 0) {
              db.prepare('UPDATE order_lines SET qty_ready = qty_ready + ? WHERE id = ?').run(takeStock, Number(alloc.orderLineId));
            }
            if (sendToWo > 0 && woLineId > 0) {
              db.prepare('UPDATE order_lines SET qty_in_wo = qty_in_wo + ? WHERE id = ?').run(sendToWo, Number(alloc.orderLineId));
              db.prepare('INSERT INTO wo_client_links (wo_line_id, order_line_id, qty_linked) VALUES (?, ?, ?)').run(
                woLineId,
                Number(alloc.orderLineId),
                sendToWo
              );
            }
          }
        }

        // If 100% fulfilled from stock with zero vendor lines, mark WO Completed immediately
        const vendorSum = (
          db.prepare('SELECT COALESCE(SUM(qty_to_vendor), 0) as s FROM work_order_lines WHERE wo_id = ?').get(woId) as { s: number }
        ).s;
        if (vendorSum === 0) {
          db.prepare("UPDATE work_orders SET status = 'Completed' WHERE id = ?").run(woId);
        }

        logActivity(
          req.user!.username,
          req.user!.role,
          'Work Order Created',
          'WorkOrder',
          woNumber,
          `Assigned to ${mfg.name} (${status}), vendor pieces: ${vendorSum}.`
        );
        return { id: woId, woNumber, status };
      });

      res.json(result);
    } catch (err) {
      const code = (err as Error & { statusCode?: number }).statusCode || 400;
      sendError(res, code, err instanceof Error ? err.message : 'Failed to create work order');
    }
  });

  router.get('/work-orders', requireAuth, (req: AuthenticatedRequest, res) => {
    if (
      req.user!.role !== 'admin' &&
      !req.permissions?.assign_work_order &&
      !req.permissions?.receive_qc_distribute &&
      !req.permissions?.view_all_orders
    ) {
      sendError(res, 403, 'Permission denied.');
      return;
    }

    const showWeight = canViewWeight(req);
    const today = todayIso();

    const wos = db
      .prepare(
        `SELECT wo.*, m.name as manufacturer_name, m.moq_per_design
         FROM work_orders wo
         JOIN manufacturers m ON m.id = wo.manufacturer_id
         ORDER BY wo.id DESC`
      )
      .all() as Array<{
      id: number;
      wo_number: string;
      manufacturer_id: number;
      manufacturer_name: string;
      moq_per_design: number;
      expected_date: string;
      sent_date: string;
      status: string;
      revision: number;
      notes: string;
      below_moq_reason: string;
      created_by: string;
      created_at: string;
    }>;

    const woLines = db
      .prepare(
        `SELECT wol.*, v.sku, v.finish, v.size, v.karat, v.approx_weight, v.photo_url as var_photo,
                d.id as design_id, d.design_code, d.name as design_name, d.category, d.photos_json
         FROM work_order_lines wol
         JOIN variations v ON v.id = wol.variation_id
         JOIN designs d ON d.id = v.design_id
         ORDER BY wol.id ASC`
      )
      .all() as Array<{
      id: number;
      wo_id: number;
      variation_id: number;
      qty_demand: number;
      qty_from_stock: number;
      qty_extra_moq: number;
      qty_to_vendor: number;
      qty_received: number;
      qty_accepted: number;
      qty_rejected: number;
      qty_awaiting_qc: number;
      qty_undistributed: number;
      qty_short_closed: number;
      qty_wip?: number;
      wip_plan_date?: string;
      last_wip_date?: string;
      wip_stage?: string;
      notes: string;
      sku: string;
      finish: string;
      size: string;
      karat: string;
      approx_weight: number;
      var_photo: string;
      design_id: number;
      design_code: string;
      design_name: string;
      category: string;
      photos_json: string;
    }>;

    const receipts = db
      .prepare('SELECT * FROM wo_receipts ORDER BY id DESC')
      .all() as Array<{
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
    }>;

    const clientLinks = db
      .prepare(
        `SELECT wcl.wo_line_id, wcl.qty_linked, o.order_number, c.name as client_name
         FROM wo_client_links wcl
         JOIN order_lines ol ON ol.id = wcl.order_line_id
         JOIN orders o ON o.id = ol.order_id
         JOIN clients c ON c.id = o.client_id`
      )
      .all() as Array<{ wo_line_id: number; qty_linked: number; order_number: string; client_name: string }>;

    const result = wos.map((wo) => {
      const lines = woLines.filter((l) => l.wo_id === wo.id);
      let ordered = 0;
      let received = 0;
      let accepted = 0;
      let rejected = 0;
      let awaitingQc = 0;
      let pending = 0;
      let undistributed = 0;
      let wipTotal = 0;

      const mappedLines = lines.map((l) => {
        const photos: string[] = (() => {
          try {
            return JSON.parse(l.photos_json);
          } catch {
            return [];
          }
        })();
        const linePending = Math.max(0, l.qty_to_vendor - l.qty_accepted - l.qty_awaiting_qc - l.qty_short_closed);
        const lineWip = Math.max(0, Number(l.qty_wip) || 0);
        ordered += l.qty_to_vendor;
        received += l.qty_received;
        accepted += l.qty_accepted;
        rejected += l.qty_rejected;
        awaitingQc += l.qty_awaiting_qc;
        pending += linePending;
        undistributed += l.qty_undistributed;
        wipTotal += lineWip;

        return {
          id: l.id,
          woId: l.wo_id,
          variationId: l.variation_id,
          sku: l.sku,
          designId: l.design_id,
          designCode: l.design_code,
          designName: l.design_name,
          category: l.category || 'Jewelry',
          finish: l.finish,
          size: l.size,
          karat: l.karat,
          photoUrl: l.var_photo || photos[0] || '',
          qtyDemand: l.qty_demand,
          qtyFromStock: l.qty_from_stock,
          qtyExtraMoq: l.qty_extra_moq,
          qtyToVendor: l.qty_to_vendor,
          qtyReceived: l.qty_received,
          qtyAccepted: l.qty_accepted,
          qtyRejected: l.qty_rejected,
          qtyAwaitingQc: l.qty_awaiting_qc,
          qtyUndistributed: l.qty_undistributed,
          qtyShortClosed: l.qty_short_closed,
          qtyPending: linePending,
          qtyWip: lineWip,
          wipPlanDate: String(l.wip_plan_date || ''),
          lastWipDate: String(l.last_wip_date || ''),
          wipStage: String(l.wip_stage || ''),
          notes: l.notes,
          clients: clientLinks.filter((cl) => cl.wo_line_id === l.id),
          ...(showWeight ? { approxWeight: l.approx_weight } : {}),
        };
      });

      const assignDate = wo.sent_date || String(wo.created_at || '').slice(0, 10);
      const isLate = !['Completed', 'Cancelled', 'Draft'].includes(wo.status) && wo.expected_date < today && pending > 0;

      return {
        id: wo.id,
        woNumber: wo.wo_number,
        manufacturerId: wo.manufacturer_id,
        manufacturerName: wo.manufacturer_name,
        assignDate,
        expectedDate: wo.expected_date,
        sentDate: wo.sent_date,
        status: wo.status,
        revision: wo.revision,
        notes: wo.notes,
        belowMoqReason: wo.below_moq_reason,
        createdBy: wo.created_by,
        createdAt: wo.created_at,
        ordered,
        received,
        accepted,
        rejected,
        awaitingQc,
        pending,
        undistributed,
        wipTotal,
        isLate,
        lines: mappedLines,
        receipts: receipts.filter((r) => r.wo_id === wo.id),
      };
    });

    res.json({ workOrders: result });
  });

  router.post('/work-orders/:id/mark-sent', requirePermission('assign_work_order'), (req: AuthenticatedRequest, res) => {
    const id = Number(req.params.id);
    const wo = db.prepare('SELECT id, wo_number, status FROM work_orders WHERE id = ?').get(id) as
      | { id: number; wo_number: string; status: string }
      | undefined;
    if (!wo) {
      sendError(res, 404, 'Work Order not found.');
      return;
    }
    const today = todayIso();
    db.prepare("UPDATE work_orders SET status = 'Sent', sent_date = ? WHERE id = ?").run(today, id);
    logActivity(req.user!.username, req.user!.role, 'WO Marked Sent', 'WorkOrder', wo.wo_number, `Marked ${wo.wo_number} as Sent on ${today}.`);
    res.json({ ok: true, sentDate: today });
  });

  router.post('/work-orders/:id/status', requireAuth, (req: AuthenticatedRequest, res) => {
    const allowed =
      req.user?.role === 'admin' ||
      Boolean(req.permissions?.assign_work_order) ||
      Boolean(req.permissions?.receive_qc_distribute);
    if (!allowed) {
      sendError(res, 403, 'Permission denied.');
      return;
    }

    const id = Number(req.params.id);
    const { status, expectedDate, assignDate } = req.body || {};
    const wo = db.prepare('SELECT id, wo_number, status, expected_date, sent_date FROM work_orders WHERE id = ?').get(id) as
      | { id: number; wo_number: string; status: string; expected_date: string; sent_date: string }
      | undefined;
    if (!wo) {
      sendError(res, 404, 'Work Order not found.');
      return;
    }

    const allowedStatuses = ['Draft', 'Sent', 'In Progress', 'Partly Received', 'Completed'];
    const nextStatus = status && allowedStatuses.includes(String(status)) ? String(status) : wo.status;
    const isIso = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v.trim());
    const nextExpectedDate = isIso(expectedDate) ? expectedDate.trim() : wo.expected_date;
    let nextSentDate = isIso(assignDate) ? assignDate.trim() : wo.sent_date;
    if (nextStatus !== 'Draft' && !nextSentDate) {
      nextSentDate = todayIso();
    }

    db.prepare('UPDATE work_orders SET status = ?, expected_date = ?, sent_date = ? WHERE id = ?').run(
      nextStatus,
      nextExpectedDate,
      nextSentDate,
      id
    );

    const changes: string[] = [];
    if (nextStatus !== wo.status) changes.push(`Status: ${wo.status} -> ${nextStatus}`);
    if (nextSentDate !== wo.sent_date) changes.push(`Assigned date: ${wo.sent_date || '-'} -> ${nextSentDate}`);
    if (nextExpectedDate !== wo.expected_date) changes.push(`Expected date: ${wo.expected_date} -> ${nextExpectedDate}`);
    if (changes.length > 0) {
      logActivity(req.user!.username, req.user!.role, 'WO Updated', 'WorkOrder', wo.wo_number, changes.join('; '));
    }
    res.json({ ok: true, status: nextStatus, sentDate: nextSentDate, expectedDate: nextExpectedDate });
  });

  router.put('/work-orders/:id/wip', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const allowed =
        req.user?.role === 'admin' ||
        Boolean(req.permissions?.assign_work_order) ||
        Boolean(req.permissions?.receive_qc_distribute);
      if (!allowed) {
        sendError(res, 403, 'You do not have permission to update WIP or stages.');
        return;
      }

      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        sendError(res, 400, 'Invalid Work Order id.');
        return;
      }

      const { woStatus, assignDate, expectedDate, autoAdvance = true, lines } = req.body || {};
      const isIso = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v.trim());
      const today = todayIso();

      const updatedSummary = runInTransaction(() => {
        const wo = db.prepare('SELECT * FROM work_orders WHERE id = ?').get(id) as
          | { id: number; wo_number: string; status: string; expected_date: string; sent_date: string }
          | undefined;
        if (!wo) throw new Error('Work Order not found.');
        if (wo.status === 'Cancelled') throw new Error('Cannot update a cancelled Work Order.');

        let linesUpdated = 0;
        let hasActiveWipOrStage = false;

        if (Array.isArray(lines)) {
          for (const rawLine of lines) {
            const woLineId = Number(rawLine?.woLineId);
            if (!Number.isInteger(woLineId) || woLineId <= 0) continue;

            const existingLine = db
              .prepare('SELECT id, qty_to_vendor, qty_wip, wip_plan_date, last_wip_date, wip_stage, notes FROM work_order_lines WHERE id = ? AND wo_id = ?')
              .get(woLineId, id) as
              | {
                  id: number;
                  qty_to_vendor: number;
                  qty_wip: number;
                  wip_plan_date: string;
                  last_wip_date: string;
                  wip_stage: string;
                  notes: string;
                }
              | undefined;
            if (!existingLine) continue;

            const nextQtyWip =
              rawLine.qtyWip !== undefined ? Math.max(0, Math.floor(Number(rawLine.qtyWip) || 0)) : existingLine.qty_wip;
            const nextStage =
              rawLine.wipStage !== undefined ? String(rawLine.wipStage || '').trim().slice(0, 64) : existingLine.wip_stage;
            const nextPlanDate =
              rawLine.wipPlanDate !== undefined
                ? isIso(rawLine.wipPlanDate)
                  ? rawLine.wipPlanDate.trim()
                  : ''
                : existingLine.wip_plan_date;
            const nextNotes =
              rawLine.notes !== undefined ? String(rawLine.notes || '').trim().slice(0, 500) : existingLine.notes;

            if (nextQtyWip > 0 || (nextStage && nextStage !== 'Not Started')) {
              hasActiveWipOrStage = true;
            }

            const wipChanged =
              nextQtyWip !== existingLine.qty_wip ||
              nextStage !== existingLine.wip_stage ||
              nextPlanDate !== existingLine.wip_plan_date;
            const nextLastWipDate = wipChanged ? today : existingLine.last_wip_date;

            db.prepare(
              `UPDATE work_order_lines
               SET qty_wip = ?, wip_stage = ?, wip_plan_date = ?, last_wip_date = ?, notes = ?
               WHERE id = ? AND wo_id = ?`
            ).run(nextQtyWip, nextStage, nextPlanDate, nextLastWipDate, nextNotes, woLineId, id);

            if (wipChanged || nextNotes !== existingLine.notes) {
              linesUpdated += 1;
            }
          }
        }

        const allowedStatuses = ['Draft', 'Sent', 'In Progress', 'Partly Received', 'Completed'];
        let nextStatus = wo.status;
        if (typeof woStatus === 'string' && allowedStatuses.includes(woStatus)) {
          nextStatus = woStatus;
        } else if (autoAdvance && wo.status === 'Sent' && hasActiveWipOrStage) {
          nextStatus = 'In Progress';
        }

        const nextSentDate = isIso(assignDate) ? assignDate.trim() : wo.sent_date || (nextStatus !== 'Draft' ? today : '');
        const nextExpectedDate = isIso(expectedDate) ? expectedDate.trim() : wo.expected_date;

        db.prepare('UPDATE work_orders SET status = ?, sent_date = ?, expected_date = ? WHERE id = ?').run(
          nextStatus,
          nextSentDate,
          nextExpectedDate,
          id
        );

        logActivity(
          req.user!.username,
          req.user!.role,
          'Manual WIP / Stage Updated',
          'WorkOrder',
          wo.wo_number,
          `Updated ${linesUpdated} line(s); status: ${nextStatus}.`
        );

        return { woNumber: wo.wo_number, status: nextStatus, linesUpdated };
      });

      res.json({ ok: true, ...updatedSummary });
    } catch (err) {
      sendError(res, 400, err instanceof Error ? err.message : 'Failed to update WIP & stages.');
    }
  });

  router.delete('/work-orders/:id', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const isAdminUser = req.user!.role === 'admin';
      if (!isAdminUser && !req.permissions?.assign_work_order && !req.permissions?.cancel_short_close_order) {
        sendError(res, 403, 'You do not have permission to delete work orders.');
        return;
      }

      const woId = Number(req.params.id);
      const deleted = runInTransaction(() => {
        const wo = db.prepare('SELECT id, wo_number, status FROM work_orders WHERE id = ?').get(woId) as
          | { id: number; wo_number: string; status: string }
          | undefined;
        if (!wo) {
          const err = new Error('Work Order not found.');
          (err as Error & { statusCode?: number }).statusCode = 404;
          throw err;
        }

        const lines = db
          .prepare('SELECT id, qty_received, qty_accepted, qty_awaiting_qc FROM work_order_lines WHERE wo_id = ?')
          .all(woId) as Array<{ id: number; qty_received: number; qty_accepted: number; qty_awaiting_qc: number }>;

        if (lines.some((l) => l.qty_received > 0 || l.qty_accepted > 0 || l.qty_awaiting_qc > 0)) {
          throw new Error(`Cannot delete ${wo.wo_number} because goods have already been received against it.`);
        }

        const links = db
          .prepare(
            `SELECT wcl.order_line_id, wcl.qty_linked
             FROM wo_client_links wcl
             JOIN work_order_lines wol ON wol.id = wcl.wo_line_id
             WHERE wol.wo_id = ?`
          )
          .all(woId) as Array<{ order_line_id: number; qty_linked: number }>;

        for (const lk of links) {
          db.prepare('UPDATE order_lines SET qty_in_wo = MAX(0, qty_in_wo - ?) WHERE id = ?').run(
            lk.qty_linked,
            lk.order_line_id
          );
        }

        db.prepare('DELETE FROM wo_receipts WHERE wo_id = ?').run(woId);
        db.prepare('DELETE FROM work_order_lines WHERE wo_id = ?').run(woId);
        db.prepare('DELETE FROM work_orders WHERE id = ?').run(woId);

        logActivity(
          req.user!.username,
          req.user!.role,
          'Work Order Deleted',
          'WorkOrder',
          wo.wo_number,
          `Deleted work order ${wo.wo_number} and released linked order lines back to Unassigned.`
        );
        return { woNumber: wo.wo_number };
      });

      res.json({ ok: true, woNumber: deleted.woNumber });
    } catch (err) {
      const code = (err as Error & { statusCode?: number }).statusCode || 400;
      sendError(res, code, err instanceof Error ? err.message : 'Failed to delete work order');
    }
  });

  router.post('/work-orders/wip-pdf/preview', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const allowed =
        req.user?.role === 'admin' ||
        Boolean(req.permissions?.assign_work_order) ||
        Boolean(req.permissions?.receive_qc_distribute);
      if (!allowed) {
        sendError(res, 403, 'You do not have permission to upload vendor WIP reports.');
        return;
      }

      const rawInput = typeof req.body?.pdfBase64 === 'string' ? req.body.pdfBase64.trim() : '';
      const fileName = typeof req.body?.fileName === 'string' ? req.body.fileName.trim().slice(0, 180) : 'vendor-wip.pdf';
      if (!rawInput) {
        sendError(res, 400, 'Please select a PDF file to upload.');
        return;
      }

      const base64Body = rawInput.replace(/^data:application\/pdf;base64,/i, '').replace(/\s+/g, '');
      const pdfBuffer = Buffer.from(base64Body, 'base64');
      if (pdfBuffer.length === 0 || pdfBuffer.length > 15 * 1024 * 1024) {
        sendError(res, 400, 'Invalid or oversized PDF file (max 15 MB).');
        return;
      }

      const parsed = await parseVendorWipPdf(new Uint8Array(pdfBuffer));
      if (parsed.rows.length === 0) {
        sendError(res, 400, 'No table rows up to QTY were found in this PDF.');
        return;
      }

      const woLines = db
        .prepare(
          `SELECT wol.id as wo_line_id, wol.wo_id, wol.qty_to_vendor, wol.qty_accepted, wol.qty_awaiting_qc,
                  wo.wo_number, wo.status as wo_status, wo.expected_date, wo.sent_date,
                  m.name as manufacturer_name,
                  v.id as variation_id, v.sku, v.finish, v.size, v.karat,
                  d.id as design_id, d.design_code, d.name as design_name
           FROM work_order_lines wol
           JOIN work_orders wo ON wo.id = wol.wo_id
           JOIN manufacturers m ON m.id = wo.manufacturer_id
           JOIN variations v ON v.id = wol.variation_id
           JOIN designs d ON d.id = v.design_id
           ORDER BY wo.id ASC, wol.id ASC`
        )
        .all() as Array<{
        wo_line_id: number;
        wo_id: number;
        qty_to_vendor: number;
        qty_accepted: number;
        qty_awaiting_qc: number;
        wo_number: string;
        wo_status: string;
        expected_date: string;
        sent_date: string;
        manufacturer_name: string;
        variation_id: number;
        sku: string;
        finish: string;
        size: string;
        karat: string;
        design_id: number;
        design_code: string;
        design_name: string;
      }>;

      const catalogCodes = new Set(
        (db.prepare('SELECT UPPER(TRIM(design_code)) as code FROM designs').all() as Array<{ code: string }>).map(
          (c) => c.code
        )
      );

      // Index lines by uppercase design_code
      const sentByCode = new Map<string, typeof woLines>();
      const progressByCode = new Map<string, typeof woLines>();
      const draftByCode = new Map<string, typeof woLines>();
      const woTotalsMap = new Map<
        number,
        {
          woId: number;
          woNumber: string;
          manufacturerName: string;
          expectedDate: string;
          sentDate: string;
          status: string;
          totalWoLines: number;
          woOrderedQty: number;
        }
      >();

      for (const line of woLines) {
        const code = line.design_code.trim().toUpperCase();
        if (line.wo_status === 'Sent') {
          const arr = sentByCode.get(code) || [];
          arr.push(line);
          sentByCode.set(code, arr);
        } else if (line.wo_status === 'In Progress' || line.wo_status === 'Partly Received') {
          const arr = progressByCode.get(code) || [];
          arr.push(line);
          progressByCode.set(code, arr);
        } else if (line.wo_status === 'Draft') {
          const arr = draftByCode.get(code) || [];
          arr.push(line);
          draftByCode.set(code, arr);
        }

        const existingWo = woTotalsMap.get(line.wo_id);
        if (existingWo) {
          existingWo.totalWoLines += 1;
          existingWo.woOrderedQty += line.qty_to_vendor;
        } else {
          woTotalsMap.set(line.wo_id, {
            woId: line.wo_id,
            woNumber: line.wo_number,
            manufacturerName: line.manufacturer_name,
            expectedDate: line.expected_date,
            sentDate: line.sent_date,
            status: line.wo_status,
            totalWoLines: 1,
            woOrderedQty: line.qty_to_vendor,
          });
        }
      }

      const pickBestLine = (candidates: typeof woLines, pdfSize: string, pdfQty: number) => {
        let best: { line: (typeof woLines)[number]; score: number; note: string; qtyDiff: number } | null = null;
        for (const c of candidates) {
          const { score, note } = scoreSizeMatch(pdfSize, c.size, candidates.length);
          if (score <= 0) continue;
          const qtyDiff = Math.abs(c.qty_to_vendor - pdfQty);
          if (
            !best ||
            score > best.score ||
            (score === best.score && qtyDiff < best.qtyDiff)
          ) {
            best = { line: c, score, note, qtyDiff };
          }
        }
        return best;
      };

      const woAggMap = new Map<
        number,
        {
          woId: number;
          woNumber: string;
          manufacturerName: string;
          expectedDate: string;
          sentDate: string;
          status: string;
          matchedWoLineIds: Set<number>;
          totalWoLines: number;
          pdfMatchedQty: number;
          woOrderedQty: number;
          matchedModels: Set<string>;
        }
      >();

      let matchedSentRows = 0;
      let alreadyInProgressRows = 0;
      let draftWoRows = 0;
      let unmatchedCatalogRows = 0;
      let unknownModelRows = 0;

      const previewRows = parsed.rows.map((r, idx) => {
        const modelKey = r.modelNo.trim().toUpperCase();
        const sentCandidates = sentByCode.get(modelKey) || [];
        const sentMatch = pickBestLine(sentCandidates, r.size, r.qty);

        if (sentMatch) {
          matchedSentRows += 1;
          const m = sentMatch.line;
          const woTotals = woTotalsMap.get(m.wo_id)!;
          let agg = woAggMap.get(m.wo_id);
          if (!agg) {
            agg = {
              woId: m.wo_id,
              woNumber: woTotals.woNumber,
              manufacturerName: woTotals.manufacturerName,
              expectedDate: woTotals.expectedDate,
              sentDate: woTotals.sentDate,
              status: woTotals.status,
              matchedWoLineIds: new Set<number>(),
              totalWoLines: woTotals.totalWoLines,
              pdfMatchedQty: 0,
              woOrderedQty: woTotals.woOrderedQty,
              matchedModels: new Set<string>(),
            };
            woAggMap.set(m.wo_id, agg);
          }
          agg.matchedWoLineIds.add(m.wo_line_id);
          agg.pdfMatchedQty += r.qty;
          agg.matchedModels.add(`${m.design_code} (${m.size})`);

          return {
            rowIndex: idx + 1,
            srNo: r.srNo,
            planDate: r.planDate,
            modelNo: r.modelNo,
            pdfSize: r.size,
            pdfQty: r.qty,
            pageNumber: r.pageNumber,
            matchStatus: 'matched_sent' as const,
            matchLabel: 'Matched (Sent WO)',
            matchNote: sentMatch.note,
            woId: m.wo_id,
            woNumber: m.wo_number,
            woStatus: m.wo_status,
            woLineId: m.wo_line_id,
            woSku: m.sku,
            woSize: m.size,
            woFinish: m.finish,
            woQty: m.qty_to_vendor,
          };
        }

        const progressCandidates = progressByCode.get(modelKey) || [];
        const progressMatch = pickBestLine(progressCandidates, r.size, r.qty);
        if (progressMatch) {
          alreadyInProgressRows += 1;
          const m = progressMatch.line;
          return {
            rowIndex: idx + 1,
            srNo: r.srNo,
            planDate: r.planDate,
            modelNo: r.modelNo,
            pdfSize: r.size,
            pdfQty: r.qty,
            pageNumber: r.pageNumber,
            matchStatus: 'already_in_progress' as const,
            matchLabel: `Already ${m.wo_status}`,
            matchNote: progressMatch.note,
            woId: m.wo_id,
            woNumber: m.wo_number,
            woStatus: m.wo_status,
            woLineId: m.wo_line_id,
            woSku: m.sku,
            woSize: m.size,
            woFinish: m.finish,
            woQty: m.qty_to_vendor,
          };
        }

        const draftCandidates = draftByCode.get(modelKey) || [];
        const draftMatch = pickBestLine(draftCandidates, r.size, r.qty);
        if (draftMatch) {
          draftWoRows += 1;
          const m = draftMatch.line;
          return {
            rowIndex: idx + 1,
            srNo: r.srNo,
            planDate: r.planDate,
            modelNo: r.modelNo,
            pdfSize: r.size,
            pdfQty: r.qty,
            pageNumber: r.pageNumber,
            matchStatus: 'draft_wo' as const,
            matchLabel: 'Draft WO (Mark Sent first)',
            matchNote: draftMatch.note,
            woId: m.wo_id,
            woNumber: m.wo_number,
            woStatus: m.wo_status,
            woLineId: m.wo_line_id,
            woSku: m.sku,
            woSize: m.size,
            woFinish: m.finish,
            woQty: m.qty_to_vendor,
          };
        }

        if (catalogCodes.has(modelKey)) {
          unmatchedCatalogRows += 1;
          return {
            rowIndex: idx + 1,
            srNo: r.srNo,
            planDate: r.planDate,
            modelNo: r.modelNo,
            pdfSize: r.size,
            pdfQty: r.qty,
            pageNumber: r.pageNumber,
            matchStatus: 'in_catalog_no_wo' as const,
            matchLabel: 'In Catalog (No Sent WO)',
            matchNote: 'Design exists in catalog, but no open Sent Work Order matched this size',
            woId: null,
            woNumber: '',
            woStatus: '',
            woLineId: null,
            woSku: '',
            woSize: '',
            woFinish: '',
            woQty: 0,
          };
        }

        unknownModelRows += 1;
        return {
          rowIndex: idx + 1,
          srNo: r.srNo,
          planDate: r.planDate,
          modelNo: r.modelNo,
          pdfSize: r.size,
          pdfQty: r.qty,
          pageNumber: r.pageNumber,
          matchStatus: 'not_in_catalog' as const,
          matchLabel: 'Not in Catalog',
          matchNote: 'Model code not found in Gosi catalog',
          woId: null,
          woNumber: '',
          woStatus: '',
          woLineId: null,
          woSku: '',
          woSize: '',
          woFinish: '',
          woQty: 0,
        };
      });

      const matchedWorkOrders = Array.from(woAggMap.values()).map((agg) => ({
        woId: agg.woId,
        woNumber: agg.woNumber,
        manufacturerName: agg.manufacturerName,
        expectedDate: agg.expectedDate,
        sentDate: agg.sentDate,
        status: agg.status,
        matchedLinesCount: agg.matchedWoLineIds.size,
        totalWoLines: agg.totalWoLines,
        pdfMatchedQty: agg.pdfMatchedQty,
        woOrderedQty: agg.woOrderedQty,
        matchedModels: Array.from(agg.matchedModels),
      }));

      res.json({
        fileName,
        totalPages: parsed.totalPages,
        summary: {
          totalPdfRows: parsed.rows.length,
          totalPdfQty: parsed.rows.reduce((sum, r) => sum + r.qty, 0),
          matchedSentRows,
          matchedSentWosCount: matchedWorkOrders.length,
          alreadyInProgressRows,
          draftWoRows,
          unmatchedCatalogRows,
          unknownModelRows,
        },
        matchedWorkOrders,
        rows: previewRows,
      });
    } catch (err) {
      sendError(res, 400, err instanceof Error ? err.message : 'Failed to parse vendor WIP PDF.');
    }
  });

  router.post('/work-orders/wip-pdf/confirm', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const allowed =
        req.user?.role === 'admin' ||
        Boolean(req.permissions?.assign_work_order) ||
        Boolean(req.permissions?.receive_qc_distribute);
      if (!allowed) {
        sendError(res, 403, 'You do not have permission to update work order stages.');
        return;
      }

      const woIdsRaw: unknown[] = Array.isArray(req.body?.woIds) ? req.body.woIds : [];
      const woIds: number[] = Array.from(
        new Set<number>(woIdsRaw.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0))
      );
      if (woIds.length === 0) {
        sendError(res, 400, 'Select at least one matched Sent Work Order to update.');
        return;
      }

      const fileName = typeof req.body?.fileName === 'string' ? req.body.fileName.trim().slice(0, 180) : 'Vendor WIP PDF';

      const updatedWoNumbers = runInTransaction(() => {
        const updated: string[] = [];
        for (const woId of woIds) {
          const wo = db.prepare('SELECT id, wo_number, status FROM work_orders WHERE id = ?').get(woId) as
            | { id: number; wo_number: string; status: string }
            | undefined;
          if (!wo || wo.status !== 'Sent') continue;

          db.prepare("UPDATE work_orders SET status = 'In Progress' WHERE id = ? AND status = 'Sent'").run(wo.id);
          logActivity(
            req.user!.username,
            req.user!.role,
            'WO WIP Confirmed',
            'WorkOrder',
            wo.wo_number,
            `Vendor WIP PDF (${fileName}) confirmed batch production; status updated Sent -> In Progress.`
          );
          updated.push(wo.wo_number);
        }
        return updated;
      });

      res.json({
        ok: true,
        updatedCount: updatedWoNumbers.length,
        updatedWoNumbers,
      });
    } catch (err) {
      sendError(res, 400, err instanceof Error ? err.message : 'Failed to confirm work order updates.');
    }
  });

  router.put('/work-orders/:id/revise', requirePermission('assign_work_order'), (req: AuthenticatedRequest, res) => {
    try {
      const id = Number(req.params.id);
      const { expectedDate, notes, lineUpdates } = req.body || {};
      runInTransaction(() => {
        const wo = db.prepare('SELECT * FROM work_orders WHERE id = ?').get(id) as
          | { id: number; wo_number: string; status: string; revision: number; expected_date: string; notes: string }
          | undefined;
        if (!wo || wo.status === 'Completed' || wo.status === 'Cancelled') {
          throw new Error('Cannot revise a completed or cancelled work order.');
        }

        const isSentOrBeyond = wo.status !== 'Draft';
        const nextRev = isSentOrBeyond ? wo.revision + 1 : wo.revision;

        db.prepare('UPDATE work_orders SET expected_date = ?, notes = ?, revision = ? WHERE id = ?').run(
          String(expectedDate || wo.expected_date),
          String(notes ?? wo.notes).trim(),
          nextRev,
          id
        );

        if (Array.isArray(lineUpdates)) {
          for (const upd of lineUpdates) {
            const line = db.prepare('SELECT * FROM work_order_lines WHERE id = ? AND wo_id = ?').get(Number(upd.woLineId), id) as
              | { id: number; qty_accepted: number; qty_awaiting_qc: number; qty_to_vendor: number; qty_demand: number }
              | undefined;
            if (!line) continue;
            const minQty = line.qty_accepted + line.qty_awaiting_qc;
            const newQty = Math.floor(Number(upd.qtyToVendor));
            if (newQty < minQty) {
              throw new Error(`Cannot reduce quantity below already received (${minQty} pcs).`);
            }
            const extra = Math.max(0, newQty - line.qty_demand);
            db.prepare('UPDATE work_order_lines SET qty_to_vendor = ?, qty_extra_moq = ?, notes = ? WHERE id = ?').run(
              newQty,
              extra,
              String(upd.notes ?? '').trim(),
              line.id
            );
          }
        }

        logActivity(
          req.user!.username,
          req.user!.role,
          isSentOrBeyond ? 'WO Revised' : 'Draft WO Edited',
          'WorkOrder',
          wo.wo_number,
          isSentOrBeyond ? `Created Revision ${nextRev}.` : 'Updated draft work order.'
        );
      });

      res.json({ ok: true });
    } catch (err) {
      sendError(res, 400, err instanceof Error ? err.message : 'Revise failed');
    }
  });

  router.get('/work-orders/:id/export/excel', requireAuth, async (req, res) => {
    const id = Number(req.params.id);
    const wo = db
      .prepare(
        `SELECT wo.*, m.name as manufacturer_name FROM work_orders wo
         JOIN manufacturers m ON m.id = wo.manufacturer_id WHERE wo.id = ?`
      )
      .get(id) as
      | { id: number; wo_number: string; manufacturer_name: string; expected_date: string; sent_date: string; revision: number; notes: string }
      | undefined;
    if (!wo) {
      sendError(res, 404, 'Work Order not found.');
      return;
    }

    const lines = db
      .prepare(
        `SELECT wol.qty_to_vendor, wol.notes, v.finish, v.size, v.karat, d.design_code, d.name as design_name
         FROM work_order_lines wol
         JOIN variations v ON v.id = wol.variation_id
         JOIN designs d ON d.id = v.design_id
         WHERE wol.wo_id = ? ORDER BY wol.id ASC`
      )
      .all(id) as Array<{
      qty_to_vendor: number;
      notes: string;
      finish: string;
      size: string;
      karat: string;
      design_code: string;
      design_name: string;
    }>;

    const hasKarat = lines.some((l) => l.karat.trim() !== '');
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet(wo.wo_number);
    ws.addRow(['Gosi Jewels - Work Order', wo.wo_number, wo.revision > 1 ? `REVISED (Rev ${wo.revision})` : '']);
    ws.addRow(['Manufacturer', wo.manufacturer_name, 'Expected Delivery', wo.expected_date]);
    ws.addRow(['Total Pieces', lines.reduce((a, b) => a + b.qty_to_vendor, 0)]);
    ws.addRow([]);
    ws.addRow(
      hasKarat
        ? ['Sr', 'Design ID', 'Design Name', 'Karat', 'Finish', 'Size', 'Quantity', 'Notes']
        : ['Sr', 'Design ID', 'Design Name', 'Finish', 'Size', 'Quantity', 'Notes']
    );
    lines.forEach((l, idx) => {
      ws.addRow(
        hasKarat
          ? [idx + 1, l.design_code, l.design_name, l.karat, l.finish, l.size, l.qty_to_vendor, l.notes]
          : [idx + 1, l.design_code, l.design_name, l.finish, l.size, l.qty_to_vendor, l.notes]
      );
    });
    ws.addRow(
      hasKarat
        ? ['', '', 'Total Pieces', '', '', '', lines.reduce((a, b) => a + b.qty_to_vendor, 0), '']
        : ['', '', 'Total Pieces', '', '', lines.reduce((a, b) => a + b.qty_to_vendor, 0), '']
    );
    if (wo.notes) {
      ws.addRow([]);
      ws.addRow(['Notes to manufacturer', wo.notes]);
    }

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${wo.wo_number}.xlsx"`);
    await wb.xlsx.write(res);
    res.end();
  });

  // ---------------- RECEIVE & QC (STEP 7) ----------------
  router.post('/work-orders/:id/receive', requirePermission('receive_qc_distribute'), (req: AuthenticatedRequest, res) => {
    try {
      const woId = Number(req.params.id);
      const { receiptDate, challanNo, qcDoneNow, items } = req.body || {};
      if (!Array.isArray(items) || items.length === 0) {
        sendError(res, 400, 'Enter at least one received quantity.');
        return;
      }

      const result = runInTransaction(() => {
        const wo = db.prepare('SELECT id, wo_number, status FROM work_orders WHERE id = ?').get(woId) as
          | { id: number; wo_number: string; status: string }
          | undefined;
        if (!wo || wo.status === 'Completed' || wo.status === 'Cancelled') {
          throw new Error('Work Order is not open for receiving.');
        }

        const rDate = String(receiptDate || todayIso());
        const challan = String(challanNo || '').trim();
        const now = new Date().toISOString();
        const acceptedVariations: Array<{ variationId: number; qtyAccepted: number }> = [];

        let anyEntered = false;
        for (const item of items) {
          const rec = Math.max(0, Math.floor(Number(item.qtyReceived) || 0));
          if (rec === 0) continue;
          anyEntered = true;

          const wl = db.prepare('SELECT * FROM work_order_lines WHERE id = ? AND wo_id = ?').get(Number(item.woLineId), woId) as
            | {
                id: number;
                variation_id: number;
                qty_to_vendor: number;
                qty_accepted: number;
                qty_awaiting_qc: number;
                qty_short_closed: number;
              }
            | undefined;
          if (!wl) throw new Error('Work order line not found.');
          const pending = Math.max(0, wl.qty_to_vendor - wl.qty_accepted - wl.qty_awaiting_qc - wl.qty_short_closed);
          if (rec > pending) {
            throw new Error(`Received (${rec}) cannot exceed Pending (${pending}).`);
          }

          if (qcDoneNow !== false) {
            const acc = Math.max(0, Math.floor(Number(item.qtyAccepted) || 0));
            const rej = Math.max(0, Math.floor(Number(item.qtyRejected) || 0));
            if (acc + rej !== rec) {
              throw new Error(`Accepted (${acc}) + Rejected (${rej}) must equal Received (${rec}).`);
            }
            if (rej > 0 && !String(item.rejectReason || '').trim()) {
              throw new Error('Please select a rejection reason for rejected pieces.');
            }
            db.prepare(
              `INSERT INTO wo_receipts (wo_id, wo_line_id, variation_id, receipt_date, challan_no, qty_received, qty_accepted, qty_rejected, reject_reason, qc_status, received_by, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'Completed', ?, ?)`
            ).run(woId, wl.id, wl.variation_id, rDate, challan, rec, acc, rej, String(item.rejectReason || '').trim(), req.user!.displayName, now);

            db.prepare(
              `UPDATE work_order_lines
               SET qty_received = qty_received + ?, qty_accepted = qty_accepted + ?, qty_rejected = qty_rejected + ?, qty_undistributed = qty_undistributed + ?
               WHERE id = ?`
            ).run(rec, acc, rej, acc, wl.id);

            if (acc > 0) {
              db.prepare('UPDATE variations SET on_hand = on_hand + ? WHERE id = ?').run(acc, wl.variation_id);
              acceptedVariations.push({ variationId: wl.variation_id, qtyAccepted: acc });
            }
          } else {
            // Awaiting QC
            db.prepare(
              `INSERT INTO wo_receipts (wo_id, wo_line_id, variation_id, receipt_date, challan_no, qty_received, qty_accepted, qty_rejected, reject_reason, qc_status, received_by, created_at)
               VALUES (?, ?, ?, ?, ?, ?, 0, 0, '', 'Awaiting QC', ?, ?)`
            ).run(woId, wl.id, wl.variation_id, rDate, challan, rec, req.user!.displayName, now);

            db.prepare(
              `UPDATE work_order_lines SET qty_received = qty_received + ?, qty_awaiting_qc = qty_awaiting_qc + ? WHERE id = ?`
            ).run(rec, rec, wl.id);
          }
        }

        if (!anyEntered) throw new Error('Enter received quantity for at least one design.');

        // Recalculate WO status
        const allPending = (
          db
            .prepare(
              `SELECT COALESCE(SUM(MAX(0, qty_to_vendor - qty_accepted - qty_awaiting_qc - qty_short_closed)), 0) as p,
                      COALESCE(SUM(qty_awaiting_qc), 0) as q
               FROM work_order_lines WHERE wo_id = ?`
            )
            .get(woId) as { p: number; q: number }
        );
        const nextWoStatus = allPending.p === 0 && allPending.q === 0 ? 'Completed' : 'Partly Received';
        db.prepare('UPDATE work_orders SET status = ? WHERE id = ?').run(nextWoStatus, woId);

        logActivity(
          req.user!.username,
          req.user!.role,
          qcDoneNow !== false ? 'Goods Received & QC' : 'Goods Received (Awaiting QC)',
          'WorkOrder',
          wo.wo_number,
          `Receipt logged (Challan: ${challan || 'N/A'}). Status: ${nextWoStatus}.`
        );

        return { ok: true, acceptedVariations, woStatus: nextWoStatus };
      });

      res.json(result);
    } catch (err) {
      sendError(res, 400, err instanceof Error ? err.message : 'Failed to receive goods');
    }
  });

  router.post('/work-orders/receipts/:receiptId/complete-qc', requirePermission('receive_qc_distribute'), (req: AuthenticatedRequest, res) => {
    try {
      const receiptId = Number(req.params.receiptId);
      const { qtyAccepted, qtyRejected, rejectReason } = req.body || {};

      const result = runInTransaction(() => {
        const rec = db.prepare('SELECT * FROM wo_receipts WHERE id = ?').get(receiptId) as
          | { id: number; wo_id: number; wo_line_id: number; variation_id: number; qty_received: number; qc_status: string }
          | undefined;
        if (!rec || rec.qc_status !== 'Awaiting QC') {
          throw new Error('Receipt is not awaiting QC.');
        }
        const acc = Math.max(0, Math.floor(Number(qtyAccepted) || 0));
        const rej = Math.max(0, Math.floor(Number(qtyRejected) || 0));
        if (acc + rej !== rec.qty_received) {
          throw new Error(`Accepted + Rejected must equal ${rec.qty_received}.`);
        }
        if (rej > 0 && !String(rejectReason || '').trim()) {
          throw new Error('Rejection reason is required.');
        }

        db.prepare(
          "UPDATE wo_receipts SET qty_accepted = ?, qty_rejected = ?, reject_reason = ?, qc_status = 'Completed' WHERE id = ?"
        ).run(acc, rej, String(rejectReason || '').trim(), receiptId);

        db.prepare(
          `UPDATE work_order_lines
           SET qty_awaiting_qc = MAX(0, qty_awaiting_qc - ?),
               qty_accepted = qty_accepted + ?,
               qty_rejected = qty_rejected + ?,
               qty_undistributed = qty_undistributed + ?
           WHERE id = ?`
        ).run(rec.qty_received, acc, rej, acc, rec.wo_line_id);

        if (acc > 0) {
          db.prepare('UPDATE variations SET on_hand = on_hand + ? WHERE id = ?').run(acc, rec.variation_id);
        }

        const wo = db.prepare('SELECT wo_number FROM work_orders WHERE id = ?').get(rec.wo_id) as { wo_number: string };
        const rem = db
          .prepare(
            `SELECT COALESCE(SUM(MAX(0, qty_to_vendor - qty_accepted - qty_awaiting_qc - qty_short_closed)), 0) as p,
                    COALESCE(SUM(qty_awaiting_qc), 0) as q
             FROM work_order_lines WHERE wo_id = ?`
          )
          .get(rec.wo_id) as { p: number; q: number };
        if (rem.p === 0 && rem.q === 0) {
          db.prepare("UPDATE work_orders SET status = 'Completed' WHERE id = ?").run(rec.wo_id);
        }

        logActivity(
          req.user!.username,
          req.user!.role,
          'Pending QC Completed',
          'WorkOrder',
          wo.wo_number,
          `QC completed for ${rec.qty_received} pcs: ${acc} Accepted, ${rej} Rejected.`
        );
        return { variationId: rec.variation_id, qtyAccepted: acc };
      });

      res.json(result);
    } catch (err) {
      sendError(res, 400, err instanceof Error ? err.message : 'QC completion failed');
    }
  });

  router.post('/work-orders/:id/short-close', requirePermission('cancel_short_close_order'), (req: AuthenticatedRequest, res) => {
    try {
      const woId = Number(req.params.id);
      const { woLineId, reason } = req.body || {};
      const cleanReason = String(reason || '').trim();
      if (!cleanReason) {
        sendError(res, 400, 'Short-close reason is required.');
        return;
      }

      runInTransaction(() => {
        const wl = db.prepare('SELECT * FROM work_order_lines WHERE id = ? AND wo_id = ?').get(Number(woLineId), woId) as
          | {
              id: number;
              qty_to_vendor: number;
              qty_accepted: number;
              qty_awaiting_qc: number;
              qty_short_closed: number;
            }
          | undefined;
        if (!wl) throw new Error('Work order line not found.');
        const pending = Math.max(0, wl.qty_to_vendor - wl.qty_accepted - wl.qty_awaiting_qc - wl.qty_short_closed);
        if (pending <= 0) throw new Error('No pending quantity to short-close.');

        db.prepare('UPDATE work_order_lines SET qty_short_closed = qty_short_closed + ? WHERE id = ?').run(pending, wl.id);

        // Also short-close linked client order lines proportionally (only qty_in_wo still remaining)
        let remToShortClose = pending;
        const links = db
          .prepare(
            `SELECT ol.id, ol.order_id, ol.qty_in_wo
             FROM wo_client_links wcl
             JOIN order_lines ol ON ol.id = wcl.order_line_id
             WHERE wcl.wo_line_id = ? AND ol.qty_in_wo > 0`
          )
          .all(wl.id) as Array<{ id: number; order_id: number; qty_in_wo: number }>;

        for (const lk of links) {
          if (remToShortClose <= 0) break;
          const sc = Math.min(lk.qty_in_wo, remToShortClose);
          db.prepare('UPDATE order_lines SET qty_in_wo = qty_in_wo - ?, qty_short_closed = qty_short_closed + ? WHERE id = ?').run(sc, sc, lk.id);
          remToShortClose -= sc;

          // Auto-complete order if nothing left open
          const left = (
            db
              .prepare(
                'SELECT COALESCE(SUM(MAX(0, qty_ordered - qty_delivered - qty_short_closed)), 0) as rem FROM order_lines WHERE order_id = ?'
              )
              .get(lk.order_id) as { rem: number }
          ).rem;
          if (left === 0) {
            db.prepare("UPDATE orders SET status = 'Completed' WHERE id = ?").run(lk.order_id);
          }
        }

        const remWo = (
          db
            .prepare(
              `SELECT COALESCE(SUM(MAX(0, qty_to_vendor - qty_accepted - qty_awaiting_qc - qty_short_closed)), 0) as p,
                      COALESCE(SUM(qty_awaiting_qc), 0) as q
               FROM work_order_lines WHERE wo_id = ?`
            )
            .get(woId) as { p: number; q: number }
        );
        if (remWo.p === 0 && remWo.q === 0) {
          db.prepare("UPDATE work_orders SET status = 'Completed' WHERE id = ?").run(woId);
        }

        const wo = db.prepare('SELECT wo_number FROM work_orders WHERE id = ?').get(woId) as { wo_number: string };
        logActivity(
          req.user!.username,
          req.user!.role,
          'WO Line Short-Closed',
          'WorkOrder',
          wo.wo_number,
          `Short-closed ${pending} pending pcs. Reason: ${cleanReason}`
        );
      });

      res.json({ ok: true });
    } catch (err) {
      sendError(res, 400, err instanceof Error ? err.message : 'Short-close failed');
    }
  });

  // ---------------- DISTRIBUTION (STEP 8) ----------------
  router.get('/distribution/context/:variationId', requirePermission('receive_qc_distribute'), (req, res) => {
    const varId = Number(req.params.variationId);
    const woIdFilter = req.query.woId ? Number(req.query.woId) : null;

    const variation = db
      .prepare(
        `SELECT v.id, v.sku, v.finish, v.size, v.karat, v.on_hand, v.reserved, v.photo_url as var_photo,
                d.design_code, d.name as design_name, d.photos_json
         FROM variations v JOIN designs d ON d.id = v.design_id WHERE v.id = ?`
      )
      .get(varId) as
      | {
          id: number;
          sku: string;
          finish: string;
          size: string;
          karat: string;
          on_hand: number;
          reserved: number;
          var_photo: string;
          design_code: string;
          design_name: string;
          photos_json: string;
        }
      | undefined;
    if (!variation) {
      sendError(res, 404, 'Variation not found.');
      return;
    }

    const photos: string[] = (() => {
      try {
        return JSON.parse(variation.photos_json);
      } catch {
        return [];
      }
    })();
    const available = Math.max(0, variation.on_hand - variation.reserved);

    // Open client lines for this SKU sorted by earliest delivery date, then earliest order
    const openLines = db
      .prepare(
        `SELECT ol.id as order_line_id, ol.order_id, o.order_number, o.delivery_date, o.created_at as order_created_at,
                c.id as client_id, c.name as client_name,
                ol.qty_ordered, ol.qty_in_wo, ol.qty_ready, ol.qty_delivered, ol.qty_short_closed
         FROM order_lines ol
         JOIN orders o ON o.id = ol.order_id
         JOIN clients c ON c.id = o.client_id
         WHERE ol.variation_id = ? AND o.status = 'Open'
         ORDER BY o.delivery_date ASC, o.id ASC`
      )
      .all(varId) as Array<{
      order_line_id: number;
      order_id: number;
      order_number: string;
      delivery_date: string;
      order_created_at: string;
      client_id: number;
      client_name: string;
      qty_ordered: number;
      qty_in_wo: number;
      qty_ready: number;
      qty_delivered: number;
      qty_short_closed: number;
    }>;

    // Which order_lines are linked to the specified WO (if any)
    const linkedSet = new Set<number>();
    if (woIdFilter) {
      const links = db
        .prepare(
          `SELECT wcl.order_line_id FROM wo_client_links wcl
           JOIN work_order_lines wol ON wol.id = wcl.wo_line_id
           WHERE wol.wo_id = ? AND wol.variation_id = ?`
        )
        .all(woIdFilter, varId) as Array<{ order_line_id: number }>;
      for (const l of links) linkedSet.add(l.order_line_id);
    }

    // Calculate auto suggestion FIFO over open pending demand
    let pool = available;
    const candidates = openLines
      .map((l) => {
        const wanted = Math.max(0, l.qty_ordered - l.qty_ready - l.qty_delivered - l.qty_short_closed);
        const isLinked = woIdFilter ? linkedSet.has(l.order_line_id) : true;
        return {
          orderLineId: l.order_line_id,
          orderNumber: l.order_number,
          clientId: l.client_id,
          clientName: l.client_name,
          deliveryDate: l.delivery_date,
          qtyOrdered: l.qty_ordered,
          qtyReady: l.qty_ready,
          qtyDelivered: l.qty_delivered,
          wanted,
          isLinkedToWo: isLinked,
          autoSuggestion: 0,
        };
      })
      .filter((c) => c.wanted > 0 || c.qtyReady > 0);

    // Prioritize linked lines first if woIdFilter is present, else all by FIFO
    for (const c of candidates) {
      if (woIdFilter && !c.isLinkedToWo) continue;
      if (pool <= 0 || c.wanted <= 0) continue;
      const give = Math.min(pool, c.wanted);
      c.autoSuggestion = give;
      pool -= give;
    }

    res.json({
      variation: {
        id: variation.id,
        sku: variation.sku,
        designCode: variation.design_code,
        designName: variation.design_name,
        finish: variation.finish,
        size: variation.size,
        karat: variation.karat,
        photoUrl: variation.var_photo || photos[0] || '',
        onHand: variation.on_hand,
        reserved: variation.reserved,
        available,
      },
      candidates,
    });
  });

  router.post('/distribution/apply', requirePermission('receive_qc_distribute'), (req: AuthenticatedRequest, res) => {
    try {
      const { variationId, woId, allocations } = req.body || {};
      if (!variationId || !Array.isArray(allocations)) {
        sendError(res, 400, 'Variation and allocations are required.');
        return;
      }

      runInTransaction(() => {
        const vRow = db.prepare('SELECT id, sku, on_hand, reserved FROM variations WHERE id = ?').get(Number(variationId)) as
          | { id: number; sku: string; on_hand: number; reserved: number }
          | undefined;
        if (!vRow) throw new Error('Variation not found.');
        const avail = Math.max(0, vRow.on_hand - vRow.reserved);

        let totalGive = 0;
        const summaryParts: string[] = [];

        for (const a of allocations) {
          const give = Math.max(0, Math.floor(Number(a.giveQty) || 0));
          if (give === 0) continue;
          totalGive += give;
          if (totalGive > avail) {
            throw new Error(`Total distributed (${totalGive}) exceeds available stock (${avail}).`);
          }

          const ol = db
            .prepare(
              `SELECT ol.*, o.order_number, c.name as client_name
               FROM order_lines ol
               JOIN orders o ON o.id = ol.order_id
               JOIN clients c ON c.id = o.client_id
               WHERE ol.id = ? AND ol.variation_id = ? AND o.status = 'Open'`
            )
            .get(Number(a.orderLineId), vRow.id) as
            | {
                id: number;
                qty_ordered: number;
                qty_in_wo: number;
                qty_ready: number;
                qty_delivered: number;
                qty_short_closed: number;
                order_number: string;
                client_name: string;
              }
            | undefined;
          if (!ol) throw new Error('Order line not found.');
          const maxNeeded = Math.max(0, ol.qty_ordered - ol.qty_ready - ol.qty_delivered - ol.qty_short_closed);
          if (give > maxNeeded) {
            throw new Error(`Cannot give ${give} pcs to ${ol.client_name}; only ${maxNeeded} pcs needed.`);
          }

          const reduceWo = Math.min(ol.qty_in_wo, give);
          db.prepare('UPDATE order_lines SET qty_in_wo = qty_in_wo - ?, qty_ready = qty_ready + ? WHERE id = ?').run(
            reduceWo,
            give,
            ol.id
          );
          summaryParts.push(`${ol.client_name} (${ol.order_number}): ${give}`);
        }

        if (totalGive > 0) {
          db.prepare('UPDATE variations SET reserved = reserved + ? WHERE id = ?').run(totalGive, vRow.id);
        }
        if (woId) {
          db.prepare('UPDATE work_order_lines SET qty_undistributed = 0 WHERE wo_id = ? AND variation_id = ?').run(Number(woId), vRow.id);
        }

        logActivity(
          req.user!.username,
          req.user!.role,
          'Stock Distributed',
          'Inventory',
          vRow.sku,
          summaryParts.length > 0 ? `Distributed ${totalGive} pcs: ${summaryParts.join(', ')}` : 'Kept accepted pieces in Free Stock.'
        );
      });

      res.json({ ok: true });
    } catch (err) {
      sendError(res, 400, err instanceof Error ? err.message : 'Distribution failed');
    }
  });

  router.post('/distribution/shift', requirePermission('receive_qc_distribute'), (req: AuthenticatedRequest, res) => {
    try {
      const { variationId, fromOrderLineId, toOrderLineId, qty } = req.body || {};
      const shiftQty = Math.floor(Number(qty) || 0);
      if (!variationId || !fromOrderLineId || shiftQty <= 0) {
        sendError(res, 400, 'Source line and positive quantity are required.');
        return;
      }

      runInTransaction(() => {
        const fromLine = db
          .prepare(
            `SELECT ol.*, o.order_number, c.name as client_name, v.sku
             FROM order_lines ol
             JOIN orders o ON o.id = ol.order_id
             JOIN clients c ON c.id = o.client_id
             JOIN variations v ON v.id = ol.variation_id
             WHERE ol.id = ? AND ol.variation_id = ?`
          )
          .get(Number(fromOrderLineId), Number(variationId)) as
          | { id: number; qty_ready: number; order_number: string; client_name: string; sku: string }
          | undefined;
        if (!fromLine || shiftQty > fromLine.qty_ready) {
          throw new Error('Cannot shift more than currently ready undelivered pieces.');
        }

        db.prepare('UPDATE order_lines SET qty_ready = qty_ready - ?, qty_in_wo = qty_in_wo + ? WHERE id = ?').run(
          shiftQty,
          shiftQty,
          fromLine.id
        );

        if (toOrderLineId) {
          const toLine = db
            .prepare(
              `SELECT ol.*, o.order_number, c.name as client_name
               FROM order_lines ol JOIN orders o ON o.id = ol.order_id JOIN clients c ON c.id = o.client_id
               WHERE ol.id = ? AND ol.variation_id = ? AND o.status = 'Open'`
            )
            .get(Number(toOrderLineId), Number(variationId)) as
            | {
                id: number;
                qty_ordered: number;
                qty_in_wo: number;
                qty_ready: number;
                qty_delivered: number;
                qty_short_closed: number;
                order_number: string;
                client_name: string;
              }
            | undefined;
          if (!toLine) throw new Error('Target client line not found.');
          const maxNeed = Math.max(0, toLine.qty_ordered - toLine.qty_ready - toLine.qty_delivered - toLine.qty_short_closed);
          if (shiftQty > maxNeed) {
            throw new Error(`Target client ${toLine.client_name} only needs ${maxNeed} more pieces.`);
          }
          const decWo = Math.min(toLine.qty_in_wo, shiftQty);
          db.prepare('UPDATE order_lines SET qty_in_wo = qty_in_wo - ?, qty_ready = qty_ready + ? WHERE id = ?').run(
            decWo,
            shiftQty,
            toLine.id
          );
          logActivity(
            req.user!.username,
            req.user!.role,
            'Distribution Changed',
            'Inventory',
            fromLine.sku,
            `Shifted ${shiftQty} pcs from ${fromLine.client_name} (${fromLine.order_number}) to ${toLine.client_name} (${toLine.order_number}).`
          );
        } else {
          // Released back to Free Stock
          db.prepare('UPDATE variations SET reserved = MAX(0, reserved - ?) WHERE id = ?').run(shiftQty, Number(variationId));
          logActivity(
            req.user!.username,
            req.user!.role,
            'Distribution Released',
            'Inventory',
            fromLine.sku,
            `Released ${shiftQty} pcs from ${fromLine.client_name} (${fromLine.order_number}) back to Free Stock.`
          );
        }
      });

      res.json({ ok: true });
    } catch (err) {
      sendError(res, 400, err instanceof Error ? err.message : 'Shift failed');
    }
  });

  // ---------------- DELIVERY (STEP 9) ----------------
  router.get('/deliveries/ready', requireAuth, (req: AuthenticatedRequest, res) => {
    if (req.user!.role !== 'admin' && !req.permissions?.mark_delivery && !req.permissions?.view_all_orders) {
      sendError(res, 403, 'Permission denied.');
      return;
    }

    const rows = db
      .prepare(
        `SELECT ol.id as order_line_id, ol.order_id, o.order_number, o.delivery_date,
                c.id as client_id, c.name as client_name, c.phone as client_phone,
                ol.variation_id, ol.qty_ordered, ol.qty_ready, ol.qty_delivered,
                v.sku, v.finish, v.size, v.karat, v.photo_url as var_photo,
                d.design_code, d.name as design_name, d.photos_json
         FROM order_lines ol
         JOIN orders o ON o.id = ol.order_id
         JOIN clients c ON c.id = o.client_id
         JOIN variations v ON v.id = ol.variation_id
         JOIN designs d ON d.id = v.design_id
         WHERE o.status = 'Open' AND ol.qty_ready > 0
         ORDER BY c.name ASC, o.delivery_date ASC, ol.id ASC`
      )
      .all() as Array<{
      order_line_id: number;
      order_id: number;
      order_number: string;
      delivery_date: string;
      client_id: number;
      client_name: string;
      client_phone: string;
      variation_id: number;
      qty_ordered: number;
      qty_ready: number;
      qty_delivered: number;
      sku: string;
      finish: string;
      size: string;
      karat: string;
      var_photo: string;
      design_code: string;
      design_name: string;
      photos_json: string;
    }>;

    const clientMap = new Map<
      number,
      {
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
    >();

    for (const r of rows) {
      const photos: string[] = (() => {
        try {
          return JSON.parse(r.photos_json);
        } catch {
          return [];
        }
      })();
      let cEntry = clientMap.get(r.client_id);
      if (!cEntry) {
        cEntry = {
          clientId: r.client_id,
          clientName: r.client_name,
          clientPhone: r.client_phone,
          totalReady: 0,
          lines: [],
        };
        clientMap.set(r.client_id, cEntry);
      }
      cEntry.totalReady += r.qty_ready;
      cEntry.lines.push({
        orderLineId: r.order_line_id,
        orderId: r.order_id,
        orderNumber: r.order_number,
        deliveryDate: r.delivery_date,
        variationId: r.variation_id,
        sku: r.sku,
        designCode: r.design_code,
        designName: r.design_name,
        finish: r.finish,
        size: r.size,
        karat: r.karat,
        photoUrl: r.var_photo || photos[0] || '',
        qtyOrdered: r.qty_ordered,
        qtyReady: r.qty_ready,
        qtyDelivered: r.qty_delivered,
      });
    }

    const recentDeliveries = db
      .prepare(
        `SELECT del.*, o.order_number, c.name as client_name, v.sku, d.design_code, d.name as design_name, v.finish, v.size, v.karat
         FROM deliveries del
         JOIN orders o ON o.id = del.order_id
         JOIN clients c ON c.id = del.client_id
         JOIN variations v ON v.id = del.variation_id
         JOIN designs d ON d.id = v.design_id
         ORDER BY del.id DESC LIMIT 30`
      )
      .all();

    res.json({
      deliveryMode: getSetting<'simple' | 'detailed'>('delivery_mode', 'simple'),
      clientsReady: Array.from(clientMap.values()),
      recentDeliveries,
    });
  });

  router.post('/deliveries', requirePermission('mark_delivery'), (req: AuthenticatedRequest, res) => {
    try {
      const { clientId, deliveryDate, courierNote, items } = req.body || {};
      if (!clientId || !Array.isArray(items) || items.length === 0) {
        sendError(res, 400, 'Select at least one line to deliver.');
        return;
      }

      const result = runInTransaction(() => {
        const dDate = String(deliveryDate || todayIso());
        const now = new Date().toISOString();
        const mode = getSetting<'simple' | 'detailed'>('delivery_mode', 'simple');
        const noteNo =
          mode === 'detailed'
            ? `DN-${String((db.prepare('SELECT COUNT(*) as cnt FROM deliveries').get() as { cnt: number }).cnt + 101).padStart(5, '0')}`
            : '';

        const touchedOrderIds = new Set<number>();
        const deliveredItems: Array<{
          designCode: string;
          designName: string;
          sku: string;
          finish: string;
          size: string;
          karat: string;
          qty: number;
        }> = [];
        let totalDelivered = 0;

        for (const it of items) {
          const qty = Math.floor(Number(it.qty) || 0);
          if (qty <= 0) continue;

          const ol = db
            .prepare(
              `SELECT ol.*, v.sku, v.finish, v.size, v.karat, d.design_code, d.name as design_name, o.order_number
               FROM order_lines ol
               JOIN orders o ON o.id = ol.order_id
               JOIN variations v ON v.id = ol.variation_id
               JOIN designs d ON d.id = v.design_id
               WHERE ol.id = ? AND o.client_id = ? AND o.status = 'Open'`
            )
            .get(Number(it.orderLineId), Number(clientId)) as
            | {
                id: number;
                order_id: number;
                variation_id: number;
                qty_ready: number;
                sku: string;
                finish: string;
                size: string;
                karat: string;
                design_code: string;
                design_name: string;
                order_number: string;
              }
            | undefined;

          if (!ol) throw new Error('Order line not found.');
          if (qty > ol.qty_ready) {
            throw new Error(`Cannot deliver ${qty} pcs of ${ol.sku}; only ${ol.qty_ready} ready.`);
          }

          db.prepare('UPDATE order_lines SET qty_ready = qty_ready - ?, qty_delivered = qty_delivered + ? WHERE id = ?').run(qty, qty, ol.id);
          db.prepare('UPDATE variations SET on_hand = MAX(0, on_hand - ?), reserved = MAX(0, reserved - ?) WHERE id = ?').run(
            qty,
            qty,
            ol.variation_id
          );
          db.prepare(
            `INSERT INTO deliveries (delivery_note_no, order_id, order_line_id, variation_id, client_id, qty, delivery_date, courier_note, delivered_by, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).run(noteNo, ol.order_id, ol.id, ol.variation_id, Number(clientId), qty, dDate, String(courierNote || '').trim(), req.user!.displayName, now);

          touchedOrderIds.add(ol.order_id);
          totalDelivered += qty;
          deliveredItems.push({
            designCode: ol.design_code,
            designName: ol.design_name,
            sku: ol.sku,
            finish: ol.finish,
            size: ol.size,
            karat: ol.karat,
            qty,
          });
        }

        if (totalDelivered === 0) throw new Error('Enter a delivery quantity greater than zero.');

        const completedOrders: string[] = [];
        for (const oid of touchedOrderIds) {
          const rem = (
            db
              .prepare(
                'SELECT COALESCE(SUM(MAX(0, qty_ordered - qty_delivered - qty_short_closed)), 0) as r FROM order_lines WHERE order_id = ?'
              )
              .get(oid) as { r: number }
          ).r;
          if (rem === 0) {
            db.prepare("UPDATE orders SET status = 'Completed' WHERE id = ?").run(oid);
            const ord = db.prepare('SELECT order_number FROM orders WHERE id = ?').get(oid) as { order_number: string };
            completedOrders.push(ord.order_number);
          }
        }

        const client = db.prepare('SELECT name, phone FROM clients WHERE id = ?').get(Number(clientId)) as { name: string; phone: string };
        logActivity(
          req.user!.username,
          req.user!.role,
          'Goods Delivered',
          'Delivery',
          noteNo || client.name,
          `Delivered ${totalDelivered} pcs to ${client.name}.${completedOrders.length > 0 ? ` Auto-completed: ${completedOrders.join(', ')}` : ''}`
        );

        return {
          ok: true,
          deliveryNoteNo: noteNo,
          clientName: client.name,
          clientPhone: client.phone,
          deliveryDate: dDate,
          courierNote: String(courierNote || '').trim(),
          totalPieces: totalDelivered,
          items: deliveredItems,
          completedOrders,
        };
      });

      res.json(result);
    } catch (err) {
      sendError(res, 400, err instanceof Error ? err.message : 'Delivery failed');
    }
  });

  // ---------------- INVENTORY ----------------
  router.get('/inventory', requirePermission('view_inventory'), (req: AuthenticatedRequest, res) => {
    const showWeight = canViewWeight(req);
    const isAdmin = req.user?.role === 'admin';

    const rows = db
      .prepare(
        `SELECT v.*, d.design_code, d.name as design_name, d.category, d.status as design_status, d.photos_json
         FROM variations v
         JOIN designs d ON d.id = v.design_id
         ORDER BY d.design_code ASC, v.id ASC`
      )
      .all() as Array<{
      id: number;
      design_id: number;
      sku: string;
      finish: string;
      size: string;
      karat: string;
      approx_weight: number;
      photo_url: string;
      on_hand: number;
      reserved: number;
      design_code: string;
      design_name: string;
      category: string;
      design_status: string;
      photos_json: string;
    }>;

    const onOrderMap = new Map<number, number>();
    const demandMap = new Map<number, number>();
    if (isAdmin) {
      const woRows = db
        .prepare(
          `SELECT wol.variation_id, COALESCE(SUM(MAX(0, wol.qty_to_vendor - wol.qty_accepted - wol.qty_short_closed)), 0) as on_ord
           FROM work_order_lines wol JOIN work_orders wo ON wo.id = wol.wo_id
           WHERE wo.status NOT IN ('Completed', 'Cancelled') GROUP BY wol.variation_id`
        )
        .all() as Array<{ variation_id: number; on_ord: number }>;
      for (const r of woRows) onOrderMap.set(r.variation_id, r.on_ord);

      const dRows = db
        .prepare(
          `SELECT ol.variation_id, COALESCE(SUM(MAX(0, ol.qty_ordered - ol.qty_delivered - ol.qty_short_closed)), 0) as dem
           FROM order_lines ol JOIN orders o ON o.id = ol.order_id
           WHERE o.status = 'Open' GROUP BY ol.variation_id`
        )
        .all() as Array<{ variation_id: number; dem: number }>;
      for (const r of dRows) demandMap.set(r.variation_id, r.dem);
    }

    const awaitingQc = db
      .prepare(
        `SELECT r.id, r.wo_id, wo.wo_number, r.variation_id, v.sku, d.design_code, d.name as design_name,
                r.receipt_date, r.challan_no, r.qty_received
         FROM wo_receipts r
         JOIN work_orders wo ON wo.id = r.wo_id
         JOIN variations v ON v.id = r.variation_id
         JOIN designs d ON d.id = v.design_id
         WHERE r.qc_status = 'Awaiting QC'
         ORDER BY r.receipt_date ASC`
      )
      .all();

    const items = rows.map((r) => {
      const photos: string[] = (() => {
        try {
          return JSON.parse(r.photos_json);
        } catch {
          return [];
        }
      })();
      return {
        variationId: r.id,
        designId: r.design_id,
        designCode: r.design_code,
        designName: r.design_name,
        category: r.category,
        designStatus: r.design_status,
        sku: r.sku,
        finish: r.finish,
        size: r.size,
        karat: r.karat,
        photoUrl: r.photo_url || photos[0] || '',
        onHand: r.on_hand,
        reserved: r.reserved,
        available: Math.max(0, r.on_hand - r.reserved),
        ...(showWeight ? { approxWeight: r.approx_weight } : {}),
        ...(isAdmin ? { onOrder: onOrderMap.get(r.id) || 0, pendingDemand: demandMap.get(r.id) || 0 } : {}),
      };
    });

    res.json({ items, awaitingQc });
  });

  router.post('/inventory/adjust', requirePermission('stock_adjustment'), (req: AuthenticatedRequest, res) => {
    try {
      const { variationId, newOnHand, reason } = req.body || {};
      const target = Math.floor(Number(newOnHand));
      const cleanReason = String(reason || '').trim();
      if (!variationId || Number.isNaN(target) || target < 0 || !cleanReason) {
        sendError(res, 400, 'Variation, non-negative On Hand count, and reason are required.');
        return;
      }

      const v = db.prepare('SELECT id, sku, on_hand, reserved FROM variations WHERE id = ?').get(Number(variationId)) as
        | { id: number; sku: string; on_hand: number; reserved: number }
        | undefined;
      if (!v) {
        sendError(res, 404, 'SKU not found.');
        return;
      }
      if (target < v.reserved) {
        sendError(res, 400, `Cannot set On Hand (${target}) lower than Reserved for clients (${v.reserved}).`);
        return;
      }

      db.prepare('UPDATE variations SET on_hand = ? WHERE id = ?').run(target, v.id);
      logActivity(
        req.user!.username,
        req.user!.role,
        'Stock Adjusted',
        'Inventory',
        v.sku,
        `On Hand changed from ${v.on_hand} to ${target}. Reason: ${cleanReason}`
      );
      res.json({ ok: true });
    } catch (err) {
      sendError(res, 400, err instanceof Error ? err.message : 'Stock adjustment failed');
    }
  });

  router.put('/inventory/items/:variationId', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const allowed =
        req.user?.role === 'admin' ||
        Boolean(req.permissions?.manage_catalog) ||
        Boolean(req.permissions?.stock_adjustment);
      if (!allowed) {
        sendError(res, 403, 'You do not have permission to edit inventory and catalog items.');
        return;
      }

      const variationId = Number(req.params.variationId);
      const existing = db
        .prepare(
          `SELECT v.*, d.design_code, d.name as design_name, d.category, d.status as design_status, d.photos_json
           FROM variations v
           JOIN designs d ON d.id = v.design_id
           WHERE v.id = ?`
        )
        .get(variationId) as
        | {
            id: number;
            design_id: number;
            sku: string;
            finish: string;
            size: string;
            karat: string;
            approx_weight: number;
            photo_url: string;
            on_hand: number;
            reserved: number;
            design_code: string;
            design_name: string;
            category: string;
            design_status: string;
            photos_json: string;
          }
        | undefined;

      if (!existing) {
        sendError(res, 404, 'Inventory variation not found.');
        return;
      }

      const { name, category, status, finish, size, karat, approxWeight, photoUrl, onHand, stockReason } = req.body || {};

      const nextName = String(name ?? existing.design_name).trim() || existing.design_name;
      const nextCategory = String(category ?? existing.category).trim() || existing.category;
      const nextStatus = status === 'Inactive' ? 'Inactive' : status === 'Active' ? 'Active' : existing.design_status;
      const nextFinish = String(finish ?? existing.finish).trim() || existing.finish;
      const nextSize = String(size ?? existing.size).trim().toUpperCase() || existing.size;
      const nextKarat = String(karat ?? existing.karat).trim();
      const nextWeight =
        approxWeight !== undefined && approxWeight !== '' ? Math.max(0, Number(approxWeight) || 0) : existing.approx_weight;
      const nextPhotoUrl = typeof photoUrl === 'string' ? photoUrl.trim() : existing.photo_url;
      const nextSku = buildSku(existing.design_code, nextKarat, nextFinish, nextSize);

      let nextOnHand = existing.on_hand;
      if (onHand !== undefined && onHand !== null && onHand !== '') {
        const parsedOnHand = Math.floor(Number(onHand));
        if (Number.isNaN(parsedOnHand) || parsedOnHand < 0) {
          sendError(res, 400, 'On Hand count must be a non-negative integer.');
          return;
        }
        if (parsedOnHand < existing.reserved) {
          sendError(res, 400, `Cannot set On Hand (${parsedOnHand}) lower than Reserved (${existing.reserved}).`);
          return;
        }
        nextOnHand = parsedOnHand;
      }

      runInTransaction(() => {
        const currentPhotos: string[] = (() => {
          try {
            return JSON.parse(existing.photos_json);
          } catch {
            return [];
          }
        })();
        const nextPhotos = nextPhotoUrl
          ? [nextPhotoUrl, ...currentPhotos.filter((p) => p !== nextPhotoUrl)]
          : currentPhotos;

        db.prepare('UPDATE designs SET name = ?, category = ?, status = ?, photos_json = ? WHERE id = ?').run(
          nextName,
          nextCategory,
          nextStatus,
          JSON.stringify(nextPhotos),
          existing.design_id
        );

        db.prepare(
          'UPDATE variations SET sku = ?, finish = ?, size = ?, karat = ?, approx_weight = ?, photo_url = ?, on_hand = ? WHERE id = ?'
        ).run(nextSku, nextFinish, nextSize, nextKarat, nextWeight, nextPhotoUrl, nextOnHand, existing.id);

        const changes: string[] = [];
        if (nextName !== existing.design_name) changes.push(`Name: ${nextName}`);
        if (nextCategory !== existing.category) changes.push(`Category: ${nextCategory}`);
        if (nextSku !== existing.sku) changes.push(`SKU: ${existing.sku} -> ${nextSku}`);
        if (nextPhotoUrl && nextPhotoUrl !== existing.photo_url) changes.push('Photo updated');
        if (nextOnHand !== existing.on_hand) {
          changes.push(`Stock: ${existing.on_hand} -> ${nextOnHand}${stockReason ? ` (${String(stockReason).trim()})` : ''}`);
        }

        logActivity(
          req.user!.username,
          req.user!.role,
          'Inventory & Catalog Edited',
          'Inventory',
          nextSku,
          changes.length > 0 ? changes.join('; ') : `Updated ${nextSku} details.`
        );
      });

      res.json({ ok: true, sku: nextSku });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Update failed';
      sendError(res, 400, msg.includes('UNIQUE') ? 'Another variation already uses that Finish/Size/Karat SKU.' : msg);
    }
  });

  // ---------------- ANALYTICS (4 FOCUSED REPORTS) ----------------
  router.get('/analytics', requirePermission('view_analytics'), (_req, res) => {
    // 1. Demand (Top designs + daily trend)
    const topDesigns = db
      .prepare(
        `SELECT d.design_code, d.name, d.category,
                COALESCE(SUM(ol.qty_ordered), 0) as total_pieces,
                COUNT(DISTINCT o.id) as order_count
         FROM order_lines ol
         JOIN orders o ON o.id = ol.order_id
         JOIN variations v ON v.id = ol.variation_id
         JOIN designs d ON d.id = v.design_id
         WHERE o.status != 'Cancelled'
         GROUP BY d.id
         ORDER BY total_pieces DESC`
      )
      .all();

    const dailyTrend = db
      .prepare(
        `SELECT o.order_date as date,
                COALESCE(SUM(ol.qty_ordered), 0) as pieces,
                COUNT(DISTINCT o.id) as orders
         FROM orders o
         JOIN order_lines ol ON ol.order_id = o.id
         WHERE o.status != 'Cancelled'
         GROUP BY o.order_date
         ORDER BY o.order_date ASC LIMIT 14`
      )
      .all();

    // 2. Clients
    const topClients = db
      .prepare(
        `SELECT c.name, c.phone,
                COUNT(DISTINCT o.id) as total_orders,
                COALESCE(SUM(ol.qty_ordered), 0) as total_pieces,
                MAX(o.order_date) as last_order_date
         FROM clients c
         LEFT JOIN orders o ON o.client_id = c.id AND o.status != 'Cancelled'
         LEFT JOIN order_lines ol ON ol.order_id = o.id
         GROUP BY c.id
         ORDER BY total_pieces DESC`
      )
      .all();

    // 3. Manufacturer Performance
    const mfgPerf = db
      .prepare(
        `SELECT m.name,
                COUNT(DISTINCT wo.id) as total_wos,
                COALESCE(SUM(wol.qty_to_vendor), 0) as ordered_pcs,
                COALESCE(SUM(wol.qty_accepted), 0) as accepted_pcs,
                COALESCE(SUM(wol.qty_rejected), 0) as rejected_pcs,
                SUM(CASE WHEN wo.status != 'Draft' AND wo.expected_date < DATE('now') AND wo.status != 'Completed' THEN 1 ELSE 0 END) as late_wos
         FROM manufacturers m
         LEFT JOIN work_orders wo ON wo.manufacturer_id = m.id AND wo.status != 'Cancelled'
         LEFT JOIN work_order_lines wol ON wol.wo_id = wo.id
         GROUP BY m.id
         ORDER BY m.id ASC`
      )
      .all();

    // 4. Stock Health
    const stockHealth = db
      .prepare(
        `SELECT v.sku, d.design_code, d.name as design_name, v.finish, v.size,
                v.on_hand, v.reserved, MAX(0, v.on_hand - v.reserved) as available,
                COALESCE((SELECT SUM(MAX(0, ol.qty_ordered - ol.qty_delivered - ol.qty_short_closed))
                          FROM order_lines ol JOIN orders o ON o.id = ol.order_id
                          WHERE ol.variation_id = v.id AND o.status = 'Open'), 0) as open_demand
         FROM variations v
         JOIN designs d ON d.id = v.design_id
         ORDER BY available ASC, open_demand DESC`
      )
      .all();

    res.json({
      demand: { topDesigns, dailyTrend },
      clients: topClients,
      manufacturers: mfgPerf,
      stockHealth,
    });
  });

  // ---------------- ACTIVITY LOG ----------------
  router.get('/activity-log', requireAdmin, (req, res) => {
    const q = String(req.query.q || '').trim().toLowerCase();
    const rows = q
      ? db
          .prepare(
            `SELECT * FROM activity_log
             WHERE LOWER(username) LIKE ? OR LOWER(action) LIKE ? OR LOWER(entity_ref) LIKE ? OR LOWER(details) LIKE ?
             ORDER BY id DESC LIMIT 300`
          )
          .all(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`)
      : db.prepare('SELECT * FROM activity_log ORDER BY id DESC LIMIT 300').all();
    res.json({ logs: rows });
  });

  // ---------------- SETTINGS & BACKUP ----------------
  router.get('/settings', requireAdmin, (_req, res) => {
    const permissions = getEffectivePermissions('salesman');
    const deliveryMode = getSetting<'simple' | 'detailed'>('delivery_mode', 'simple');
    const manufacturers = db.prepare('SELECT * FROM manufacturers ORDER BY id ASC').all();
    const users = db.prepare('SELECT id, username, display_name, role, active, created_at FROM users ORDER BY id ASC').all();
    const lastBackupAt = getSetting<string>('last_backup_at', '');
    const backupFiles = fs.existsSync(BACKUP_DIR) ? fs.readdirSync(BACKUP_DIR).sort().reverse().slice(0, 7) : [];

    res.json({
      permissions,
      deliveryMode,
      manufacturers,
      users,
      lastBackupAt,
      backupFiles,
    });
  });

  router.put('/settings/permissions', requireAdmin, (req: AuthenticatedRequest, res) => {
    const incoming = req.body?.permissions || {};
    const sanitized: Record<string, boolean> = {};
    for (const k of Object.keys(DEFAULT_PERMISSIONS)) {
      sanitized[k] = k === 'manage_settings' ? false : Boolean(incoming[k]);
    }
    setSetting('permissions', sanitized);
    logActivity(req.user!.username, req.user!.role, 'Permissions Updated', 'Settings', 'Salesman Role', 'Updated Salesman permission switches.');
    res.json({ permissions: sanitized });
  });

  router.put('/settings/delivery-mode', requireAdmin, (req: AuthenticatedRequest, res) => {
    const mode = req.body?.deliveryMode === 'detailed' ? 'detailed' : 'simple';
    setSetting('delivery_mode', mode);
    logActivity(req.user!.username, req.user!.role, 'Delivery Mode Updated', 'Settings', mode, `Delivery flow switched to ${mode}.`);
    res.json({ deliveryMode: mode });
  });

  router.post('/settings/manufacturers', requireAdmin, (req: AuthenticatedRequest, res) => {
    try {
      const { id, name, leadDays, moqPerDesign, active } = req.body || {};
      const cleanName = String(name || '').trim();
      if (!cleanName) {
        sendError(res, 400, 'Manufacturer name is required.');
        return;
      }
      const lead = Math.max(1, Math.floor(Number(leadDays) || 10));
      const moq = Math.max(1, Math.floor(Number(moqPerDesign) || 1));

      if (id) {
        db.prepare('UPDATE manufacturers SET name = ?, lead_days = ?, moq_per_design = ?, active = ? WHERE id = ?').run(
          cleanName,
          lead,
          moq,
          active === false ? 0 : 1,
          Number(id)
        );
        logActivity(req.user!.username, req.user!.role, 'Manufacturer Updated', 'Settings', cleanName, `Lead: ${lead}d, MOQ: ${moq}`);
      } else {
        db.prepare('INSERT INTO manufacturers (name, lead_days, moq_per_design, active) VALUES (?, ?, ?, 1)').run(cleanName, lead, moq);
        logActivity(req.user!.username, req.user!.role, 'Manufacturer Added', 'Settings', cleanName, `Lead: ${lead}d, MOQ: ${moq}`);
      }
      res.json({ ok: true });
    } catch (err) {
      sendError(res, 400, err instanceof Error ? err.message : 'Failed to save manufacturer');
    }
  });

  router.post('/settings/users', requireAdmin, (req: AuthenticatedRequest, res) => {
    try {
      const { id, username, displayName, role, password, active } = req.body || {};
      if (id) {
        const existing = db.prepare('SELECT id, username, role FROM users WHERE id = ?').get(Number(id)) as
          | { id: number; username: string; role: string }
          | undefined;
        if (!existing) {
          sendError(res, 404, 'User not found.');
          return;
        }
        if (displayName) {
          db.prepare('UPDATE users SET display_name = ?, active = ? WHERE id = ?').run(
            String(displayName).trim(),
            active === false ? 0 : 1,
            existing.id
          );
        }
        if (password && String(password).length >= 4) {
          db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(String(password)), existing.id);
        }
        logActivity(req.user!.username, req.user!.role, 'User Updated', 'Settings', existing.username, 'Updated account details/password.');
      } else {
        const u = String(username || '').trim().toLowerCase();
        const dName = String(displayName || u).trim();
        const rRole = role === 'admin' ? 'admin' : 'salesman';
        if (!u || !password || String(password).length < 4) {
          sendError(res, 400, 'Username and password (min 4 chars) are required.');
          return;
        }
        db.prepare('INSERT INTO users (username, display_name, role, password_hash, active, created_at) VALUES (?, ?, ?, ?, 1, ?)').run(
          u,
          dName,
          rRole,
          hashPassword(String(password)),
          new Date().toISOString()
        );
        logActivity(req.user!.username, req.user!.role, 'User Created', 'Settings', u, `Created ${rRole} login (${dName}).`);
      }
      res.json({ ok: true });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to save user';
      sendError(res, 400, msg.includes('UNIQUE') ? 'Username already exists.' : msg);
    }
  });

  router.post('/backup/trigger', requireAdmin, (req: AuthenticatedRequest, res) => {
    const file = performDailyBackupSnapshot();
    logActivity(req.user!.username, req.user!.role, 'Manual Backup', 'Backup', path.basename(file), 'Triggered snapshot backup.');
    res.json({ ok: true, lastBackupAt: getSetting<string>('last_backup_at', '') });
  });

  router.get('/backup/excel', requireAdmin, async (_req, res) => {
    const wb = new ExcelJS.Workbook();
    const tables = [
      'designs',
      'variations',
      'clients',
      'orders',
      'order_lines',
      'work_orders',
      'work_order_lines',
      'wo_receipts',
      'deliveries',
      'manufacturers',
      'activity_log',
    ];

    for (const tbl of tables) {
      const rows = db.prepare(`SELECT * FROM ${tbl}`).all() as Array<Record<string, unknown>>;
      const ws = wb.addWorksheet(tbl.slice(0, 31));
      if (rows.length > 0) {
        const cols = Object.keys(rows[0]);
        ws.addRow(cols);
        for (const row of rows) {
          ws.addRow(cols.map((c) => row[c] ?? ''));
        }
      } else {
        ws.addRow(['No records']);
      }
    }

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="Gosi_Jewels_Full_Backup_${todayIso()}.xlsx"`);
    await wb.xlsx.write(res);
    res.end();
  });

  // Manufacturer Ledger
  router.get('/manufacturers/ledger', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const { manufacturerId, dateFrom, dateTo, category, size, finish, karat, status, search } = req.query;
      const mId = manufacturerId ? Number(manufacturerId) : 0;
      const today = todayIso();

      const manufacturers = db
        .prepare('SELECT id, name, lead_days, moq_per_design, active FROM manufacturers WHERE active = 1 ORDER BY id ASC')
        .all() as Array<{ id: number; name: string; lead_days: number; moq_per_design: number; active: number }>;

      const summaryRows = db
        .prepare(
          `SELECT
             m.id as manufacturer_id,
             COUNT(DISTINCT wo.id) as wo_count,
             COUNT(DISTINCT CASE WHEN wo.status NOT IN ('Completed', 'Cancelled') THEN wo.id END) as open_wo_count,
             COUNT(DISTINCT CASE WHEN wo.status NOT IN ('Draft', 'Completed', 'Cancelled') AND wo.expected_date != '' AND wo.expected_date < ? THEN wo.id END) as late_wo_count,
             COALESCE(SUM(wol.qty_to_vendor), 0) as total_ordered,
             COALESCE(SUM(wol.qty_wip), 0) as total_wip,
             COALESCE(SUM(wol.qty_accepted), 0) as total_received,
             COALESCE(SUM(wol.qty_rejected), 0) as total_rejected,
             COALESCE(SUM(MAX(0, wol.qty_to_vendor - wol.qty_accepted - wol.qty_short_closed)), 0) as total_pending,
             MAX(COALESCE(NULLIF(wo.sent_date, ''), substr(wo.created_at, 1, 10))) as last_order_date
           FROM manufacturers m
           LEFT JOIN work_orders wo ON wo.manufacturer_id = m.id AND wo.status != 'Cancelled'
           LEFT JOIN work_order_lines wol ON wol.wo_id = wo.id
           WHERE m.active = 1
           GROUP BY m.id`
        )
        .all(today) as Array<{
          manufacturer_id: number;
          wo_count: number;
          open_wo_count: number;
          late_wo_count: number;
          total_ordered: number;
          total_wip: number;
          total_received: number;
          total_rejected: number;
          total_pending: number;
          last_order_date: string | null;
        }>;

      const summaryMap = new Map(summaryRows.map((s) => [s.manufacturer_id, s]));
      const vendorSummaries = manufacturers.map((m) => {
        const s = summaryMap.get(m.id);
        return {
          id: m.id,
          name: m.name,
          lead_days: m.lead_days,
          moq_per_design: m.moq_per_design,
          woCount: s?.wo_count || 0,
          openWoCount: s?.open_wo_count || 0,
          lateWoCount: s?.late_wo_count || 0,
          totalOrdered: s?.total_ordered || 0,
          totalWip: s?.total_wip || 0,
          totalReceived: s?.total_received || 0,
          totalRejected: s?.total_rejected || 0,
          totalPending: s?.total_pending || 0,
          lastOrderDate: s?.last_order_date || '',
        };
      });

      let query = `
        SELECT
          wo.id as wo_id,
          wo.wo_number,
          wo.sent_date,
          wo.expected_date,
          substr(wo.created_at, 1, 10) as created_date,
          COALESCE(NULLIF(wo.sent_date, ''), substr(wo.created_at, 1, 10)) as effective_date,
          wo.status as wo_status,
          wo.revision as wo_revision,
          wo.notes as wo_notes,
          m.id as manufacturer_id,
          m.name as manufacturer_name,
          wol.id as wo_line_id,
          wol.qty_demand,
          wol.qty_from_stock,
          wol.qty_extra_moq,
          wol.qty_to_vendor,
          wol.qty_received,
          wol.qty_accepted,
          wol.qty_rejected,
          wol.qty_short_closed,
          wol.qty_wip,
          MAX(0, wol.qty_to_vendor - wol.qty_accepted - wol.qty_short_closed) as qty_pending,
          wol.notes as line_notes,
          v.id as variation_id,
          d.id as design_id,
          d.design_code,
          d.name as design_name,
          d.category,
          d.photos_json,
          v.sku,
          v.finish,
          v.size,
          v.karat,
          v.approx_weight,
          v.photo_url
        FROM work_order_lines wol
        JOIN work_orders wo ON wo.id = wol.wo_id
        JOIN manufacturers m ON m.id = wo.manufacturer_id
        JOIN variations v ON v.id = wol.variation_id
        JOIN designs d ON d.id = v.design_id
        WHERE wo.status != 'Cancelled'
      `;
      const params: any[] = [];
      if (mId > 0) {
        query += ` AND wo.manufacturer_id = ?`;
        params.push(mId);
      }
      if (dateFrom) {
        query += ` AND COALESCE(NULLIF(wo.sent_date, ''), substr(wo.created_at, 1, 10)) >= ?`;
        params.push(String(dateFrom));
      }
      if (dateTo) {
        query += ` AND COALESCE(NULLIF(wo.sent_date, ''), substr(wo.created_at, 1, 10)) <= ?`;
        params.push(String(dateTo));
      }
      if (category) {
        query += ` AND d.category = ?`;
        params.push(String(category));
      }
      if (size) {
        query += ` AND v.size = ?`;
        params.push(String(size));
      }
      if (finish) {
        query += ` AND v.finish = ?`;
        params.push(String(finish));
      }
      if (karat) {
        query += ` AND v.karat = ?`;
        params.push(String(karat));
      }
      if (status && status !== 'All') {
        query += ` AND wo.status = ?`;
        params.push(String(status));
      }
      if (search) {
        const s = `%${String(search).trim().toLowerCase()}%`;
        query += ` AND (LOWER(wo.wo_number) LIKE ? OR LOWER(d.design_code) LIKE ? OR LOWER(d.name) LIKE ? OR LOWER(v.sku) LIKE ?)`;
        params.push(s, s, s, s);
      }

      query += ` ORDER BY COALESCE(NULLIF(wo.sent_date, ''), substr(wo.created_at, 1, 10)) DESC, wo.id DESC, wol.id ASC`;
      const rawRows = db.prepare(query).all(...params) as any[];

      // Linked client details per WO line
      const woLineIds = rawRows.map((r) => r.wo_line_id);
      const clientLinksMap = new Map<number, Array<{ client_name: string; order_number: string; qty_linked: number }>>();
      if (woLineIds.length > 0) {
        const linkRows = db
          .prepare(
            `SELECT wcl.wo_line_id, wcl.qty_linked, o.order_number, c.name as client_name
             FROM wo_client_links wcl
             JOIN order_lines ol ON ol.id = wcl.order_line_id
             JOIN orders o ON o.id = ol.order_id
             JOIN clients c ON c.id = o.client_id
             WHERE wcl.wo_line_id IN (${woLineIds.map(() => '?').join(',')})`
          )
          .all(...woLineIds) as Array<{ wo_line_id: number; qty_linked: number; order_number: string; client_name: string }>;
        for (const lr of linkRows) {
          const list = clientLinksMap.get(lr.wo_line_id) || [];
          list.push({ client_name: lr.client_name, order_number: lr.order_number, qty_linked: lr.qty_linked });
          clientLinksMap.set(lr.wo_line_id, list);
        }
      }

      const rows = rawRows.map((r) => {
        const photos: string[] = (() => {
          try {
            return JSON.parse(r.photos_json || '[]');
          } catch {
            return [];
          }
        })();
        const isLate =
          !['Draft', 'Completed', 'Cancelled'].includes(r.wo_status) &&
          Boolean(r.expected_date) &&
          r.expected_date < today &&
          r.qty_pending > 0;
        const { photos_json: _ignored, ...rest } = r;
        return {
          ...rest,
          photo_url: r.photo_url || photos[0] || '',
          is_late: isLate,
          clients: clientLinksMap.get(r.wo_line_id) || [],
        };
      });

      res.json({ manufacturers, vendorSummaries, rows });
    } catch (err) {
      sendError(res, 500, err instanceof Error ? err.message : 'Failed to load manufacturer ledger');
    }
  });

  // Dispatch Import Preview
  router.post('/work-orders/dispatch-import/preview', requirePermission('receive_qc_distribute'), async (req: AuthenticatedRequest, res) => {
    try {
      const { fileBase64, fileName, mimeType, manufacturerId } = req.body || {};
      if (!fileBase64) {
        sendError(res, 400, 'No file provided.');
        return;
      }
      const buf = Buffer.from(fileBase64, 'base64');
      const parsed = await parseDispatchFile(buf, mimeType || '', fileName || 'dispatch.png');

      const mId = manufacturerId ? Number(manufacturerId) : null;
      const manufacturers = db.prepare('SELECT * FROM manufacturers WHERE active = 1').all() as any[];

      let woQuery = `
        SELECT wol.id as wo_line_id, wo.id as wo_id, wo.wo_number, wo.manufacturer_id, m.name as manufacturer_name,
               v.id as variation_id, d.design_code, v.size, wol.qty_to_vendor, wol.qty_accepted
        FROM work_order_lines wol
        JOIN work_orders wo ON wo.id = wol.wo_id
        JOIN manufacturers m ON m.id = wo.manufacturer_id
        JOIN variations v ON v.id = wol.variation_id
        JOIN designs d ON d.id = v.design_id
        WHERE wo.status IN ('Sent', 'In Progress', 'Partly Received')
      `;
      const woParams: any[] = [];
      if (mId) {
        woQuery += ` AND wo.manufacturer_id = ?`;
        woParams.push(mId);
      }
      const openWoLines = db.prepare(woQuery).all(...woParams) as any[];

      const previewRows = parsed.items.map((item, idx) => {
        const match = openWoLines.find(
          (wol) =>
            wol.design_code.toUpperCase() === item.modelCode.toUpperCase() &&
            (item.size === 'STD' || wol.size.toUpperCase() === item.size.toUpperCase())
        );

        return {
          index: idx + 1,
          batchNo: item.batchNo,
          modelCode: item.modelCode,
          size: item.size,
          qty: item.qty,
          karat: item.karat,
          netWeight: item.netWeight,
          grossWeight: item.grossWeight,
          remarks: item.remarks,
          matchedWoLineId: match ? match.wo_line_id : null,
          matchedWoNumber: match ? match.wo_number : '',
          matchedManufacturerName: match ? match.manufacturer_name : '',
          matchedVariationId: match ? match.variation_id : null,
          isMatched: Boolean(match),
        };
      });

      res.json({
        dispatchDate: parsed.dispatchDate,
        fileName: fileName || 'Dispatch Sheet',
        summary: {
          totalRows: parsed.items.length,
          totalQty: parsed.totalQty,
          totalNetWeight: parsed.totalNetWeight,
          totalGrossWeight: parsed.totalGrossWeight,
          matchedCount: previewRows.filter((r) => r.isMatched).length,
        },
        manufacturers,
        openWoLines,
        rows: previewRows,
      });
    } catch (err) {
      sendError(res, 400, err instanceof Error ? err.message : 'Dispatch parse failed');
    }
  });

  // Dispatch Import Confirm
  router.post('/work-orders/dispatch-import/confirm', requirePermission('receive_qc_distribute'), (req: AuthenticatedRequest, res) => {
    try {
      const { manufacturerId, dispatchDate, fileName, items } = req.body || {};
      const mId = Number(manufacturerId);
      if (!mId || !Array.isArray(items) || items.length === 0) {
        sendError(res, 400, 'Manufacturer and items are required.');
        return;
      }

      const result = runInTransaction(() => {
        let totalQty = 0;
        let totalNet = 0;
        let totalGross = 0;

        for (const it of items) {
          const q = Math.max(0, Math.floor(Number(it.qty) || 0));
          if (q <= 0) continue;
          totalQty += q;
          totalNet += Number(it.netWeight) || 0;
          totalGross += Number(it.grossWeight) || 0;

          const woLineId = Number(it.woLineId);
          if (!woLineId) {
            throw new Error(`Item ${it.modelCode} has no valid Work Order line selected.`);
          }

          const wol = db.prepare('SELECT * FROM work_order_lines WHERE id = ?').get(woLineId) as any;
          if (!wol) throw new Error(`Work order line ID ${woLineId} not found.`);

          const now = new Date().toISOString();
          db.prepare(
            `INSERT INTO wo_receipts (wo_id, wo_line_id, variation_id, receipt_date, challan_no, qty_received, qty_accepted, qty_rejected, reject_reason, qc_status, received_by, batch_no, net_weight, gross_weight, karat, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, 0, '', 'Completed', ?, ?, ?, ?, ?, ?)`
          ).run(
            wol.wo_id,
            wol.id,
            wol.variation_id,
            dispatchDate || now.slice(0, 10),
            it.batchNo || 'DISPATCH',
            q,
            q,
            req.user!.displayName,
            it.batchNo || '',
            Number(it.netWeight) || 0,
            Number(it.grossWeight) || 0,
            it.karat || '22KT',
            now
          );

          db.prepare(
            `UPDATE work_order_lines
             SET qty_received = qty_received + ?,
                 qty_accepted = qty_accepted + ?,
                 qty_wip = MAX(0, qty_wip - ?),
                 qty_undistributed = qty_undistributed + ?
             WHERE id = ?`
          ).run(q, q, q, q, wol.id);

          let remToDistribute = q;
          const links = db
            .prepare(
              `SELECT wcl.id as link_id, wcl.order_line_id, ol.qty_ordered, ol.qty_ready, ol.qty_delivered, (ol.qty_ordered - ol.qty_ready - ol.qty_delivered) as needed
               FROM wo_client_links wcl
               JOIN order_lines ol ON ol.id = wcl.order_line_id
               WHERE wcl.wo_line_id = ? AND (ol.qty_ordered - ol.qty_ready - ol.qty_delivered) > 0`
            )
            .all(wol.id) as any[];

          for (const lk of links) {
            if (remToDistribute <= 0) break;
            const alloc = Math.min(lk.needed, remToDistribute);
            if (alloc > 0) {
              db.prepare('UPDATE order_lines SET qty_ready = qty_ready + ? WHERE id = ?').run(alloc, lk.order_line_id);
              remToDistribute -= alloc;
            }
          }

          if (remToDistribute > 0) {
            db.prepare('UPDATE variations SET on_hand = on_hand + ? WHERE id = ?').run(remToDistribute, wol.variation_id);
          }

          const rem = db
            .prepare(
              `SELECT COALESCE(SUM(MAX(0, qty_to_vendor - qty_accepted - qty_awaiting_qc - qty_short_closed)), 0) as p
               FROM work_order_lines WHERE wo_id = ?`
            )
            .get(wol.wo_id) as { p: number };
          const nextStatus = rem.p === 0 ? 'Completed' : 'Partly Received';
          db.prepare('UPDATE work_orders SET status = ? WHERE id = ?').run(nextStatus, wol.wo_id);
        }

        db.prepare(
          `INSERT INTO dispatch_imports (dispatch_date, manufacturer_id, file_name, total_qty, total_net_wt, total_gross_wt, imported_by, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          dispatchDate || new Date().toISOString().slice(0, 10),
          mId,
          fileName || 'Dispatch Sheet',
          totalQty,
          Number(totalNet.toFixed(3)),
          Number(totalGross.toFixed(3)),
          req.user!.displayName,
          new Date().toISOString()
        );

        logActivity(
          req.user!.username,
          req.user!.role,
          'Dispatch List Imported',
          'WorkOrder',
          `Batch Import (${totalQty} pcs)`,
          `Imported dispatch sheet from manufacturer ID ${mId}. Total Qty: ${totalQty}, Net Wt: ${totalNet.toFixed(3)}g.`
        );

        return { ok: true, totalQty };
      });

      res.json(result);
    } catch (err) {
      sendError(res, 400, err instanceof Error ? err.message : 'Dispatch import confirmation failed');
    }
  });

  return router;
}
