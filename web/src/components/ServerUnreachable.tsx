import { Button, Spinner } from "@usememos/ui";
import { useState } from "react";
import { useTranslate } from "@/utils/i18n";

interface Props {
  /** Starts the app again. The screen stays up while it runs and if it fails. */
  onRetry: () => Promise<void>;
}

/**
 * Shown in place of the app when it starts with nothing kept on this device and gets no
 * answer. It is not the sign-in page: the session may be perfectly good, and signing in could
 * not work either. It names both causes, because the app cannot always tell a device that is
 * offline from a server that is down, and says it is already trying again: the app starts by
 * itself as soon as the server answers, and the button only brings that forward.
 */
const ServerUnreachable = ({ onRetry }: Props) => {
  const t = useTranslate();
  const [retrying, setRetrying] = useState(false);

  const handleRetry = async () => {
    setRetrying(true);
    try {
      await onRetry();
    } finally {
      setRetrying(false);
    }
  };

  return (
    <main className="flex min-h-screen items-center justify-center bg-mu-canvas px-4">
      <div className="flex max-w-sm flex-col items-center gap-4 text-center">
        <div className="flex flex-col gap-1">
          <h1 className="mu-title text-mu-text">{t("offline.unreachable-title")}</h1>
          <p className="mu-body text-mu-text-secondary">{t("offline.unreachable-description")}</p>
        </div>
        <p role="status" className="flex items-center gap-2 mu-caption text-mu-text-secondary">
          <Spinner size="sm" />
          {t("offline.trying-again")}
        </p>
        <Button variant="primary" loading={retrying} onClick={() => void handleRetry()}>
          {t("offline.try-now")}
        </Button>
      </div>
    </main>
  );
};

export default ServerUnreachable;
