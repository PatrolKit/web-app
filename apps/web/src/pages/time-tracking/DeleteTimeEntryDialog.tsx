import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { api, ApiError } from '../../lib/api';
import type { TimeEntryResponse } from '../../lib/api.types';
import { entryLine } from './addTimeEntry';

/**
 * Delete time entry (Plan 61). The server sets its events aside and records it in the
 * audit log, so it leaves the lists but nothing is erased.
 */
export default function DeleteTimeEntryDialog({ orgId, entry, onClose, onDeleted }: {
  orgId: string;
  entry: TimeEntryResponse;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const [refused, setRefused] = useState<string | null>(null);
  const remove = useMutation({
    mutationFn: () => api.timeClock.deleteEntry(orgId, entry.id),
    onMutate: () => setRefused(null),
    onSuccess: onDeleted,
    onError: (err) => {
      // Someone else deleted it first: what was asked for is done.
      if (err instanceof ApiError && err.status === 404) { onDeleted(); return; }
      setRefused(err instanceof ApiError ? err.message : 'That didn’t work. Try again.');
    },
  });

  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-start justify-center p-4 overflow-y-auto" onClick={onClose}
      onKeyDown={(e) => { if (e.key === 'Escape') onClose(); }}>
      <div role="dialog" aria-modal="true" aria-labelledby="delete-entry-title"
        className="w-full max-w-sm bg-surface-50 border border-gray-700 rounded-lg mt-16" onClick={(e) => e.stopPropagation()}>
        <div className="px-5 py-4 border-b border-gray-800">
          <h3 id="delete-entry-title" className="text-white font-semibold">Delete this time entry?</h3>
        </div>
        <div className="p-5 space-y-2 text-sm">
          <p className="text-white">{entry.patrollerName ?? 'Unknown patroller'} at {entryLine(entry)}.</p>
          <p className="text-gray-400">It’s kept in the audit log.</p>
          {refused && <p className="text-red-300" role="alert">{refused}</p>}
        </div>
        <div className="px-5 py-3 border-t border-gray-800 flex items-center justify-end gap-2">
          <button type="button" onClick={onClose} autoFocus
            className="text-sm px-3 py-1.5 rounded border border-gray-600 bg-surface-100 hover:bg-surface-200 text-gray-200">Cancel</button>
          <button type="button" disabled={remove.isPending} onClick={() => remove.mutate()}
            className="bg-red-600 hover:bg-red-700 disabled:opacity-40 text-white px-4 py-1.5 rounded text-sm font-medium">
            {remove.isPending ? 'Deleting…' : 'Delete'}
          </button>
        </div>
      </div>
    </div>
  );
}
