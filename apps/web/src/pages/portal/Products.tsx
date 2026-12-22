import { gtinCheckDigit, isValidGtin, PRODUCT_CATEGORIES, type ProductCategory } from '@authentrace/core';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Boxes, FileJson, Megaphone, Package, Pencil, Plus } from 'lucide-react';
import { useDeferredValue, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { AttributesEditor, rowsToAttributes, type AttributeRow } from '../../components/AttributesEditor';
import { CATEGORY_STYLE } from '../../components/domain';
import { ProductNotices } from '../../components/ProductNotices';
import {
  draftProblems,
  draftToPassport,
  PassportEditor,
  passportToDraft,
  type PassportDraft,
} from '../../components/PassportEditor';
import {
  linksToRows,
  ProductLinksEditor,
  rowsToLinks,
  type LinkRow,
} from '../../components/ProductLinksEditor';
import {
  Badge,
  Button,
  Card,
  Checkbox,
  EmptyState,
  ErrorNotice,
  Field,
  Input,
  PageHeader,
  Pager,
  SearchInput,
  Select,
  Spinner,
  Textarea,
} from '../../components/ui';
import { api, apiPage, query } from '../../lib/api';
import { useUser } from '../../lib/auth';
import { dppField, DPP_TEMPLATES, toAttributes } from '../../lib/dpp';
import { formatDate, plural } from '../../lib/format';
import type { Product } from '../../lib/types';

const PAGE_SIZE = 50;

export default function Products() {
  const user = useUser();
  const isManufacturer = user.organization.type === 'manufacturer';
  const canCreate = isManufacturer && user.role !== 'viewer';
  const [category, setCategory] = useState<ProductCategory | ''>('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const deferredSearch = useDeferredValue(search.trim());
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<Product | null>(null);
  const [notices, setNotices] = useState<Product | null>(null);
  // Manufacturers warn about their own products; regulators about any product.
  const canPublishNotices =
    user.role !== 'viewer' && (isManufacturer || user.organization.type === 'regulator');

  const products = useQuery({
    queryKey: ['products', category, deferredSearch, page],
    queryFn: () =>
      apiPage<Product>(
        `/v1/products${query({ category, search: deferredSearch, limit: PAGE_SIZE, offset: page * PAGE_SIZE })}`,
      ),
    placeholderData: keepPreviousData,
  });

  return (
    <>
      <PageHeader
        title="Products"
        description={
          isManufacturer
            ? 'Your catalogue. Each product carries its GS1 GTIN and the Digital Product Passport attributes consumers see when they verify a unit.'
            : 'Products of the manufacturers your organisation works with.'
        }
        actions={
          canCreate &&
          !creating &&
          !editing && (
            <Button icon={Plus} onClick={() => setCreating(true)}>
              New product
            </Button>
          )
        }
      />

      {creating && (
        <ProductForm prefix={user.organization.gs1CompanyPrefix} onDone={() => setCreating(false)} />
      )}
      {editing && (
        <ProductForm
          key={editing.id}
          prefix={user.organization.gs1CompanyPrefix}
          product={editing}
          onDone={() => setEditing(null)}
        />
      )}
      {notices && (
        <ProductNotices
          key={notices.id}
          product={notices}
          canPublish={canPublishNotices}
          onClose={() => setNotices(null)}
        />
      )}

      <Card padded={false}>
        <div className="flex flex-wrap gap-3 border-b border-slate-100 p-4">
          <SearchInput
            label="Search by name or GTIN"
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setPage(0);
            }}
          />
          <Select
            aria-label="Category"
            value={category}
            onChange={(event) => {
              setCategory(event.target.value as ProductCategory | '');
              setPage(0);
            }}
            className="w-auto"
          >
            <option value="">All categories</option>
            {PRODUCT_CATEGORIES.map((value) => (
              <option key={value} value={value}>
                {CATEGORY_STYLE[value].label}
              </option>
            ))}
          </Select>
        </div>

        {products.isPending ? (
          <Spinner className="py-16" />
        ) : products.isError ? (
          <ErrorNotice error={products.error} className="m-4" />
        ) : products.data.total === 0 ? (
          <EmptyState icon={Package} title="No products found">
            {canCreate ? 'Register your first product to start issuing signed codes.' : 'Try another search.'}
          </EmptyState>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 text-xs text-slate-500">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Product</th>
                  <th className="px-4 py-2.5 font-medium">GTIN</th>
                  <th className="px-4 py-2.5 font-medium">Category</th>
                  {!isManufacturer && <th className="px-4 py-2.5 font-medium">Manufacturer</th>}
                  <th className="px-4 py-2.5 text-right font-medium">Lots</th>
                  <th className="px-4 py-2.5 font-medium">Registered</th>
                  <th className="px-4 py-2.5 font-medium">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {products.data.items.map((product) => {
                  const Icon = CATEGORY_STYLE[product.category].icon;
                  return (
                    <tr key={product.id} className="align-top">
                      <td className="px-4 py-3">
                        <div className="flex gap-3">
                          <Icon className="mt-0.5 size-4 shrink-0 text-teal-700" aria-hidden />
                          <div className="min-w-0">
                            <p className="font-medium text-slate-900">{product.name}</p>
                            {product.description && (
                              <p className="line-clamp-1 text-xs text-slate-500">{product.description}</p>
                            )}
                            <p className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-slate-500">
                              <span>
                                {plural(Object.keys(product.attributes).length, 'passport attribute')}
                              </span>
                              {product.passport && Object.keys(product.passport).length > 0 && (
                                <>
                                  <span aria-hidden>·</span>
                                  <span>
                                    {[
                                      product.passport.materials?.length &&
                                        plural(product.passport.materials.length, 'material'),
                                      product.passport.repair && 'repair',
                                      product.passport.recycling && 'end of life',
                                    ]
                                      .filter(Boolean)
                                      .join(', ') || 'passport data'}
                                  </span>
                                </>
                              )}
                              <span aria-hidden>·</span>
                              <a
                                href={`/01/${product.gtin}?linkType=linkset`}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 text-teal-700 hover:underline"
                                title="The GS1 Digital Link linkset consumers' apps and partners can read"
                              >
                                <FileJson className="size-3.5" aria-hidden />
                                {plural(product.links.length, 'Digital Link record')}
                              </a>
                            </p>
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-700">{product.gtin}</td>
                      <td className="px-4 py-3">
                        <Badge>{CATEGORY_STYLE[product.category].label}</Badge>
                      </td>
                      {!isManufacturer && (
                        <td className="px-4 py-3 text-slate-700">{product.manufacturer.name}</td>
                      )}
                      <td className="px-4 py-3 text-right tabular-nums">
                        <Link
                          to={`/app/lots?productId=${product.id}`}
                          className="inline-flex items-center gap-1 text-teal-700 hover:underline"
                        >
                          <Boxes className="size-3.5" aria-hidden />
                          {product.lotCount}
                        </Link>
                      </td>
                      <td className="px-4 py-3 text-slate-500">{formatDate(product.createdAt)}</td>
                      <td className="px-4 py-3">
                        <div className="flex justify-end gap-2">
                          <Button
                            size="sm"
                            variant="ghost"
                            icon={Megaphone}
                            disabled={notices?.id === product.id}
                            onClick={() => {
                              setNotices(product);
                              window.scrollTo({ top: 0, behavior: 'smooth' });
                            }}
                          >
                            Notices
                          </Button>
                          {canCreate && (
                            <Button
                              size="sm"
                              variant="secondary"
                              icon={Pencil}
                              disabled={creating || editing?.id === product.id}
                              onClick={() => {
                                setCreating(false);
                                setEditing(product);
                                window.scrollTo({ top: 0, behavior: 'smooth' });
                              }}
                            >
                              Edit
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {products.data && (
          <Pager page={page} pageSize={PAGE_SIZE} total={products.data.total} onPage={setPage} />
        )}
      </Card>
    </>
  );
}

function gtinFeedback(raw: string, prefix: string | null): { ok: boolean; message: string } | null {
  const digits = raw.replace(/\s/g, '');
  if (!digits) return null;
  if (!/^\d+$/.test(digits)) return { ok: false, message: 'Digits only.' };
  if (![8, 12, 13, 14].includes(digits.length))
    return { ok: false, message: `${digits.length} digits: a GTIN has 8, 12, 13 or 14.` };
  if (!isValidGtin(digits)) {
    return { ok: false, message: `The check digit should be ${gtinCheckDigit(digits.slice(0, -1))}.` };
  }
  if (prefix && !digits.padStart(14, '0').slice(1).startsWith(prefix)) {
    return { ok: false, message: `Outside your GS1 company prefix ${prefix}.` };
  }
  return { ok: true, message: `Valid GTIN-${digits.length}.` };
}

/** Splits stored attributes into the category's passport fields and free-form extras. */
function splitAttributes(product: Product | undefined) {
  const passport: Record<string, string | boolean> = {};
  const extra: AttributeRow[] = [];
  for (const [key, value] of Object.entries(product?.attributes ?? {})) {
    if (product && dppField(product.category, key))
      passport[key] = typeof value === 'boolean' ? value : String(value);
    else extra.push({ key, value: String(value) });
  }
  return { passport, extra };
}

function ProductForm({
  prefix,
  product,
  onDone,
}: {
  prefix: string | null;
  /** The product to edit; registers a new one when absent. */
  product?: Product;
  onDone: () => void;
}) {
  const queryClient = useQueryClient();
  const editing = product !== undefined;
  const [form, setForm] = useState({
    gtin: product?.gtin ?? '',
    name: product?.name ?? '',
    category: product?.category ?? ('pharmaceutical' as ProductCategory),
    description: product?.description ?? '',
  });
  const [initial] = useState(() => splitAttributes(product));
  const [passport, setPassport] = useState<Record<string, string | boolean>>(initial.passport);
  const [extra, setExtra] = useState<AttributeRow[]>(initial.extra);
  const [links, setLinks] = useState<LinkRow[]>(() => linksToRows(product?.links ?? []));
  const [dpp, setDpp] = useState<PassportDraft>(() => passportToDraft(product?.passport));
  const dppProblems = draftProblems(dpp);
  const feedback = editing ? null : gtinFeedback(form.gtin, prefix);

  const save = useMutation({
    mutationFn: (body: unknown) =>
      editing
        ? api<Product>(`/v1/products/${product.id}`, { method: 'PATCH', body })
        : api<Product>('/v1/products', { method: 'POST', body }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['products'] });
      onDone();
    },
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    const extras = rowsToAttributes(extra);
    // Free-form values that were numbers stay numbers when they are left unchanged in type.
    for (const [key, value] of Object.entries(extras)) {
      if (typeof product?.attributes[key] === 'number' && typeof value === 'string' && value.trim() !== '') {
        const number = Number(value);
        if (Number.isFinite(number)) extras[key] = number;
      }
    }
    const attributes = { ...toAttributes(form.category, passport), ...extras };
    const common = {
      name: form.name.trim(),
      description: form.description.trim(),
      attributes,
      links: rowsToLinks(links),
      passport: draftToPassport(dpp),
    };
    save.mutate(
      editing
        ? common
        : {
            ...common,
            gtin: form.gtin.replace(/\s/g, ''),
            category: form.category,
            description: common.description || undefined,
          },
    );
  }

  return (
    <Card
      title={editing ? `Edit ${product.name}` : 'Register a product'}
      description={
        editing
          ? 'The GTIN and category are fixed: they are part of every code already printed. Changes apply to the next scan.'
          : 'The passport fields depend on the category. Storage temperatures also drive the cold-chain check.'
      }
      className="mb-6"
    >
      <form onSubmit={submit} className="space-y-6">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label="GTIN"
            hint={
              feedback
                ? undefined
                : prefix
                  ? `Starts with your GS1 company prefix ${prefix}`
                  : 'GTIN-8, -12, -13 or -14'
            }
            error={feedback && !feedback.ok ? feedback.message : undefined}
          >
            {(props) => (
              <Input
                {...props}
                required
                inputMode="numeric"
                disabled={editing}
                value={form.gtin}
                onChange={(event) => setForm({ ...form, gtin: event.target.value })}
                placeholder={prefix ? `${prefix}…` : undefined}
              />
            )}
          </Field>
          <Field label="Category">
            {(props) => (
              <Select
                {...props}
                disabled={editing}
                value={form.category}
                onChange={(event) => {
                  setForm({ ...form, category: event.target.value as ProductCategory });
                  setPassport({});
                }}
              >
                {PRODUCT_CATEGORIES.map((value) => (
                  <option key={value} value={value}>
                    {CATEGORY_STYLE[value].label}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Name" className="sm:col-span-2">
            {(props) => (
              <Input
                {...props}
                required
                minLength={2}
                maxLength={160}
                value={form.name}
                onChange={(event) => setForm({ ...form, name: event.target.value })}
              />
            )}
          </Field>
          <Field label="Description" className="sm:col-span-2">
            {(props) => (
              <Textarea
                {...props}
                maxLength={2000}
                value={form.description}
                onChange={(event) => setForm({ ...form, description: event.target.value })}
              />
            )}
          </Field>
        </div>

        {DPP_TEMPLATES[form.category].length > 0 && (
          <fieldset>
            <legend className="text-sm font-semibold text-slate-900">Digital Product Passport</legend>
            <div className="mt-3 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {DPP_TEMPLATES[form.category].map((field) =>
                field.type === 'boolean' ? (
                  <div key={field.key} className="flex items-end pb-2">
                    <Checkbox
                      label={field.label.en}
                      checked={passport[field.key] === true}
                      onChange={(event) => setPassport({ ...passport, [field.key]: event.target.checked })}
                    />
                  </div>
                ) : (
                  <Field
                    key={field.key}
                    label={field.unit ? `${field.label.en} (${field.unit})` : field.label.en}
                  >
                    {(props) =>
                      field.type === 'longtext' ? (
                        <Textarea
                          {...props}
                          value={String(passport[field.key] ?? '')}
                          onChange={(event) => setPassport({ ...passport, [field.key]: event.target.value })}
                        />
                      ) : (
                        <Input
                          {...props}
                          type={field.type === 'number' ? 'number' : field.type === 'url' ? 'url' : 'text'}
                          step={field.type === 'number' ? 'any' : undefined}
                          maxLength={field.type === 'country' ? 2 : undefined}
                          placeholder={field.placeholder}
                          value={String(passport[field.key] ?? '')}
                          onChange={(event) =>
                            setPassport({
                              ...passport,
                              [field.key]:
                                field.type === 'country'
                                  ? event.target.value.toUpperCase()
                                  : event.target.value,
                            })
                          }
                        />
                      )
                    }
                  </Field>
                ),
              )}
            </div>
          </fieldset>
        )}

        <fieldset>
          <legend className="text-sm font-semibold text-slate-900">Materials, repair and end of life</legend>
          <p className="mt-1 text-xs text-slate-500">
            The structured part of the passport (EU ESPR topics): consumers see it on every scan and partners
            read it from <code className="font-mono">/v1/public/products/{'{gtin}'}/passport</code>. Leave a
            field empty when it is not declared.
          </p>
          <div className="mt-3">
            <PassportEditor draft={dpp} onChange={setDpp} />
          </div>
        </fieldset>

        <fieldset>
          <legend className="text-sm font-semibold text-slate-900">Other attributes</legend>
          <div className="mt-3">
            <AttributesEditor rows={extra} onChange={setExtra} />
          </div>
        </fieldset>

        <fieldset>
          <legend className="text-sm font-semibold text-slate-900">GS1 Digital Link records</legend>
          <p className="mt-1 text-xs text-slate-500">
            Where the product&apos;s code can lead besides the verification page: leaflets, safety data
            sheets, certificates. Shown to consumers when they verify a unit and published at{' '}
            <code className="font-mono">/01/{form.gtin || '{gtin}'}?linkType=linkset</code>.
          </p>
          <div className="mt-3">
            <ProductLinksEditor rows={links} onChange={setLinks} />
          </div>
        </fieldset>

        {save.isError && <ErrorNotice error={save.error} />}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onDone}>
            Cancel
          </Button>
          <Button
            type="submit"
            loading={save.isPending}
            disabled={feedback?.ok === false || dppProblems.length > 0}
          >
            {editing ? 'Save changes' : 'Register product'}
          </Button>
        </div>
      </form>
    </Card>
  );
}
