package test

import (
	"context"
	"testing"

	"github.com/stretchr/testify/require"
	colorpb "google.golang.org/genproto/googleapis/type/color"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/fieldmaskpb"

	apipb "github.com/usememos/memos/proto/gen/api"
)

// TestUpdateInstanceSettingUpdateMask covers updates that name the fields to
// change. The fields a mask does not name keep their stored values.
func TestUpdateInstanceSettingUpdateMask(t *testing.T) {
	ctx := context.Background()
	const generalName = "instance/settings/GENERAL"

	setup := func(t *testing.T) (*TestService, context.Context) {
		t.Helper()
		ts := NewTestService(t)
		t.Cleanup(ts.Cleanup)
		hostUser, err := ts.CreateHostUser(ctx, "admin")
		require.NoError(t, err)
		return ts, ts.CreateUserContext(ctx, hostUser.ID)
	}
	update := func(ctx context.Context, ts *TestService, setting *apipb.InstanceSetting, paths ...string) (*apipb.InstanceSetting, error) {
		request := &apipb.UpdateInstanceSettingRequest{InstanceSetting: setting}
		if paths != nil {
			request.UpdateMask = &fieldmaskpb.FieldMask{Paths: paths}
		}
		return ts.Service.UpdateInstanceSetting(ctx, request)
	}
	general := func(value *apipb.InstanceSetting_GeneralSetting) *apipb.InstanceSetting {
		return &apipb.InstanceSetting{Name: generalName, Value: &apipb.InstanceSetting_GeneralSetting_{GeneralSetting: value}}
	}
	// seedGeneral stores a general setting with every kind of field set.
	seedGeneral := func(t *testing.T, ctx context.Context, ts *TestService) {
		t.Helper()
		_, err := update(ctx, ts, general(&apipb.InstanceSetting_GeneralSetting{
			CustomProfile:      &apipb.InstanceSetting_GeneralSetting_CustomProfile{Title: "Lab", Description: "Notes"},
			WeekStartDayOffset: 1,
			AdditionalStyle:    "body{}",
		}))
		require.NoError(t, err)
	}
	read := func(t *testing.T, ctx context.Context, ts *TestService, name string) *apipb.InstanceSetting {
		t.Helper()
		setting, err := ts.Service.GetInstanceSetting(ctx, &apipb.GetInstanceSettingRequest{Name: name})
		require.NoError(t, err)
		return setting
	}

	t.Run("a named field changes and the rest are kept", func(t *testing.T) {
		ts, adminCtx := setup(t)
		seedGeneral(t, adminCtx, ts)

		resp, err := update(adminCtx, ts, general(&apipb.InstanceSetting_GeneralSetting{DisallowUserRegistration: true}),
			"general_setting.disallow_user_registration")
		require.NoError(t, err)
		got := resp.GetGeneralSetting()
		require.True(t, got.GetDisallowUserRegistration())
		require.Equal(t, "Lab", got.GetCustomProfile().GetTitle())
		require.Equal(t, "Notes", got.GetCustomProfile().GetDescription())
		require.Equal(t, int32(1), got.GetWeekStartDayOffset())
		require.Equal(t, "body{}", got.GetAdditionalStyle())
		require.True(t, proto.Equal(resp, read(t, adminCtx, ts, generalName)))
	})

	t.Run("a field inside a nested message", func(t *testing.T) {
		ts, adminCtx := setup(t)
		seedGeneral(t, adminCtx, ts)

		resp, err := update(adminCtx, ts,
			general(&apipb.InstanceSetting_GeneralSetting{CustomProfile: &apipb.InstanceSetting_GeneralSetting_CustomProfile{Title: "Renamed"}}),
			"name", "general_setting.custom_profile.title")
		require.NoError(t, err)
		require.Equal(t, "Renamed", resp.GetGeneralSetting().GetCustomProfile().GetTitle())
		require.Equal(t, "Notes", resp.GetGeneralSetting().GetCustomProfile().GetDescription())
		require.Equal(t, int32(1), resp.GetGeneralSetting().GetWeekStartDayOffset())
	})

	t.Run("a named field the request leaves out is cleared", func(t *testing.T) {
		ts, adminCtx := setup(t)
		seedGeneral(t, adminCtx, ts)

		resp, err := update(adminCtx, ts, general(&apipb.InstanceSetting_GeneralSetting{}),
			"general_setting.custom_profile", "general_setting.week_start_day_offset")
		require.NoError(t, err)
		require.Nil(t, resp.GetGeneralSetting().GetCustomProfile())
		require.Zero(t, resp.GetGeneralSetting().GetWeekStartDayOffset())
		require.Equal(t, "body{}", resp.GetGeneralSetting().GetAdditionalStyle())
	})

	t.Run("the value path and an empty or missing RPC mask replace the whole setting", func(t *testing.T) {
		for _, paths := range [][]string{{"general_setting"}, {}, nil} {
			ts, adminCtx := setup(t)
			seedGeneral(t, adminCtx, ts)

			resp, err := update(adminCtx, ts, general(&apipb.InstanceSetting_GeneralSetting{AdditionalStyle: "a{}"}), paths...)
			require.NoError(t, err)
			require.Empty(t, resp.GetGeneralSetting().GetCustomProfile().GetTitle())
			require.Zero(t, resp.GetGeneralSetting().GetWeekStartDayOffset())
			require.Equal(t, "a{}", resp.GetGeneralSetting().GetAdditionalStyle())
		}
	})

	t.Run("a mask that names only the setting changes nothing", func(t *testing.T) {
		ts, adminCtx := setup(t)
		seedGeneral(t, adminCtx, ts)
		before := read(t, adminCtx, ts, generalName)

		resp, err := update(adminCtx, ts, &apipb.InstanceSetting{Name: generalName}, "name")
		require.NoError(t, err)
		require.True(t, proto.Equal(before, resp))
	})

	t.Run("paths that name no field of the setting are refused", func(t *testing.T) {
		ts, adminCtx := setup(t)
		seedGeneral(t, adminCtx, ts)
		before := read(t, adminCtx, ts, generalName)

		for _, path := range []string{
			"disallow_user_registration",
			"general_setting.bogus",
			"general_setting.additional_style.length",
			"general_setting.custom_profile.title.text",
			"ai_setting.providers",
			"generalSetting.disallowUserRegistration",
		} {
			_, err := update(adminCtx, ts, general(&apipb.InstanceSetting_GeneralSetting{DisallowUserRegistration: true}),
				"general_setting.disallow_user_registration", path)
			require.Equal(t, codes.InvalidArgument, status.Code(err), path)
			require.Contains(t, err.Error(), path)
		}
		require.True(t, proto.Equal(before, read(t, adminCtx, ts, generalName)))
	})

	t.Run("a map is replaced whole and has no paths inside it", func(t *testing.T) {
		ts, adminCtx := setup(t)
		const name = "instance/settings/TAGS"
		tags := func(names ...string) *apipb.InstanceSetting {
			setting := &apipb.InstanceSetting_TagsSetting{Tags: map[string]*apipb.InstanceSetting_TagMetadata{}}
			for _, tag := range names {
				setting.Tags[tag] = &apipb.InstanceSetting_TagMetadata{BackgroundColor: &colorpb.Color{Red: 0.5}}
			}
			return &apipb.InstanceSetting{Name: name, Value: &apipb.InstanceSetting_TagsSetting_{TagsSetting: setting}}
		}
		_, err := update(adminCtx, ts, tags("bug", "idea"))
		require.NoError(t, err)

		resp, err := update(adminCtx, ts, tags("todo"), "tags_setting.tags")
		require.NoError(t, err)
		require.Len(t, resp.GetTagsSetting().GetTags(), 1)
		require.Contains(t, resp.GetTagsSetting().GetTags(), "todo")

		_, err = update(adminCtx, ts, tags("bug"), "tags_setting.tags.bug")
		require.Equal(t, codes.InvalidArgument, status.Code(err))
	})

	t.Run("a stored password is kept and still guards the SMTP server", func(t *testing.T) {
		ts, adminCtx := setup(t)
		const name = "instance/settings/NOTIFICATION"
		notification := func(email *apipb.InstanceSetting_NotificationSetting_EmailSetting) *apipb.InstanceSetting {
			return &apipb.InstanceSetting{Name: name, Value: &apipb.InstanceSetting_NotificationSetting_{
				NotificationSetting: &apipb.InstanceSetting_NotificationSetting{Email: email},
			}}
		}
		_, err := update(adminCtx, ts, notification(&apipb.InstanceSetting_NotificationSetting_EmailSetting{
			Enabled:      true,
			SmtpHost:     "smtp.example.com",
			SmtpPort:     587,
			SmtpUsername: "bot@example.com",
			SmtpPassword: "original-password",
			FromEmail:    "bot@example.com",
		}))
		require.NoError(t, err)

		resp, err := update(adminCtx, ts, notification(&apipb.InstanceSetting_NotificationSetting_EmailSetting{FromName: "Memos Bot"}),
			"notification_setting.email.from_name")
		require.NoError(t, err)
		require.Equal(t, "Memos Bot", resp.GetNotificationSetting().GetEmail().GetFromName())
		require.Equal(t, "smtp.example.com", resp.GetNotificationSetting().GetEmail().GetSmtpHost())
		require.Empty(t, resp.GetNotificationSetting().GetEmail().GetSmtpPassword())
		stored, err := ts.Store.GetInstanceNotificationSetting(ctx)
		require.NoError(t, err)
		require.Equal(t, "original-password", stored.GetEmail().GetSmtpPassword())

		// Naming a new server without a password must not send the stored one to it.
		_, err = update(adminCtx, ts, notification(&apipb.InstanceSetting_NotificationSetting_EmailSetting{SmtpHost: "smtp.other.example"}),
			"notification_setting.email.smtp_host")
		require.Equal(t, codes.InvalidArgument, status.Code(err))
		stored, err = ts.Store.GetInstanceNotificationSetting(ctx)
		require.NoError(t, err)
		require.Equal(t, "smtp.example.com", stored.GetEmail().GetSmtpHost())

		_, err = update(adminCtx, ts,
			notification(&apipb.InstanceSetting_NotificationSetting_EmailSetting{SmtpHost: "smtp.other.example", SmtpPassword: "new-password"}),
			"notification_setting.email.smtp_host", "notification_setting.email.smtp_password")
		require.NoError(t, err)
		stored, err = ts.Store.GetInstanceNotificationSetting(ctx)
		require.NoError(t, err)
		require.Equal(t, "smtp.other.example", stored.GetEmail().GetSmtpHost())
		require.Equal(t, "new-password", stored.GetEmail().GetSmtpPassword())
		require.Equal(t, "Memos Bot", stored.GetEmail().GetFromName())
	})

	t.Run("AI provider keys are kept when another field changes", func(t *testing.T) {
		ts, adminCtx := setup(t)
		const name = "instance/settings/AI"
		endpoint := newAIModelsServer(t)
		ai := func(value *apipb.InstanceSetting_AISetting) *apipb.InstanceSetting {
			return &apipb.InstanceSetting{Name: name, Value: &apipb.InstanceSetting_AiSetting{AiSetting: value}}
		}
		_, err := update(adminCtx, ts, ai(&apipb.InstanceSetting_AISetting{
			Providers: []*apipb.InstanceSetting_AIProviderConfig{
				{Id: "main", Title: "Main", Type: apipb.InstanceSetting_OPENAI, Endpoint: endpoint, ApiKey: "sk-original-provider-key"},
			},
		}))
		require.NoError(t, err)

		resp, err := update(adminCtx, ts,
			ai(&apipb.InstanceSetting_AISetting{TextGeneration: &apipb.InstanceSetting_TextGenerationConfig{ProviderId: "main", Model: "gpt-5-mini"}}),
			"ai_setting.text_generation")
		require.NoError(t, err)
		require.Equal(t, "gpt-5-mini", resp.GetAiSetting().GetTextGeneration().GetModel())
		require.Len(t, resp.GetAiSetting().GetProviders(), 1)
		require.True(t, resp.GetAiSetting().GetProviders()[0].GetApiKeySet())
		stored, err := ts.Store.GetInstanceAISetting(ctx)
		require.NoError(t, err)
		require.Equal(t, "sk-original-provider-key", stored.GetProviders()[0].GetApiKey())

		_, err = update(adminCtx, ts, ai(&apipb.InstanceSetting_AISetting{}), "ai_setting.providers.title")
		require.Equal(t, codes.InvalidArgument, status.Code(err))
	})

	t.Run("a regular user is refused before the mask is read", func(t *testing.T) {
		ts, _ := setup(t)
		user, err := ts.CreateRegularUser(ctx, "user")
		require.NoError(t, err)

		_, err = update(ts.CreateUserContext(ctx, user.ID), ts, general(&apipb.InstanceSetting_GeneralSetting{}), "general_setting.bogus")
		require.Equal(t, codes.PermissionDenied, status.Code(err))
	})
}
