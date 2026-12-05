import { gtinCheckDigit, isValidGtin, PRODUCT_CATEGORIES, type ProductCategory } from '@authentrace/core';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Boxes, Package, Plus, Search } from 'lucide-react';
import { useDeferredValue, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { AttributesEditor, rowsToAttributes, type AttributeRow } from '../../components/AttributesEditor';
import { CATEGORY_STYLE } from '../../components/domain';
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
  Select,
  Spinner,
  Textarea,
} from '../../components/ui';
import { api, query } from '../../lib/api';
import { useUser } from '../../lib/auth';
import { DPP_TEMPLATES, toAttributes } from '../../lib/dpp';
import { formatDate } from '../../lib/format';
import type { Product } from '../../lib/types';

export default function Products() {
  const user = useUser();
  const isManufacturer = user.organization.type === 'manufacturer';
  const canCreate = isManufacturer && user.role !== 'viewer';
  const [category, setCategory] = useState<ProductCategory | ''>('');
  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search.trim());
  const [creating, setCreating] = useState(false);

  const products = useQuery({
    queryKey: ['products', category, deferredSearch],
    queryFn: () => api<Product[]>(`/v1/products${query({ category, search: deferredSearch })}`),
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
          !creating && (
            <Button icon={Plus} onClick={() => setCreating(true)}>
              New product
            </Button>
          )
        }
      />

      {creating && (
        <ProductForm prefix={user.organization.gs1CompanyPrefix} onDone={() => setCreating(false)} />
      )}

      <Card padded={false}>
        <div className="flex flex-wrap gap-3 border-b border-slate-100 p-4">
          <div className="relative min-w-56 flex-1">
            <Search
              className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-slate-400"
              aria-hidden
            />
            <Input
              aria-label="Search products"
              placeholder="Search by name or GTIN"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              className="pl-9"
            />
          </div>
          <Select
            aria-label="Category"
            value={category}
            onChange={(event) => setCategory(event.target.value as ProductCategory | '')}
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
        ) : products.data.length === 0 ? (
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
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {products.data.map((product) => {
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
                            <p className="mt-1 text-xs text-slate-500">
                              {Object.keys(product.attributes).length} passport attributes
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
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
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

function ProductForm({ prefix, onDone }: { prefix: string | null; onDone: () => void }) {
  const queryClient = useQueryClient();
  const [form, setForm] = useState({
    gtin: '',
    name: '',
    category: 'pharmaceutical' as ProductCategory,
    description: '',
  });
  const [passport, setPassport] = useState<Record<string, string | boolean>>({});
  const [extra, setExtra] = useState<AttributeRow[]>([]);
  const feedback = gtinFeedback(form.gtin, prefix);

  const create = useMutation({
    mutationFn: (body: unknown) => api<Product>('/v1/products', { method: 'POST', body }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['products'] });
      onDone();
    },
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    create.mutate({
      gtin: form.gtin.replace(/\s/g, ''),
      name: form.name.trim(),
      category: form.category,
      description: form.description.trim() || undefined,
      attributes: { ...toAttributes(form.category, passport), ...rowsToAttributes(extra) },
    });
  }

  return (
    <Card
      title="Register a product"
      description="The passport fields depend on the category. Storage temperatures also drive the cold-chain check."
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
          <legend className="text-sm font-semibold text-slate-900">Other attributes</legend>
          <div className="mt-3">
            <AttributesEditor rows={extra} onChange={setExtra} />
          </div>
        </fieldset>

        {create.isError && <ErrorNotice error={create.error} />}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onDone}>
            Cancel
          </Button>
          <Button type="submit" loading={create.isPending} disabled={feedback?.ok === false}>
            Register product
          </Button>
        </div>
      </form>
    </Card>
  );
}
