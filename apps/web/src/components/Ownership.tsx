import { useMutation } from '@tanstack/react-query';
import { ArrowRightLeft, BadgeCheck, KeyRound, ShieldAlert, UserCheck, X } from 'lucide-react';
import { useState, type FormEvent, type ReactNode } from 'react';
import { api } from '../lib/api';
import { deviceId } from '../lib/device';
import { formatDate, formatDateTime, formatNumber } from '../lib/format';
import { useI18n } from '../lib/i18n';
import { forgetOwnerKey, OWNER_KEY_PATTERN, ownerKeyFor, saveProduct, type UnitCode } from '../lib/saved';
import type { OwnerView, ScanOwnership, VerifyResult } from '../lib/types';
import { Button, Card, cx, errorMessage, Input, Mono } from './ui';

type Issued = OwnerView & { ownerKey: string };

/**
 * The ownership registry on the scan page: register a sold unit with its PIN, pass it on with a
 * one-time code, take one over, report it stolen, or move the owner key to a new phone.
 */
export function OwnershipCard({
  result,
  signature,
  onChange,
  onUseKey,
}: {
  result: VerifyResult;
  signature: string | null;
  /** Shows the new ownership state without checking the unit again. */
  onChange: (ownership: ScanOwnership) => void;
  /** Checks the unit again: the owner key on file moves the ownership to this phone. */
  onUseKey: () => void;
}) {
  const { t, lang } = useI18n();
  const ownership = result.ownership!;
  const code: UnitCode = { gtin: result.code.gtin, lot: result.code.lot, serial: result.code.serial };
  const name = result.product?.name ?? code.serial;
  const [transferCode, setTransferCode] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const call = <T,>(path: string, body: object) =>
    api<T>(path, { method: 'POST', body: { ...code, ...body } });
  const show = (view: OwnerView) => onChange({ ...view, youOwn: true, previousOwnerDevice: false });

  const ownerAction = useMutation({
    mutationFn: async (action: 'transfer' | 'cancel' | 'stolen' | 'found') => {
      const ownerKey = ownerKeyFor(code);
      if (!ownerKey) throw new Error(t('owner.keyInvalid'));
      if (action === 'transfer') {
        return call<OwnerView & { transferCode?: string }>('/v1/ownership/transfer', { ownerKey });
      }
      if (action === 'cancel') return call<OwnerView>('/v1/ownership/transfer/cancel', { ownerKey });
      return call<OwnerView>('/v1/ownership/stolen', { ownerKey, stolen: action === 'stolen' });
    },
    onSuccess: (view: OwnerView & { transferCode?: string }) => {
      setTransferCode(view.transferCode ?? null);
      const { transferCode: _shown, ...rest } = view;
      show(rest);
    },
  });

  const claim = useMutation({
    mutationFn: (input: { kind: 'register'; pin?: string } | { kind: 'accept'; transferCode: string }) =>
      input.kind === 'register'
        ? call<Issued>('/v1/ownership/register', { pin: input.pin, deviceId: deviceId() })
        : call<Issued>('/v1/ownership/accept', { transferCode: input.transferCode, deviceId: deviceId() }),
    onSuccess: (issued, input) => {
      saveProduct({ ...code, signature, name, ownerKey: issued.ownerKey });
      setMessage(t(input.kind === 'register' ? 'owner.registered' : 'owner.accepted'));
      const { ownerKey: _kept, ...view } = issued;
      show(view);
    },
  });

  const useKey = useMutation({
    mutationFn: (ownerKey: string) =>
      call<OwnerView>('/v1/ownership/status', { ownerKey }).then(() => ownerKey),
    onSuccess: (ownerKey) => {
      saveProduct({ ...code, signature, name, ownerKey });
      onUseKey();
    },
  });

  const failure = ownerAction.error ?? claim.error ?? useKey.error;
  const pinHere = result.reasons.some(
    (reason) => reason.code === 'PIN_CLAIMED' || reason.code === 'PIN_CONFIRMED',
  );
  const ownerKey = ownership.youOwn ? ownerKeyFor(code) : undefined;
  const transferOpen = Boolean(ownership.transfer || transferCode);

  let body: ReactNode;
  if (ownership.youOwn) {
    body = (
      <>
        <Status icon={UserCheck} tone="emerald">
          {t('owner.youOwn', { number: formatNumber(ownership.ownerNo ?? 1, lang) })}
          {ownership.since && (
            <span className="block text-xs text-emerald-800/80">
              {t('owner.since', { date: formatDate(ownership.since, lang) })}
            </span>
          )}
        </Status>

        {ownership.stolen ? (
          <>
            <Status icon={ShieldAlert} tone="rose">
              {t('owner.stolenNote')}
            </Status>
            <Button
              variant="secondary"
              className="w-full"
              loading={ownerAction.isPending}
              onClick={() => ownerAction.mutate('found')}
            >
              {t('owner.markFound')}
            </Button>
          </>
        ) : (
          <>
            {transferCode ? (
              <div className="rounded-lg bg-teal-50 p-3 ring-1 ring-teal-200">
                <p className="text-xs font-medium text-teal-900">{t('owner.transferCode')}</p>
                <p className="mt-1 font-mono text-2xl font-semibold tracking-widest text-teal-900 select-all">
                  {transferCode}
                </p>
                <p className="mt-2 text-xs text-teal-900/80">
                  {t('owner.transferIntro', {
                    date: formatDateTime(ownership.transfer?.expiresAt ?? null, lang),
                  })}
                </p>
              </div>
            ) : (
              ownership.transfer && (
                <p className="text-sm text-slate-600">
                  {t('owner.transferPending', { date: formatDateTime(ownership.transfer.expiresAt, lang) })}
                </p>
              )
            )}
            <div className="flex flex-wrap gap-2">
              <Button
                icon={ArrowRightLeft}
                loading={ownerAction.isPending && ownerAction.variables === 'transfer'}
                onClick={() => ownerAction.mutate('transfer')}
              >
                {transferOpen ? t('owner.transferNew') : t('owner.transfer')}
              </Button>
              {transferOpen && (
                <Button
                  variant="secondary"
                  icon={X}
                  loading={ownerAction.isPending && ownerAction.variables === 'cancel'}
                  onClick={() => ownerAction.mutate('cancel')}
                >
                  {t('owner.transferCancel')}
                </Button>
              )}
              <Button
                variant="ghost"
                icon={ShieldAlert}
                className="text-rose-700 hover:bg-rose-50"
                loading={ownerAction.isPending && ownerAction.variables === 'stolen'}
                onClick={() => ownerAction.mutate('stolen')}
              >
                {t('owner.reportStolen')}
              </Button>
            </div>
          </>
        )}

        {ownerKey && (
          <details className="rounded-lg bg-slate-50 p-3 text-sm ring-1 ring-slate-200">
            <summary className="flex cursor-pointer items-center gap-2 font-medium text-slate-800">
              <KeyRound className="size-4 text-teal-700" aria-hidden />
              {t('owner.key')}
            </summary>
            <Mono value={ownerKey} className="mt-2" />
            <p className="mt-1 text-xs text-slate-500">{t('owner.keyHint')}</p>
          </details>
        )}
      </>
    );
  } else if (ownership.registered) {
    body = (
      <>
        {ownership.previousOwnerDevice && <p className="text-sm text-slate-600">{t('owner.previous')}</p>}
        {ownership.stolen ? (
          <Status icon={ShieldAlert} tone="rose">
            {t('owner.stolenOther')}
          </Status>
        ) : (
          <p className="text-sm text-slate-600">
            {t('owner.registeredOther', { count: formatNumber(ownership.owners, lang) })}
          </p>
        )}
        {!ownership.stolen && (
          <CodeForm
            label={t('owner.accept')}
            hint={t('owner.acceptIntro')}
            placeholder={t('owner.acceptPlaceholder')}
            submit={t('owner.acceptSubmit')}
            pending={claim.isPending}
            length={10}
            onSubmit={(value) => claim.mutate({ kind: 'accept', transferCode: value })}
          />
        )}
        <KeyForm pending={useKey.isPending} onSubmit={(key) => useKey.mutate(key)} />
      </>
    );
  } else if (result.item?.status === 'sold') {
    body = (
      <>
        <p className="text-sm text-slate-600">{t('owner.none')}</p>
        {pinHere ? (
          <Button
            icon={BadgeCheck}
            className="w-full"
            loading={claim.isPending}
            onClick={() => claim.mutate({ kind: 'register' })}
          >
            {t('owner.register')}
          </Button>
        ) : (
          <CodeForm
            label={t('owner.register')}
            hint={t('owner.registerPin')}
            placeholder={t('verify.pinPlaceholder')}
            submit={t('owner.register')}
            pending={claim.isPending}
            length={8}
            onSubmit={(value) => claim.mutate({ kind: 'register', pin: value })}
          />
        )}
      </>
    );
  } else {
    body = (
      <p className="text-sm text-slate-600">{ownership.owners > 0 ? t('owner.ended') : t('owner.notSold')}</p>
    );
  }

  return (
    <Card title={t('owner.title')}>
      <div className="space-y-3">
        {message && ownership.youOwn && (
          <p role="status" className="text-sm font-medium text-emerald-800">
            {message}
          </p>
        )}
        {body}
        {failure && (
          <p role="alert" className="text-sm text-rose-700">
            {t('owner.failed', { message: errorMessage(failure) })}
          </p>
        )}
      </div>
    </Card>
  );
}

/** Forgets the owner key on this phone once the unit belongs to somebody else. */
export function forgetStaleOwnerKey(result: VerifyResult) {
  if (result.ownership && !result.ownership.youOwn && ownerKeyFor(result.code)) forgetOwnerKey(result.code);
}

function Status({
  icon: Icon,
  tone,
  children,
}: {
  icon: typeof UserCheck;
  tone: 'emerald' | 'rose';
  children: ReactNode;
}) {
  return (
    <div
      className={cx(
        'flex gap-2.5 rounded-lg p-3 text-sm ring-1',
        tone === 'emerald'
          ? 'bg-emerald-50 text-emerald-900 ring-emerald-200'
          : 'bg-rose-50 text-rose-900 ring-rose-200',
      )}
    >
      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
      <div>{children}</div>
    </div>
  );
}

/** A one-time code (PIN or transfer code): letters and digits, dashes and spaces ignored. */
function CodeForm({
  label,
  hint,
  placeholder,
  submit,
  pending,
  length,
  onSubmit,
}: {
  label: string;
  hint: string;
  placeholder: string;
  submit: string;
  pending: boolean;
  length: number;
  onSubmit: (value: string) => void;
}) {
  const [value, setValue] = useState('');
  const normalized = value.trim().toUpperCase();
  const complete = normalized.replace(/[^A-Z0-9]/g, '').length === length;
  function send(event: FormEvent) {
    event.preventDefault();
    if (complete) onSubmit(normalized);
  }
  return (
    <form onSubmit={send} className="space-y-2">
      <p className="text-sm font-medium text-slate-800">{label}</p>
      <p className="text-xs text-slate-500">{hint}</p>
      <div className="flex gap-2">
        <Input
          value={value}
          onChange={(event) => setValue(event.target.value)}
          placeholder={placeholder}
          aria-label={label}
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          maxLength={length + 4}
          className="font-mono tracking-widest uppercase"
        />
        <Button type="submit" loading={pending} disabled={!complete}>
          {submit}
        </Button>
      </div>
    </form>
  );
}

function KeyForm({ pending, onSubmit }: { pending: boolean; onSubmit: (key: string) => void }) {
  const { t } = useI18n();
  const [value, setValue] = useState('');
  const [invalid, setInvalid] = useState(false);
  return (
    <details className="text-sm">
      <summary className="cursor-pointer text-teal-800 hover:underline">{t('owner.haveKey')}</summary>
      <form
        className="mt-2 flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          const key = value.trim();
          const ok = OWNER_KEY_PATTERN.test(key);
          setInvalid(!ok);
          if (ok) onSubmit(key);
        }}
      >
        <Input
          value={value}
          onChange={(event) => setValue(event.target.value)}
          aria-label={t('owner.key')}
          autoComplete="off"
          spellCheck={false}
          className="font-mono text-xs"
        />
        <Button type="submit" variant="secondary" loading={pending}>
          {t('owner.keySubmit')}
        </Button>
      </form>
      {invalid && (
        <p role="alert" className="mt-1 text-xs text-rose-700">
          {t('owner.keyInvalid')}
        </p>
      )}
    </details>
  );
}
