import { isValidLotOrSerial } from '@authentrace/core';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ArrowLeft, Boxes, Package } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { AttributesEditor, rowsToAttributes, type AttributeRow } from '../../components/AttributesEditor';
import {
  Button,
  ButtonLink,
  Card,
  EmptyState,
  ErrorNotice,
  Field,
  Input,
  PageHeader,
  Select,
  Spinner,
} from '../../components/ui';
import { api } from '../../lib/api';
import { useUser } from '../../lib/auth';
import type { LotDetail, Product } from '../../lib/types';

const today = () => new Date().toISOString().slice(0, 10);

export default function LotNew() {
  const user = useUser();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const products = useQuery({
    queryKey: ['products', '', ''],
    queryFn: () => api<Product[]>('/v1/products'),
  });
  const [form, setForm] = useState({
    productId: params.get('productId') ?? '',
    lot: '',
    quantity: '100',
    manufacturedOn: today(),
    expiresOn: '',
    facility: '',
    originCountry: user.organization.country,
    targetMarket: user.organization.country,
    serialPrefix: 'SN',
  });
  const [attributes, setAttributes] = useState<AttributeRow[]>([]);
  const set = (patch: Partial<typeof form>) => setForm((current) => ({ ...current, ...patch }));

  const create = useMutation({
    mutationFn: (body: unknown) => api<LotDetail>('/v1/lots', { method: 'POST', body }),
    onSuccess: (lot) => navigate(`/app/lots/${lot.id}`),
  });

  if (user.organization.type !== 'manufacturer') {
    return <EmptyState icon={Boxes} title="Only manufacturers register lots" />;
  }
  if (products.isPending) return <Spinner className="py-24" />;
  if (products.isError) return <ErrorNotice error={products.error} />;
  if (products.data.length === 0) {
    return (
      <EmptyState
        icon={Package}
        title="Register a product first"
        action={<ButtonLink to="/app/products">Go to products</ButtonLink>}
      >
        A lot is a production run of one of your products.
      </EmptyState>
    );
  }

  const lotInvalid = form.lot !== '' && !isValidLotOrSerial(form.lot);

  function submit(event: FormEvent) {
    event.preventDefault();
    create.mutate({
      productId: form.productId || products.data![0]!.id,
      lot: form.lot.trim(),
      quantity: Number(form.quantity),
      manufacturedOn: form.manufacturedOn,
      expiresOn: form.expiresOn || null,
      facility: form.facility.trim(),
      originCountry: form.originCountry.trim().toUpperCase(),
      targetMarket: form.targetMarket.trim() ? form.targetMarket.trim().toUpperCase() : null,
      serialPrefix: form.serialPrefix.trim() || undefined,
      attributes: rowsToAttributes(attributes),
    });
  }

  return (
    <>
      <Link
        to="/app/lots"
        className="mb-4 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-900"
      >
        <ArrowLeft className="size-4" aria-hidden /> Lots
      </Link>
      <PageHeader
        title="Register a production lot"
        description="Every unit gets a serial number and a code signed with your organisation's key. The lot's history starts with a signed commissioning record."
      />
      <Card className="max-w-3xl">
        <form onSubmit={submit} className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Product" className="sm:col-span-2">
              {(props) => (
                <Select
                  {...props}
                  value={form.productId || products.data[0]!.id}
                  onChange={(event) => set({ productId: event.target.value })}
                >
                  {products.data.map((product) => (
                    <option key={product.id} value={product.id}>
                      {product.name} · {product.gtin}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field
              label="Lot / batch number"
              error={lotInvalid ? 'Up to 20 letters, digits, ".", "_" or "-".' : undefined}
            >
              {(props) => (
                <Input
                  {...props}
                  required
                  value={form.lot}
                  onChange={(event) => set({ lot: event.target.value })}
                  placeholder="LOT-2612A"
                  autoCapitalize="characters"
                />
              )}
            </Field>
            <Field label="Units" hint="Each unit gets its own serial number and signed code">
              {(props) => (
                <Input
                  {...props}
                  required
                  type="number"
                  min={1}
                  max={100000}
                  value={form.quantity}
                  onChange={(event) => set({ quantity: event.target.value })}
                />
              )}
            </Field>
            <Field label="Manufactured on">
              {(props) => (
                <Input
                  {...props}
                  required
                  type="date"
                  max={today()}
                  value={form.manufacturedOn}
                  onChange={(event) => set({ manufacturedOn: event.target.value })}
                />
              )}
            </Field>
            <Field label="Expires on" hint="Leave empty for products without expiry">
              {(props) => (
                <Input
                  {...props}
                  type="date"
                  min={form.manufacturedOn}
                  value={form.expiresOn}
                  onChange={(event) => set({ expiresOn: event.target.value })}
                />
              )}
            </Field>
            <Field label="Facility" className="sm:col-span-2">
              {(props) => (
                <Input
                  {...props}
                  required
                  minLength={2}
                  value={form.facility}
                  onChange={(event) => set({ facility: event.target.value })}
                  placeholder="Plant 2, Gazipur"
                />
              )}
            </Field>
            <Field label="Country of origin" hint="ISO code, e.g. BD">
              {(props) => (
                <Input
                  {...props}
                  required
                  maxLength={2}
                  value={form.originCountry}
                  onChange={(event) => set({ originCountry: event.target.value })}
                />
              )}
            </Field>
            <Field
              label="Released for sale in"
              hint="Scans elsewhere are flagged as possible diversion. Empty: anywhere."
            >
              {(props) => (
                <Input
                  {...props}
                  maxLength={2}
                  value={form.targetMarket}
                  onChange={(event) => set({ targetMarket: event.target.value })}
                />
              )}
            </Field>
            <Field
              label="Serial prefix"
              hint="Numbers follow on from this product's last lot with the same prefix"
            >
              {(props) => (
                <Input
                  {...props}
                  maxLength={10}
                  value={form.serialPrefix}
                  onChange={(event) => set({ serialPrefix: event.target.value })}
                />
              )}
            </Field>
          </div>

          <fieldset>
            <legend className="text-sm font-semibold text-slate-900">Lot attributes</legend>
            <p className="mt-0.5 text-xs text-slate-500">
              Internal to your partners: not shown to consumers.
            </p>
            <div className="mt-3">
              <AttributesEditor
                rows={attributes}
                onChange={setAttributes}
                suggestions={[
                  'certificateOfAnalysis',
                  'purchaseOrder',
                  'releasedBy',
                  'dyeLot',
                  'harvestDate',
                ]}
              />
            </div>
          </fieldset>

          {create.isError && <ErrorNotice error={create.error} />}
          <div className="flex justify-end gap-2">
            <ButtonLink to="/app/lots" variant="secondary">
              Cancel
            </ButtonLink>
            <Button type="submit" loading={create.isPending} disabled={lotInvalid}>
              Register lot and sign units
            </Button>
          </div>
        </form>
      </Card>
    </>
  );
}
