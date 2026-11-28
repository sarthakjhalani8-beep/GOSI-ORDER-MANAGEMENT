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
    <div className="space-y-4">
      <div className="bg-white border border-neutral-200 rounded p-3 flex items-center gap-3">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-neutral-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              load(e.target.value);
            }}
            placeholder="Filter by user, action, ORD#, WO#, SKU..."
            className="w-full pl-9 pr-3 py-1.5 text-sm border border-neutral-300 rounded focus:outline-none focus:border-neutral-900"
          />
        </div>
      </div>

      <div className="bg-white border border-neutral-200 rounded overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm border-collapse">
            <thead>
              <tr className="bg-[#1F2937] text-white text-left">
                <th className="py-2.5 px-3 font-medium">Timestamp</th>
                <th className="py-2.5 px-3 font-medium">User</th>
                <th className="py-2.5 px-3 font-medium">Action</th>
                <th className="py-2.5 px-3 font-medium">Reference</th>
                <th className="py-2.5 px-3 font-medium">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-200">
              {loading ? (
                <tr>
                  <td colSpan={5} className="py-8 text-center text-neutral-500">
                    Loading activity log...
                  </td>
                </tr>
              ) : logs.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-8 text-center text-neutral-500">
                    No activity records found.
                  </td>
                </tr>
              ) : (
                logs.map((l) => (
                  <tr key={l.id} className="hover:bg-neutral-50">
                    <td className="py-2 px-3 font-mono text-xs text-neutral-600 whitespace-nowrap">
                      {l.created_at.replace('T', ' ').slice(0, 19)}
                    </td>
                    <td className="py-2 px-3 text-xs font-medium text-neutral-900">
                      {l.username} ({l.user_role})
                    </td>
                    <td className="py-2 px-3 font-medium text-neutral-900">{l.action}</td>
                    <td className="py-2 px-3 font-mono text-xs text-[#926314]">{l.entity_ref}</td>
                    <td className="py-2 px-3 text-neutral-700">{l.details}</td>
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
