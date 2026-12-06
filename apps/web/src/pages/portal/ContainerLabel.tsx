import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Printer } from 'lucide-react';
import { Link, useParams } from 'react-router';
import { Button, ErrorNotice, Spinner } from '../../components/ui';
import { api } from '../../lib/api';
import { countryName, formatDate, formatNumber } from '../../lib/format';
import type { ContainerLabel as Label } from '../../lib/types';
import { formatSscc, KIND_LABEL } from './Containers';

/**
 * A logistic label for one case or pallet, sized for 4×6 in (102 × 152 mm) label printers: ship-from and
 * ship-to, the contents, and the SSCC as a GS1 Digital Link QR code with its human-readable form.
 */
export default function ContainerLabel() {
  const { id = '' } = useParams();
  const label = useQuery({
    queryKey: ['container-label', id],
    queryFn: () => api<Label>(`/v1/containers/${id}/label`),
  });

  if (label.isPending) return <Spinner className="py-24" />;
  if (label.isError) {
    return (
      <div className="mx-auto max-w-xl p-6">
        <ErrorNotice error={label.error} onRetry={() => void label.refetch()} />
      </div>
    );
  }
  const data = label.data;

  return (
    <div className="min-h-dvh bg-slate-100 print:bg-white">
      <style>{'@page { size: 4in 6in; margin: 0; }'}</style>
      <div className="sticky top-0 z-10 border-b border-slate-200 bg-white print:hidden">
        <div className="mx-auto flex max-w-3xl items-center gap-3 px-4 py-3">
          <Link
            to={`/app/containers/${id}`}
            className="inline-flex items-center gap-1 text-sm text-slate-600 hover:text-slate-900"
          >
            <ArrowLeft className="size-4" aria-hidden /> Back to {KIND_LABEL[data.kind].toLowerCase()}
          </Link>
          <p className="min-w-0 flex-1 truncate text-sm text-slate-500">4×6 in logistic label</p>
          <Button icon={Printer} onClick={() => window.print()}>
            Print
          </Button>
        </div>
      </div>

      <div className="flex justify-center p-6 print:p-0">
        <article className="flex h-[6in] w-[4in] flex-col bg-white text-[11px] leading-tight text-slate-900 shadow ring-1 ring-slate-300 print:shadow-none print:ring-0">
          <section className="grid grid-cols-2 border-b-2 border-slate-900">
            <div className="border-r border-slate-900 p-2">
              <p className="text-[9px] font-semibold tracking-wide text-slate-600 uppercase">From</p>
              <p className="font-semibold">{data.shipFrom.name}</p>
              {data.shipFrom.country && <p>{countryName(data.shipFrom.country)}</p>}
            </div>
            <div className="p-2">
              <p className="text-[9px] font-semibold tracking-wide text-slate-600 uppercase">To</p>
              {data.shipTo ? (
                <p className="font-semibold">{data.shipTo.name}</p>
              ) : (
                <p className="text-slate-500">—</p>
              )}
            </div>
          </section>

          <section className="flex-1 border-b-2 border-slate-900 p-2">
            <p className="flex justify-between text-[9px] font-semibold tracking-wide text-slate-600 uppercase">
              <span>
                {KIND_LABEL[data.kind]}
                {data.label ? ` · ${data.label}` : ''}
              </span>
              <span>{formatNumber(data.unitCount)} units</span>
            </p>
            <table className="mt-1 w-full">
              <thead>
                <tr className="text-left text-[9px] text-slate-600">
                  <th className="font-medium">Product / GTIN</th>
                  <th className="font-medium">Lot</th>
                  <th className="font-medium">Expiry</th>
                  <th className="text-right font-medium">Qty</th>
                </tr>
              </thead>
              <tbody>
                {data.contents.slice(0, 8).map((lot) => (
                  <tr key={lot.lotId} className="align-top">
                    <td className="pr-1">
                      <p className="truncate">{lot.productName}</p>
                      <p className="font-mono text-[10px]">{lot.gtin}</p>
                    </td>
                    <td className="pr-1 font-mono">{lot.lot}</td>
                    <td className="pr-1 whitespace-nowrap">{formatDate(lot.expiresOn)}</td>
                    <td className="text-right tabular-nums">{formatNumber(lot.units)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {data.contents.length > 8 && (
              <p className="mt-1 text-[10px] text-slate-600">
                and {data.contents.length - 8} more lots: scan the code for the full list.
              </p>
            )}
          </section>

          <section className="flex flex-col items-center gap-1 p-3">
            <img
              src={`data:image/svg+xml;utf8,${encodeURIComponent(data.qrSvg)}`}
              alt={`QR code for SSCC ${data.sscc}`}
              className="size-[1.9in]"
            />
            <p className="text-[9px] font-semibold tracking-wide text-slate-600 uppercase">SSCC</p>
            <p className="font-mono text-base font-semibold tracking-wider">(00) {formatSscc(data.sscc)}</p>
            <p className="max-w-full truncate font-mono text-[8px] text-slate-500">{data.url}</p>
          </section>
        </article>
      </div>
    </div>
  );
}
