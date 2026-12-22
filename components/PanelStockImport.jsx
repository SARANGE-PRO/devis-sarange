'use client';

import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, FileUp, Loader2, PackageCheck } from 'lucide-react';

import { useFirebaseAuth } from '@/components/FirebaseProvider';

const formatDay = (iso) => (iso ? iso.split('-').reverse().join('/') : '');

/** Import du stock ACBAT (.xlsx) qui alimente le catalogue client « en stock ». */
export default function PanelStockImport() {
  const { user } = useFirebaseAuth();
  const inputRef = useRef(null);
  const [stock, setStock] = useState(null);
  const [status, setStatus] = useState('loading'); // loading | idle | importing
  const [error, setError] = useState('');
  const [justImported, setJustImported] = useState(false);

  const request = async (options = {}) => {
    const idToken = await user.getIdToken();
    const response = await fetch('/api/panel-stock/import', {
      ...options,
      headers: { Authorization: `Bearer ${idToken}` },
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || 'Une erreur est survenue.');
    return payload.stock;
  };

  useEffect(() => {
    if (!user) return undefined;
    let cancelled = false;
    request()
      .then((value) => !cancelled && setStock(value))
      .catch((requestError) => !cancelled && setError(requestError.message))
      .finally(() => !cancelled && setStatus('idle'));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  const handleFile = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setStatus('importing');
    setError('');
    setJustImported(false);
    try {
      const body = new FormData();
      body.append('file', file);
      setStock(await request({ method: 'POST', body }));
      setJustImported(true);
    } catch (importError) {
      setError(importError.message);
    } finally {
      setStatus('idle');
    }
  };

  const items = stock?.items || [];
  const modelCount = new Set(items.map((item) => item.id)).size;
  const importing = status === 'importing';

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 items-center gap-2">
          <div className="rounded-xl bg-sky-100 p-2 text-sky-600">
            <PackageCheck size={18} />
          </div>
          <div className="min-w-0">
            <p className="text-xs font-black uppercase tracking-widest text-sky-600">Stock ACBAT</p>
            <h3 className="text-lg font-bold text-slate-900">
              {status === 'loading'
                ? 'Chargement…'
                : items.length
                  ? `${modelCount} modèle${modelCount > 1 ? 's' : ''} en stock au ${formatDay(stock.stockDate)}`
                  : 'Aucun stock importé'}
            </h3>
          </div>
        </div>
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          disabled={!user || importing}
          className="inline-flex items-center justify-center gap-2 rounded-xl bg-orange-500 px-4 py-2.5 text-sm font-bold text-white transition-colors hover:bg-orange-600 disabled:opacity-60"
        >
          {importing ? <Loader2 size={15} className="animate-spin" /> : <FileUp size={15} />}
          {importing ? 'Import en cours…' : 'Importer le fichier Excel'}
        </button>
        <input ref={inputRef} type="file" accept=".xlsx" onChange={handleFile} className="hidden" />
      </div>

      <p className="mt-3 text-sm text-slate-500">
        Déposez la liste envoyée par ACBAT. Elle remplace la précédente et met aussitôt à jour le
        catalogue « en stock ». Les quantités ne sont visibles qu&apos;ici, jamais par le client.
      </p>

      <div aria-live="polite">
        {error && (
          <p className="mt-3 flex items-start gap-2 rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700">
            <AlertTriangle size={16} className="mt-0.5 shrink-0" /> {error}
          </p>
        )}
        {justImported && (
          <p className="mt-3 rounded-xl bg-emerald-50 px-3 py-2 text-sm font-semibold text-emerald-700">
            Stock mis à jour. Le lien client l&apos;affiche dans la minute.
          </p>
        )}
        {stock?.ignored?.length > 0 && (
          <div className="mt-3 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-800">
            <p className="font-semibold">Lignes non reconnues, absentes du catalogue :</p>
            <ul className="mt-1 list-disc pl-5">
              {stock.ignored.map((line, index) => (
                <li key={`${index}-${line}`}>{line}</li>
              ))}
            </ul>
          </div>
        )}
      </div>

      {items.length > 0 && (
        <details className="mt-4">
          <summary className="cursor-pointer text-sm font-semibold text-slate-700">
            Voir le détail et les quantités
          </summary>
          <ul className="mt-3 grid gap-x-6 text-sm sm:grid-cols-2">
            {items.map((item) => (
              <li
                key={`${item.id}-${item.finishKey}`}
                className="flex items-baseline justify-between gap-3 border-b border-slate-100 py-1.5"
              >
                <span className="min-w-0">
                  <span className="font-semibold text-slate-800">{item.id}</span>{' '}
                  <span className="text-slate-500">{item.finishLabel}</span>
                </span>
                <span className="font-bold tabular-nums text-slate-700">{item.quantity}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
