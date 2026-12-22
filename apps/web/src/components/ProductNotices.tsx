import { NOTICE_KINDS, type NoticeKind } from '@authentrace/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, Megaphone, ShieldAlert, TriangleAlert, X } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { api } from '../lib/api';
import { useUser } from '../lib/auth';
import { formatDateTime } from '../lib/format';
import type { Notice, Product } from '../lib/types';
import { Badge, Button, Card, ErrorNotice, Field, Input, Select, Spinner, Textarea } from './ui';

const KIND_LABEL: Record<NoticeKind, string> = {
  counterfeit_warning: 'Counterfeit warning',
  safety_notice: 'Safety notice',
};

/**
 * Counterfeit warnings and safety notices about one product. A live notice is shown on every scan
 * of the product and on the public alerts page until it is withdrawn.
 */
export function ProductNotices({
  product,
  canPublish,
  onClose,
}: {
  product: Product;
  canPublish: boolean;
  onClose: () => void;
}) {
  const user = useUser();
  const queryClient = useQueryClient();
  const queryKey = ['notices', product.id];
  const notices = useQuery({
    queryKey,
    queryFn: () => api<Notice[]>(`/v1/products/${product.id}/notices`),
  });
  const withdraw = useMutation({
    mutationFn: (id: string) => api<Notice>(`/v1/notices/${id}/withdraw`, { method: 'POST' }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey }),
  });
  const isOwner = product.manufacturer.id === user.organization.id;

  return (
    <Card
      title={`Notices about ${product.name}`}
      description="Live notices appear on every scan of this product and on the public alerts page. Withdrawn ones stay on record."
      actions={
        <Button variant="ghost" icon={X} aria-label="Close notices" onClick={onClose}>
          Close
        </Button>
      }
      className="mb-6"
    >
      {canPublish && (
        <NoticeForm product={product} onPublished={() => queryClient.invalidateQueries({ queryKey })} />
      )}

      <div className="mt-6">
        {notices.isPending ? (
          <Spinner className="py-8" />
        ) : notices.isError ? (
          <ErrorNotice error={notices.error} />
        ) : notices.data.length === 0 ? (
          <p className="text-sm text-slate-500">No notices about this product yet.</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {notices.data.map((notice) => {
              const Icon = notice.kind === 'counterfeit_warning' ? ShieldAlert : TriangleAlert;
              const mayWithdraw =
                !notice.withdrawnAt &&
                user.role !== 'viewer' &&
                (notice.publisher.id === user.organization.id ||
                  isOwner ||
                  user.organization.type === 'platform');
              return (
                <li key={notice.id} className="flex gap-3 py-3">
                  <Icon
                    className={`mt-0.5 size-4 shrink-0 ${notice.withdrawnAt ? 'text-slate-400' : notice.kind === 'counterfeit_warning' ? 'text-rose-600' : 'text-amber-600'}`}
                    aria-hidden
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="font-medium text-slate-900">{notice.title}</p>
                      <Badge tone={notice.kind === 'counterfeit_warning' ? 'rose' : 'amber'}>
                        {KIND_LABEL[notice.kind]}
                      </Badge>
                      {notice.withdrawnAt ? (
                        <Badge>Withdrawn {formatDateTime(notice.withdrawnAt)}</Badge>
                      ) : (
                        <Badge tone="emerald">Live</Badge>
                      )}
                    </div>
                    <p className="mt-1 text-sm whitespace-pre-line text-slate-700">{notice.body}</p>
                    <p className="mt-1 flex flex-wrap gap-x-3 text-xs text-slate-500">
                      <span>
                        {notice.publisher.name} · {formatDateTime(notice.publishedAt)}
                      </span>
                      {notice.url && (
                        <a
                          href={notice.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-teal-700 hover:underline"
                        >
                          More information <ExternalLink className="size-3" aria-hidden />
                        </a>
                      )}
                    </p>
                  </div>
                  {mayWithdraw && (
                    <Button
                      size="sm"
                      variant="secondary"
                      loading={withdraw.isPending && withdraw.variables === notice.id}
                      onClick={() => withdraw.mutate(notice.id)}
                    >
                      Withdraw
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {withdraw.isError && <ErrorNotice error={withdraw.error} className="mt-3" />}
      </div>
    </Card>
  );
}

function NoticeForm({ product, onPublished }: { product: Product; onPublished: () => void }) {
  const [form, setForm] = useState({
    kind: 'counterfeit_warning' as NoticeKind,
    title: '',
    body: '',
    url: '',
  });
  const publish = useMutation({
    mutationFn: () =>
      api<Notice>(`/v1/products/${product.id}/notices`, {
        method: 'POST',
        body: {
          kind: form.kind,
          title: form.title.trim(),
          body: form.body.trim(),
          url: form.url.trim() || undefined,
        },
      }),
    onSuccess: () => {
      setForm({ ...form, title: '', body: '', url: '' });
      onPublished();
    },
  });
  function submit(event: FormEvent) {
    event.preventDefault();
    publish.mutate();
  }
  return (
    <form onSubmit={submit} className="space-y-4 rounded-lg bg-slate-50 p-4 ring-1 ring-slate-200">
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Kind">
          {(props) => (
            <Select
              {...props}
              value={form.kind}
              onChange={(event) => setForm({ ...form, kind: event.target.value as NoticeKind })}
            >
              {NOTICE_KINDS.map((kind) => (
                <option key={kind} value={kind}>
                  {KIND_LABEL[kind]}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Title" className="sm:col-span-2">
          {(props) => (
            <Input
              {...props}
              required
              minLength={5}
              maxLength={120}
              placeholder={
                form.kind === 'counterfeit_warning'
                  ? 'e.g. Fake packs found in Dhaka markets'
                  : 'e.g. Do not microwave the lid'
              }
              value={form.title}
              onChange={(event) => setForm({ ...form, title: event.target.value })}
            />
          )}
        </Field>
        <Field
          label="What people should know and do"
          hint="Plain words: how to recognise the problem and what to do about it."
          className="sm:col-span-3"
        >
          {(props) => (
            <Textarea
              {...props}
              required
              minLength={10}
              maxLength={2000}
              value={form.body}
              onChange={(event) => setForm({ ...form, body: event.target.value })}
            />
          )}
        </Field>
        <Field label="Link to more information (optional)" className="sm:col-span-2">
          {(props) => (
            <Input
              {...props}
              type="url"
              placeholder="https://"
              value={form.url}
              onChange={(event) => setForm({ ...form, url: event.target.value })}
            />
          )}
        </Field>
        <div className="flex items-end justify-end">
          <Button type="submit" icon={Megaphone} loading={publish.isPending}>
            Publish notice
          </Button>
        </div>
      </div>
      {publish.isError && <ErrorNotice error={publish.error} />}
    </form>
  );
}
