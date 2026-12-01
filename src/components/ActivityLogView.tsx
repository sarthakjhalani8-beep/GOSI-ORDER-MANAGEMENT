import { useEffect, useState } from 'react';
import { Search } from 'lucide-react';
import { apiFetch } from '../api';

interface LogRow {
  id: number;
  username: string;
  user_role: string;
  action: string;
  entity_type: string;
  entity_ref: string;
  details: string;
  created_at: string;
}

export function ActivityLogView() {
  const [logs, setLogs] = useState<LogRow[]>([]);
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);

  async function load(q = '') {
    setLoading(true);
    try {
      const res = await apiFetch<{ logs: LogRow[] }>(`/api/activity-log?q=${encodeURIComponent(q)}`);
      setLogs(res.logs);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  return (
    <div className="space-y-4 animate-fade-up">
      <div className="surface-card p-3.5 flex items-center gap-3">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              load(e.target.value);
            }}
            placeholder="Filter by user, action, ORD#, WO#, SKU..."
            className="w-full pl-9 pr-3 py-1.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-slate-900"
          />
        </div>
      </div>

      <div className="table-shell">
        <div className="overflow-x-auto">
          <table className="w-full text-sm border-collapse">
            <thead>
              <tr className="bg-slate-900 text-white text-left">
                <th className="py-2.5 px-3 font-semibold">Timestamp</th>
                <th className="py-2.5 px-3 font-semibold">User</th>
                <th className="py-2.5 px-3 font-semibold">Action</th>
                <th className="py-2.5 px-3 font-semibold">Reference</th>
                <th className="py-2.5 px-3 font-semibold">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200/80">
              {loading ? (
                <tr>
                  <td colSpan={5} className="py-8 text-center text-slate-500">
                    Loading activity log...
                  </td>
                </tr>
              ) : logs.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-8 text-center text-slate-500">
                    No activity records found.
                  </td>
                </tr>
              ) : (
                logs.map((l) => (
                  <tr key={l.id} className="hover:bg-slate-50/80 transition-colors">
                    <td className="py-2.5 px-3 font-mono text-xs text-slate-600 whitespace-nowrap">
                      {l.created_at.replace('T', ' ').slice(0, 19)}
                    </td>
                    <td className="py-2.5 px-3 text-xs font-semibold text-slate-900">
                      {l.username} ({l.user_role})
                    </td>
                    <td className="py-2.5 px-3 font-semibold text-slate-900">{l.action}</td>
                    <td className="py-2.5 px-3 font-mono font-bold text-xs text-[#9A6B16]">{l.entity_ref}</td>
                    <td className="py-2.5 px-3 text-slate-700">{l.details}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
