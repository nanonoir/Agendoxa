"use client";

import type { Ref } from "react";
import {
  Button,
  ComboBox,
  Input,
  ListBox,
  ListBoxItem,
  Popover,
  Select,
  SelectValue,
} from "react-aria-components";
import { CaretDownIcon } from "@phosphor-icons/react/dist/ssr/CaretDown";
import { CheckIcon } from "@phosphor-icons/react/dist/ssr/Check";

type Props = {
  label: string;
  options: readonly { value: string; label: string; disabled?: boolean }[];
  name?: string;
  id?: string;
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  disabled?: boolean;
  required?: boolean;
  /** Marks the field invalid; the caller shows the message (FieldError). */
  invalid?: boolean;
  describedBy?: string;
  searchable?: boolean;
  ref?: Ref<HTMLInputElement>;
};

export function CrmSelect({
  label,
  options,
  name,
  id,
  value,
  defaultValue,
  onValueChange,
  disabled,
  required,
  invalid,
  describedBy,
  searchable,
  ref,
}: Props) {
  const props = {
    "aria-label": label,
    "aria-describedby": describedBy,
    name,
    isRequired: required,
    isInvalid: invalid,
    // The browser's own validation bubbles are English: the form reports
    // errors itself, in Spanish.
    validationBehavior: "aria" as const,
    isDisabled: disabled,
    value,
    defaultValue:
      value === undefined ? (defaultValue ?? options[0]?.value) : undefined,
    onChange: (key: string | number | null) =>
      onValueChange?.(String(key ?? "")),
    className: "min-w-0 w-full",
  };
  const menu = (
    <Popover
      className="crm-overlay crm-options"
      placement="bottom start"
      offset={5}
    >
      <ListBox
        className="crm-listbox"
        renderEmptyState={() => (
          <p className="p-3 text-muted">Sin coincidencias</p>
        )}
      >
        {options.map((option) => (
          <ListBoxItem
            key={option.value}
            id={option.value}
            textValue={option.label}
            isDisabled={option.disabled}
            className="crm-option"
          >
            {({ isSelected }) => (
              <>
                <span>{option.label}</span>
                {isSelected && (
                  <CheckIcon size={16} weight="bold" aria-hidden />
                )}
              </>
            )}
          </ListBoxItem>
        ))}
      </ListBox>
    </Popover>
  );
  if (searchable)
    return (
      <ComboBox {...props} allowsEmptyCollection menuTrigger="input">
        <div className="crm-combo">
          <Input
            id={id}
            ref={ref}
            className="crm-field"
            onFocus={(event) => event.currentTarget.select()}
            placeholder="Buscar…"
          />
          <Button aria-label={`Opciones de ${label}`}>
            <CaretDownIcon size={16} aria-hidden />
          </Button>
        </div>
        {menu}
      </ComboBox>
    );
  return (
    <Select {...props} placeholder="Elegí una opción">
      <Button id={id} className="crm-button crm-select">
        <SelectValue className="min-w-0 text-left wrap-anywhere" />
        <CaretDownIcon size={16} aria-hidden />
      </Button>
      {menu}
    </Select>
  );
}
