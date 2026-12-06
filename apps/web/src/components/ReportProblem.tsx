import {
  REPORT_CATEGORIES,
  REPORT_DESCRIPTION_MAX,
  REPORT_DESCRIPTION_MIN,
  type ReportCategory,
} from '@authentrace/core';
import { useMutation } from '@tanstack/react-query';
import { CircleCheck, MessageSquareWarning } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { api, ApiError } from '../lib/api';
import { deviceId } from '../lib/device';
import { useI18n } from '../lib/i18n';
import type { ReportReceipt, VerifyResult } from '../lib/types';
import { Button, Card, CopyButton, cx, Field, Input, Textarea } from './ui';

/** A consumer tells the brand owner what is wrong with the unit they just checked. */
export function ReportProblem({ result }: { result: VerifyResult }) {
  const { t, lang } = useI18n();
  const flagged = result.verdict === 'counterfeit' || result.verdict === 'suspicious';
  const expired = result.reasons.some((reason) => reason.code === 'EXPIRED');
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({
    category: (flagged ? 'suspected_counterfeit' : expired ? 'expired' : '') as ReportCategory | '',
    description: '',
    place: '',
    date: '',
    contact: '',
  });
  const set = (patch: Partial<typeof form>) => setForm((current) => ({ ...current, ...patch }));
  const today = new Date().toISOString().slice(0, 10);

  const send = useMutation({
    mutationFn: () =>
      api<ReportReceipt>('/v1/reports', {
        method: 'POST',
        body: {
          gtin: result.code.gtin,
          lot: result.code.lot,
          serial: result.code.serial,
          category: form.category,
          description: form.description.trim(),
          purchasePlace: form.place.trim() || undefined,
          purchasedOn: form.date || undefined,
          contact: form.contact.trim() || undefined,
          lang,
          deviceId: deviceId(),
        },
      }),
  });

  if (send.data) {
    return (
      <div
        role="status"
        className="rounded-xl bg-emerald-50 p-4 text-sm text-emerald-900 ring-1 ring-emerald-200"
      >
        <p className="flex gap-2 font-medium">
          <CircleCheck className="mt-0.5 size-4 shrink-0" aria-hidden />
          {send.data.duplicate ? t('report.duplicate') : t('report.sent')}
        </p>
        <p className="mt-2 flex items-center gap-1 pl-6">
          {t('report.reference')}:<code className="font-mono font-semibold">{send.data.reference}</code>
          <CopyButton value={send.data.reference} label={send.data.reference} />
        </p>
        <p className="mt-1 pl-6 text-emerald-800">{t('report.referenceHint')}</p>
      </div>
    );
  }

  if (!open) {
    return (
      <div
        className={cx(
          'rounded-xl p-4 text-sm ring-1',
          flagged ? 'bg-rose-50 text-rose-900 ring-rose-200' : 'bg-white text-slate-600 ring-slate-200',
        )}
      >
        <p className={cx('font-medium', flagged ? 'text-rose-900' : 'text-slate-900')}>{t('report.title')}</p>
        <p className="mt-1">{t('report.intro')}</p>
        <Button
          variant={flagged ? 'danger' : 'secondary'}
          icon={MessageSquareWarning}
          className="mt-3 w-full"
          onClick={() => setOpen(true)}
        >
          {t('report.open')}
        </Button>
      </div>
    );
  }

  const tooShort = form.description.trim().length < REPORT_DESCRIPTION_MIN;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!form.category || tooShort) return;
    send.mutate();
  }

  return (
    <Card title={t('report.title')}>
      <form onSubmit={submit} className="space-y-4">
        <p className="text-sm text-slate-600">{t('report.intro')}</p>
        <fieldset>
          <legend className="mb-2 text-sm font-medium text-slate-800">{t('report.category')}</legend>
          <div className="space-y-1.5">
            {REPORT_CATEGORIES.map((category) => (
              <label
                key={category}
                className={cx(
                  'flex cursor-pointer items-center gap-2.5 rounded-lg px-3 py-2 text-sm ring-1 transition-colors',
                  form.category === category
                    ? 'bg-teal-50 text-teal-900 ring-teal-300'
                    : 'text-slate-700 ring-slate-200 hover:bg-slate-50',
                )}
              >
                <input
                  type="radio"
                  name="category"
                  value={category}
                  required
                  checked={form.category === category}
                  onChange={() => set({ category })}
                  className="size-4 accent-teal-700"
                />
                {t(`report.cat.${category}`)}
              </label>
            ))}
          </div>
        </fieldset>
        {form.category === 'adverse_reaction' && (
          <p role="note" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900 ring-1 ring-amber-200">
            {t('report.adverseNote')}
          </p>
        )}
        <Field label={t('report.description')} hint={t('report.descriptionHint')}>
          {(props) => (
            <Textarea
              {...props}
              required
              minLength={REPORT_DESCRIPTION_MIN}
              maxLength={REPORT_DESCRIPTION_MAX}
              rows={4}
              value={form.description}
              onChange={(event) => set({ description: event.target.value })}
            />
          )}
        </Field>
        <Field label={t('report.place')}>
          {(props) => (
            <Input
              {...props}
              maxLength={200}
              placeholder={t('report.placePlaceholder')}
              value={form.place}
              onChange={(event) => set({ place: event.target.value })}
            />
          )}
        </Field>
        <Field label={t('report.date')}>
          {(props) => (
            <Input
              {...props}
              type="date"
              max={today}
              value={form.date}
              onChange={(event) => set({ date: event.target.value })}
            />
          )}
        </Field>
        <Field label={t('report.contact')} hint={t('report.contactHint')}>
          {(props) => (
            <Input
              {...props}
              maxLength={200}
              autoComplete="email"
              value={form.contact}
              onChange={(event) => set({ contact: event.target.value })}
            />
          )}
        </Field>
        {send.isError && (
          <p role="alert" className="text-sm text-rose-700">
            {send.error instanceof ApiError && send.error.status === 429
              ? t('report.tooMany')
              : t('report.error')}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" loading={send.isPending} disabled={!form.category || tooShort}>
            {t('report.submit')}
          </Button>
          <Button variant="secondary" onClick={() => setOpen(false)}>
            {t('report.cancel')}
          </Button>
        </div>
      </form>
    </Card>
  );
}
