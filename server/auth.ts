import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { DEFAULT_PERMISSIONS, db, getSetting, hashPassword, logActivity, runInTransaction, verifyPassword } from './db.ts';

const EPHEMERAL_SECRET = crypto.randomBytes(32).toString('hex');

function getSessionSecret(): string {
  return process.env.SESSION_SECRET || EPHEMERAL_SECRET;
}

export interface AuthUser {
  id: number;
  username: string;
  displayName: string;
  role: 'admin' | 'salesman';
}

export interface AuthenticatedRequest extends Request {
  user?: AuthUser;
  permissions?: Record<string, boolean>;
}

interface TokenPayload {
  id: number;
  username: string;
  displayName: string;
  role: 'admin' | 'salesman';
  exp: number;
}

export function signToken(user: AuthUser): string {
  const payload: TokenPayload = {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    role: user.role,
    exp: Date.now() + 24 * 60 * 60 * 1000,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf-8').toString('base64url');
  const sig = crypto.createHmac('sha256', getSessionSecret()).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifyToken(token: string): AuthUser | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;
  const expectedSig = crypto.createHmac('sha256', getSessionSecret()).update(encoded).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf-8')) as TokenPayload;
    if (!payload || typeof payload.exp !== 'number' || payload.exp < Date.now()) {
      return null;
    }
    return {
      id: payload.id,
      username: payload.username,
      displayName: payload.displayName,
      role: payload.role,
    };
  } catch {
    return null;
  }
}

export function getEffectivePermissions(role: 'admin' | 'salesman'): Record<string, boolean> {
  if (role === 'admin') {
    const allTrue: Record<string, boolean> = {};
    for (const k of Object.keys(DEFAULT_PERMISSIONS)) {
      allTrue[k] = true;
    }
    return allTrue;
  }
  const stored = getSetting<Record<string, boolean>>('permissions', DEFAULT_PERMISSIONS);
  return {
    ...DEFAULT_PERMISSIONS,
    ...stored,
    manage_settings: false, // Always Admin-only
  };
}

export function canViewWeight(req: AuthenticatedRequest): boolean {
  if (!req.user) return false;
  if (req.user.role === 'admin') return true;
  return Boolean(req.permissions?.view_weight);
}

export function requireAuth(req: AuthenticatedRequest, _res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization || '';
  if (authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    const user = verifyToken(token);
    if (user) {
      req.user = user;
      req.permissions = getEffectivePermissions(user.role);
      next();
      return;
    }
  }

  // Passwordless workspace mode: use requested role ('salesman' or 'admin', default 'admin')
  const requestedRole = String(req.headers['x-gosi-role'] || req.query.role || 'admin').toLowerCase();
  const role: 'admin' | 'salesman' = requestedRole === 'salesman' ? 'salesman' : 'admin';

  const dbUser = db
    .prepare('SELECT id, username, display_name, role FROM users WHERE role = ? AND active = 1 ORDER BY id ASC LIMIT 1')
    .get(role) as { id: number; username: string; display_name: string; role: 'admin' | 'salesman' } | undefined;

  req.user = dbUser
    ? {
        id: dbUser.id,
        username: dbUser.username,
        displayName: dbUser.display_name,
        role: dbUser.role,
      }
    : {
        id: 0,
        username: role,
        displayName: role === 'admin' ? 'Admin (Head Office)' : 'Salesman',
        role,
      };
  req.permissions = getEffectivePermissions(req.user.role);
  next();
}

export function requirePermission(permKey: string) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    const check = () => {
      if (!req.user || !req.permissions) {
        res.status(401).json({ error: 'Authentication required' });
        return;
      }
      if (req.user.role === 'admin') {
        next();
        return;
      }
      if (!req.permissions[permKey]) {
        res.status(403).json({ error: 'You do not have permission to perform this action.' });
        return;
      }
      next();
    };

    if (!req.user) {
      requireAuth(req, res, check);
      return;
    }
    check();
  };
}

export function requireAdmin(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  const check = () => {
    if (!req.user || req.user.role !== 'admin') {
      res.status(403).json({ error: 'Admin access required.' });
      return;
    }
    next();
  };

  if (!req.user) {
    requireAuth(req, res, check);
    return;
  }
  check();
}

export function isAuthInitialized(): { initialized: boolean; envOverride: boolean } {
  const envPass = (process.env.ADMIN_PASSCODE || '').trim();
  const count = (db.prepare("SELECT COUNT(*) as cnt FROM users WHERE role = 'admin'").get() as { cnt: number }).cnt;
  return {
    initialized: count > 0,
    envOverride: envPass.length > 0,
  };
}

export function setupInitialAccounts(adminPassword: string, salesmanPassword: string) {
  const { initialized } = isAuthInitialized();
  if (initialized) {
    throw new Error('Accounts have already been configured.');
  }
  if (!adminPassword || adminPassword.length < 4) {
    throw new Error('Admin password must be at least 4 characters.');
  }
  if (!salesmanPassword || salesmanPassword.length < 4) {
    throw new Error('Salesman password must be at least 4 characters.');
  }

  const now = new Date().toISOString();
  return runInTransaction(() => {
    const adminHash = hashPassword(adminPassword);
    const salesHash = hashPassword(salesmanPassword);

    const adminRes = db
      .prepare(
        `INSERT INTO users (username, display_name, role, password_hash, active, created_at)
         VALUES ('admin', 'Admin (Head Office)', 'admin', ?, 1, ?)`
      )
      .run(adminHash, now);

    db.prepare(
      `INSERT INTO users (username, display_name, role, password_hash, active, created_at)
       VALUES ('salesman', 'Salesman', 'salesman', ?, 1, ?)`
    ).run(salesHash, now);

    logActivity('admin', 'admin', 'Account Setup', 'Auth', 'admin, salesman', 'Initial Admin and Salesman passwords configured.');

    const user: AuthUser = {
      id: Number(adminRes.lastInsertRowid),
      username: 'admin',
      displayName: 'Admin (Head Office)',
      role: 'admin',
    };
    return {
      user,
      token: signToken(user),
      permissions: getEffectivePermissions('admin'),
    };
  });
}

export function authenticateUser(usernameInput: string, passwordInput: string) {
  const username = usernameInput.trim().toLowerCase();
  const envPass = (process.env.ADMIN_PASSCODE || '').trim();

  if (username === 'admin' && envPass.length > 0) {
    const a = Buffer.from(passwordInput, 'utf-8');
    const b = Buffer.from(envPass, 'utf-8');
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
      const dbAdmin = db
        .prepare("SELECT id, username, display_name, role FROM users WHERE username = 'admin'")
        .get() as { id: number; username: string; display_name: string; role: 'admin' } | undefined;
      const user: AuthUser = dbAdmin
        ? { id: dbAdmin.id, username: dbAdmin.username, displayName: dbAdmin.display_name, role: 'admin' }
        : { id: 0, username: 'admin', displayName: 'Admin (Head Office)', role: 'admin' };
      return {
        user,
        token: signToken(user),
        permissions: getEffectivePermissions('admin'),
      };
    }
    return null;
  }

  const row = db
    .prepare('SELECT id, username, display_name, role, password_hash, active FROM users WHERE LOWER(username) = ?')
    .get(username) as
    | { id: number; username: string; display_name: string; role: 'admin' | 'salesman'; password_hash: string; active: number }
    | undefined;

  if (!row || !row.active) return null;
  if (!verifyPassword(passwordInput, row.password_hash)) return null;

  const user: AuthUser = {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    role: row.role,
  };
  return {
    user,
    token: signToken(user),
    permissions: getEffectivePermissions(user.role),
  };
}
