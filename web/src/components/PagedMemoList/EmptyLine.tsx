import { Link } from "@usememos/ui";
import { Fragment } from "react";

interface EmptyLineAction {
  label: string;
  onAction: () => void;
}

interface Props {
  message: string;
  action?: string;
  onAction?: () => void;
  /** Several quiet actions, in order. Used instead of `action` when there is more than one way on. */
  actions?: EmptyLineAction[];
}

/**
 * An empty list's one line: a muted sentence and, when there is somewhere to go from here,
 * quiet actions beside it. First use and no results each get their own line so an
 * empty timeline never reads as a failed search.
 */
const EmptyLine = ({ message, action, onAction, actions }: Props) => {
  const items = actions ?? (action && onAction ? [{ label: action, onAction }] : []);
  return (
    <div className="flex w-full flex-wrap items-center justify-center gap-x-1 py-10 mu-body text-mu-text-secondary">
      <span>{message}</span>
      {items.map((item) => (
        <Fragment key={item.label}>
          <span aria-hidden="true">·</span>
          <Link render={<button type="button" onClick={item.onAction} />}>{item.label}</Link>
        </Fragment>
      ))}
    </div>
  );
};

export default EmptyLine;
