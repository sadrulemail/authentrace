import {
  LINK_TYPE_LABELS,
  PRODUCT_LINK_TYPES,
  type ProductLink,
  type ProductLinkType,
} from '@authentrace/core';
import { Link2, Plus, Trash2 } from 'lucide-react';
import { Button, Input, Select } from './ui';

export interface LinkRow {
  type: ProductLinkType;
  href: string;
  title: string;
  lang: string;
}

export function linksToRows(links: ProductLink[]): LinkRow[] {
  return links.map((link) => ({
    type: link.type,
    href: link.href,
    title: link.title,
    lang: link.lang ?? '',
  }));
}

/** Rows the user filled in, as the API expects them; half-empty rows are dropped. */
export function rowsToLinks(rows: LinkRow[]): ProductLink[] {
  return rows
    .filter((row) => row.href.trim() && row.title.trim())
    .map((row) => ({
      type: row.type,
      href: row.href.trim(),
      title: row.title.trim(),
      ...(row.lang.trim() ? { lang: row.lang.trim().toLowerCase() } : {}),
    }));
}

/**
 * GS1 Digital Link resolver records: what a scan of the product's code can lead to besides the
 * verification page (leaflets, safety data, certificates), one row per link and language.
 */
export function ProductLinksEditor({
  rows,
  onChange,
}: {
  rows: LinkRow[];
  onChange: (rows: LinkRow[]) => void;
}) {
  const update = (index: number, patch: Partial<LinkRow>) =>
    onChange(rows.map((row, current) => (current === index ? { ...row, ...patch } : row)));

  return (
    <div className="space-y-3">
      {rows.map((row, index) => (
        <div
          key={index}
          className="grid gap-2 rounded-lg p-3 ring-1 ring-slate-200 sm:grid-cols-[14rem_minmax(0,1fr)_auto]"
        >
          <Select
            aria-label="Link type"
            value={row.type}
            onChange={(event) => update(index, { type: event.target.value as ProductLinkType })}
          >
            {PRODUCT_LINK_TYPES.map((type) => (
              <option key={type} value={type}>
                {LINK_TYPE_LABELS[type]}
              </option>
            ))}
          </Select>
          <Input
            aria-label="Link address"
            type="url"
            required
            pattern="https?://.+"
            placeholder="https://…"
            maxLength={500}
            value={row.href}
            onChange={(event) => update(index, { href: event.target.value })}
          />
          <Button
            variant="ghost"
            aria-label="Remove link"
            icon={Trash2}
            onClick={() => onChange(rows.filter((_, current) => current !== index))}
          />
          <Input
            aria-label="Link title"
            required
            placeholder="Title shown to consumers"
            maxLength={120}
            value={row.title}
            onChange={(event) => update(index, { title: event.target.value })}
            className="sm:col-span-2"
          />
          <Input
            aria-label="Language (ISO code, e.g. en; empty for any)"
            title="Language of the target (ISO code, e.g. en or bn). Leave empty if it is not language specific."
            placeholder="Lang"
            pattern="[A-Za-z]{2}"
            maxLength={2}
            value={row.lang}
            onChange={(event) => update(index, { lang: event.target.value })}
            className="w-20"
          />
        </div>
      ))}
      <Button
        variant="secondary"
        size="sm"
        icon={rows.length ? Plus : Link2}
        onClick={() => onChange([...rows, { type: 'instructions', href: '', title: '', lang: '' }])}
      >
        Add link
      </Button>
    </div>
  );
}
