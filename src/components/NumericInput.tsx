import { useEffect, useState } from 'react';

interface NumericInputProps {
  value: number;
  onChange: (value: number) => void;
  min?: number;
  max?: number;
  allowZeroDisplay?: boolean;
  allowDecimal?: boolean;
  disabled?: boolean;
  autoFocus?: boolean;
  placeholder?: string;
  className?: string;
  ariaLabel?: string;
}

export function NumericInput({
  value,
  onChange,
  min = 0,
  max,
  allowZeroDisplay = false,
  allowDecimal = false,
  disabled = false,
  autoFocus = false,
  placeholder = '',
  className = '',
  ariaLabel,
}: NumericInputProps) {
  const formatPropValue = (v: number): string => {
    if (!Number.isFinite(v)) return '';
    if (v === 0 && !allowZeroDisplay) return '';
    return String(v);
  };

  const [focused, setFocused] = useState(false);
  const [text, setText] = useState<string>(() => formatPropValue(value));

  useEffect(() => {
    if (!focused) {
      setText(formatPropValue(value));
    }
  }, [value, focused, allowZeroDisplay]);

  function clampNumber(num: number): number {
    let next = allowDecimal ? num : Math.floor(num);
    if (next < min) next = min;
    if (max !== undefined && next > max) next = max;
    return next;
  }

  function handleChange(raw: string) {
    const cleaned = allowDecimal
      ? raw.replace(/[^0-9.]/g, '').replace(/(\..*)\./g, '$1')
      : raw.replace(/[^0-9]/g, '');

    setText(cleaned);

    if (cleaned === '' || cleaned === '.') {
      if (min === 0) {
        onChange(0);
      }
      return;
    }

    const parsed = Number(cleaned);
    if (!Number.isFinite(parsed)) return;

    let next = allowDecimal ? parsed : Math.floor(parsed);
    if (max !== undefined && next > max) {
      next = max;
      setText(String(next));
    }
    if (next >= min) {
      onChange(next);
    }
  }

  function handleBlur() {
    setFocused(false);
    if (text.trim() === '' || text.trim() === '.') {
      const fallback = min > 0 ? min : 0;
      onChange(fallback);
      setText(formatPropValue(fallback));
      return;
    }
    const parsed = Number(text);
    const finalVal = Number.isFinite(parsed) ? clampNumber(parsed) : min;
    onChange(finalVal);
    setText(formatPropValue(finalVal));
  }

  return (
    <input
      type="text"
      inputMode={allowDecimal ? 'decimal' : 'numeric'}
      disabled={disabled}
      autoFocus={autoFocus}
      value={focused ? text : formatPropValue(value)}
      placeholder={placeholder}
      aria-label={ariaLabel}
      onFocus={(e) => {
        setFocused(true);
        setText(formatPropValue(value));
        e.currentTarget.select();
      }}
      onChange={(e) => handleChange(e.target.value)}
      onBlur={handleBlur}
      className={className}
    />
  );
}
