import { Button, List, Tooltip } from "@usememos/ui";
import { PencilIcon, PlusIcon, TrashIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import ConfirmDialog from "@/components/ConfirmDialog";
import { userServiceClient } from "@/connect";
import useCurrentUser from "@/hooks/useCurrentUser";
import { handleError } from "@/lib/error";
import { gotNoAnswer } from "@/lib/offline/reachability";
import { showErrorToast, toast } from "@/lib/toast";
import { UserWebhook } from "@/types/proto/api/user_service_pb";
import { useTranslate } from "@/utils/i18n";
import CreateWebhookDialog from "../CreateWebhookDialog";
import LearnMore from "../LearnMore";
import { SettingList } from "./SettingList";
import SettingSection from "./SettingSection";

const WebhookSection = () => {
  const t = useTranslate();
  const currentUser = useCurrentUser();
  const [webhooks, setWebhooks] = useState<UserWebhook[]>([]);
  const [isCreateWebhookDialogOpen, setIsCreateWebhookDialogOpen] = useState(false);
  const [editingWebhookName, setEditingWebhookName] = useState<string | undefined>(undefined);
  const [deleteTarget, setDeleteTarget] = useState<UserWebhook | undefined>(undefined);
  const alive = useRef(true);
  const deletedNames = useRef(new Set<string>());
  const requestedList = useRef(0);
  const shownList = useRef(0);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const fetchWebhooks = async () => {
    if (!currentUser) return [];
    const { webhooks } = await userServiceClient.listUserWebhooks({
      parent: currentUser.name,
    });
    return webhooks;
  };

  const loadWebhooks = async (isCanceled = () => false) => {
    const request = ++requestedList.current;
    const fetched = await fetchWebhooks();
    // A list requested before a deletion can arrive after it and still hold the deleted webhook.
    const webhooks = fetched.filter((webhook) => !deletedNames.current.has(webhook.name));
    // Lists can arrive out of order. Only a newer list that did arrive replaces an older one: the latest request may be refused.
    if (!isCanceled() && request > shownList.current) {
      shownList.current = request;
      setWebhooks(webhooks);
    }
    return webhooks;
  };

  useEffect(() => {
    let canceled = false;
    loadWebhooks(() => canceled).catch((error: unknown) => {
      if (canceled) return;
      // Nobody asked for this load, and the status row already says the app is offline.
      if (gotNoAnswer(error)) return;
      handleError(error, showErrorToast, { context: "List webhooks" });
    });
    return () => {
      canceled = true;
    };
  }, [currentUser]);

  const handleCreateWebhookDialogConfirm = async () => {
    try {
      const webhooks = await loadWebhooks();
      const name = webhooks[webhooks.length - 1]?.displayName || "";
      setIsCreateWebhookDialogOpen(false);
      toast.add({ title: t("setting.webhook.create-dialog.create-webhook-success", { name }), type: "success" });
    } catch (error) {
      if (alive.current && !gotNoAnswer(error)) handleError(error, showErrorToast, { context: "Refresh webhooks" });
    }
  };

  const handleEditWebhook = (webhook: UserWebhook) => {
    setEditingWebhookName(webhook.name);
  };

  const handleEditWebhookDialogConfirm = async () => {
    try {
      await loadWebhooks();
      setEditingWebhookName(undefined);
    } catch (error) {
      if (alive.current && !gotNoAnswer(error)) handleError(error, showErrorToast, { context: "Refresh webhooks" });
    }
  };

  const handleDeleteWebhook = (webhook: UserWebhook) => {
    setDeleteTarget(webhook);
  };

  const confirmDeleteWebhook = async () => {
    if (!deleteTarget) return;
    try {
      await userServiceClient.deleteUserWebhook({ name: deleteTarget.name });
    } catch (error) {
      handleError(error, showErrorToast, { context: "Delete webhook" });
      throw error;
    }
    deletedNames.current.add(deleteTarget.name);
    setWebhooks((prev) => prev.filter((item) => item.name !== deleteTarget.name));
    const name = deleteTarget.displayName;
    setDeleteTarget(undefined);
    toast.add({ title: t("setting.webhook.delete-dialog.delete-webhook-success", { name }), type: "success" });
  };

  return (
    <SettingSection
      title={
        <div className="flex items-center gap-2">
          <span>{t("setting.webhook.title")}</span>
          <LearnMore url="https://usememos.com/docs/integrations/webhooks" />
        </div>
      }
      actions={
        <Button variant="primary" onClick={() => setIsCreateWebhookDialogOpen(true)} icon={<PlusIcon />}>
          {t("common.create")}
        </Button>
      }
    >
      {webhooks.length === 0 ? (
        <p className="py-6 text-center mu-body text-mu-text-secondary">{t("setting.webhook.no-webhooks-found")}</p>
      ) : (
        <SettingList aria-label={t("setting.webhook.title")}>
          {webhooks.map((webhook) => (
            <List.Item key={webhook.name} className="flex items-start gap-3">
              <div className="min-w-0 flex-1">
                <p className="mu-label break-words">{webhook.displayName}</p>
                <p className="mt-1 break-all mu-caption text-mu-text-secondary">{webhook.url}</p>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Tooltip.Root>
                  <Tooltip.Trigger
                    render={
                      <Button
                        variant="ghost"
                        onClick={() => handleEditWebhook(webhook)}
                        aria-label={`${t("common.edit")}: ${webhook.displayName}`}
                        icon={<PencilIcon />}
                      />
                    }
                  />
                  <Tooltip.Popup>{t("common.edit")}</Tooltip.Popup>
                </Tooltip.Root>
                <Tooltip.Root>
                  <Tooltip.Trigger
                    render={
                      <Button
                        variant="ghost"
                        onClick={() => handleDeleteWebhook(webhook)}
                        aria-label={`${t("common.delete")}: ${webhook.displayName}`}
                        icon={<TrashIcon />}
                      />
                    }
                  />
                  <Tooltip.Popup>{t("common.delete")}</Tooltip.Popup>
                </Tooltip.Root>
              </div>
            </List.Item>
          ))}
        </SettingList>
      )}

      <CreateWebhookDialog
        open={isCreateWebhookDialogOpen}
        onOpenChange={setIsCreateWebhookDialogOpen}
        onSuccess={handleCreateWebhookDialogConfirm}
      />
      <CreateWebhookDialog
        key={editingWebhookName ?? "edit-webhook-dialog"}
        open={!!editingWebhookName}
        onOpenChange={(open) => !open && setEditingWebhookName(undefined)}
        webhookName={editingWebhookName}
        onSuccess={handleEditWebhookDialogConfirm}
      />
      <ConfirmDialog
        open={!!deleteTarget}
        onOpenChange={(open) => !open && setDeleteTarget(undefined)}
        title={t("setting.webhook.delete-dialog.delete-webhook-title", { name: deleteTarget?.displayName || "" })}
        description={t("setting.webhook.delete-dialog.delete-webhook-description")}
        confirmLabel={t("common.delete")}
        cancelLabel={t("common.cancel")}
        onConfirm={confirmDeleteWebhook}
        confirmVariant="danger"
      />
    </SettingSection>
  );
};

export default WebhookSection;
