import { Button } from "@usememos/ui";
import { UsersIcon } from "lucide-react";
import { useSpaceContext } from "@/contexts/SpaceContext";
import useCurrentUser from "@/hooks/useCurrentUser";
import { useAcceptSpaceInvitation, useDeclineSpaceInvitation } from "@/hooks/useSpaceQueries";
import { handleError } from "@/lib/error";
import { extractSpaceUidFromName } from "@/lib/space-display";
import { showErrorToast, toast } from "@/lib/toast";
import { type Space, SpaceMember_Role } from "@/types/proto/api/space_service_pb";
import {
  type UserNotification,
  type UserNotification_SpaceInvitationPayload,
  UserNotification_SpaceInvitationPayload_InvitationState,
} from "@/types/proto/api/user_service_pb";
import { useTranslate } from "@/utils/i18n";
import InboxRow, { InboxSentence } from "./InboxRow";

interface Props {
  notification: UserNotification;
  payload: UserNotification_SpaceInvitationPayload;
  space: Space;
}

/**
 * An invitation to a space. While it is pending the row asks for a decision and opens nothing,
 * since the space can't be read yet; once accepted, opening the row goes to the space.
 */
const SpaceInvitationRow = ({ notification, payload, space }: Props) => {
  const t = useTranslate();
  const viewerName = useCurrentUser()?.name ?? "";
  const { selectSpace } = useSpaceContext();
  const acceptInvitation = useAcceptSpaceInvitation(viewerName);
  const declineInvitation = useDeclineSpaceInvitation(viewerName);
  const isPending = payload.state === UserNotification_SpaceInvitationPayload_InvitationState.PENDING;

  const accept = async () => {
    try {
      await acceptInvitation.mutateAsync({ name: payload.spaceInvitation });
      const spaceLabel = `${space.title} (${extractSpaceUidFromName(space.name)})`;
      toast.add({ title: t("setting.spaces.accept-success", { space: spaceLabel }), type: "success" });
    } catch (error) {
      handleError(error, showErrorToast, { context: "Accept space invitation" });
    }
  };

  const decline = async () => {
    try {
      await declineInvitation.mutateAsync({ name: payload.spaceInvitation });
      toast.add({ title: t("setting.spaces.decline-success"), type: "success" });
    } catch (error) {
      handleError(error, showErrorToast, { context: "Decline space invitation" });
    }
  };

  return (
    <InboxRow
      notification={notification}
      icon={UsersIcon}
      onOpen={isPending ? undefined : () => selectSpace(space)}
      headline={
        <InboxSentence
          message={payload.role === SpaceMember_Role.ADMIN ? "inbox.invitation-to-space-as-admin" : "inbox.invitation-to-space"}
          notification={notification}
          space={space.title}
        />
      }
      body={isPending ? space.description : t("inbox.space-invitation-accepted")}
      quiet
      actions={
        isPending && (
          <>
            <Button
              variant="primary"
              size="sm"
              loading={acceptInvitation.isPending}
              disabled={declineInvitation.isPending}
              onClick={() => void accept()}
            >
              {t("setting.spaces.accept")}
            </Button>
            <Button
              variant="neutral"
              size="sm"
              loading={declineInvitation.isPending}
              disabled={acceptInvitation.isPending}
              onClick={() => void decline()}
            >
              {t("setting.spaces.decline")}
            </Button>
          </>
        )
      }
    />
  );
};

export default SpaceInvitationRow;
