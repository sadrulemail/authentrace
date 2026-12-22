import { useQuery } from '@tanstack/react-query';
import {
  Apple,
  Blocks,
  ChevronRight,
  Fingerprint,
  Link2,
  Nfc,
  Pill,
  ScanLine,
  Shirt,
  Ship,
  Siren,
  Trash2,
  type LucideIcon,
} from 'lucide-react';
import { lazy, Suspense, useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { Badge, Button, Checkbox, cx, Field, Input, Spinner } from '../../components/ui';
import { api } from '../../lib/api';
import { pathFromFields, pathFromScan, verifyPath } from '../../lib/code';
import { locationSharingEnabled, setLocationSharing } from '../../lib/device';
import { useI18n } from '../../lib/i18n';
import { removeProduct, savedProducts, type SavedProduct } from '../../lib/saved';
import type { WatchedLot } from '../../lib/types';

const QrScanner = lazy(() => import('../../components/QrScanner'));

/** Web NFC (Chrome on Android). Other browsers open a tag's URL by themselves when it is tapped. */
interface NdefReading {
  message: { records: Array<{ recordType: string; data?: DataView }> };
}
interface NdefReader {
  scan(options: { signal: AbortSignal }): Promise<void>;
  onreading: ((event: NdefReading) => void) | null;
  onreadingerror: (() => void) | null;
}
const NDEFReader = (globalThis as unknown as { NDEFReader?: new () => NdefReader }).NDEFReader;

/** Waits for one tap and returns the URL the tag holds (with its one-time code, for secure tags). */
async function readTagUrl(signal: AbortSignal): Promise<string | null> {
  const reader = new NDEFReader!();
  await reader.scan({ signal });
  return new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
    reader.onreadingerror = () => reject(new Error('unreadable'));
    reader.onreading = (event) => {
      const record = event.message.records.find(
        (entry) => (entry.recordType === 'url' || entry.recordType === 'absolute-url') && entry.data,
      );
      resolve(record?.data ? new TextDecoder().decode(record.data) : null);
    };
  });
}

const STANDARDS = [
  'GS1 Digital Link',
  'GS1 EPCIS 2.0',
  'Digital Product Passport',
  'Ed25519 signatures',
  'Merkle proofs',
  'EVM blockchain anchoring',
];

export default function Home() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const [scanning, setScanning] = useState(false);
  const [mode, setMode] = useState<'link' | 'numbers'>('link');
  const [link, setLink] = useState('');
  const [fields, setFields] = useState({ gtin: '', lot: '', serial: '' });
  const [error, setError] = useState<string | null>(null);
  const [shareLocation, setShareLocation] = useState(locationSharingEnabled);
  const [tapping, setTapping] = useState<AbortController | null>(null);

  async function tapTag() {
    const controller = new AbortController();
    setTapping(controller);
    setError(null);
    try {
      const url = await readTagUrl(controller.signal);
      const path = url ? pathFromScan(url) : null;
      if (path) navigate(path);
      else setError(t('home.tapNotProduct'));
    } catch (failure) {
      if ((failure as Error).name !== 'AbortError') setError(t('home.tapFailed'));
    } finally {
      controller.abort();
      setTapping(null);
    }
  }

  function onScan(text: string) {
    setScanning(false);
    const path = pathFromScan(text);
    if (path) navigate(path);
    else setError(t('scan.notProduct'));
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    const path =
      mode === 'link' ? pathFromScan(link) : pathFromFields(fields.gtin, fields.lot, fields.serial);
    if (!path) {
      setError(mode === 'link' ? t('home.invalidLink') : t('home.invalidFields'));
      return;
    }
    navigate(path);
  }

  const steps: Array<{ icon: LucideIcon; title: string; body: string }> = [
    { icon: Fingerprint, title: t('home.how1Title'), body: t('home.how1') },
    { icon: Link2, title: t('home.how2Title'), body: t('home.how2') },
    { icon: Blocks, title: t('home.how3Title'), body: t('home.how3') },
  ];
  const sectors: Array<{ icon: LucideIcon; title: string; body: string }> = [
    { icon: Pill, title: t('home.pharma'), body: t('home.pharmaBody') },
    { icon: Shirt, title: t('home.garment'), body: t('home.garmentBody') },
    { icon: Apple, title: t('home.food'), body: t('home.foodBody') },
    { icon: Ship, title: t('home.export'), body: t('home.exportBody') },
  ];

  return (
    <>
      <section className="relative overflow-hidden bg-teal-900 text-white">
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(60rem_30rem_at_85%_-10%,rgba(45,212,191,0.25),transparent),radial-gradient(40rem_25rem_at_0%_110%,rgba(13,148,136,0.35),transparent)]"
        />
        <div className="relative mx-auto grid max-w-6xl items-center gap-10 px-4 py-12 sm:py-20 lg:grid-cols-[1.1fr_1fr]">
          <div>
            <p className="text-sm font-medium text-teal-200">{t('home.eyebrow')}</p>
            <h1 className="mt-3 text-4xl font-semibold tracking-tight text-balance sm:text-5xl">
              {t('home.title')}
            </h1>
            <p className="mt-4 max-w-xl text-lg text-pretty text-teal-50/90">{t('home.subtitle')}</p>
            <div className="mt-8 flex flex-col gap-3 sm:flex-row">
              <Button
                variant="light"
                size="lg"
                icon={ScanLine}
                className="w-full sm:w-auto"
                onClick={() => setScanning(true)}
              >
                {t('home.scan')}
              </Button>
              {NDEFReader && (
                <Button
                  variant="light"
                  size="lg"
                  icon={Nfc}
                  className="w-full bg-white/10 text-white ring-1 ring-white/30 hover:bg-white/20 sm:w-auto"
                  loading={tapping !== null}
                  onClick={() => void tapTag()}
                >
                  {t('home.tap')}
                </Button>
              )}
            </div>
            {tapping && (
              <div
                role="status"
                className="mt-4 max-w-md rounded-xl bg-white/10 p-4 text-sm ring-1 ring-white/20"
              >
                <p className="font-semibold">{t('home.tapTitle')}</p>
                <p className="mt-1 text-teal-50/90">{t('home.tapHint')}</p>
                <button
                  type="button"
                  onClick={() => tapping.abort()}
                  className="mt-2 font-medium underline underline-offset-2"
                >
                  {t('report.cancel')}
                </button>
              </div>
            )}
          </div>

          <form
            onSubmit={onSubmit}
            className="rounded-2xl bg-white p-5 text-slate-900 shadow-xl ring-1 ring-black/5 sm:p-6"
            noValidate
          >
            <h2 className="text-base font-semibold">{t('home.or')}</h2>
            <div role="tablist" className="mt-3 grid grid-cols-2 gap-1 rounded-lg bg-slate-100 p-1 text-sm">
              {(['link', 'numbers'] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  role="tab"
                  aria-selected={mode === value}
                  onClick={() => {
                    setMode(value);
                    setError(null);
                  }}
                  className={cx(
                    'rounded-md px-3 py-1.5 font-medium transition-colors',
                    mode === value
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900',
                  )}
                >
                  {value === 'link' ? t('home.paste') : t('home.numbers')}
                </button>
              ))}
            </div>

            <div className="mt-4 space-y-3">
              {mode === 'link' ? (
                <Field label={t('home.paste')}>
                  {(props) => (
                    <Input
                      {...props}
                      value={link}
                      onChange={(event) => setLink(event.target.value)}
                      placeholder={t('home.pastePlaceholder')}
                      autoComplete="off"
                      spellCheck={false}
                      inputMode="url"
                    />
                  )}
                </Field>
              ) : (
                <>
                  <Field label={t('home.gtin')}>
                    {(props) => (
                      <Input
                        {...props}
                        value={fields.gtin}
                        onChange={(event) => setFields({ ...fields, gtin: event.target.value })}
                        inputMode="numeric"
                        autoComplete="off"
                        placeholder="02000010000xx"
                      />
                    )}
                  </Field>
                  <div className="grid grid-cols-2 gap-3">
                    <Field label={t('home.lot')}>
                      {(props) => (
                        <Input
                          {...props}
                          value={fields.lot}
                          onChange={(event) => setFields({ ...fields, lot: event.target.value })}
                          autoComplete="off"
                          autoCapitalize="characters"
                        />
                      )}
                    </Field>
                    <Field label={t('home.serial')}>
                      {(props) => (
                        <Input
                          {...props}
                          value={fields.serial}
                          onChange={(event) => setFields({ ...fields, serial: event.target.value })}
                          autoComplete="off"
                          autoCapitalize="characters"
                        />
                      )}
                    </Field>
                  </div>
                </>
              )}

              {error && (
                <p role="alert" className="text-sm text-rose-700">
                  {error}
                </p>
              )}

              <Checkbox
                checked={shareLocation}
                onChange={(event) => {
                  setShareLocation(event.target.checked);
                  setLocationSharing(event.target.checked);
                }}
                label={t('home.location')}
                hint={t('home.locationHint')}
              />

              <Button type="submit" className="w-full">
                {t('home.check')}
              </Button>
            </div>
          </form>
        </div>
      </section>

      <MyProducts />

      <section className="mx-auto max-w-6xl px-4 pt-10">
        <Link
          to="/alerts"
          className="group flex items-center gap-4 rounded-xl bg-violet-50 p-5 ring-1 ring-violet-200 hover:bg-violet-100/70"
        >
          <span className="flex size-11 shrink-0 items-center justify-center rounded-lg bg-white text-violet-700 ring-1 ring-violet-200">
            <Siren className="size-5" aria-hidden />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block font-semibold text-violet-950">{t('home.alertsTitle')}</span>
            <span className="block text-sm text-violet-900/80">{t('home.alertsBody')}</span>
          </span>
          <ChevronRight className="size-5 text-violet-700 group-hover:translate-x-0.5" aria-hidden />
        </Link>
      </section>

      <section className="mx-auto max-w-6xl px-4 py-14 sm:py-20">
        <h2 className="text-2xl font-semibold tracking-tight">{t('home.howTitle')}</h2>
        <ol className="mt-8 grid gap-6 md:grid-cols-3">
          {steps.map(({ icon: Icon, title, body }, index) => (
            <li key={title} className="rounded-xl bg-white p-6 shadow-xs ring-1 ring-slate-200">
              <div className="flex items-center gap-3">
                <span className="flex size-10 items-center justify-center rounded-lg bg-teal-50 text-teal-700 ring-1 ring-teal-200">
                  <Icon className="size-5" aria-hidden />
                </span>
                <span className="text-sm font-medium text-slate-400">0{index + 1}</span>
              </div>
              <h3 className="mt-4 font-semibold">{title}</h3>
              <p className="mt-1 text-sm text-pretty text-slate-600">{body}</p>
            </li>
          ))}
        </ol>
      </section>

      <section className="border-y border-slate-200 bg-white">
        <div className="mx-auto max-w-6xl px-4 py-14 sm:py-20">
          <h2 className="text-2xl font-semibold tracking-tight">{t('home.sectorsTitle')}</h2>
          <div className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {sectors.map(({ icon: Icon, title, body }) => (
              <div key={title} className="rounded-xl p-5 ring-1 ring-slate-200">
                <Icon className="size-6 text-teal-700" aria-hidden />
                <h3 className="mt-3 font-semibold">{title}</h3>
                <p className="mt-1 text-sm text-pretty text-slate-600">{body}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="mx-auto max-w-6xl px-4 py-10">
        <p className="text-center text-xs font-medium tracking-wide text-slate-500 uppercase">
          {t('home.standards')}
        </p>
        <ul className="mt-4 flex flex-wrap justify-center gap-2">
          {STANDARDS.map((standard) => (
            <li
              key={standard}
              className="rounded-full bg-white px-3 py-1 text-sm text-slate-700 ring-1 ring-slate-200"
            >
              {standard}
            </li>
          ))}
        </ul>
      </section>

      {scanning && (
        <Suspense fallback={<Spinner className="fixed inset-0 z-50 bg-slate-950/80" />}>
          <QrScanner onResult={onScan} onClose={() => setScanning(false)} />
        </Suspense>
      )}
    </>
  );
}

/** The products saved on this phone, checked for recalls and warnings on every visit. */
function MyProducts() {
  const { t } = useI18n();
  const [saved, setSaved] = useState<SavedProduct[]>(savedProducts);
  useEffect(() => {
    const refresh = () => setSaved(savedProducts());
    window.addEventListener('authentrace:saved', refresh);
    window.addEventListener('storage', refresh);
    return () => {
      window.removeEventListener('authentrace:saved', refresh);
      window.removeEventListener('storage', refresh);
    };
  }, []);

  const lots = [...new Map(saved.map((entry) => [`${entry.gtin}|${entry.lot}`, entry])).values()].map(
    ({ gtin, lot }) => ({ gtin, lot }),
  );
  const watch = useQuery({
    queryKey: ['watch', lots],
    queryFn: () => api<WatchedLot[]>('/v1/public/watch', { method: 'POST', body: { lots } }),
    enabled: lots.length > 0,
    staleTime: 5 * 60_000,
  });
  if (saved.length === 0) return null;
  const statusOf = (entry: SavedProduct) =>
    watch.data?.find((lot) => lot.gtin === entry.gtin && lot.lot === entry.lot);

  return (
    <section className="mx-auto max-w-6xl px-4 pt-12">
      <h2 className="text-2xl font-semibold tracking-tight">{t('saved.title')}</h2>
      <p className="mt-1 text-sm text-slate-600">{t('saved.intro')}</p>
      {watch.isError && <p className="mt-2 text-sm text-amber-700">{t('saved.checkFailed')}</p>}
      <ul className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {saved.map((entry) => {
          const status = statusOf(entry);
          return (
            <li
              key={`${entry.gtin}|${entry.lot}|${entry.serial}`}
              className={cx(
                'flex items-start gap-3 rounded-xl bg-white p-4 shadow-xs ring-1',
                status?.recall ? 'ring-violet-300' : 'ring-slate-200',
              )}
            >
              <Link to={verifyPath(entry)} className="min-w-0 flex-1 group">
                <p className="truncate font-medium text-slate-900 group-hover:underline">{entry.name}</p>
                <p className="text-xs text-slate-500">
                  {entry.lot} · {entry.serial}
                </p>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {status?.recall ? (
                    <Badge tone="violet" icon={Siren}>
                      {t('saved.recalled')}
                    </Badge>
                  ) : status?.notices.length ? (
                    <Badge tone="rose">{t('saved.warning')}</Badge>
                  ) : (
                    status && <Badge tone="emerald">{t('saved.clear')}</Badge>
                  )}
                  {entry.ownerKey && <Badge tone="teal">{t('saved.owner')}</Badge>}
                </div>
                {status?.recall && <p className="mt-2 text-xs text-violet-900">{status.recall.reason}</p>}
              </Link>
              {/* The owner key is the proof of ownership: an owned unit is not removed by accident. */}
              {!entry.ownerKey && (
                <button
                  type="button"
                  onClick={() => removeProduct(entry)}
                  aria-label={`${t('saved.remove')}: ${entry.name}`}
                  title={t('saved.remove')}
                  className="rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                >
                  <Trash2 className="size-4" aria-hidden />
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
