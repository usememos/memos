import { Code } from "@connectrpc/connect";
import { Button } from "@usememos/ui";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useRefreshHiddenSpaces } from "@/contexts/SpaceContext";
import useCurrentUser from "@/hooks/useCurrentUser";
import { getErrorMessage, hasConnectCode } from "@/lib/error";
import { ROUTES } from "@/router/routes";
import { useTranslate } from "@/utils/i18n";
import { isSuperUser } from "@/utils/user";

interface Props {
  error: unknown;
  onRetry: () => Promise<unknown>;
  /** Present when the failing list carries a user query that can be edited or cleared. */
  onEditQuery?: () => void;
  onClearQuery?: () => void;
  /** The phrase of an AI search, when the failing list is one. Its failures are worded by cause. */
  aboutQuery?: string;
}

const MESSAGE_KEYS = {
  invalid: "search.invalid-expression",
  denied: "search.access-error",
  load: "search.load-error",
} as const;

const classify = (error: unknown): keyof typeof MESSAGE_KEYS => {
  if (hasConnectCode(error, Code.InvalidArgument)) return "invalid";
  if (hasConnectCode(error, Code.PermissionDenied, Code.Unauthenticated)) return "denied";
  return "load";
};

/**
 * Why an AI search failed, as far as the person searching can act on it: the hourly allowance is
 * used up, the AI setting is wrong or off (the server refuses with FAILED_PRECONDITION), or the
 * provider did not answer and a retry may help.
 */
const classifyAboutSearch = (error: unknown): "limit" | "setup" | "unavailable" => {
  if (hasConnectCode(error, Code.ResourceExhausted)) return "limit";
  if (hasConnectCode(error, Code.FailedPrecondition)) return "setup";
  return "unavailable";
};

const MemoListError = ({ error, onRetry, onEditQuery, onClearQuery, aboutQuery }: Props) => {
  const t = useTranslate();
  const navigate = useNavigate();
  const currentUser = useCurrentUser();
  const refreshHiddenSpaces = useRefreshHiddenSpaces();
  const [retrying, setRetrying] = useState(false);
  const kind = classify(error);

  const handleRetry = async () => {
    setRetrying(true);
    try {
      await Promise.all([refreshHiddenSpaces(), onRetry()]);
    } finally {
      setRetrying(false);
    }
  };

  // Access and invalid-query errors read the same in every search; only the AI
  // failures are worded by cause.
  if (aboutQuery && kind === "load") {
    const cause = classifyAboutSearch(error);
    const isAdmin = isSuperUser(currentUser);
    const [title, detail] =
      cause === "limit"
        ? [t("search.ai-limit"), t("search.ai-limit-detail")]
        : cause === "setup"
          ? isAdmin
            ? [t("search.ai-setup-error"), t("search.ai-setup-error-detail")]
            : [t("search.ai-not-available"), undefined]
          : [t("search.ai-no-response"), t("search.ai-no-response-detail")];
    return (
      <div role="alert" className="w-full min-w-0 space-y-3 rounded-mu-lg border border-mu-line px-4 py-4">
        <div className="space-y-1">
          <p className="mu-label">{title}</p>
          {detail && <p className="mu-caption text-mu-text-secondary">{detail}</p>}
        </div>
        {cause === "unavailable" && (
          <Button variant="neutral" size="sm" disabled={retrying} onClick={handleRetry}>
            {t("search.retry")}
          </Button>
        )}
        {cause === "setup" && isAdmin && (
          <Button variant="neutral" size="sm" onClick={() => navigate(`${ROUTES.SETTING}#ai`)}>
            {t("search.open-ai-settings")}
          </Button>
        )}
      </div>
    );
  }

  return (
    <div role="alert" className="w-full min-w-0 space-y-3 rounded-mu-lg border border-mu-line px-4 py-4">
      <p className="mu-label">{t(MESSAGE_KEYS[kind])}</p>
      {kind === "invalid" && (
        <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words font-mono mu-caption text-mu-text-secondary">
          {getErrorMessage(error)}
        </pre>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {kind === "load" && (
          <Button variant="neutral" size="sm" disabled={retrying} onClick={handleRetry}>
            {t("search.retry")}
          </Button>
        )}
        {kind !== "load" && onEditQuery && (
          <Button variant="neutral" size="sm" onClick={onEditQuery}>
            {t("search.edit-query")}
          </Button>
        )}
        {kind !== "load" && onClearQuery && (
          <Button variant="ghost" size="sm" onClick={onClearQuery}>
            {t("search.clear-query")}
          </Button>
        )}
      </div>
    </div>
  );
};

export default MemoListError;
