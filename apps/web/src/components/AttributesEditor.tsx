import { Plus, Trash2 } from 'lucide-react';
import { Button, Input } from './ui';

export interface AttributeRow {
  key: string;
  value: string;
}

/** Free-form key/value attributes (lot certificates, purchase orders, custom passport fields). */
export function AttributesEditor({
  rows,
  onChange,
  suggestions = [],
}: {
  rows: AttributeRow[];
  onChange: (rows: AttributeRow[]) => void;
  suggestions?: string[];
}) {
  const update = (index: number, patch: Partial<AttributeRow>) =>
    onChange(rows.map((row, current) => (current === index ? { ...row, ...patch } : row)));
  const listId = 'attribute-key-suggestions';

  return (
    <div className="space-y-2">
      {suggestions.length > 0 && (
        <datalist id={listId}>
          {suggestions.map((suggestion) => (
            <option key={suggestion} value={suggestion} />
          ))}
        </datalist>
      )}
      {rows.map((row, index) => (
        <div key={index} className="flex gap-2">
          <Input
            aria-label="Attribute name"
            placeholder="Name"
            value={row.key}
            list={suggestions.length ? listId : undefined}
            onChange={(event) => update(index, { key: event.target.value })}
            className="w-2/5"
            maxLength={60}
          />
          <Input
            aria-label="Attribute value"
            placeholder="Value"
            value={row.value}
            onChange={(event) => update(index, { value: event.target.value })}
            maxLength={500}
          />
          <Button
            variant="ghost"
            size="md"
            aria-label="Remove attribute"
            onClick={() => onChange(rows.filter((_, current) => current !== index))}
            icon={Trash2}
          />
        </div>
      ))}
      <Button
        variant="secondary"
        size="sm"
        icon={Plus}
        onClick={() => onChange([...rows, { key: '', value: '' }])}
      >
        Add attribute
      </Button>
    </div>
  );
}

export function rowsToAttributes(rows: AttributeRow[]): Record<string, string | number | boolean> {
  const attributes: Record<string, string | number | boolean> = {};
  for (const { key, value } of rows) {
    const name = key.trim();
    const text = value.trim();
    if (!name || !text) continue;
    attributes[name] = text === 'true' ? true : text === 'false' ? false : text;
  }
  return attributes;
}
