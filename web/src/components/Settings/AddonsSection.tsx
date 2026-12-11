import { timestampDate } from "@bufbuild/protobuf/wkt";
import { useQueryClient } from "@tanstack/react-query";
import { Badge, Button, List, Spinner, Switch } from "@usememos/ui";
import { useState } from "react";
import {
  addonIdFromName,
  addonKeys,
  POLLS_ADDON_ID,
  REMINDERS_ADDON_ID,
  useInstanceAddons,
  useUpdateInstanceAddon,
} from "@/hooks/useAddonQueries";
import { handleError } from "@/lib/error";
import { showErrorToast } from "@/lib/toast";
import type { InstanceAddon } from "@/types/proto/api/instance_service_pb";
import { type Translations, useTranslate } from "@/utils/i18n";
import InfoChip from "./InfoChip";
import SettingGroup from "./SettingGroup";
import { SettingList, SettingPanel } from "./SettingList";
import SettingSection from "./SettingSection";

/** Copy for the addons this build ships, in the reader's language. Others show the server's English text. */
const ADDON_COPY: Record<string, { title: Translations; description: Translations; category: Translations; note: Translations }> = {
  [POLLS_ADDON_ID]: {
    title: "setting.addons.polls.title",
    description: "setting.addons.polls.description",
    category: "setting.addons.category-content",
    note: "setting.addons.polls.note",
  },
  [REMINDERS_ADDON_ID]: {
    title: "setting.addons.reminders.title",
    description: "setting.addons.reminders.description",
    category: "setting.addons.category-notifications",
    note: "setting.addons.reminders.note",
  },
};

const AddonStatus = ({ addon }: { addon: InstanceAddon }) => {
  const t = useTranslate();
  if (!addon.compiledIn) return <Badge tone="danger">{t("setting.addons.status-missing")}</Badge>;
  if (addon.restartRequired) return <Badge tone="warning">{t("setting.addons.status-restart")}</Badge>;
  if (addon.active) return <Badge tone="success">{t("setting.addons.status-active")}</Badge>;
  return <Badge tone="outline">{t("setting.addons.status-off")}</Badge>;
};

interface AddonRowProps {
  addon: InstanceAddon;
  saving: boolean;
  disabled: boolean;
  onToggle: (enabled: boolean) => void;
}

const AddonRow = ({ addon, saving, disabled, onToggle }: AddonRowProps) => {
  const t = useTranslate();
  const copy = ADDON_COPY[addonIdFromName(addon.name)];
  const title = copy ? t(copy.title) : addon.title || addonIdFromName(addon.name);
  const titleId = `addon-${addonIdFromName(addon.name)}-title`;
  // An addon missing from this build can only be turned off, which tidies the saved setting.
  const locked = disabled || (!addon.compiledIn && !addon.enabled);

  return (
    <List.Item>
      <div className="flex min-w-0 items-start gap-4">
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <h3 id={titleId} className="mu-label text-mu-text">
              {title}
            </h3>
            <Badge tone="outline" size="xs">
              {copy ? t(copy.category) : addon.category}
            </Badge>
            <AddonStatus addon={addon} />
          </div>
          <p className="mu-body text-mu-text-secondary">{copy ? t(copy.description) : addon.description}</p>
          {addon.compiledIn && <p className="mu-caption text-mu-text-secondary">{copy ? t(copy.note) : addon.toggleNote}</p>}
          {!addon.compiledIn && <p className="mu-caption text-mu-danger">{t("setting.addons.missing-hint")}</p>}
          {addon.compiledIn && addon.restartRequired && <p className="mu-caption text-mu-warning">{t("setting.addons.restart-hint")}</p>}
        </div>
        <div className="flex shrink-0 items-center gap-2 pt-0.5">
          {saving && <Spinner size="xs" label={t("setting.addons.saving")} />}
          <Switch aria-labelledby={titleId} checked={addon.enabled} disabled={locked || saving} onCheckedChange={onToggle} />
        </div>
      </div>
    </List.Item>
  );
};

const BuildCommand = ({ children }: { children: string }) => (
  <code className="block min-w-0 overflow-x-auto whitespace-pre rounded-mu-md bg-mu-well px-3 py-2 font-mono mu-caption text-mu-text">
    {children}
  </code>
);

const AddonsSection = () => {
  const t = useTranslate();
  const queryClient = useQueryClient();
  const { data, isLoading, isError } = useInstanceAddons();
  const updateAddon = useUpdateInstanceAddon();
  const [savingName, setSavingName] = useState<string>();

  const handleToggle = async (addon: InstanceAddon, enabled: boolean) => {
    setSavingName(addon.name);
    try {
      await updateAddon.mutateAsync({ name: addon.name, enabled });
    } catch (error) {
      handleError(error, showErrorToast, { context: t("setting.addons.save-failed") });
    } finally {
      setSavingName(undefined);
    }
  };

  const startedAt = data?.startTime ? timestampDate(data.startTime).toLocaleString() : undefined;

  return (
    <SettingSection title={t("setting.addons.label")} description={t("setting.addons.description")}>
      {data && (
        <div className="flex flex-wrap items-center gap-2">
          <InfoChip label={t("common.version")} value={data.version || "—"} />
          {data.commit && <InfoChip label={t("setting.addons.server-commit")} value={data.commit.slice(0, 12)} tooltip={data.commit} />}
          {startedAt && <InfoChip label={t("setting.addons.server-started")} value={startedAt} />}
        </div>
      )}

      <SettingGroup title={t("setting.addons.installed")}>
        {isError && !data ? (
          <SettingPanel>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="mu-body text-mu-danger">{t("setting.addons.load-error")}</p>
              <Button variant="neutral" onClick={() => void queryClient.invalidateQueries({ queryKey: addonKeys.list() })}>
                {t("common.retry")}
              </Button>
            </div>
          </SettingPanel>
        ) : isLoading && !data ? (
          <SettingList aria-busy>
            <List.Item>
              <span className="mu-body text-mu-text-secondary">…</span>
            </List.Item>
          </SettingList>
        ) : data && data.addons.length === 0 ? (
          <p className="mu-body text-mu-text-secondary">{t("setting.addons.empty")}</p>
        ) : data ? (
          <SettingList>
            {data.addons.map((addon) => (
              <AddonRow
                key={addon.name}
                addon={addon}
                saving={savingName === addon.name}
                disabled={savingName !== undefined && savingName !== addon.name}
                onToggle={(enabled) => void handleToggle(addon, enabled)}
              />
            ))}
          </SettingList>
        ) : null}
      </SettingGroup>

      <SettingGroup title={t("setting.addons.build-title")} showSeparator>
        <SettingPanel>
          <div className="flex min-w-0 flex-col gap-3">
            <p className="mu-body text-mu-text-secondary">{t("setting.addons.build-description")}</p>
            <p className="mu-caption text-mu-text-secondary">{t("setting.addons.build-binary")}</p>
            <BuildCommand>{"cd web && pnpm install && pnpm release && cd ..\nsh scripts/build.sh\n./build/memos --port 8081"}</BuildCommand>
            <p className="mu-caption text-mu-text-secondary">{t("setting.addons.build-docker")}</p>
            <BuildCommand>
              {
                'docker build -f scripts/Dockerfile --build-arg VERSION="$(bash scripts/release_version.sh development-version)" -t memos:local .\ndocker compose up -d --force-recreate'
              }
            </BuildCommand>
            <p className="mu-caption text-mu-text-secondary">{t("setting.addons.build-verify")}</p>
          </div>
        </SettingPanel>
      </SettingGroup>
    </SettingSection>
  );
};

export default AddonsSection;
