"use client";

import { amendmentFieldsFor } from "@/services/amendment-fields";
import type { AmendmentType } from "@/services/amendments";

type Props = {
  amendmentType: AmendmentType;
  contractType?: string;
  values: Record<string, string>;
  onChange: (key: string, value: string) => void;
};

export default function AmendmentValueFields({ amendmentType, contractType, values, onChange }: Props) {
  const fields = amendmentFieldsFor(amendmentType, contractType);
  const presetsForField = (key: string): Array<{ label: string; value: string }> => {
    if (key === "requested_tenure_extension_months") {
      return [
        { label: "+3 months", value: "3" },
        { label: "+6 months", value: "6" },
        { label: "+9 months", value: "9" },
        { label: "+12 months", value: "12" },
      ];
    }
    if (key === "new_tenure_months") {
      return [
        { label: "1 mo (min)", value: "1" },
        { label: "3 months", value: "3" },
        { label: "6 months", value: "6" },
        { label: "9 months", value: "9" },
        { label: "12 months", value: "12" },
        { label: "18 months", value: "18" },
      ];
    }
    return [];
  };

  return (
    <div className="mt-4 grid gap-4 md:grid-cols-2">
      {fields.map((field) => {
        const presets = presetsForField(field.key);
        return (
          <label key={field.key} className={`text-sm font-medium ${field.type === "textarea" ? "md:col-span-2" : ""}`}>
            {field.label}
            {field.type === "textarea" ? (
              <textarea
                className="mt-2 min-h-24 w-full rounded-xl border border-border bg-background p-3 text-sm"
                value={values[field.key] ?? ""}
                onChange={(event) => onChange(field.key, event.target.value)}
                placeholder={field.placeholder}
              />
            ) : (
              <input
                type={field.type === "number" ? "number" : field.type === "tel" ? "tel" : "text"}
                min={field.type === "number" ? 1 : undefined}
                className="mt-2 h-11 w-full rounded-xl border border-border bg-background px-3 text-sm"
                value={values[field.key] ?? ""}
                onChange={(event) => onChange(field.key, event.target.value)}
                placeholder={field.placeholder}
              />
            )}
            {presets.length > 0 ? (
              <span className="mt-2 flex flex-wrap gap-1.5">
                {presets.map((preset) => (
                  <button
                    key={preset.value}
                    type="button"
                    onClick={() => onChange(field.key, preset.value)}
                    className={`rounded-md border px-2 py-0.5 text-xs font-medium transition ${
                      values[field.key] === preset.value
                        ? "border-primary bg-primary/10 text-primary"
                        : "border-border bg-muted/40 text-muted-foreground hover:bg-muted"
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
              </span>
            ) : null}
            {field.help ? <span className="mt-1 block text-xs font-normal text-muted-foreground">{field.help}</span> : null}
          </label>
        );
      })}
    </div>
  );
}
