import { useEffect, useState, type FormEvent } from 'react';
import { Database, FileSpreadsheet, Plus, Save } from 'lucide-react';
import { apiFetch, downloadAuthFile } from '../api';
import type { ManufacturerItem, PermissionsMap } from '../types';
import { NumericInput } from './NumericInput';

interface SettingsViewProps {
  onSettingsUpdated: () => void;
}

interface UserRow {
  id: number;
  username: string;
  display_name: string;
  role: 'admin' | 'salesman';
  active: number;
}

const PERMISSION_LABELS: Array<{ key: string; label: string; adminOnly?: boolean }> = [
  { key: 'view_catalog', label: 'View catalog & stock availability' },
  { key: 'create_edit_unassigned_order', label: 'Create new orders & edit own Unassigned orders' },
  { key: 'view_all_orders', label: 'View all orders' },
  { key: 'view_demand_summary', label: 'View Demand Summary (without weight unless enabled)' },
  { key: 'assign_work_order', label: 'Assign Work Orders & download vendor sheet' },
  { key: 'receive_qc_distribute', label: 'Receive goods, record QC & change distribution' },
  { key: 'mark_delivery', label: 'Mark client delivery' },
  { key: 'view_inventory', label: 'View inventory' },
  { key: 'stock_adjustment', label: 'Stock adjustment (edit physical stock counts)' },
  { key: 'cancel_short_close_order', label: 'Cancel orders or short-close work orders' },
  { key: 'manage_catalog', label: 'Add or edit designs, variations, photos, and Inactive status' },
  { key: 'view_weight', label: 'View approximate weight (gm)' },
  { key: 'view_analytics', label: 'View Analytics' },
  { key: 'manage_settings', label: 'Manufacturers, MOQ, users & settings (Admin only)', adminOnly: true },
];

export function SettingsView({ onSettingsUpdated }: SettingsViewProps) {
  const [permissions, setPermissions] = useState<PermissionsMap>({});
  const [deliveryMode, setDeliveryMode] = useState<'simple' | 'detailed'>('simple');
  const [manufacturers, setManufacturers] = useState<ManufacturerItem[]>([]);
  const [users, setUsers] = useState<UserRow[]>([]);
  const [lastBackupAt, setLastBackupAt] = useState('');
  const [backupFiles, setBackupFiles] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  // New / Edit manufacturer
  const [newMfgName, setNewMfgName] = useState('');
  const [newMfgLead, setNewMfgLead] = useState(10);
  const [newMfgMoq, setNewMfgMoq] = useState(15);

  // User password reset / add
  const [passwordUpdates, setPasswordUpdates] = useState<Record<number, string>>({});
  const [newUser, setNewUser] = useState({ username: '', displayName: '', role: 'salesman', password: '' });

  async function loadSettings() {
    setLoading(true);
    try {
      const res = await apiFetch<{
        permissions: PermissionsMap;
        deliveryMode: 'simple' | 'detailed';
        manufacturers: ManufacturerItem[];
        users: UserRow[];
        lastBackupAt: string;
        backupFiles: string[];
      }>('/api/settings');
      setPermissions(res.permissions);
      setDeliveryMode(res.deliveryMode);
      setManufacturers(res.manufacturers);
      setUsers(res.users);
      setLastBackupAt(res.lastBackupAt);
      setBackupFiles(res.backupFiles);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load settings');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadSettings();
  }, []);

  async function togglePermission(key: string) {
    const next = { ...permissions, [key]: !permissions[key] };
    setPermissions(next);
    setMessage('');
    try {
      await apiFetch('/api/settings/permissions', {
        method: 'PUT',
        body: JSON.stringify({ permissions: next }),
      });
      setMessage('Salesman permissions updated.');
      onSettingsUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save permissions');
    }
  }

  async function changeDeliveryMode(mode: 'simple' | 'detailed') {
    setDeliveryMode(mode);
    setMessage('');
    try {
      await apiFetch('/api/settings/delivery-mode', {
        method: 'PUT',
        body: JSON.stringify({ deliveryMode: mode }),
      });
      setMessage(`Delivery workflow updated to ${mode}.`);
      onSettingsUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update delivery mode');
    }
  }

  async function saveManufacturer(m: ManufacturerItem) {
    setMessage('');
    setError('');
    try {
      await apiFetch('/api/settings/manufacturers', {
        method: 'POST',
        body: JSON.stringify({
          id: m.id,
          name: m.name,
          leadDays: m.lead_days,
          moqPerDesign: m.moq_per_design,
          active: m.active === 1,
        }),
      });
      setMessage(`Saved ${m.name}.`);
      await loadSettings();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save manufacturer');
    }
  }

  async function addManufacturer(e: FormEvent) {
    e.preventDefault();
    if (!newMfgName.trim()) return;
    try {
      await apiFetch('/api/settings/manufacturers', {
        method: 'POST',
        body: JSON.stringify({ name: newMfgName.trim(), leadDays: newMfgLead, moqPerDesign: newMfgMoq }),
      });
      setNewMfgName('');
      setMessage('Added manufacturer.');
      await loadSettings();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add manufacturer');
    }
  }

  async function saveUserPassword(u: UserRow) {
    const pw = passwordUpdates[u.id] || '';
    if (pw.length < 4) {
      setError('Password must be at least 4 characters.');
      return;
    }
    try {
      await apiFetch('/api/settings/users', {
        method: 'POST',
        body: JSON.stringify({ id: u.id, displayName: u.display_name, password: pw, active: u.active === 1 }),
      });
      setPasswordUpdates((prev) => ({ ...prev, [u.id]: '' }));
      setMessage(`Updated password for ${u.username}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Password update failed');
    }
  }

  async function createUser(e: FormEvent) {
    e.preventDefault();
    try {
      await apiFetch('/api/settings/users', {
        method: 'POST',
        body: JSON.stringify(newUser),
      });
      setNewUser({ username: '', displayName: '', role: 'salesman', password: '' });
      setMessage('Created new user login.');
      await loadSettings();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create user');
    }
  }

  async function triggerManualBackup() {
    try {
      const res = await apiFetch<{ lastBackupAt: string }>('/api/backup/trigger', { method: 'POST' });
      setLastBackupAt(res.lastBackupAt);
      setMessage('Daily backup snapshot completed.');
      await loadSettings();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Backup failed');
    }
  }

  if (loading) {
    return <div className="bg-white border border-neutral-200 rounded p-8 text-center text-sm text-neutral-500">Loading settings...</div>;
  }

  return (
    <div className="space-y-6">
      {message && <div className="px-4 py-2.5 text-sm text-emerald-800 bg-emerald-50 border border-emerald-200 rounded">{message}</div>}
      {error && <div className="px-4 py-2.5 text-sm text-red-700 bg-red-50 border border-red-200 rounded">{error}</div>}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
        {/* 1. Salesman Permissions */}
        <div className="bg-white border border-neutral-200 rounded overflow-hidden">
          <div className="px-4 py-3 border-b border-neutral-200 bg-neutral-50">
            <h2 className="text-sm font-semibold text-neutral-900">Salesman Permissions</h2>
            <p className="text-xs text-neutral-500">Toggle what the Salesman login can see or do.</p>
          </div>
          <div className="divide-y divide-neutral-200">
            {PERMISSION_LABELS.map((item) => {
              const checked = item.adminOnly ? false : Boolean(permissions[item.key]);
              return (
                <label
                  key={item.key}
                  className={`px-4 py-2.5 flex items-center justify-between gap-4 text-sm ${
                    item.adminOnly ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer hover:bg-neutral-50'
                  }`}
                >
                  <span className="text-neutral-800">{item.label}</span>
                  <input
                    type="checkbox"
                    disabled={item.adminOnly}
                    checked={checked}
                    onChange={() => togglePermission(item.key)}
                    className="w-4 h-4 accent-neutral-900"
                  />
                </label>
              );
            })}
          </div>
        </div>

        <div className="space-y-6">
          {/* 2. Delivery Mode */}
          <div className="bg-white border border-neutral-200 rounded p-4 space-y-3">
            <div>
              <h2 className="text-sm font-semibold text-neutral-900">Client Delivery Workflow</h2>
              <p className="text-xs text-neutral-500">Choose Simple daily marking or Detailed Delivery Note with PDF.</p>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => changeDeliveryMode('simple')}
                className={`p-3 text-left border rounded ${
                  deliveryMode === 'simple' ? 'border-neutral-900 bg-neutral-50' : 'border-neutral-200 hover:bg-neutral-50'
                }`}
              >
                <div className="text-sm font-semibold text-neutral-900">Simple (Default)</div>
                <div className="text-xs text-neutral-500 mt-0.5">Quick &quot;Mark Delivered&quot; with qty and date</div>
              </button>
              <button
                type="button"
                onClick={() => changeDeliveryMode('detailed')}
                className={`p-3 text-left border rounded ${
                  deliveryMode === 'detailed' ? 'border-neutral-900 bg-neutral-50' : 'border-neutral-200 hover:bg-neutral-50'
                }`}
              >
                <div className="text-sm font-semibold text-neutral-900">Detailed (Optional)</div>
                <div className="text-xs text-neutral-500 mt-0.5">Courier/vehicle note + Delivery Note PDF</div>
              </button>
            </div>
          </div>

          {/* 3. Manufacturers & MOQ */}
          <div className="bg-white border border-neutral-200 rounded overflow-hidden">
            <div className="px-4 py-3 border-b border-neutral-200 bg-neutral-50">
              <h2 className="text-sm font-semibold text-neutral-900">Manufacturers & MOQ</h2>
            </div>
            <div className="p-4 space-y-3">
              <table className="w-full text-sm border-collapse">
                <thead>
                  <tr className="bg-[#1F2937] text-white text-left">
                    <th className="py-2 px-3 font-medium">Name</th>
                    <th className="py-2 px-3 font-medium text-right">Lead Days</th>
                    <th className="py-2 px-3 font-medium text-right">MOQ / Design</th>
                    <th className="py-2 px-3 text-right" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-200">
                  {manufacturers.map((m) => (
                    <tr key={m.id}>
                      <td className="py-2 px-3 font-medium text-neutral-900">{m.name}</td>
                      <td className="py-2 px-3 text-right">
                        <NumericInput
                          min={1}
                          value={m.lead_days}
                          onChange={(val) =>
                            setManufacturers((prev) =>
                              prev.map((x) => (x.id === m.id ? { ...x, lead_days: val } : x))
                            )
                          }
                          className="w-16 px-2 py-1 text-right font-mono border border-neutral-300 rounded focus:outline-none focus:border-neutral-900"
                        />
                      </td>
                      <td className="py-2 px-3 text-right">
                        <NumericInput
                          min={1}
                          value={m.moq_per_design}
                          onChange={(val) =>
                            setManufacturers((prev) =>
                              prev.map((x) => (x.id === m.id ? { ...x, moq_per_design: val } : x))
                            )
                          }
                          className="w-16 px-2 py-1 text-right font-mono border border-neutral-300 rounded focus:outline-none focus:border-neutral-900"
                        />
                      </td>
                      <td className="py-2 px-3 text-right">
                        <button
                          type="button"
                          onClick={() => saveManufacturer(m)}
                          className="text-xs font-medium text-[#926314] hover:underline inline-flex items-center gap-1"
                        >
                          <Save className="w-3.5 h-3.5" />
                          Save
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>

              <form onSubmit={addManufacturer} className="grid grid-cols-4 gap-2 pt-2 border-t border-neutral-200">
                <input
                  type="text"
                  value={newMfgName}
                  onChange={(e) => setNewMfgName(e.target.value)}
                  placeholder="New Vendor Name"
                  className="col-span-2 px-2.5 py-1.5 text-sm border border-neutral-300 rounded"
                />
                <NumericInput
                  min={1}
                  value={newMfgMoq}
                  onChange={(val) => setNewMfgMoq(val)}
                  placeholder="MOQ"
                  className="px-2.5 py-1.5 text-sm font-mono border border-neutral-300 rounded focus:outline-none focus:border-neutral-900"
                />
                <button type="submit" className="px-3 py-1.5 text-xs font-medium text-white bg-neutral-900 rounded flex items-center justify-center gap-1">
                  <Plus className="w-3.5 h-3.5" />
                  Add
                </button>
              </form>
            </div>
          </div>

          {/* 4. Backup & Full Excel Export */}
          <div className="bg-white border border-neutral-200 rounded p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-sm font-semibold text-neutral-900">Daily Automatic Backup & Data Export</h2>
                <p className="text-xs text-neutral-500">
                  Last daily snapshot: <span className="font-mono">{lastBackupAt ? lastBackupAt.replace('T', ' ').slice(0, 19) : 'Pending'}</span>
                  {backupFiles.length > 0 ? ` · ${backupFiles.length} snapshot(s) saved` : ''}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => downloadAuthFile('/api/backup/excel', `Gosi_Jewels_Full_Backup_${new Date().toISOString().slice(0, 10)}.xlsx`)}
                className="px-4 py-2 text-xs font-medium text-white bg-neutral-900 hover:bg-neutral-800 rounded flex items-center gap-1.5"
              >
                <FileSpreadsheet className="w-4 h-4" />
                Download Full Backup Excel
              </button>
              <button
                type="button"
                onClick={triggerManualBackup}
                className="px-4 py-2 text-xs font-medium border border-neutral-300 hover:bg-neutral-50 rounded flex items-center gap-1.5"
              >
                <Database className="w-4 h-4" />
                Run Snapshot Now
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* 5. Users / Passwords */}
      <div className="bg-white border border-neutral-200 rounded overflow-hidden">
        <div className="px-4 py-3 border-b border-neutral-200 bg-neutral-50">
          <h2 className="text-sm font-semibold text-neutral-900">User Logins (Admin & Salesman)</h2>
        </div>
        <div className="p-4 space-y-4">
          <table className="w-full text-sm border-collapse">
            <thead>
              <tr className="bg-[#1F2937] text-white text-left">
                <th className="py-2 px-3 font-medium">Username</th>
                <th className="py-2 px-3 font-medium">Display Name</th>
                <th className="py-2 px-3 font-medium">Role</th>
                <th className="py-2 px-3 font-medium">New Password</th>
                <th className="py-2 px-3 text-right" />
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-200">
              {users.map((u) => (
                <tr key={u.id}>
                  <td className="py-2 px-3 font-mono font-semibold text-neutral-900">{u.username}</td>
                  <td className="py-2 px-3 text-neutral-800">{u.display_name}</td>
                  <td className="py-2 px-3 capitalize text-neutral-600">{u.role}</td>
                  <td className="py-2 px-3">
                    <input
                      type="password"
                      value={passwordUpdates[u.id] || ''}
                      onChange={(e) => setPasswordUpdates((prev) => ({ ...prev, [u.id]: e.target.value }))}
                      placeholder="Set new password..."
                      className="px-2.5 py-1 text-xs border border-neutral-300 rounded w-48"
                    />
                  </td>
                  <td className="py-2 px-3 text-right">
                    <button
                      type="button"
                      onClick={() => saveUserPassword(u)}
                      className="text-xs font-medium text-[#926314] hover:underline"
                    >
                      Update Password
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          <form onSubmit={createUser} className="grid grid-cols-1 sm:grid-cols-5 gap-2 pt-3 border-t border-neutral-200">
            <input
              type="text"
              required
              value={newUser.username}
              onChange={(e) => setNewUser((p) => ({ ...p, username: e.target.value }))}
              placeholder="Username (e.g. salesman2)"
              className="px-2.5 py-1.5 text-sm border border-neutral-300 rounded"
            />
            <input
              type="text"
              required
              value={newUser.displayName}
              onChange={(e) => setNewUser((p) => ({ ...p, displayName: e.target.value }))}
              placeholder="Display Name"
              className="px-2.5 py-1.5 text-sm border border-neutral-300 rounded"
            />
            <select
              value={newUser.role}
              onChange={(e) => setNewUser((p) => ({ ...p, role: e.target.value }))}
              className="px-2.5 py-1.5 text-sm border border-neutral-300 rounded bg-white"
            >
              <option value="salesman">Salesman</option>
              <option value="admin">Admin</option>
            </select>
            <input
              type="password"
              required
              minLength={4}
              value={newUser.password}
              onChange={(e) => setNewUser((p) => ({ ...p, password: e.target.value }))}
              placeholder="Password (min 4 chars)"
              className="px-2.5 py-1.5 text-sm border border-neutral-300 rounded"
            />
            <button type="submit" className="px-3 py-1.5 text-xs font-medium text-white bg-neutral-900 rounded">
              Add Login
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
