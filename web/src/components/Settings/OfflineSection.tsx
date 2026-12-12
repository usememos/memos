import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import { Switch } from "@usememos/ui";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import useCurrentUser from "@/hooks/useCurrentUser";
import { updateDevicePreferences, useDevicePreferences } from "@/hooks/useDevicePreferences";
import { useOutboxItems } from "@/hooks/useOutbox";
import { canKeepReadingCopy, clearReadingCopy, measureReadingCopy, subscribeReadingCopy, syncImageCache } from "@/lib/offline/reading-copy";
import { formatFileSize } from "@/utils/format";
import { useTranslate } from "@/utils/i18n";
import SettingGroup from "./SettingGroup";
import { SettingList, SettingListItem, type StatFigure, StatStrip } from "./SettingList";
import SettingSection from "./SettingSection";

const USAGE_KEY = ["offline", "reading-copy-usage"];
// A page that has just loaded writes several views in a row; they are measured once.
const MEASURE_DELAY_MS = 300;

const estimatedSize = (bytes: number) => (bytes ? `≈ ${formatFileSize(bytes)}` : formatFileSize(0));

const OfflineSection = () => {
  const t = useTranslate();
  const { i18n } = useTranslation();
  const queryClient = useQueryClient();
  const user = useCurrentUser();
  const { keepOnDevice } = useDevicePreferences();
  const supported = canKeepReadingCopy();
  const keeping = supported && keepOnDevice;
  const { data, isError } = useQuery({
    // The switch is part of the key: a copy that is turned on again is measured from nothing.
    queryKey: [...USAGE_KEY, user?.name, keeping],
    queryFn: keeping && user ? () => measureReadingCopy(user.name) : skipToken,
    networkMode: "always",
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });

  // The copy grows as pages are opened and is emptied by the switch; the figures follow it.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = subscribeReadingCopy(() => {
      clearTimeout(timer);
      timer = setTimeout(() => void queryClient.invalidateQueries({ queryKey: USAGE_KEY }), MEASURE_DELAY_MS);
    });
    return () => {
      clearTimeout(timer);
      unsubscribe();
    };
  }, [queryClient]);

  const items = useOutboxItems().filter(({ record }) => record.user === user?.name);
  const comments = items.filter(({ memo }) => memo.parent).length;
  const memos = items.length - comments;
  const failed = items.filter(({ record }) => record.state === "rejected").length;
  const files = items.flatMap(({ record }) => record.files ?? []);
  const pendingBytes =
    items.reduce((sum, { record }) => sum + record.request.byteLength, 0) + files.reduce((sum, file) => sum + file.size, 0);

  const count = (value: number) => new Intl.NumberFormat(i18n.language).format(value);
  // A figure that counts nothing recedes; one that is still being measured holds its place.
  const counted = (label: string, value: number | undefined, note?: string): StatFigure => ({
    label,
    value: value === undefined ? "…" : count(value),
    note,
    quiet: !value,
  });
  const sized = (bytes: number | undefined): StatFigure => ({
    label: t("setting.resource-stats.database.size"),
    value: bytes === undefined ? "…" : estimatedSize(bytes),
    quiet: !bytes,
  });

  const handleChange = (keepOnDevice: boolean) => {
    updateDevicePreferences({ keepOnDevice });
    if (!keepOnDevice) void clearReadingCopy();
    void syncImageCache(Boolean(user));
  };

  return (
    <SettingSection title={t("setting.offline.label")} description={t("setting.offline.description")}>
      <SettingList aria-label={t("offline.keep-on-device")}>
        <SettingListItem
          label={t("offline.keep-on-device")}
          description={supported ? t("offline.keep-on-device-description") : t("offline.needs-https")}
        >
          <Switch aria-label={t("offline.keep-on-device")} checked={keeping} disabled={!supported} onCheckedChange={handleChange} />
        </SettingListItem>
      </SettingList>
      {keeping && (
        <SettingGroup showSeparator title={t("setting.offline.kept-on-device")}>
          {isError ? (
            <div className="mu-body text-mu-danger" role="status">
              {t("setting.resource-stats.load-error")}
            </div>
          ) : (
            <StatStrip
              busy={!data}
              figures={[
                counted(t("common.memos"), data?.memoCount),
                counted(t("memo.comment.self"), data?.commentCount),
                counted(t("setting.offline.images"), data?.imageCount, data?.imageCount ? estimatedSize(data.imageBytes) : undefined),
                sized(data && data.dataBytes + data.imageBytes),
              ]}
            />
          )}
        </SettingGroup>
      )}
      {items.length > 0 && (
        <SettingGroup showSeparator title={t("offline.waiting-title")} description={t("setting.offline.pending-hint")}>
          <StatStrip
            figures={[
              // Only what is waiting is listed.
              ...(memos > 0 ? [counted(t("common.memos"), memos)] : []),
              ...(comments > 0 ? [counted(t("memo.comment.self"), comments)] : []),
              ...(files.length > 0 ? [counted(t("common.attachments"), files.length)] : []),
              sized(pendingBytes),
              ...(failed > 0 ? [counted(t("offline.sync-failed"), failed)] : []),
            ]}
          />
        </SettingGroup>
      )}
    </SettingSection>
  );
};

export default OfflineSection;
