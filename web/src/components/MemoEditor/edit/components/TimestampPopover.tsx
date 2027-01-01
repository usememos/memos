import { Field, Input, Popover } from "@usememos/ui";
import { type FC, useState } from "react";
import { MEMO_TIME_CONTROL_CLASSES } from "@/components/MemoView/constants";
import { useTranslate } from "@/utils/i18n";
import { useEditorContext, useEditorSelector } from "../state";

const DATETIME_FORMAT = "YYYY-MM-DD HH:mm:ss";

function formatDate(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

// Folds Arabic-Indic, Persian and fullwidth digits, as typed on those keyboards, to ASCII.
// The low four bits of each are the digit's value.
function toASCIIDigits(value: string): string {
  return value.replace(/[\u0660-\u0669\u06f0-\u06f9\uff10-\uff19]/g, (digit) => String(digit.charCodeAt(0) & 0xf));
}

function parseDate(input: string): Date | undefined {
  const value = toASCIIDigits(input);
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/);
  if (!match || Number(match[1]) === 0) return undefined;
  const date = new Date(0);
  date.setFullYear(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  date.setHours(Number(match[4]), Number(match[5]), Number(match[6]), 0);
  // Date normalizes overflowing fields (e.g. February 30) instead of rejecting them.
  return formatDate(date) === value ? date : undefined;
}

const TimestampInput: FC<{
  label: string;
  date: Date | undefined;
  onChange: (date: Date | undefined) => void;
}> = ({ label, date, onChange }) => {
  const [initialDate] = useState(date);
  const initialValue = initialDate ? formatDate(initialDate) : "";
  const [value, setValue] = useState(initialValue);
  const [invalid, setInvalid] = useState(false);

  const handleChange = (nextValue: string) => {
    setValue(nextValue);
    setInvalid(false);
    // Closing the popover can skip blur. Restore this field's original date
    // if an invalid edit would otherwise leave an intermediate value in the draft.
    const nextDate = parseDate(nextValue) ?? initialDate;
    if (nextDate !== date) onChange(nextDate);
  };

  return (
    <Field.Root invalid={invalid}>
      <Field.Label>
        {label}
        {value !== initialValue && <span className="text-mu-primary ml-0.5">*</span>}
      </Field.Label>
      <Input
        type="text"
        className="font-mono"
        aria-invalid={invalid}
        placeholder={DATETIME_FORMAT}
        value={value}
        onChange={(e) => handleChange(e.target.value)}
        onBlur={() => setInvalid(!parseDate(value))}
      />
    </Field.Root>
  );
};

/** Existing memos keep independent, second-precision creation and modification times. */
export const TimestampPopover: FC = () => {
  const t = useTranslate();
  const { actions, dispatch } = useEditorContext();
  const createTime = useEditorSelector((s) => s.timestamps.createTime);
  const updateTime = useEditorSelector((s) => s.timestamps.updateTime);

  if (!createTime) return null;

  return (
    <Popover.Root>
      <Popover.Trigger render={<button type="button" className={MEMO_TIME_CONTROL_CLASSES} />}>{formatDate(createTime)}</Popover.Trigger>
      <Popover.Popup align="start" className="w-auto">
        <TimestampInput
          label={t("common.created-at")}
          date={createTime}
          onChange={(d) => dispatch(actions.setTimestamps({ createTime: d }))}
        />
        <TimestampInput
          label={t("common.last-updated-at")}
          date={updateTime}
          onChange={(d) => dispatch(actions.setTimestamps({ updateTime: d }))}
        />
      </Popover.Popup>
    </Popover.Root>
  );
};
