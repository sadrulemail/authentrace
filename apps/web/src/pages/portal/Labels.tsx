import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { ArrowLeft, Printer, ShieldAlert } from 'lucide-react';
import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { Button, ErrorNotice, Select, Spinner } from '../../components/ui';
import { api, query } from '../../lib/api';
import { formatDate, plural } from '../../lib/format';
import type { LabelSheet } from '../../lib/types';

const SHEET_SIZE = 60;

/**
 * Print-ready label sheet: one signed GS1 Digital Link QR code per unit, plus the one-time PIN
 * that goes under a scratch-off panel. Rendered outside the portal chrome so it prints cleanly.
 */
export default function Labels() {
  const { id = '' } = useParams();
  const [sheet, setSheet] = useState(0);
  const labels = useQuery({
    queryKey: ['labels', id, sheet],
    queryFn: () =>
      api<LabelSheet>(`/v1/lots/${id}/labels${query({ limit: SHEET_SIZE, offset: sheet * SHEET_SIZE })}`),
    placeholderData: keepPreviousData,
    staleTime: Infinity,
  });

  if (labels.isPending) return <Spinner className="py-24" />;
  if (labels.isError) {
    return (
      <div className="mx-auto max-w-xl p-6">
        <ErrorNotice error={labels.error} onRetry={() => void labels.refetch()} />
      </div>
    );
  }
  const data = labels.data;
  const sheets = Math.max(1, Math.ceil(data.total / SHEET_SIZE));

  return (
    <div className="min-h-dvh bg-slate-100 print:bg-white">
      <div className="sticky top-0 z-10 border-b border-slate-200 bg-white print:hidden">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-3 px-4 py-3">
          <Link
            to={`/app/lots/${id}`}
            className="inline-flex items-center gap-1 text-sm text-slate-600 hover:text-slate-900"
          >
            <ArrowLeft className="size-4" aria-hidden /> Back to lot
          </Link>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold text-slate-900">
              {data.product.name} · lot <span className="font-mono">{data.lot.lot}</span>
            </p>
            <p className="text-xs text-slate-500">
              {plural(data.total, 'unit')} · {SHEET_SIZE} labels per sheet
            </p>
          </div>
          {sheets > 1 && (
            <Select
              aria-label="Sheet"
              value={sheet}
              onChange={(event) => setSheet(Number(event.target.value))}
              className="w-auto py-1.5"
            >
              {Array.from({ length: sheets }, (_, index) => (
                <option key={index} value={index}>
                  Sheet {index + 1} of {sheets} (units {index * SHEET_SIZE + 1}–
                  {Math.min((index + 1) * SHEET_SIZE, data.total)})
                </option>
              ))}
            </Select>
          )}
          <Button icon={Printer} onClick={() => window.print()} loading={labels.isFetching}>
            Print
          </Button>
        </div>
        <div className="mx-auto flex max-w-5xl items-start gap-2 px-4 pb-3 text-xs text-amber-800">
          <ShieldAlert className="mt-px size-4 shrink-0" aria-hidden />
          <p>
            PINs prove a buyer holds the physical unit. Print them only in a controlled facility and cover
            each PIN with a scratch-off panel before the goods leave the plant.
          </p>
        </div>
      </div>

      <div className="mx-auto max-w-5xl p-4 print:max-w-none print:p-0">
        <ol className="grid grid-cols-2 gap-3 sm:grid-cols-3 print:grid-cols-3 print:gap-0">
          {data.labels.map((label) => (
            <li
              key={label.serial}
              className="flex break-inside-avoid gap-3 rounded-lg bg-white p-3 ring-1 ring-slate-200 print:rounded-none print:ring-slate-300"
            >
              <img
                src={`data:image/svg+xml;utf8,${encodeURIComponent(label.qrSvg)}`}
                alt={`QR code for serial ${label.serial}`}
                className="size-24 shrink-0 print:size-[26mm]"
              />
              <div className="min-w-0 text-[11px] leading-tight text-slate-800">
                <p className="truncate font-semibold">{data.product.name}</p>
                <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-1.5 font-mono">
                  <dt className="text-slate-500">(01)</dt>
                  <dd className="truncate">{data.product.gtin}</dd>
                  <dt className="text-slate-500">(10)</dt>
                  <dd className="truncate">{data.lot.lot}</dd>
                  <dt className="text-slate-500">(21)</dt>
                  <dd className="truncate">{label.serial}</dd>
                  {data.lot.expiresOn && (
                    <>
                      <dt className="text-slate-500">EXP</dt>
                      <dd>{formatDate(data.lot.expiresOn)}</dd>
                    </>
                  )}
                </dl>
                <div className="mt-1.5 rounded border border-dashed border-slate-400 px-1.5 py-0.5 text-center">
                  <span className="block text-[9px] tracking-wide text-slate-500 uppercase">
                    Scratch for PIN
                  </span>
                  <span className="font-mono text-xs font-semibold tracking-widest">{label.pin}</span>
                </div>
              </div>
            </li>
          ))}
        </ol>
        <p className="mt-4 text-center text-xs text-slate-500 print:hidden">
          Scan with any phone camera to open the verification page. Codes are signed by{' '}
          {data.product.manufacturer}.
        </p>
      </div>
    </div>
  );
}
