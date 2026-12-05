import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Anchor as AnchorIcon, CircleCheck, ExternalLink, Link2, Link2Off } from 'lucide-react';
import { useState } from 'react';
import {
  Badge,
  Button,
  Card,
  Detail,
  EmptyState,
  ErrorNotice,
  Mono,
  PageHeader,
  Spinner,
  StatTile,
} from '../../components/ui';
import { api, apiUrl, query } from '../../lib/api';
import { useUser } from '../../lib/auth';
import { formatDateTime, formatNumber, plural, shortHash } from '../../lib/format';
import type { Anchor, AnchorList } from '../../lib/types';

const PAGE_SIZE = 20;

export default function Anchors() {
  const user = useUser();
  const queryClient = useQueryClient();
  const [page, setPage] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const anchors = useQuery({
    queryKey: ['anchors', page],
    queryFn: () => api<AnchorList>(`/v1/anchors${query({ limit: PAGE_SIZE, offset: page * PAGE_SIZE })}`),
    placeholderData: keepPreviousData,
  });

  const run = useMutation({
    mutationFn: () => api<{ anchor: Anchor | null }>('/v1/anchors/run', { method: 'POST' }),
    onSuccess: async ({ anchor }) => {
      setNotice(
        anchor
          ? `Anchored ${plural(anchor.eventCount, 'event')} under root ${shortHash(anchor.merkleRoot)}${anchor.status === 'onchain' ? ' on-chain' : ' (off-chain: no blockchain configured)'}.`
          : 'Nothing to anchor: every event is already covered by a root.',
      );
      setPage(0);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['anchors'] }),
        queryClient.invalidateQueries({ queryKey: ['stats'] }),
        queryClient.invalidateQueries({ queryKey: ['lot'] }),
      ]);
    },
  });

  if (anchors.isPending) return <Spinner className="py-24" />;
  if (anchors.isError) return <ErrorNotice error={anchors.error} onRetry={() => void anchors.refetch()} />;
  const { chain, total, pendingEvents } = anchors.data;
  const onChain = chain.mode === 'evm';

  return (
    <>
      <PageHeader
        title="Blockchain anchors"
        description="Batches of signed events are hashed into a Merkle tree and only the 32-byte root is written on-chain. Anyone can then prove an event existed, unchanged, at that time, without the chain ever seeing business data."
        actions={
          user.role !== 'viewer' && (
            <Button
              icon={AnchorIcon}
              loading={run.isPending}
              disabled={pendingEvents === 0}
              onClick={() => run.mutate()}
            >
              Anchor {pendingEvents > 0 ? formatNumber(pendingEvents) : ''} pending now
            </Button>
          )
        }
      />

      {notice && (
        <p
          role="status"
          className="mb-6 flex items-center gap-2 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800 ring-1 ring-emerald-200"
        >
          <CircleCheck className="size-4 shrink-0" aria-hidden /> {notice}
        </p>
      )}
      {run.isError && <ErrorNotice error={run.error} className="mb-6" />}

      <div className="grid gap-4 sm:grid-cols-3">
        <StatTile label="Anchored batches" value={formatNumber(total)} icon={AnchorIcon} />
        <StatTile
          label="Events waiting"
          value={formatNumber(pendingEvents)}
          hint="Anchored automatically on the schedule"
        />
        <StatTile
          label="Blockchain"
          icon={onChain ? Link2 : Link2Off}
          value={<span className="text-lg">{onChain ? chain.network : 'Not connected'}</span>}
          hint={onChain ? `Chain ID ${chain.chainId}` : 'Roots are kept off-chain until CHAIN_MODE=evm'}
        />
      </div>

      {onChain && chain.contractAddress && (
        <Card className="mt-6">
          <dl className="grid gap-4 sm:grid-cols-3">
            <Detail label="Registry contract">
              <Mono value={chain.contractAddress} />
            </Detail>
            <Detail label="Network">{chain.network}</Detail>
            <Detail label="Explorer">
              {chain.explorerUrl ? (
                <a
                  href={chain.explorerUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-teal-700 hover:underline"
                >
                  Open <ExternalLink className="size-3.5" aria-hidden />
                </a>
              ) : (
                'Local node'
              )}
            </Detail>
          </dl>
        </Card>
      )}

      <Card title="Merkle roots" padded={false} className="mt-6">
        {anchors.data.anchors.length === 0 ? (
          <EmptyState icon={AnchorIcon} title="No anchors yet">
            Record some events, then anchor them.
          </EmptyState>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-slate-50 text-xs text-slate-500">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">Merkle root</th>
                    <th className="px-4 py-2.5 text-right font-medium">Events</th>
                    <th className="px-4 py-2.5 font-medium">Status</th>
                    <th className="px-4 py-2.5 font-medium">Transaction</th>
                    <th className="px-4 py-2.5 text-right font-medium">Block</th>
                    <th className="px-4 py-2.5 font-medium">Anchored</th>
                    <th className="px-4 py-2.5 font-medium">
                      <span className="sr-only">Proof document</span>
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {anchors.data.anchors.map((anchor) => (
                    <tr key={anchor.id}>
                      <td className="px-4 py-3">
                        <Mono value={anchor.merkleRoot} display={shortHash(anchor.merkleRoot, 8)} />
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums">
                        {formatNumber(anchor.eventCount)}
                        <span className="block text-xs text-slate-400">
                          #{anchor.firstSeq}–{anchor.lastSeq}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        {anchor.status === 'onchain' ? (
                          <Badge tone="emerald">On-chain</Badge>
                        ) : (
                          <Badge>Off-chain</Badge>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        {anchor.txHash ? (
                          anchor.explorerTxUrl ? (
                            <a
                              href={anchor.explorerTxUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 font-mono text-xs text-teal-700 hover:underline"
                            >
                              {shortHash(anchor.txHash)} <ExternalLink className="size-3" aria-hidden />
                            </a>
                          ) : (
                            <Mono value={anchor.txHash} display={shortHash(anchor.txHash)} />
                          )
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums">{anchor.blockNumber ?? '—'}</td>
                      <td className="px-4 py-3 whitespace-nowrap text-slate-600">
                        {formatDateTime(anchor.createdAt)}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <a
                          href={apiUrl(`/v1/public/anchors/${anchor.merkleRoot}`)}
                          target="_blank"
                          rel="noreferrer"
                          className="text-xs font-medium text-teal-700 hover:underline"
                        >
                          Proof JSON
                        </a>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {total > PAGE_SIZE && (
              <div className="flex items-center justify-between border-t border-slate-100 px-4 py-3 text-sm text-slate-600">
                <span className="tabular-nums">
                  {page * PAGE_SIZE + 1}–{Math.min((page + 1) * PAGE_SIZE, total)} of {formatNumber(total)}
                </span>
                <div className="flex gap-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={page === 0}
                    onClick={() => setPage(page - 1)}
                  >
                    Previous
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={(page + 1) * PAGE_SIZE >= total}
                    onClick={() => setPage(page + 1)}
                  >
                    Next
                  </Button>
                </div>
              </div>
            )}
          </>
        )}
      </Card>
    </>
  );
}
