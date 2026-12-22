import type { ProductCategory, ProductLink } from '@authentrace/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Bookmark,
  BookmarkCheck,
  CircleCheck,
  CircleMinus,
  CircleX,
  ExternalLink,
  Fingerprint,
  KeyRound,
  RefreshCw,
  ScanLine,
  ShieldAlert,
  Siren,
  TriangleAlert,
  WifiOff,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useParams, useSearchParams } from 'react-router';
import { CATEGORY_STYLE, VERDICT_STYLE } from '../../components/domain';
import { forgetStaleOwnerKey, OwnershipCard } from '../../components/Ownership';
import { PassportData } from '../../components/PassportData';
import { ReportProblem } from '../../components/ReportProblem';
import { Timeline } from '../../components/Timeline';
import { Badge, Button, ButtonLink, Card, cx, Detail, Input, Mono, Spinner } from '../../components/ui';
import { api, apiUrl } from '../../lib/api';
import { auditInBrowser, type CheckState } from '../../lib/audit';
import { coarseLocation, deviceId } from '../../lib/device';
import { DPP_GROUPS, DPP_TEMPLATES, storageRange, type DppField } from '../../lib/dpp';
import {
  countryName,
  flag,
  formatDate,
  formatDateTime,
  formatNumber,
  formatValue,
  humanize,
  shortHash,
} from '../../lib/format';
import { useI18n } from '../../lib/i18n';
import { findSaved, ownerKeyFor, saveProduct } from '../../lib/saved';
import type { Attributes, PublicNotice, VerifyResult } from '../../lib/types';

export default function Verify() {
  const { gtin = '', lot = '', serial = '' } = useParams();
  const [search, setSearch] = useSearchParams();
  const signature = search.get('sig');
  const i18n = useI18n();
  const { t } = i18n;
  const queryClient = useQueryClient();
  const queryKey = ['verify', gtin, lot, serial, signature] as const;
  // A secure NFC tag adds a one-time code to its URL on every tap. It is sent once: sent again
  // later (a reload, a shared link) it would rightly look like a copied tap.
  const tap = useRef<{ piccData: string; cmac: string } | null>(
    search.get('picc_data') && search.get('cmac')
      ? { piccData: search.get('picc_data')!, cmac: search.get('cmac')! }
      : null,
  );

  // One verification per page view: it records a scan, so it must not refetch on its own.
  const verification = useQuery({
    queryKey,
    queryFn: async () => {
      const position = await coarseLocation();
      const result = await api<VerifyResult>('/v1/verify', {
        method: 'POST',
        body: {
          gtin,
          lot,
          serial,
          signature: signature ?? undefined,
          deviceId: deviceId(),
          ownerKey: ownerKeyFor({ gtin, lot, serial }),
          ...tap.current,
          ...position,
        },
      });
      // Kept through a failed attempt ("Try again" when offline); used up once the server read it.
      tap.current = null;
      return result;
    },
    staleTime: Infinity,
    gcTime: 10 * 60_000,
    retry: false,
    refetchOnReconnect: false,
  });

  const pin = useMutation({
    mutationFn: (value: string) =>
      api<VerifyResult>('/v1/verify', {
        method: 'POST',
        // With the owner key, or the answer would not know this phone owns the unit and the key
        // would be dropped as stale.
        body: {
          gtin,
          lot,
          serial,
          signature: signature ?? undefined,
          pin: value,
          deviceId: deviceId(),
          ownerKey: ownerKeyFor({ gtin, lot, serial }),
        },
      }),
    onSuccess: (result) => queryClient.setQueryData(queryKey, result),
  });

  const result = verification.data;
  const audit = useMemo(() => (result ? auditInBrowser(result, signature) : null), [result, signature]);

  useEffect(() => {
    if (!result) return;
    forgetStaleOwnerKey(result);
    if (search.has('picc_data') || search.has('cmac')) {
      setSearch(
        (current) => {
          const next = new URLSearchParams(current);
          next.delete('picc_data');
          next.delete('cmac');
          return next;
        },
        { replace: true },
      );
    }
  }, [result, search, setSearch]);

  useEffect(() => {
    if (result)
      document.title = `${i18n.verdict(result.verdict).label} · ${result.product?.name ?? 'AuthenTrace'}`;
    return () => {
      document.title = 'AuthenTrace: verify your product';
    };
  }, [result, i18n]);

  if (verification.isPending) {
    return (
      <div className="mx-auto max-w-5xl px-4 py-24">
        <Spinner label={t('verify.checking')} />
      </div>
    );
  }

  if (verification.isError || !result) {
    return (
      <div className="mx-auto max-w-md px-4 py-24 text-center">
        <WifiOff className="mx-auto size-10 text-slate-400" aria-hidden />
        <p className="mt-4 text-slate-700">{t('verify.error')}</p>
        <Button className="mt-6" icon={RefreshCw} onClick={() => void verification.refetch()}>
          {t('verify.retry')}
        </Button>
      </div>
    );
  }

  const tempRange = storageRange(result.product?.attributes);

  return (
    <div className="mx-auto max-w-5xl px-4 py-6 sm:py-10">
      <VerdictHero result={result} />

      {result.lot?.recall && (
        <div
          role="alert"
          className="mt-4 flex gap-3 rounded-xl bg-violet-50 p-4 text-violet-900 ring-1 ring-violet-200"
        >
          <Siren className="mt-0.5 size-5 shrink-0" aria-hidden />
          <div className="min-w-0 text-sm">
            <p className="flex flex-wrap items-center gap-2 font-semibold">
              {t('verify.recalled', { date: formatDate(result.lot.recall.recalledAt, i18n.lang) })}
              {result.lot.recall.severity && (
                <Badge tone={result.lot.recall.severity === 'low' ? 'amber' : 'rose'}>
                  {t(`recall.${result.lot.recall.severity}`)}
                </Badge>
              )}
            </p>
            <p className="mt-0.5">{t('verify.recallReason', { reason: result.lot.recall.reason })}</p>
            {result.lot.recall.action ? (
              <p className="mt-1">
                <span className="font-medium">{t('recall.what')}:</span> {result.lot.recall.action}
              </p>
            ) : (
              <p className="mt-1 font-medium">{t('verify.recallAdvice')}</p>
            )}
            {result.lot.recall.noticeUrl && /^https?:\/\//i.test(result.lot.recall.noticeUrl) && (
              <a
                href={result.lot.recall.noticeUrl}
                target="_blank"
                rel="noopener noreferrer nofollow"
                className="mt-1 inline-flex items-center gap-1 font-medium underline underline-offset-2"
              >
                {t('recall.notice')} <ExternalLink className="size-3.5" aria-hidden />
              </a>
            )}
          </div>
        </div>
      )}

      {result.notices?.map((notice) => (
        <NoticeBanner key={notice.id} notice={notice} />
      ))}

      <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_21rem]">
        <div className="min-w-0 space-y-6">
          <Card title={t('verify.why')}>
            <ul className="space-y-3">
              {result.reasons.map((reason) => {
                const style = VERDICT_STYLE[reason.verdict];
                const Icon = style.icon;
                return (
                  <li key={reason.code} className="flex gap-3 text-sm">
                    <Icon
                      className={cx(
                        'mt-0.5 size-4 shrink-0',
                        reason.verdict === 'authentic'
                          ? 'text-emerald-600'
                          : reason.verdict === 'caution'
                            ? 'text-amber-600'
                            : 'text-rose-600',
                      )}
                      aria-hidden
                    />
                    <span className="text-slate-700">{i18n.reason(reason)}</span>
                  </li>
                );
              })}
            </ul>
          </Card>

          {result.product && result.manufacturer && result.lot && <ProductCard result={result} />}

          {result.product && (
            <Passport category={result.product.category} attributes={result.product.attributes} />
          )}

          {result.product && (
            <PassportData
              passport={result.product.passport ?? {}}
              repairs={result.journey.filter((event) => event.type === 'repaired').length}
            />
          )}

          {result.product && result.manufacturer && result.product.links.length > 0 && (
            <ManufacturerLinks links={result.product.links} manufacturer={result.manufacturer.name} />
          )}

          {result.journey.length > 0 && (
            <Card title={t('verify.journey')}>
              <Timeline events={result.journey} tempRange={tempRange} localized />
            </Card>
          )}
        </div>

        <aside className="min-w-0 space-y-6">
          {audit && result.journey.length > 0 && (
            <Card
              title={
                <span className="flex items-center gap-2">
                  <Fingerprint className="size-4 text-teal-700" aria-hidden />
                  {t('verify.proof')}
                </span>
              }
            >
              <p className="text-sm text-slate-600">{t('verify.proofIntro')}</p>
              <ul className="mt-4 space-y-3">
                <Check
                  state={audit.codeSignature}
                  label={t('verify.checkCode')}
                  skipNote={t('verify.skipCode')}
                />
                <Check state={audit.manufacturerKey} label={t('verify.checkKey')} />
                <Check
                  state={audit.hashes}
                  label={t('verify.checkHashes', {
                    count: formatNumber(audit.events, i18n.lang),
                    n: audit.events,
                  })}
                />
                <Check state={audit.signatures} label={t('verify.checkSignatures')} />
                <Check state={audit.records} label={t('verify.checkRecords')} />
                <Check
                  state={audit.proofs}
                  label={t('verify.checkProofs', {
                    count: formatNumber(audit.anchoredEvents, i18n.lang),
                    n: audit.anchoredEvents,
                  })}
                  skipNote={t('verify.skipProofs')}
                />
              </ul>
              <ChainSummary result={result} />
            </Card>
          )}

          {result.item && (
            <PinCard
              result={result}
              onSubmit={(value) => pin.mutate(value)}
              pending={pin.isPending}
              failed={pin.isError}
            />
          )}

          {result.item && result.ownership && (
            <OwnershipCard
              result={result}
              signature={signature}
              onChange={(ownership) => queryClient.setQueryData(queryKey, { ...result, ownership })}
              onUseKey={() => void verification.refetch()}
            />
          )}

          {result.product && <SaveButton result={result} signature={signature} />}

          {/* Scan history describes a registered unit; a forged or unknown code has none. */}
          {result.item && (
            <div className="rounded-xl bg-white p-4 text-sm text-slate-600 ring-1 ring-slate-200">
              <p>
                {result.scans.totalScans <= 1
                  ? t('verify.scansFirst')
                  : t(result.scans.distinctDevices <= 1 ? 'verify.scansOneDevice' : 'verify.scans', {
                      count: formatNumber(result.scans.totalScans, i18n.lang),
                      devices: formatNumber(result.scans.distinctDevices, i18n.lang),
                    })}
              </p>
              {result.scans.firstScannedAt && (
                <p className="mt-1 text-slate-500">
                  {t('verify.firstScan', { date: formatDateTime(result.scans.firstScannedAt, i18n.lang) })}
                </p>
              )}
            </div>
          )}

          <ReportProblem result={result} />

          <ButtonLink to="/" variant="secondary" icon={ScanLine} className="w-full">
            {t('verify.another')}
          </ButtonLink>
        </aside>
      </div>
    </div>
  );
}

function NoticeBanner({ notice }: { notice: PublicNotice }) {
  const { t, lang } = useI18n();
  const counterfeit = notice.kind === 'counterfeit_warning';
  const Icon = counterfeit ? ShieldAlert : TriangleAlert;
  return (
    <div
      role="alert"
      className={cx(
        'mt-4 flex gap-3 rounded-xl p-4 text-sm ring-1',
        counterfeit ? 'bg-rose-50 text-rose-900 ring-rose-200' : 'bg-amber-50 text-amber-900 ring-amber-200',
      )}
    >
      <Icon className="mt-0.5 size-5 shrink-0" aria-hidden />
      <div className="min-w-0">
        <p className="text-xs font-semibold tracking-wide uppercase opacity-80">
          {t(`notice.${notice.kind}`)}
        </p>
        <p className="mt-0.5 font-semibold">{notice.title}</p>
        <p className="mt-1 whitespace-pre-line">{notice.body}</p>
        <p className="mt-2 text-xs opacity-80">
          {t('notice.from', { name: notice.publisher.name, date: formatDate(notice.publishedAt, lang) })}
          {notice.url && /^https?:\/\//i.test(notice.url) && (
            <>
              {' · '}
              <a
                href={notice.url}
                target="_blank"
                rel="noopener noreferrer nofollow"
                className="inline-flex items-center gap-1 font-medium underline underline-offset-2"
              >
                {t('notice.more')} <ExternalLink className="size-3" aria-hidden />
              </a>
            </>
          )}
        </p>
      </div>
    </div>
  );
}

/** Keeps the unit in "My products" on this phone, where recalls are checked on every visit. */
function SaveButton({ result, signature }: { result: VerifyResult; signature: string | null }) {
  const { t } = useI18n();
  const code = result.code;
  const [saved, setSaved] = useState(() => Boolean(findSaved(code)));
  return (
    <Button
      variant="secondary"
      icon={saved ? BookmarkCheck : Bookmark}
      className="w-full"
      disabled={saved}
      onClick={() => {
        saveProduct({ ...code, signature, name: result.product?.name ?? code.serial });
        setSaved(true);
      }}
    >
      {saved ? t('saved.saved') : t('saved.save')}
    </Button>
  );
}

function VerdictHero({ result }: { result: VerifyResult }) {
  const { t, lang, verdict } = useI18n();
  const style = VERDICT_STYLE[result.verdict];
  const Icon = style.icon;
  const text = verdict(result.verdict);
  return (
    <section
      aria-live="polite"
      className={cx('overflow-hidden rounded-2xl text-white shadow-lg', style.panel)}
    >
      <div className="flex flex-col items-center gap-5 px-6 py-8 text-center sm:flex-row sm:px-8 sm:py-10 sm:text-left">
        <span className="flex size-16 shrink-0 items-center justify-center rounded-full bg-white/15 ring-1 ring-white/30 sm:size-20">
          <Icon className="size-9 sm:size-11" aria-hidden />
        </span>
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">{text.label}</h1>
          <p className="mt-1 text-pretty text-white/90">{text.summary}</p>
          <p className="mt-3 text-xs text-white/75">
            {t('verify.checkedAt', { date: formatDateTime(result.checkedAt, lang) })}
          </p>
          <p className="text-xs text-white/75">
            {t('verify.code')} <span className="whitespace-nowrap">{result.code.gtin}</span> /{' '}
            <span className="whitespace-nowrap">{result.code.lot}</span> /{' '}
            <span className="whitespace-nowrap">{result.code.serial}</span>
          </p>
        </div>
      </div>
    </section>
  );
}

function ProductCard({ result }: { result: VerifyResult }) {
  const { t, lang } = useI18n();
  const product = result.product!;
  const manufacturer = result.manufacturer!;
  const lot = result.lot!;
  const CategoryIcon = CATEGORY_STYLE[product.category].icon;
  return (
    <Card>
      <div className="flex gap-4">
        <span className="flex size-12 shrink-0 items-center justify-center rounded-xl bg-teal-50 text-teal-700 ring-1 ring-teal-200">
          <CategoryIcon className="size-6" aria-hidden />
        </span>
        <div className="min-w-0">
          <p className="text-xs font-medium tracking-wide text-slate-500 uppercase">{t('verify.product')}</p>
          <h2 className="text-lg font-semibold text-slate-900">{product.name}</h2>
          {product.description && <p className="mt-1 text-sm text-slate-600">{product.description}</p>}
        </div>
      </div>

      <div className="mt-5 rounded-lg bg-slate-50 p-3 ring-1 ring-slate-200">
        <p className="text-xs font-medium text-slate-500">{t('verify.manufacturer')}</p>
        <p className="mt-0.5 text-sm font-medium text-slate-900">
          {manufacturer.name} <span aria-hidden>{flag(manufacturer.country)}</span>
        </p>
        <p className="mt-1 flex items-center gap-1.5 text-xs text-slate-600">
          <KeyRound className="size-3.5 text-teal-700" aria-hidden />
          {t('verify.keyFingerprint')}: <code className="font-mono">{manufacturer.fingerprint}</code>
        </p>
      </div>

      <dl className="mt-5 grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
        <Detail label={t('verify.lot')}>{lot.lot}</Detail>
        <Detail label={t('verify.serial')}>{result.code.serial}</Detail>
        <Detail label={t('verify.madeOn')}>{formatDate(lot.manufacturedOn, lang)}</Detail>
        {lot.expiresOn && <Detail label={t('verify.expires')}>{formatDate(lot.expiresOn, lang)}</Detail>}
        <Detail label={t('verify.facility')}>{lot.facility}</Detail>
        <Detail label={t('verify.origin')}>
          {flag(lot.originCountry)} {countryName(lot.originCountry, lang)}
        </Detail>
        {lot.targetMarket && (
          <Detail label={t('verify.market')}>
            {flag(lot.targetMarket)} {countryName(lot.targetMarket, lang)}
          </Detail>
        )}
      </dl>
    </Card>
  );
}

function Passport({ category, attributes }: { category: ProductCategory; attributes: Attributes }) {
  const { t, lang } = useI18n();
  const template = DPP_TEMPLATES[category];
  const known = new Set(template.map((field) => field.key));
  const groups = (Object.keys(DPP_GROUPS) as Array<DppField['group']>)
    .map((group) => ({
      group,
      fields: template.filter((field) => field.group === group && attributes[field.key] !== undefined),
    }))
    .filter(({ fields }) => fields.length > 0);
  const extra = Object.entries(attributes).filter(([key]) => !known.has(key));
  if (groups.length === 0 && extra.length === 0) return null;

  return (
    <Card title={t('verify.passport')}>
      <div className="space-y-5">
        {groups.map(({ group, fields }) => (
          <div key={group}>
            <h3 className="text-xs font-semibold tracking-wide text-slate-500 uppercase">
              {DPP_GROUPS[group][lang]}
            </h3>
            <dl className="mt-2 grid gap-x-4 gap-y-3 sm:grid-cols-2">
              {fields.map((field) => (
                <Detail key={field.key} label={field.label[lang]}>
                  <PassportValue field={field} value={attributes[field.key]} />
                </Detail>
              ))}
            </dl>
          </div>
        ))}
        {extra.length > 0 && (
          <div>
            <h3 className="text-xs font-semibold tracking-wide text-slate-500 uppercase">
              {t('verify.passportMore')}
            </h3>
            <dl className="mt-2 grid gap-x-4 gap-y-3 sm:grid-cols-2">
              {extra.map(([key, value]) => (
                <Detail key={key} label={humanize(key)}>
                  {formatValue(value, lang)}
                </Detail>
              ))}
            </dl>
          </div>
        )}
      </div>
    </Card>
  );
}

/**
 * The manufacturer's GS1 Digital Link records. Where a link exists in the reader's language,
 * other-language versions of the same kind of link are left out.
 */
function ManufacturerLinks({ links, manufacturer }: { links: ProductLink[]; manufacturer: string }) {
  const { t, lang, linkType } = useI18n();
  const inMyLanguage = new Set(links.filter((link) => link.lang === lang).map((link) => link.type));
  const shown = links.filter((link) => !link.lang || link.lang === lang || !inMyLanguage.has(link.type));
  return (
    <Card title={t('verify.links')}>
      <p className="text-sm text-slate-600">{t('verify.linksIntro', { name: manufacturer })}</p>
      <ul className="mt-3 divide-y divide-slate-100">
        {shown.map((link) => (
          <li key={`${link.type}:${link.href}`}>
            <a
              href={link.href}
              target="_blank"
              rel="noopener noreferrer nofollow"
              hrefLang={link.lang}
              className="group flex items-center gap-3 py-2.5"
            >
              <span className="min-w-0 flex-1">
                <span
                  className="block text-sm font-medium text-teal-800 group-hover:underline"
                  lang={link.lang}
                >
                  {link.title}
                </span>
                <span className="block text-xs text-slate-500">
                  {linkType(link.type)} · {new URL(link.href).hostname}
                  {link.lang && link.lang !== lang && ` · ${link.lang.toUpperCase()}`}
                </span>
              </span>
              <ExternalLink className="size-4 shrink-0 text-slate-400" aria-hidden />
            </a>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function PassportValue({ field, value }: { field: DppField; value: string | number | boolean | undefined }) {
  const { lang } = useI18n();
  if (field.type === 'url' && typeof value === 'string' && /^https?:\/\//i.test(value)) {
    return (
      <a
        href={value}
        target="_blank"
        rel="noreferrer"
        className="inline-flex items-center gap-1 text-teal-700 hover:underline"
      >
        {new URL(value).hostname}
        <ExternalLink className="size-3.5" aria-hidden />
      </a>
    );
  }
  if (field.type === 'country' && typeof value === 'string' && /^[A-Za-z]{2}$/.test(value)) {
    return (
      <>
        {flag(value)} {countryName(value, lang)}
      </>
    );
  }
  const text = formatValue(value, lang);
  return <>{field.unit && typeof value === 'number' ? `${text} ${field.unit}` : text}</>;
}

function Check({ state, label, skipNote }: { state: CheckState; label: string; skipNote?: string }) {
  const { t } = useI18n();
  const Icon = state === 'pass' ? CircleCheck : state === 'fail' ? CircleX : CircleMinus;
  return (
    <li className="flex gap-2.5 text-sm">
      <Icon
        className={cx(
          'mt-0.5 size-4 shrink-0',
          state === 'pass' ? 'text-emerald-600' : state === 'fail' ? 'text-rose-600' : 'text-slate-400',
        )}
        aria-hidden
      />
      <div>
        <p className={state === 'fail' ? 'font-medium text-rose-800' : 'text-slate-800'}>{label}</p>
        <p className="text-xs text-slate-500">
          {state === 'skip'
            ? (skipNote ?? t('verify.skip'))
            : state === 'pass'
              ? t('verify.pass')
              : t('verify.fail')}
        </p>
      </div>
    </li>
  );
}

function ChainSummary({ result }: { result: VerifyResult }) {
  const { t } = useI18n();
  const anchors = [
    ...new Map(
      result.journey.flatMap((event) =>
        event.anchor ? [[event.anchor.merkleRoot, event.anchor] as const] : [],
      ),
    ).values(),
  ];
  if (anchors.length === 0) return null;

  let body: ReactNode;
  if (result.chain.mode === 'evm') {
    body = (
      <>
        <p className="font-medium text-slate-800">
          {t('verify.anchoredOn', { network: result.chain.network })}
        </p>
        {result.chain.contractAddress && (
          <p className="mt-1 flex items-center gap-1 text-slate-500">
            {t('verify.contract')}:{' '}
            <Mono value={result.chain.contractAddress} display={shortHash(result.chain.contractAddress, 4)} />
          </p>
        )}
        <ul className="mt-2 space-y-1">
          {anchors.map((anchor) => (
            <li key={anchor.merkleRoot} className="flex flex-wrap items-center gap-x-2">
              <span className="text-slate-500">{t('verify.merkleRoot')}:</span>
              <a
                href={apiUrl(`/v1/public/anchors/${anchor.merkleRoot}`)}
                target="_blank"
                rel="noreferrer"
                className="font-mono text-teal-700 hover:underline"
              >
                {shortHash(anchor.merkleRoot)}
              </a>
              {anchor.explorerTxUrl && (
                <a
                  href={anchor.explorerTxUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-teal-700 hover:underline"
                >
                  {t('verify.viewTx')} <ExternalLink className="size-3" aria-hidden />
                </a>
              )}
            </li>
          ))}
        </ul>
      </>
    );
  } else {
    body = <p className="text-slate-600">{t('verify.offchain')}</p>;
  }
  return <div className="mt-4 border-t border-slate-100 pt-4 text-xs">{body}</div>;
}

function PinCard({
  result,
  onSubmit,
  pending,
  failed,
}: {
  result: VerifyResult;
  onSubmit: (pin: string) => void;
  pending: boolean;
  failed: boolean;
}) {
  const { t } = useI18n();
  const [value, setValue] = useState('');
  const [incomplete, setIncomplete] = useState(false);
  const codes = new Set(result.reasons.map((reason) => reason.code));
  const registeredHere = codes.has('PIN_CLAIMED') || codes.has('PIN_CONFIRMED');

  if (registeredHere) {
    return (
      <div className="flex gap-3 rounded-xl bg-emerald-50 p-4 text-sm text-emerald-900 ring-1 ring-emerald-200">
        <CircleCheck className="mt-0.5 size-4 shrink-0" aria-hidden />
        {t('verify.pinRegistered')}
      </div>
    );
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    const normalized = value.trim().toUpperCase();
    const complete = normalized.replace(/[^A-Z0-9]/g, '').length === 8;
    setIncomplete(!complete);
    if (complete) onSubmit(normalized);
  }

  return (
    <Card title={t('verify.pinTitle')}>
      {result.item?.claimed && !codes.has('PIN_ALREADY_CLAIMED') && (
        <p className="mb-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900 ring-1 ring-amber-200">
          {t('verify.pinTaken')}
        </p>
      )}
      <p className="text-sm text-slate-600">{t('verify.pinBody')}</p>
      <form onSubmit={submit} className="mt-3 flex gap-2">
        <Input
          value={value}
          onChange={(event) => setValue(event.target.value)}
          placeholder={t('verify.pinPlaceholder')}
          aria-label={t('verify.pinTitle')}
          autoComplete="one-time-code"
          autoCapitalize="characters"
          spellCheck={false}
          maxLength={9}
          className="font-mono tracking-widest uppercase"
        />
        <Button type="submit" loading={pending}>
          {t('verify.pinSubmit')}
        </Button>
      </form>
      {(incomplete || failed) && (
        <p role="alert" className="mt-2 text-sm text-rose-700">
          {t(incomplete ? 'verify.pinIncomplete' : 'verify.error')}
        </p>
      )}
    </Card>
  );
}
