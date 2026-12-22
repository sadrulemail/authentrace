import { summarizePassport, type ProductPassport } from '@authentrace/core';
import { ExternalLink, FlaskConical, Layers, PackageOpen, Recycle, Wrench } from 'lucide-react';
import type { ReactNode } from 'react';
import { countryName, flag, formatNumber } from '../lib/format';
import { useI18n } from '../lib/i18n';
import { Badge, Card, Detail } from './ui';

/**
 * The structured Digital Product Passport on the scan page: what the product is made of, what it
 * contains, how it is packed, how to keep it working and what to do with it at the end.
 */
export function PassportData({ passport, repairs }: { passport: ProductPassport; repairs: number }) {
  const { t, lang } = useI18n();
  const summary = summarizePassport(passport);
  if (summary.empty && repairs === 0) return null;
  const percent = (value: number) => `${formatNumber(value, lang)} %`;
  const materials = passport.materials ?? [];
  const substances = passport.substances ?? [];
  const packaging = passport.packaging ?? [];
  const repair = passport.repair;
  const recycling = passport.recycling;

  return (
    <>
      {materials.length > 0 && (
        <Card title={<Title icon={Layers}>{t('dpp.materials')}</Title>}>
          <ul className="space-y-2.5">
            {materials.map((material) => (
              <li key={material.name}>
                <div className="flex items-baseline justify-between gap-3 text-sm">
                  <span className="font-medium text-slate-900">{material.name}</span>
                  <span className="tabular-nums text-slate-700">{percent(material.share)}</span>
                </div>
                <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-slate-100" aria-hidden>
                  <div
                    className="h-full rounded-full bg-teal-600"
                    style={{ width: `${Math.min(100, material.share)}%` }}
                  />
                </div>
                <p className="mt-1 flex flex-wrap gap-x-3 text-xs text-slate-500">
                  {material.recycledShare ? (
                    <span>
                      {t('dpp.recycledShare', { value: formatNumber(material.recycledShare, lang) })}
                    </span>
                  ) : null}
                  {material.renewable && <span>{t('dpp.renewable')}</span>}
                  {material.origin && (
                    <span>
                      {flag(material.origin)} {countryName(material.origin, lang)}
                    </span>
                  )}
                  {material.certification && <span>{material.certification}</span>}
                </p>
              </li>
            ))}
          </ul>
          <dl className="mt-4 grid grid-cols-2 gap-3 border-t border-slate-100 pt-4">
            {summary.recycledContent !== null && (
              <Detail label={t('dpp.recycledContent')}>{percent(summary.recycledContent)}</Detail>
            )}
            {summary.renewableContent !== null && (
              <Detail label={t('dpp.renewableContent')}>{percent(summary.renewableContent)}</Detail>
            )}
          </dl>
        </Card>
      )}

      {substances.length > 0 && (
        <Card title={<Title icon={FlaskConical}>{t('dpp.substances')}</Title>}>
          <p className="text-sm text-slate-600">{t('dpp.substancesIntro')}</p>
          <ul className="mt-3 divide-y divide-slate-100 text-sm">
            {substances.map((substance) => (
              <li key={`${substance.name}:${substance.casNumber ?? ''}`} className="py-2">
                <p className="font-medium text-slate-900">
                  {substance.name}
                  {substance.casNumber && (
                    <span className="ml-2 font-mono text-xs font-normal text-slate-500">
                      CAS {substance.casNumber}
                    </span>
                  )}
                </p>
                {(substance.concentration || substance.location) && (
                  <p className="text-xs text-slate-500">
                    {[substance.concentration, substance.location].filter(Boolean).join(' · ')}
                  </p>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}

      {(repair || repairs > 0) && (
        <Card title={<Title icon={Wrench}>{t('dpp.repair')}</Title>}>
          {repairs > 0 && (
            <Badge tone="teal" icon={Wrench} className="mb-3">
              {t('dpp.repairs', { count: formatNumber(repairs, lang), n: repairs })}
            </Badge>
          )}
          {repair && (
            <>
              <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                {repair.score !== undefined && (
                  <Detail label={t('dpp.repairScore')}>
                    <span className="flex items-center gap-2">
                      <span className="font-semibold tabular-nums">
                        {formatNumber(repair.score, lang)}/10
                      </span>
                      <span className="h-1.5 w-16 overflow-hidden rounded-full bg-slate-100" aria-hidden>
                        <span
                          className="block h-full rounded-full bg-emerald-600"
                          style={{ width: `${repair.score * 10}%` }}
                        />
                      </span>
                    </span>
                  </Detail>
                )}
                {repair.warrantyMonths !== undefined && (
                  <Detail label={t('dpp.warranty')}>
                    {t('dpp.months', {
                      count: formatNumber(repair.warrantyMonths, lang),
                      n: repair.warrantyMonths,
                    })}
                  </Detail>
                )}
                {repair.sparePartsYears !== undefined && (
                  <Detail label={t('dpp.spareParts')}>
                    {t('dpp.years', {
                      count: formatNumber(repair.sparePartsYears, lang),
                      n: repair.sparePartsYears,
                    })}
                  </Detail>
                )}
              </dl>
              {repair.instructions && <p className="mt-3 text-sm text-slate-700">{repair.instructions}</p>}
              <Links
                links={[
                  repair.guideUrl && { href: repair.guideUrl, label: t('dpp.repairGuide') },
                  repair.serviceUrl && { href: repair.serviceUrl, label: t('dpp.repairService') },
                ]}
              />
            </>
          )}
        </Card>
      )}

      {(packaging.length > 0 || recycling) && (
        <Card title={<Title icon={Recycle}>{t('dpp.recycling')}</Title>}>
          {recycling?.recyclableShare !== undefined && (
            <p className="text-sm font-medium text-slate-900">
              {t('dpp.recyclableShare', { value: formatNumber(recycling.recyclableShare, lang) })}
            </p>
          )}
          {recycling?.instructions && <p className="mt-2 text-sm text-slate-700">{recycling.instructions}</p>}
          <Links
            links={[recycling?.takeBackUrl && { href: recycling.takeBackUrl, label: t('dpp.takeBack') }]}
          />

          {packaging.length > 0 && (
            <div className="mt-4 border-t border-slate-100 pt-4">
              <h3 className="flex items-center gap-2 text-xs font-semibold tracking-wide text-slate-500 uppercase">
                <PackageOpen className="size-3.5" aria-hidden />
                {t('dpp.packaging')}
              </h3>
              <ul className="mt-2 space-y-1.5 text-sm">
                {packaging.map((part) => (
                  <li key={part.material} className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-slate-800">
                      {part.material}
                      {part.weightGrams !== undefined && (
                        <span className="text-slate-500"> · {formatNumber(part.weightGrams, lang)} g</span>
                      )}
                    </span>
                    <Badge tone={part.recyclable ? 'emerald' : 'slate'}>
                      {part.recyclable ? t('dpp.recyclable') : t('dpp.notRecyclable')}
                    </Badge>
                  </li>
                ))}
              </ul>
              {summary.recyclablePackaging !== null && (
                <p className="mt-2 text-xs text-slate-500">
                  {t('dpp.recyclablePackaging', { value: formatNumber(summary.recyclablePackaging, lang) })}
                </p>
              )}
            </div>
          )}
        </Card>
      )}
    </>
  );
}

function Title({ icon: Icon, children }: { icon: typeof Layers; children: ReactNode }) {
  return (
    <span className="flex items-center gap-2">
      <Icon className="size-4 text-teal-700" aria-hidden />
      {children}
    </span>
  );
}

function Links({ links }: { links: Array<{ href: string; label: string } | undefined | false | ''> }) {
  const shown = links.filter((link): link is { href: string; label: string } =>
    Boolean(link && /^https?:\/\//i.test(link.href)),
  );
  if (shown.length === 0) return null;
  return (
    <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1">
      {shown.map((link) => (
        <a
          key={link.href}
          href={link.href}
          target="_blank"
          rel="noopener noreferrer nofollow"
          className="inline-flex items-center gap-1 text-sm font-medium text-teal-800 hover:underline"
        >
          {link.label}
          <ExternalLink className="size-3.5" aria-hidden />
        </a>
      ))}
    </div>
  );
}
