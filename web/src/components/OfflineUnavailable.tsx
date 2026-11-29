import { useTranslate } from "@/utils/i18n";

/**
 * Stands in for a view that cannot be shown: the server does not answer, and the reading
 * copy has nothing for it, because the view was never opened on this device or its copy was
 * deleted since. It is not an error and not an empty result, and says so.
 */
const OfflineUnavailable = () => {
  const t = useTranslate();
  return (
    <div role="status" className="flex w-full flex-col items-center gap-1 py-10 text-center">
      <span className="mu-body text-mu-text">{t("offline.not-available")}</span>
      <span className="mu-caption text-mu-text-secondary">{t("offline.not-available-description")}</span>
    </div>
  );
};

export default OfflineUnavailable;
