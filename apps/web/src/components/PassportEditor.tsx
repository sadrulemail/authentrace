import {
  passportProblems,
  PASSPORT_LIMITS,
  summarizePassport,
  type PassportMaterial,
  type PassportPackaging,
  type PassportSubstance,
  type ProductPassport,
} from '@authentrace/core';
import { Plus, Trash2 } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button, Checkbox, Field, Input, Textarea } from './ui';

/** Form state of a passport: numbers stay text while they are typed. */
export interface PassportDraft {
  materials: Array<{
    name: string;
    share: string;
    recycledShare: string;
    renewable: boolean;
    origin: string;
    certification: string;
  }>;
  substances: Array<{ name: string; casNumber: string; concentration: string; location: string }>;
  packaging: Array<{ material: string; weightGrams: string; recyclable: boolean; recycledShare: string }>;
  repair: {
    score: string;
    sparePartsYears: string;
    warrantyMonths: string;
    guideUrl: string;
    serviceUrl: string;
    instructions: string;
  };
  recycling: { recyclableShare: string; instructions: string; takeBackUrl: string };
}

const text = (value: number | string | undefined) => (value === undefined ? '' : String(value));

export function passportToDraft(passport: ProductPassport | null | undefined): PassportDraft {
  return {
    materials: (passport?.materials ?? []).map((material) => ({
      name: material.name,
      share: text(material.share),
      recycledShare: text(material.recycledShare),
      renewable: material.renewable === true,
      origin: material.origin ?? '',
      certification: material.certification ?? '',
    })),
    substances: (passport?.substances ?? []).map((substance) => ({
      name: substance.name,
      casNumber: substance.casNumber ?? '',
      concentration: substance.concentration ?? '',
      location: substance.location ?? '',
    })),
    packaging: (passport?.packaging ?? []).map((part) => ({
      material: part.material,
      weightGrams: text(part.weightGrams),
      recyclable: part.recyclable,
      recycledShare: text(part.recycledShare),
    })),
    repair: {
      score: text(passport?.repair?.score),
      sparePartsYears: text(passport?.repair?.sparePartsYears),
      warrantyMonths: text(passport?.repair?.warrantyMonths),
      guideUrl: passport?.repair?.guideUrl ?? '',
      serviceUrl: passport?.repair?.serviceUrl ?? '',
      instructions: passport?.repair?.instructions ?? '',
    },
    recycling: {
      recyclableShare: text(passport?.recycling?.recyclableShare),
      instructions: passport?.recycling?.instructions ?? '',
      takeBackUrl: passport?.recycling?.takeBackUrl ?? '',
    },
  };
}

/** Leaves out what was not filled in: a blank field is "not declared", never zero. */
function clean<T extends object>(value: T): T | undefined {
  const entries = Object.entries(value).filter(([, entry]) => entry !== undefined && entry !== '');
  return entries.length ? (Object.fromEntries(entries) as T) : undefined;
}
const number = (value: string) => (value.trim() === '' ? undefined : Number(value));
const trimmed = (value: string) => value.trim() || undefined;

export function draftToPassport(draft: PassportDraft): ProductPassport {
  const materials = draft.materials
    .filter((row) => row.name.trim())
    .map((row) =>
      clean<PassportMaterial>({
        name: row.name.trim(),
        share: number(row.share) ?? 0,
        recycledShare: number(row.recycledShare),
        renewable: row.renewable || undefined,
        origin: trimmed(row.origin)?.toUpperCase(),
        certification: trimmed(row.certification),
      })!,
    );
  const substances = draft.substances
    .filter((row) => row.name.trim())
    .map((row) =>
      clean<PassportSubstance>({
        name: row.name.trim(),
        casNumber: trimmed(row.casNumber),
        concentration: trimmed(row.concentration),
        location: trimmed(row.location),
      })!,
    );
  const packaging = draft.packaging
    .filter((row) => row.material.trim())
    .map((row) =>
      clean<PassportPackaging>({
        material: row.material.trim(),
        weightGrams: number(row.weightGrams),
        recyclable: row.recyclable,
        recycledShare: number(row.recycledShare),
      })!,
    );
  return (
    clean<ProductPassport>({
      materials: materials.length ? materials : undefined,
      substances: substances.length ? substances : undefined,
      packaging: packaging.length ? packaging : undefined,
      repair: clean({
        score: number(draft.repair.score),
        sparePartsYears: number(draft.repair.sparePartsYears),
        warrantyMonths: number(draft.repair.warrantyMonths),
        guideUrl: trimmed(draft.repair.guideUrl),
        serviceUrl: trimmed(draft.repair.serviceUrl),
        instructions: trimmed(draft.repair.instructions),
      }),
      recycling: clean({
        recyclableShare: number(draft.recycling.recyclableShare),
        instructions: trimmed(draft.recycling.instructions),
        takeBackUrl: trimmed(draft.recycling.takeBackUrl),
      }),
    }) ?? {}
  );
}

/** Mistakes to fix before saving: the same cross-field rules the API applies. */
export function draftProblems(draft: PassportDraft): string[] {
  return passportProblems(draftToPassport(draft));
}

/**
 * Editor for the structured passport: composition, substances of concern, packaging,
 * repairability and end of life (the ESPR topics every physical product shares).
 */
export function PassportEditor({
  draft,
  onChange,
}: {
  draft: PassportDraft;
  onChange: (draft: PassportDraft) => void;
}) {
  const summary = summarizePassport(draftToPassport(draft));
  const problems = draftProblems(draft);
  const set = <K extends keyof PassportDraft>(key: K, value: PassportDraft[K]) =>
    onChange({ ...draft, [key]: value });
  const updateRow = <K extends 'materials' | 'substances' | 'packaging'>(
    key: K,
    index: number,
    patch: Partial<PassportDraft[K][number]>,
  ) =>
    set(
      key,
      draft[key].map((row, current) => (current === index ? { ...row, ...patch } : row)) as PassportDraft[K],
    );
  const removeRow = (key: 'materials' | 'substances' | 'packaging', index: number) =>
    set(key, draft[key].filter((_, current) => current !== index) as never);

  return (
    <div className="space-y-6">
      <Section
        title="Materials"
        hint="Composition by weight. Recycled share is the part of that material that is recycled."
        footer={
          draft.materials.length > 0 && (
            <p className="text-xs text-slate-500">
              Total {summary.materialsTotal} %
              {summary.recycledContent !== null && <> · recycled content {summary.recycledContent} %</>}
              {summary.renewableContent !== null && <> · renewable {summary.renewableContent} %</>}
            </p>
          )
        }
      >
        {draft.materials.map((row, index) => (
          <Row key={index} onRemove={() => removeRow('materials', index)} label="material">
            <Input
              aria-label="Material"
              placeholder="Material, e.g. Organic cotton"
              value={row.name}
              maxLength={PASSPORT_LIMITS.name}
              onChange={(event) => updateRow('materials', index, { name: event.target.value })}
              className="min-w-40 flex-[3]"
            />
            <Percent
              label="Share of weight"
              value={row.share}
              onChange={(share) => updateRow('materials', index, { share })}
            />
            <Percent
              label="Recycled share"
              value={row.recycledShare}
              onChange={(recycledShare) => updateRow('materials', index, { recycledShare })}
            />
            <Input
              aria-label="Origin country"
              placeholder="Origin (ISO)"
              value={row.origin}
              maxLength={2}
              onChange={(event) =>
                updateRow('materials', index, { origin: event.target.value.toUpperCase() })
              }
              className="w-28"
            />
            <Input
              aria-label="Certification"
              placeholder="Certification"
              value={row.certification}
              maxLength={60}
              onChange={(event) => updateRow('materials', index, { certification: event.target.value })}
              className="min-w-28 flex-[2]"
            />
            <div className="flex items-center">
              <Checkbox
                label="Renewable"
                checked={row.renewable}
                onChange={(event) => updateRow('materials', index, { renewable: event.target.checked })}
              />
            </div>
          </Row>
        ))}
        <AddButton
          disabled={draft.materials.length >= PASSPORT_LIMITS.materials}
          onClick={() =>
            set('materials', [
              ...draft.materials,
              { name: '', share: '', recycledShare: '', renewable: false, origin: '', certification: '' },
            ])
          }
        >
          Add material
        </AddButton>
      </Section>

      <Section
        title="Substances of concern"
        hint="Declared substances, for example from the EU REACH candidate list. The CAS number is checked."
      >
        {draft.substances.map((row, index) => (
          <Row key={index} onRemove={() => removeRow('substances', index)} label="substance">
            <Input
              aria-label="Substance"
              placeholder="Substance"
              value={row.name}
              maxLength={PASSPORT_LIMITS.name}
              onChange={(event) => updateRow('substances', index, { name: event.target.value })}
              className="min-w-40 flex-[3]"
            />
            <Input
              aria-label="CAS number"
              placeholder="CAS, e.g. 117-81-7"
              value={row.casNumber}
              maxLength={12}
              onChange={(event) => updateRow('substances', index, { casNumber: event.target.value })}
              className="w-36 font-mono"
            />
            <Input
              aria-label="Concentration"
              placeholder="Concentration"
              value={row.concentration}
              maxLength={60}
              onChange={(event) => updateRow('substances', index, { concentration: event.target.value })}
              className="w-36"
            />
            <Input
              aria-label="Where it is used"
              placeholder="Where it is used"
              value={row.location}
              maxLength={PASSPORT_LIMITS.name}
              onChange={(event) => updateRow('substances', index, { location: event.target.value })}
              className="min-w-32 flex-[2]"
            />
          </Row>
        ))}
        <AddButton
          disabled={draft.substances.length >= PASSPORT_LIMITS.substances}
          onClick={() =>
            set('substances', [
              ...draft.substances,
              { name: '', casNumber: '', concentration: '', location: '' },
            ])
          }
        >
          Add substance
        </AddButton>
      </Section>

      <Section
        title="Packaging"
        hint="Each packaging part. With every weight filled in, the recyclable share is counted by weight."
        footer={
          summary.recyclablePackaging !== null && (
            <p className="text-xs text-slate-500">
              {summary.recyclablePackaging} % of the packaging is recyclable
            </p>
          )
        }
      >
        {draft.packaging.map((row, index) => (
          <Row key={index} onRemove={() => removeRow('packaging', index)} label="packaging part">
            <Input
              aria-label="Packaging material"
              placeholder="Part, e.g. Cardboard box"
              value={row.material}
              maxLength={PASSPORT_LIMITS.name}
              onChange={(event) => updateRow('packaging', index, { material: event.target.value })}
              className="min-w-40 flex-[3]"
            />
            <Input
              aria-label="Weight in grams"
              placeholder="Grams"
              type="number"
              min={0}
              step="any"
              value={row.weightGrams}
              onChange={(event) => updateRow('packaging', index, { weightGrams: event.target.value })}
              className="w-24"
            />
            <Percent
              label="Recycled share"
              value={row.recycledShare}
              onChange={(recycledShare) => updateRow('packaging', index, { recycledShare })}
            />
            <div className="flex items-center">
              <Checkbox
                label="Recyclable"
                checked={row.recyclable}
                onChange={(event) => updateRow('packaging', index, { recyclable: event.target.checked })}
              />
            </div>
          </Row>
        ))}
        <AddButton
          disabled={draft.packaging.length >= PASSPORT_LIMITS.packaging}
          onClick={() =>
            set('packaging', [
              ...draft.packaging,
              { material: '', weightGrams: '', recyclable: true, recycledShare: '' },
            ])
          }
        >
          Add packaging part
        </AddButton>
      </Section>

      <Section title="Repair" hint="Shown with the number of repairs recorded on each unit.">
        <div className="grid gap-4 sm:grid-cols-3">
          <NumberField
            label="Repairability score (0-10)"
            value={draft.repair.score}
            min={0}
            max={10}
            step="0.1"
            onChange={(score) => set('repair', { ...draft.repair, score })}
          />
          <NumberField
            label="Warranty (months)"
            value={draft.repair.warrantyMonths}
            min={0}
            max={600}
            onChange={(warrantyMonths) => set('repair', { ...draft.repair, warrantyMonths })}
          />
          <NumberField
            label="Spare parts available (years)"
            value={draft.repair.sparePartsYears}
            min={0}
            max={50}
            onChange={(sparePartsYears) => set('repair', { ...draft.repair, sparePartsYears })}
          />
          <UrlField
            label="Repair guide"
            value={draft.repair.guideUrl}
            onChange={(guideUrl) => set('repair', { ...draft.repair, guideUrl })}
          />
          <UrlField
            label="Repair service"
            value={draft.repair.serviceUrl}
            onChange={(serviceUrl) => set('repair', { ...draft.repair, serviceUrl })}
          />
          <Field label="Care and repair instructions" className="sm:col-span-3">
            {(props) => (
              <Textarea
                {...props}
                rows={2}
                maxLength={PASSPORT_LIMITS.text}
                value={draft.repair.instructions}
                onChange={(event) => set('repair', { ...draft.repair, instructions: event.target.value })}
              />
            )}
          </Field>
        </div>
      </Section>

      <Section title="End of life" hint="How to recycle or return the product when it is no longer used.">
        <div className="grid gap-4 sm:grid-cols-3">
          <NumberField
            label="Recyclable share of weight (%)"
            value={draft.recycling.recyclableShare}
            min={0}
            max={100}
            step="any"
            onChange={(recyclableShare) => set('recycling', { ...draft.recycling, recyclableShare })}
          />
          <UrlField
            label="Take-back programme"
            value={draft.recycling.takeBackUrl}
            onChange={(takeBackUrl) => set('recycling', { ...draft.recycling, takeBackUrl })}
            className="sm:col-span-2"
          />
          <Field label="Recycling instructions" className="sm:col-span-3">
            {(props) => (
              <Textarea
                {...props}
                rows={2}
                maxLength={PASSPORT_LIMITS.text}
                value={draft.recycling.instructions}
                onChange={(event) =>
                  set('recycling', { ...draft.recycling, instructions: event.target.value })
                }
              />
            )}
          </Field>
        </div>
      </Section>

      {problems.length > 0 && (
        <ul
          role="alert"
          className="list-disc space-y-1 rounded-lg bg-amber-50 p-3 pl-7 text-sm text-amber-900 ring-1 ring-amber-200"
        >
          {problems.map((problem) => (
            <li key={problem}>{problem}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Section({
  title,
  hint,
  footer,
  children,
}: {
  title: string;
  hint: string;
  footer?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section>
      <h4 className="text-sm font-medium text-slate-800">{title}</h4>
      <p className="mt-0.5 text-xs text-slate-500">{hint}</p>
      <div className="mt-3 space-y-2">{children}</div>
      {footer && <div className="mt-2">{footer}</div>}
    </section>
  );
}

function Row({ children, onRemove, label }: { children: ReactNode; onRemove: () => void; label: string }) {
  return (
    <div className="flex flex-wrap items-start gap-2 rounded-lg bg-slate-50 p-2 ring-1 ring-slate-200">
      {children}
      <Button
        variant="ghost"
        aria-label={`Remove ${label}`}
        icon={Trash2}
        onClick={onRemove}
        className="ml-auto"
      />
    </div>
  );
}

function AddButton({
  children,
  onClick,
  disabled,
}: {
  children: ReactNode;
  onClick: () => void;
  disabled: boolean;
}) {
  return (
    <Button variant="secondary" size="sm" icon={Plus} onClick={onClick} disabled={disabled}>
      {children}
    </Button>
  );
}

function Percent({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <div className="relative w-28">
      <Input
        aria-label={`${label} (%)`}
        placeholder={label.split(' ')[0]}
        type="number"
        min={0}
        max={100}
        step="any"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="pr-7"
      />
      <span className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-xs text-slate-400">
        %
      </span>
    </div>
  );
}

function NumberField({
  label,
  value,
  onChange,
  min,
  max,
  step = '1',
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  min: number;
  max: number;
  step?: string;
}) {
  return (
    <Field label={label}>
      {(props) => (
        <Input
          {...props}
          type="number"
          min={min}
          max={max}
          step={step}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
    </Field>
  );
}

function UrlField({
  label,
  value,
  onChange,
  className,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  className?: string;
}) {
  return (
    <Field label={label} className={className}>
      {(props) => (
        <Input
          {...props}
          type="url"
          placeholder="https://"
          maxLength={2048}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
    </Field>
  );
}
