import { Field, List, Textarea } from "@usememos/ui";
import { createContext, type ReactNode, useContext } from "react";
import { cn } from "@/lib/utils";

/** The id of the enclosing SettingGroup's title, so a SettingList inside it is named by that title. */
export const SettingGroupTitleContext = createContext<string | undefined>(undefined);

interface SettingListProps {
  children: ReactNode;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-busy"?: boolean;
}

/** A boxed list of settings or records. Named by the enclosing SettingGroup's title unless a name is given. */
export const SettingList = ({ children, ...props }: SettingListProps) => {
  const groupTitleId = useContext(SettingGroupTitleContext);
  const labelledBy = props["aria-labelledby"] ?? (props["aria-label"] ? undefined : groupTitleId);
  return (
    <List.Root {...props} aria-labelledby={labelledBy}>
      {children}
    </List.Root>
  );
};

interface SettingListItemProps {
  label: ReactNode;
  description?: ReactNode;
  error?: string;
  orientation?: "horizontal" | "vertical";
  /** The row's one control, placed at the end of the row. */
  children?: ReactNode;
}

/** A labeled settings control; wide controls stack when the row has little room. */
export const SettingListItem = ({ label, description, error, children, orientation = "horizontal" }: SettingListItemProps) => {
  return (
    <List.Item className="@container">
      <Field.Root
        invalid={error ? true : undefined}
        orientation={orientation}
        className={cn(
          "@max-sm:has-[.mu-input-root,.mu-textarea,.mu-select-trigger,.mu-combobox-input]:flex",
          "@max-sm:has-[.mu-input-root,.mu-textarea,.mu-select-trigger,.mu-combobox-input]:flex-col",
          "@max-sm:has-[.mu-input-root,.mu-textarea,.mu-select-trigger,.mu-combobox-input]:items-stretch",
          "@max-sm:has-[.mu-input-root,.mu-textarea,.mu-select-trigger,.mu-combobox-input]:gap-2",
        )}
      >
        <Field.Label>{label}</Field.Label>
        {description && <Field.Description>{description}</Field.Description>}
        {children}
        {error && <Field.Error match>{error}</Field.Error>}
      </Field.Root>
    </List.Item>
  );
};

export const StatValue = ({ value }: { value: string }) => (
  <span className="block min-w-0 break-all text-right font-mono mu-body tabular-nums text-mu-text">{value}</span>
);

/** A read-only figure: its name at the start, the value at the end. No control, so no Field. */
export const StatRow = ({ label, value }: { label: string; value: string }) => (
  <List.Item className="flex items-baseline justify-between gap-4">
    <span className="min-w-0 mu-body text-mu-text">{label}</span>
    <StatValue value={value} />
  </List.Item>
);

export interface StatFigure {
  label: string;
  value: string;
  /** A second, smaller figure beside the value, such as the size of what was counted. */
  note?: string;
  /** Nothing to count, or not counted yet: the value recedes. */
  quiet?: boolean;
}

// The widest row holds four figures; fewer share the row between them.
const STRIP_COLUMNS = ["", "@xl:grid-cols-1", "@xl:grid-cols-2", "@xl:grid-cols-3", "@xl:grid-cols-4"];

/**
 * Read-only figures side by side, each a name over its value; two across where the box is narrow.
 * Named by the enclosing SettingGroup's title. Edge and padding match a List row's.
 */
export const StatStrip = ({ figures, busy }: { figures: StatFigure[]; busy?: boolean }) => {
  const groupTitleId = useContext(SettingGroupTitleContext);
  return (
    <div
      role="group"
      aria-labelledby={groupTitleId}
      aria-busy={busy}
      className="@container overflow-hidden rounded-mu-lg border border-mu-line bg-mu-surface"
    >
      {/* Each cell draws the line above and before it; the pull tucks the outermost ones under the box's edge. */}
      <dl className={cn("-ms-px -mt-px grid grid-cols-2", STRIP_COLUMNS[Math.min(figures.length, 4)])}>
        {figures.map(({ label, value, note, quiet }) => (
          <div
            key={label}
            className="flex min-w-0 flex-col gap-0.5 border-s border-t border-mu-line px-[calc(var(--mu-space-4)-1px)] py-[calc(var(--mu-space-3)-1px)]"
          >
            <dt className="mu-caption text-mu-text-secondary">{label}</dt>
            <dd className={cn("mu-title tabular-nums", quiet ? "text-mu-text-secondary" : "text-mu-text")}>
              {value}
              {note && <span className="ms-2 mu-caption text-mu-text-secondary">{note}</span>}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
};

interface SettingPanelProps {
  children: ReactNode;
  header?: ReactNode;
  footer?: ReactNode;
}

/**
 * A box around a small form with an optional header and footer row. It is not a List: its rows are a
 * title, a form and a hint rather than settings or records. Padding matches a List row's.
 */
export const SettingPanel = ({ children, header, footer }: SettingPanelProps) => {
  return (
    <div className="rounded-mu-lg border border-mu-line bg-mu-surface">
      {header && <div className="border-b border-mu-line px-4 py-2">{header}</div>}
      <div className="px-4 py-3">{children}</div>
      {footer && <div className="border-t border-mu-line px-4 py-2">{footer}</div>}
    </div>
  );
};

interface SettingCodeEditorProps {
  label: string;
  description: string;
  value: string;
  placeholder: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}

export const SettingCodeEditor = ({ label, description, value, placeholder, onChange, disabled }: SettingCodeEditorProps) => {
  return (
    <Field.Root>
      <Field.Label>{label}</Field.Label>
      <Field.Description>{description}</Field.Description>
      <Textarea
        className="font-mono"
        rows={4}
        placeholder={placeholder}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
    </Field.Root>
  );
};
