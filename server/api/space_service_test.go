package api

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"uuid"

	"github.com/grpc-ecosystem/grpc-gateway/v2/runtime"
	"github.com/stretchr/testify/require"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/fieldmaskpb"

	apipb "github.com/usememos/memos/proto/gen/api"
	storepb "github.com/usememos/memos/proto/gen/store"
	"github.com/usememos/memos/store"
)

func createSpaceTestUser(ctx context.Context, t *testing.T, service *APIService, username string, role store.Role) *store.User {
	t.Helper()
	user, err := service.Store.CreateUser(ctx, &store.User{
		Username: username,
		Role:     role,
		Email:    username + "@example.com",
	})
	require.NoError(t, err)
	return user
}

func inviteSpaceTestUser(ctx context.Context, t *testing.T, service *APIService, inviter, invitee *store.User, space *apipb.Space, role apipb.SpaceMember_Role) *apipb.SpaceInvitation {
	t.Helper()
	invitation, err := service.CreateSpaceInvitation(userCtx(ctx, inviter.ID), &apipb.CreateSpaceInvitationRequest{
		Parent: space.Name,
		SpaceInvitation: &apipb.SpaceInvitation{
			Invitee: BuildUserName(invitee.Username),
			Role:    role,
		},
	})
	require.NoError(t, err)
	return invitation
}

func inviteAndAcceptSpaceTestUser(ctx context.Context, t *testing.T, service *APIService, inviter, invitee *store.User, space *apipb.Space, role apipb.SpaceMember_Role) *apipb.SpaceMember {
	t.Helper()
	invitation := inviteSpaceTestUser(ctx, t, service, inviter, invitee, space, role)
	membership, err := service.AcceptSpaceInvitation(userCtx(ctx, invitee.ID), &apipb.AcceptSpaceInvitationRequest{Name: invitation.Name})
	require.NoError(t, err)
	return membership
}

func TestCreateSpaceGeneratesUUIDV4WhenSpaceUIDIsEmpty(t *testing.T) {
	ctx := context.Background()
	service := newIntegrationService(t)
	owner := createSpaceTestUser(ctx, t, service, "space-id-owner", store.RoleUser)

	for _, spaceUID := range []string{"", " \t\n"} {
		space, err := service.CreateSpace(userCtx(ctx, owner.ID), &apipb.CreateSpaceRequest{
			SpaceId: spaceUID,
			Space:   &apipb.Space{Title: "Same title"},
		})
		require.NoError(t, err)

		uid, err := ExtractSpaceUIDFromName(space.Name)
		require.NoError(t, err)
		parsed, err := uuid.Parse(uid)
		require.NoError(t, err)
		require.Equal(t, parsed.String(), uid, "generated Space UID must be a canonical lowercase UUID")
		require.Equal(t, byte(4), parsed[6]>>4, "generated Space UID must be UUID v4")
	}
}

func TestSpaceServiceMembershipVisibilityAndGovernance(t *testing.T) {
	ctx := context.Background()
	service := newIntegrationService(t)
	owner := createSpaceTestUser(ctx, t, service, "space-owner", store.RoleUser)
	member := createSpaceTestUser(ctx, t, service, "space-member", store.RoleUser)
	applicationAdmin := createSpaceTestUser(ctx, t, service, "application-admin", store.RoleAdmin)

	space, err := service.CreateSpace(userCtx(ctx, owner.ID), &apipb.CreateSpaceRequest{
		SpaceId: "team-notes",
		Space:   &apipb.Space{Title: " Team notes ", Description: " Shared work "},
	})
	require.NoError(t, err)
	require.Equal(t, "spaces/team-notes", space.Name)
	require.Equal(t, "Team notes", space.Title)
	require.Equal(t, apipb.SpaceMember_ADMIN, space.CurrentUserRole)
	require.Equal(t, int32(1), space.MemberCount)
	_, err = service.CreateSpace(userCtx(ctx, owner.ID), &apipb.CreateSpaceRequest{
		SpaceId: "team-notes",
		Space:   &apipb.Space{Title: "Duplicate"},
	})
	require.Equal(t, codes.AlreadyExists, status.Code(err))

	members, err := service.ListSpaceMembers(userCtx(ctx, owner.ID), &apipb.ListSpaceMembersRequest{Parent: space.Name})
	require.NoError(t, err)
	require.Len(t, members.SpaceMembers, 1)
	require.Equal(t, apipb.SpaceMember_ADMIN, members.SpaceMembers[0].Role)

	_, err = service.GetSpace(userCtx(ctx, applicationAdmin.ID), &apipb.GetSpaceRequest{Name: space.Name})
	require.Equal(t, codes.NotFound, status.Code(err), "application ADMIN must not bypass space membership")
	adminSpaces, err := service.ListSpaces(userCtx(ctx, applicationAdmin.ID), &apipb.ListSpacesRequest{})
	require.NoError(t, err)
	require.Empty(t, adminSpaces.Spaces)

	invitation, err := service.CreateSpaceInvitation(userCtx(ctx, owner.ID), &apipb.CreateSpaceInvitationRequest{
		Parent:          space.Name,
		SpaceInvitation: &apipb.SpaceInvitation{Invitee: BuildUserName(member.Username), Role: apipb.SpaceMember_USER},
	})
	require.NoError(t, err)
	require.Equal(t, "spaces/team-notes/invitations/space-member", invitation.Name)
	require.Equal(t, space.Name, invitation.Space.Name, "the invitation must identify the Space without granting membership access")
	require.Equal(t, space.Title, invitation.Space.Title)
	require.Equal(t, space.Description, invitation.Space.Description)
	require.Equal(t, apipb.SpaceMember_ROLE_UNSPECIFIED, invitation.Space.CurrentUserRole)
	require.Zero(t, invitation.Space.MemberCount)

	_, err = service.GetSpace(userCtx(ctx, member.ID), &apipb.GetSpaceRequest{Name: space.Name})
	require.Equal(t, codes.NotFound, status.Code(err), "a pending invitation must not grant Space access")
	invitedUserSpaces, err := service.ListSpaces(userCtx(ctx, member.ID), &apipb.ListSpacesRequest{})
	require.NoError(t, err)
	require.Empty(t, invitedUserSpaces.Spaces)
	members, err = service.ListSpaceMembers(userCtx(ctx, owner.ID), &apipb.ListSpaceMembersRequest{Parent: space.Name})
	require.NoError(t, err)
	require.Len(t, members.SpaceMembers, 1, "an invitation must not appear as an active membership")

	spaceInvitations, err := service.ListSpaceInvitations(userCtx(ctx, owner.ID), &apipb.ListSpaceInvitationsRequest{Parent: space.Name})
	require.NoError(t, err)
	require.Equal(t, []*apipb.SpaceInvitation{invitation}, spaceInvitations.SpaceInvitations)
	userInvitations, err := service.ListUserSpaceInvitations(userCtx(ctx, member.ID), &apipb.ListUserSpaceInvitationsRequest{Parent: BuildUserName(member.Username)})
	require.NoError(t, err)
	require.Equal(t, []*apipb.SpaceInvitation{invitation}, userInvitations.SpaceInvitations)

	_, err = service.CreateSpaceInvitation(userCtx(ctx, owner.ID), &apipb.CreateSpaceInvitationRequest{
		Parent:          space.Name,
		SpaceInvitation: &apipb.SpaceInvitation{Invitee: BuildUserName(member.Username), Role: apipb.SpaceMember_USER},
	})
	require.Equal(t, codes.AlreadyExists, status.Code(err))
	_, err = service.AcceptSpaceInvitation(userCtx(ctx, owner.ID), &apipb.AcceptSpaceInvitationRequest{Name: invitation.Name})
	require.Equal(t, codes.PermissionDenied, status.Code(err), "an administrator cannot accept for the invitee")

	createdMember, err := service.AcceptSpaceInvitation(userCtx(ctx, member.ID), &apipb.AcceptSpaceInvitationRequest{Name: invitation.Name})
	require.NoError(t, err)
	require.Equal(t, "spaces/team-notes/members/space-member", createdMember.Name)
	require.Equal(t, apipb.SpaceMember_USER, createdMember.Role)
	_, err = service.GetSpaceInvitation(userCtx(ctx, owner.ID), &apipb.GetSpaceInvitationRequest{Name: invitation.Name})
	require.Equal(t, codes.NotFound, status.Code(err))

	memberSpace, err := service.GetSpace(userCtx(ctx, member.ID), &apipb.GetSpaceRequest{Name: space.Name})
	require.NoError(t, err)
	require.Equal(t, apipb.SpaceMember_USER, memberSpace.CurrentUserRole)
	require.Equal(t, int32(2), memberSpace.MemberCount)
	memberSpaces, err := service.ListSpaces(userCtx(ctx, member.ID), &apipb.ListSpacesRequest{})
	require.NoError(t, err)
	require.Len(t, memberSpaces.Spaces, 1)
	require.Equal(t, apipb.SpaceMember_USER, memberSpaces.Spaces[0].CurrentUserRole)
	require.Equal(t, int32(2), memberSpaces.Spaces[0].MemberCount)
	updatedSpace, err := service.UpdateSpace(userCtx(ctx, owner.ID), &apipb.UpdateSpaceRequest{
		Space:      &apipb.Space{Name: space.Name, Title: "Updated team notes"},
		UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"title"}},
	})
	require.NoError(t, err)
	require.Equal(t, apipb.SpaceMember_ADMIN, updatedSpace.CurrentUserRole)
	require.Equal(t, int32(2), updatedSpace.MemberCount)
	_, err = service.UpdateSpace(userCtx(ctx, member.ID), &apipb.UpdateSpaceRequest{
		Space:      &apipb.Space{Name: space.Name, Title: "not allowed"},
		UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"title"}},
	})
	require.Equal(t, codes.PermissionDenied, status.Code(err))

	_, err = service.UpdateSpaceMember(userCtx(ctx, owner.ID), &apipb.UpdateSpaceMemberRequest{
		SpaceMember: &apipb.SpaceMember{Name: "spaces/team-notes/members/space-owner", Role: apipb.SpaceMember_USER},
		UpdateMask:  &fieldmaskpb.FieldMask{Paths: []string{"role"}},
	})
	require.Equal(t, codes.FailedPrecondition, status.Code(err), "the last active ADMIN cannot be demoted")
}

func TestSpaceInvitationDeclineRevokeAndSelectedRole(t *testing.T) {
	ctx := context.Background()
	service := newIntegrationService(t)
	owner := createSpaceTestUser(ctx, t, service, "invitation-owner", store.RoleUser)
	invitee := createSpaceTestUser(ctx, t, service, "invitation-invitee", store.RoleUser)
	secondInvitee := createSpaceTestUser(ctx, t, service, "invitation-second", store.RoleUser)
	archivedInvitee := createSpaceTestUser(ctx, t, service, "invitation-archived", store.RoleUser)
	pendingThenArchived := createSpaceTestUser(ctx, t, service, "invitation-pending-archived", store.RoleUser)
	space, err := service.CreateSpace(userCtx(ctx, owner.ID), &apipb.CreateSpaceRequest{
		SpaceId: "invitation-lifecycle",
		Space:   &apipb.Space{Title: "Invitation lifecycle"},
	})
	require.NoError(t, err)

	invitation := inviteSpaceTestUser(ctx, t, service, owner, invitee, space, apipb.SpaceMember_ADMIN)
	got, err := service.GetSpaceInvitation(userCtx(ctx, invitee.ID), &apipb.GetSpaceInvitationRequest{Name: invitation.Name})
	require.NoError(t, err)
	require.Equal(t, apipb.SpaceMember_ADMIN, got.Role)
	_, err = service.DeleteSpaceInvitation(userCtx(ctx, invitee.ID), &apipb.DeleteSpaceInvitationRequest{Name: invitation.Name})
	require.Equal(t, codes.PermissionDenied, status.Code(err), "the invitee cannot revoke an invitation")

	_, err = service.DeleteSpaceInvitation(userCtx(ctx, owner.ID), &apipb.DeleteSpaceInvitationRequest{Name: invitation.Name})
	require.NoError(t, err)
	_, err = service.AcceptSpaceInvitation(userCtx(ctx, invitee.ID), &apipb.AcceptSpaceInvitationRequest{Name: invitation.Name})
	require.Equal(t, codes.NotFound, status.Code(err), "a revoked invitation cannot be accepted")

	invitation = inviteSpaceTestUser(ctx, t, service, owner, invitee, space, apipb.SpaceMember_ADMIN)
	_, err = service.DeclineSpaceInvitation(userCtx(ctx, invitee.ID), &apipb.DeclineSpaceInvitationRequest{Name: invitation.Name})
	require.NoError(t, err)
	_, err = service.GetSpaceInvitation(userCtx(ctx, owner.ID), &apipb.GetSpaceInvitationRequest{Name: invitation.Name})
	require.Equal(t, codes.NotFound, status.Code(err))

	invitation = inviteSpaceTestUser(ctx, t, service, owner, invitee, space, apipb.SpaceMember_ADMIN)
	membership, err := service.AcceptSpaceInvitation(userCtx(ctx, invitee.ID), &apipb.AcceptSpaceInvitationRequest{Name: invitation.Name})
	require.NoError(t, err)
	require.Equal(t, apipb.SpaceMember_ADMIN, membership.Role, "accept must preserve the role selected at invite time")

	secondInvitation := inviteSpaceTestUser(ctx, t, service, owner, secondInvitee, space, apipb.SpaceMember_USER)
	listed, err := service.ListSpaceInvitations(userCtx(ctx, invitee.ID), &apipb.ListSpaceInvitationsRequest{Parent: space.Name})
	require.NoError(t, err, "any active Space administrator may manage invitations")
	require.Equal(t, []*apipb.SpaceInvitation{secondInvitation}, listed.SpaceInvitations)
	_, err = service.AcceptSpaceInvitation(userCtx(ctx, invitee.ID), &apipb.AcceptSpaceInvitationRequest{Name: secondInvitation.Name})
	require.Equal(t, codes.PermissionDenied, status.Code(err), "an administrator cannot accept for another user")
	_, err = service.DeleteSpaceInvitation(userCtx(ctx, invitee.ID), &apipb.DeleteSpaceInvitationRequest{Name: secondInvitation.Name})
	require.NoError(t, err)

	pendingArchivedInvitation := inviteSpaceTestUser(ctx, t, service, owner, pendingThenArchived, space, apipb.SpaceMember_USER)
	archived := store.Archived
	_, err = service.Store.UpdateUser(ctx, &store.UpdateUser{ID: pendingThenArchived.ID, RowStatus: &archived})
	require.NoError(t, err, "a pending invitation is not an active membership and must not prevent archival")
	listed, err = service.ListSpaceInvitations(userCtx(ctx, owner.ID), &apipb.ListSpaceInvitationsRequest{Parent: space.Name})
	require.NoError(t, err)
	require.Equal(t, []*apipb.SpaceInvitation{pendingArchivedInvitation}, listed.SpaceInvitations, "administrators must retain a way to revoke invitations for archived users")
	_, err = service.AcceptSpaceInvitation(userCtx(ctx, pendingThenArchived.ID), &apipb.AcceptSpaceInvitationRequest{Name: pendingArchivedInvitation.Name})
	require.Equal(t, codes.Unauthenticated, status.Code(err), "an archived user cannot accept an invitation")
	_, err = service.DeleteSpaceInvitation(userCtx(ctx, owner.ID), &apipb.DeleteSpaceInvitationRequest{Name: pendingArchivedInvitation.Name})
	require.NoError(t, err)

	_, err = service.Store.UpdateUser(ctx, &store.UpdateUser{ID: archivedInvitee.ID, RowStatus: &archived})
	require.NoError(t, err)
	_, err = service.CreateSpaceInvitation(userCtx(ctx, owner.ID), &apipb.CreateSpaceInvitationRequest{
		Parent:          space.Name,
		SpaceInvitation: &apipb.SpaceInvitation{Invitee: BuildUserName(archivedInvitee.Username), Role: apipb.SpaceMember_USER},
	})
	require.Equal(t, codes.FailedPrecondition, status.Code(err), "only NORMAL users can be invited")
}

func TestSpaceServiceHardDeleteLifecycle(t *testing.T) {
	ctx := context.Background()
	service := newIntegrationService(t)
	owner := createSpaceTestUser(ctx, t, service, "delete-owner", store.RoleUser)
	target := createSpaceTestUser(ctx, t, service, "delete-target", store.RoleUser)
	applicationAdmin := createSpaceTestUser(ctx, t, service, "delete-application-admin", store.RoleAdmin)

	space, err := service.CreateSpace(userCtx(ctx, owner.ID), &apipb.CreateSpaceRequest{
		SpaceId: "delete-space",
		Space:   &apipb.Space{Title: "Delete me"},
	})
	require.NoError(t, err)
	spaceUID, err := ExtractSpaceUIDFromName(space.Name)
	require.NoError(t, err)
	storedSpace, err := service.Store.GetSpace(ctx, &store.FindSpace{UID: &spaceUID})
	require.NoError(t, err)
	require.NotNil(t, storedSpace)
	assignedMemo, err := service.Store.CreateMemo(ctx, &store.Memo{
		UID:        "delete-space-memo",
		CreatorID:  owner.ID,
		Content:    "delete with Space",
		Visibility: store.Private,
		SpaceID:    &storedSpace.ID,
	})
	require.NoError(t, err)
	attachmentPath := filepath.Join(t.TempDir(), "space-delete-attachment.txt")
	require.NoError(t, os.WriteFile(attachmentPath, []byte("delete me"), 0o600))
	_, err = service.Store.CreateAttachment(ctx, &store.Attachment{
		UID:         "delete-space-attachment",
		CreatorID:   owner.ID,
		Filename:    "space-delete-attachment.txt",
		MemoID:      &assignedMemo.ID,
		StorageType: storepb.AttachmentStorageType_LOCAL,
		Reference:   attachmentPath,
		Payload:     &storepb.AttachmentPayload{},
	})
	require.NoError(t, err)
	inviteAndAcceptSpaceTestUser(ctx, t, service, owner, target, space, apipb.SpaceMember_USER)

	_, err = service.UpdateSpace(userCtx(ctx, owner.ID), &apipb.UpdateSpaceRequest{
		Space:      &apipb.Space{Name: space.Name},
		UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"state"}},
	})
	require.Equal(t, codes.InvalidArgument, status.Code(err), "Space has no archive or restore state")

	_, err = service.DeleteSpace(userCtx(ctx, target.ID), &apipb.DeleteSpaceRequest{Name: space.Name})
	require.Equal(t, codes.PermissionDenied, status.Code(err))
	_, err = service.DeleteSpace(userCtx(ctx, applicationAdmin.ID), &apipb.DeleteSpaceRequest{Name: space.Name})
	require.Equal(t, codes.NotFound, status.Code(err), "application ADMIN must not bypass Space membership")

	_, err = service.DeleteSpace(userCtx(ctx, owner.ID), &apipb.DeleteSpaceRequest{Name: space.Name})
	require.NoError(t, err)
	require.NoFileExists(t, attachmentPath)
	_, err = service.GetSpace(userCtx(ctx, owner.ID), &apipb.GetSpaceRequest{Name: space.Name})
	require.Equal(t, codes.NotFound, status.Code(err))
	spaces, err := service.ListSpaces(userCtx(ctx, owner.ID), &apipb.ListSpacesRequest{})
	require.NoError(t, err)
	require.Empty(t, spaces.Spaces)
}

func TestSpaceServiceHidesMembershipForInactiveUser(t *testing.T) {
	ctx := context.Background()
	service := newIntegrationService(t)
	owner := createSpaceTestUser(ctx, t, service, "inactive-member-owner", store.RoleUser)
	member := createSpaceTestUser(ctx, t, service, "inactive-member", store.RoleUser)

	space, err := service.CreateSpace(userCtx(ctx, owner.ID), &apipb.CreateSpaceRequest{
		SpaceId: "inactive-member-space",
		Space:   &apipb.Space{Title: "Inactive member space"},
	})
	require.NoError(t, err)
	inviteAndAcceptSpaceTestUser(ctx, t, service, owner, member, space, apipb.SpaceMember_USER)

	// The normal archive path rejects users with memberships. Simulate an
	// inconsistent row to verify that membership reads still fail closed.
	_, err = service.Store.GetDriver().GetDB().ExecContext(ctx, "UPDATE user SET row_status = 'ARCHIVED' WHERE id = ?", member.ID)
	require.NoError(t, err)

	members, err := service.ListSpaceMembers(userCtx(ctx, owner.ID), &apipb.ListSpaceMembersRequest{Parent: space.Name})
	require.NoError(t, err)
	require.Len(t, members.SpaceMembers, 1)
	require.Equal(t, BuildUserName(owner.Username), members.SpaceMembers[0].User)

	_, err = service.GetSpaceMember(userCtx(ctx, owner.ID), &apipb.GetSpaceMemberRequest{
		Name: buildSpaceMemberName("inactive-member-space", member.Username),
	})
	require.Equal(t, codes.NotFound, status.Code(err))
}

func TestUpdateSpaceMemberAcceptsGatewayInferredIdentityMask(t *testing.T) {
	ctx := context.Background()
	service := newIntegrationService(t)
	owner := createSpaceTestUser(ctx, t, service, "gateway-owner", store.RoleUser)
	member := createSpaceTestUser(ctx, t, service, "gateway-member", store.RoleUser)

	space, err := service.CreateSpace(userCtx(ctx, owner.ID), &apipb.CreateSpaceRequest{
		SpaceId: "gateway-space",
		Space:   &apipb.Space{Title: "Gateway Space"},
	})
	require.NoError(t, err)
	createdMember := inviteAndAcceptSpaceTestUser(ctx, t, service, owner, member, space, apipb.SpaceMember_USER)

	mux := runtime.NewServeMux()
	require.NoError(t, apipb.RegisterSpaceServiceHandlerServer(ctx, mux, service))
	patchMember := func(body string) *httptest.ResponseRecorder {
		t.Helper()
		request := httptest.NewRequest(http.MethodPatch, "/api/"+createdMember.Name, strings.NewReader(body))
		request.Header.Set("Content-Type", "application/json")
		request = request.WithContext(userCtx(request.Context(), owner.ID))
		response := httptest.NewRecorder()
		mux.ServeHTTP(response, request)
		return response
	}

	response := patchMember(`{"user":"users/gateway-member","role":"ADMIN"}`)
	require.Equal(t, http.StatusOK, response.Code, response.Body.String())

	spaceUID, err := ExtractSpaceUIDFromName(space.Name)
	require.NoError(t, err)
	storedSpace, err := service.Store.GetSpace(ctx, &store.FindSpace{UID: &spaceUID})
	require.NoError(t, err)
	require.NotNil(t, storedSpace)
	storedMember, err := service.Store.GetSpaceMember(ctx, &store.FindSpaceMember{SpaceID: &storedSpace.ID, UserID: &member.ID})
	require.NoError(t, err)
	require.NotNil(t, storedMember)
	require.Equal(t, store.SpaceMemberRoleAdmin, storedMember.Role)

	response = patchMember(`{"user":"users/gateway-owner","role":"USER"}`)
	require.Equal(t, http.StatusBadRequest, response.Code, response.Body.String())
	storedMember, err = service.Store.GetSpaceMember(ctx, &store.FindSpaceMember{SpaceID: &storedSpace.ID, UserID: &member.ID})
	require.NoError(t, err)
	require.NotNil(t, storedMember)
	require.Equal(t, store.SpaceMemberRoleAdmin, storedMember.Role, "a mismatched immutable user must not update the membership")
}

func TestCreateSpaceInvitationClassifiesTargetUserErrors(t *testing.T) {
	ctx := context.Background()
	service := newIntegrationService(t)
	owner := createSpaceTestUser(ctx, t, service, "lookup-owner", store.RoleUser)
	target := createSpaceTestUser(ctx, t, service, "lookup-target", store.RoleUser)
	space, err := service.CreateSpace(userCtx(ctx, owner.ID), &apipb.CreateSpaceRequest{
		SpaceId: "lookup-space",
		Space:   &apipb.Space{Title: "Lookup Space"},
	})
	require.NoError(t, err)

	_, err = service.CreateSpaceInvitation(userCtx(ctx, owner.ID), &apipb.CreateSpaceInvitationRequest{
		Parent:          space.Name,
		SpaceInvitation: &apipb.SpaceInvitation{Invitee: "invalid-user-name", Role: apipb.SpaceMember_USER},
	})
	require.Equal(t, codes.InvalidArgument, status.Code(err))

	// SQLite permits a text value in this integer column. Corrupt only the
	// target row so authentication and Space authorization still succeed, then
	// require the target lookup failure to remain a server error.
	_, err = service.Store.GetDriver().GetDB().ExecContext(ctx, "UPDATE user SET created_ts = ? WHERE id = ?", "not-an-integer", target.ID)
	require.NoError(t, err)
	_, err = service.CreateSpaceInvitation(userCtx(ctx, owner.ID), &apipb.CreateSpaceInvitationRequest{
		Parent:          space.Name,
		SpaceInvitation: &apipb.SpaceInvitation{Invitee: BuildUserName(target.Username), Role: apipb.SpaceMember_USER},
	})
	require.Equal(t, codes.Internal, status.Code(err))
}

func listSpaceInvitationNotifications(ctx context.Context, t *testing.T, service *APIService, user *store.User) []*apipb.UserNotification {
	t.Helper()
	response, err := service.ListUserNotifications(userCtx(ctx, user.ID), &apipb.ListUserNotificationsRequest{Parent: BuildUserName(user.Username)})
	require.NoError(t, err)
	notifications := []*apipb.UserNotification{}
	for _, notification := range response.Notifications {
		if notification.Type == apipb.UserNotification_SPACE_INVITATION {
			notifications = append(notifications, notification)
		}
	}
	return notifications
}

func TestSpaceInvitationNotificationLifecycle(t *testing.T) {
	ctx := context.Background()
	service := newIntegrationService(t)
	owner := createSpaceTestUser(ctx, t, service, "notification-owner", store.RoleUser)
	invitee := createSpaceTestUser(ctx, t, service, "notification-invitee", store.RoleUser)
	space, err := service.CreateSpace(userCtx(ctx, owner.ID), &apipb.CreateSpaceRequest{
		SpaceId: "notification-lifecycle",
		Space:   &apipb.Space{Title: "Notification lifecycle", Description: "Inbox coverage"},
	})
	require.NoError(t, err)

	invitation := inviteSpaceTestUser(ctx, t, service, owner, invitee, space, apipb.SpaceMember_USER)
	notifications := listSpaceInvitationNotifications(ctx, t, service, invitee)
	require.Len(t, notifications, 1, "inviting a user must notify their inbox")
	notification := notifications[0]
	require.Equal(t, apipb.UserNotification_UNREAD, notification.Status)
	require.Equal(t, BuildUserName(owner.Username), notification.Sender)
	payload := notification.GetSpaceInvitation()
	require.NotNil(t, payload)
	require.Equal(t, invitation.Name, payload.SpaceInvitation)
	require.Equal(t, apipb.UserNotification_SpaceInvitationPayload_PENDING, payload.State)
	require.Equal(t, apipb.SpaceMember_USER, payload.Role)
	require.Equal(t, space.Name, payload.Space.GetName())
	require.Equal(t, "Notification lifecycle", payload.Space.GetTitle())
	require.Equal(t, "Inbox coverage", payload.Space.GetDescription())
	require.Equal(t, apipb.SpaceMember_ROLE_UNSPECIFIED, payload.Space.GetCurrentUserRole(), "an invitation carries a metadata-only Space summary")
	require.Empty(t, listSpaceInvitationNotifications(ctx, t, service, owner), "the inviter receives no notification")

	_, err = service.DeclineSpaceInvitation(userCtx(ctx, invitee.ID), &apipb.DeclineSpaceInvitationRequest{Name: invitation.Name})
	require.NoError(t, err)
	require.Empty(t, listSpaceInvitationNotifications(ctx, t, service, invitee), "declining removes the notification")

	invitation = inviteSpaceTestUser(ctx, t, service, owner, invitee, space, apipb.SpaceMember_ADMIN)
	require.Len(t, listSpaceInvitationNotifications(ctx, t, service, invitee), 1, "a later invitation notifies again")
	_, err = service.DeleteSpaceInvitation(userCtx(ctx, owner.ID), &apipb.DeleteSpaceInvitationRequest{Name: invitation.Name})
	require.NoError(t, err)
	require.Empty(t, listSpaceInvitationNotifications(ctx, t, service, invitee), "revoking removes the notification")

	invitation = inviteSpaceTestUser(ctx, t, service, owner, invitee, space, apipb.SpaceMember_ADMIN)
	notifications = listSpaceInvitationNotifications(ctx, t, service, invitee)
	require.Len(t, notifications, 1)
	pending := notifications[0]

	archived, err := service.UpdateUserNotification(userCtx(ctx, invitee.ID), &apipb.UpdateUserNotificationRequest{
		Notification: &apipb.UserNotification{Name: pending.Name, Status: apipb.UserNotification_ARCHIVED},
		UpdateMask:   &fieldmaskpb.FieldMask{Paths: []string{"status"}},
	})
	require.NoError(t, err, "the invitee may archive a pending invitation notification without acting on it")
	require.Equal(t, apipb.UserNotification_SpaceInvitationPayload_PENDING, archived.GetSpaceInvitation().GetState())

	_, err = service.AcceptSpaceInvitation(userCtx(ctx, invitee.ID), &apipb.AcceptSpaceInvitationRequest{Name: invitation.Name})
	require.NoError(t, err)
	notifications = listSpaceInvitationNotifications(ctx, t, service, invitee)
	require.Len(t, notifications, 1, "accepting keeps the notification as history")
	accepted := notifications[0]
	require.Equal(t, apipb.UserNotification_ARCHIVED, accepted.Status, "accepting resolves the notification")
	require.Equal(t, apipb.UserNotification_SpaceInvitationPayload_ACCEPTED, accepted.GetSpaceInvitation().GetState())
	require.Equal(t, apipb.SpaceMember_ADMIN, accepted.GetSpaceInvitation().GetRole(), "the accepted state reflects the granted role")

	_, err = service.DeleteSpaceMember(userCtx(ctx, invitee.ID), &apipb.DeleteSpaceMemberRequest{Name: buildSpaceMemberName("notification-lifecycle", invitee.Username)})
	require.NoError(t, err)
	require.Empty(t, listSpaceInvitationNotifications(ctx, t, service, invitee), "leaving the Space hides the accepted notification")
	_, err = service.UpdateUserNotification(userCtx(ctx, invitee.ID), &apipb.UpdateUserNotificationRequest{
		Notification: &apipb.UserNotification{Name: accepted.Name, Status: apipb.UserNotification_UNREAD},
		UpdateMask:   &fieldmaskpb.FieldMask{Paths: []string{"status"}},
	})
	require.Equal(t, codes.NotFound, status.Code(err), "a hidden notification cannot be updated")

	invitation = inviteSpaceTestUser(ctx, t, service, owner, invitee, space, apipb.SpaceMember_USER)
	_, err = service.AcceptSpaceInvitation(userCtx(ctx, invitee.ID), &apipb.AcceptSpaceInvitationRequest{Name: invitation.Name})
	require.NoError(t, err)
	require.Len(t, listSpaceInvitationNotifications(ctx, t, service, invitee), 2, "re-joining reveals every accepted notification for the Space")
	_, err = service.DeleteSpace(userCtx(ctx, owner.ID), &apipb.DeleteSpaceRequest{Name: space.Name})
	require.NoError(t, err)
	require.Empty(t, listSpaceInvitationNotifications(ctx, t, service, invitee), "deleting the Space hides its notifications")
}

func TestReorderSpaces(t *testing.T) {
	ctx := context.Background()
	service := newIntegrationService(t)
	owner := createSpaceTestUser(ctx, t, service, "owner", store.RoleAdmin)
	member := createSpaceTestUser(ctx, t, service, "member", store.RoleUser)
	ownerCtx, memberCtx := userCtx(ctx, owner.ID), userCtx(ctx, member.ID)
	for _, uid := range []string{"old", "new", "pending"} {
		space, err := service.CreateSpace(ownerCtx, &apipb.CreateSpaceRequest{SpaceId: uid, Space: &apipb.Space{Title: uid}})
		require.NoError(t, err)
		if uid == "pending" {
			inviteSpaceTestUser(ctx, t, service, owner, member, space, apipb.SpaceMember_ADMIN)
		} else {
			inviteAndAcceptSpaceTestUser(ctx, t, service, owner, member, space, apipb.SpaceMember_USER)
		}
	}
	client := service.SSEHub.Subscribe()
	defer service.SSEHub.Unsubscribe(client)

	req := &apipb.ReorderSpacesRequest{Parent: BuildUserName(member.Username), Names: []string{"spaces/old", "spaces/new"}}
	_, err := service.ReorderSpaces(ctx, req)
	require.Equal(t, codes.Unauthenticated, status.Code(err))
	_, err = service.ReorderSpaces(ownerCtx, req)
	require.Equal(t, codes.PermissionDenied, status.Code(err))
	_, err = service.ReorderSpaces(memberCtx, req)
	require.NoError(t, err)
	require.Empty(t, client.events, "personal order must not broadcast a Space change")

	for _, tc := range []struct {
		names []string
		code  codes.Code
	}{
		{nil, codes.InvalidArgument},
		{[]string{"spaces/new", "users/old"}, codes.InvalidArgument},
		{[]string{"spaces/new", "spaces/bad uid"}, codes.InvalidArgument},
		{[]string{"spaces/new"}, codes.FailedPrecondition},
		{[]string{"spaces/new", "spaces/new"}, codes.FailedPrecondition},
		{[]string{"spaces/new", "spaces/pending"}, codes.FailedPrecondition},
		{[]string{"spaces/new", "spaces/unknown"}, codes.FailedPrecondition},
	} {
		_, err := service.ReorderSpaces(memberCtx, &apipb.ReorderSpacesRequest{Parent: req.Parent, Names: tc.names})
		require.Equal(t, tc.code, status.Code(err), tc.names)
	}

	page, err := service.ListSpaces(memberCtx, &apipb.ListSpacesRequest{PageSize: 1})
	require.NoError(t, err)
	require.Len(t, page.Spaces, 1)
	require.Equal(t, "spaces/old", page.Spaces[0].Name)
	require.Equal(t, apipb.SpaceMember_USER, page.Spaces[0].CurrentUserRole)
	require.Equal(t, int32(2), page.Spaces[0].MemberCount)
	require.NotEmpty(t, page.NextPageToken)
	page, err = service.ListSpaces(memberCtx, &apipb.ListSpacesRequest{PageToken: page.NextPageToken})
	require.NoError(t, err)
	require.Len(t, page.Spaces, 1)
	require.Equal(t, "spaces/new", page.Spaces[0].Name)
	require.Empty(t, page.NextPageToken)
}
