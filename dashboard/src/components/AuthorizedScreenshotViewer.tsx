import { useEffect, useState } from 'react';
import { api } from '../api/client';

export function AuthorizedScreenshotViewer({ mediaRef }: { mediaRef: string }) {
  const [open, setOpen] = useState(false);
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    return () => {
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    };
  }, [blobUrl]);

  const handleToggle = async () => {
    if (open) {
      setOpen(false);
      return;
    }
    setOpen(true);
    if (blobUrl) return;
    setLoading(true);
    setError(null);
    try {
      const url = await api.fetchScreenshotObjectUrl(mediaRef);
      setBlobUrl(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load screenshot');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="mt-3">
      <button
        type="button"
        onClick={() => void handleToggle()}
        className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-semibold text-blue-700 hover:bg-blue-100"
      >
        {open ? 'Hide Authorized Screenshot' : 'View Authorized Screenshot'}
      </button>

      {open && (
        <div className="mt-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
          {loading && <p className="text-xs text-slate-500">Decrypting authorized screenshot...</p>}
          {error && <p className="text-xs text-rose-600">{error}</p>}
          {blobUrl && (
            <img
              src={blobUrl}
              alt="Authorized safety context capture"
              className="max-h-96 rounded-md border border-slate-200 object-contain"
            />
          )}
        </div>
      )}
    </div>
  );
}
