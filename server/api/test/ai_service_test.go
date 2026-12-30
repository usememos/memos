package test

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"

	apipb "github.com/usememos/memos/proto/gen/api"
	storepb "github.com/usememos/memos/proto/gen/store"
)

func TestTranscribe(t *testing.T) {
	ctx := context.Background()

	t.Run("requires authentication", func(t *testing.T) {
		ts := NewTestService(t)
		defer ts.Cleanup()

		_, err := ts.Service.Transcribe(ctx, &apipb.TranscribeRequest{
			Audio: &apipb.TranscriptionAudio{
				Source:      &apipb.TranscriptionAudio_Content{Content: []byte("RIFF")},
				Filename:    "voice.wav",
				ContentType: "audio/wav",
			},
		})
		require.Error(t, err)
		require.Contains(t, err.Error(), "user not authenticated")
	})

	t.Run("transcribes audio file using persisted transcription setting", func(t *testing.T) {
		ts := NewTestService(t)
		defer ts.Cleanup()

		user, err := ts.CreateRegularUser(ctx, "alice")
		require.NoError(t, err)
		userCtx := ts.CreateUserContext(ctx, user.ID)

		openAIServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			require.Equal(t, "/v1/audio/transcriptions", r.URL.Path)
			require.Equal(t, "Bearer sk-test", r.Header.Get("Authorization"))
			require.NoError(t, r.ParseMultipartForm(10<<20))
			require.Equal(t, "whisper-1", r.FormValue("model"))
			require.Equal(t, "fr", r.FormValue("language"))
			require.Equal(t, "names: Alice", r.FormValue("prompt"))

			file, header, err := r.FormFile("file")
			require.NoError(t, err)
			defer file.Close()
			require.Equal(t, "voice.wav", header.Filename)

			w.Header().Set("Content-Type", "application/json")
			require.NoError(t, json.NewEncoder(w).Encode(map[string]string{
				"text": "transcribed text",
			}))
		}))
		defer openAIServer.Close()

		_, err = ts.Store.UpsertInstanceSetting(ctx, &storepb.InstanceSetting{
			Key: storepb.InstanceSettingKey_AI,
			Value: &storepb.InstanceSetting_AiSetting{
				AiSetting: &storepb.InstanceAISetting{
					Providers: []*storepb.AIProviderConfig{
						{
							Id:       "openai-main",
							Title:    "OpenAI",
							Type:     storepb.AIProviderType_OPENAI,
							Endpoint: openAIServer.URL,
							ApiKey:   "sk-test",
						},
					},
					Transcription: &storepb.TranscriptionConfig{
						ProviderId: "openai-main",
						Model:      "whisper-1",
						Language:   "fr",
						Prompt:     "names: Alice",
					},
				},
			},
		})
		require.NoError(t, err)

		resp, err := ts.Service.Transcribe(userCtx, &apipb.TranscribeRequest{
			Audio: &apipb.TranscriptionAudio{
				Source:      &apipb.TranscriptionAudio_Content{Content: []byte("RIFF")},
				Filename:    "voice.wav",
				ContentType: "audio/wav",
			},
		})
		require.NoError(t, err)
		require.Equal(t, "transcribed text", resp.Text)
	})

	t.Run("DeepSeek sends only the recording to its ASR endpoint", func(t *testing.T) {
		ts := NewTestService(t)
		defer ts.Cleanup()
		user, err := ts.CreateRegularUser(ctx, "speaker")
		require.NoError(t, err)
		upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			assert.Equal(t, http.MethodPost, r.Method)
			assert.Equal(t, "/v1/tools/asr", r.URL.Path)
			assert.Equal(t, "Bearer test-key", r.Header.Get("Authorization"))
			file, header, err := r.FormFile("file")
			if !assert.NoError(t, err) {
				return
			}
			defer file.Close()
			assert.Empty(t, r.MultipartForm.Value)
			assert.Equal(t, "audio.ogg", header.Filename)
			data, err := io.ReadAll(file)
			assert.NoError(t, err)
			assert.Equal(t, "OggS", string(data))
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"text":"你好","duration_ms":900}`)
		}))
		defer upstream.Close()
		_, err = ts.Store.UpsertInstanceSetting(ctx, &storepb.InstanceSetting{
			Key: storepb.InstanceSettingKey_AI,
			Value: &storepb.InstanceSetting_AiSetting{AiSetting: &storepb.InstanceAISetting{
				Providers:     []*storepb.AIProviderConfig{{Id: "deepseek", Type: storepb.AIProviderType_DEEPSEEK, Endpoint: upstream.URL + "/v1/", ApiKey: "test-key"}},
				Transcription: &storepb.TranscriptionConfig{ProviderId: "deepseek", Model: "asr"},
			}},
		})
		require.NoError(t, err)
		resp, err := ts.Service.Transcribe(ts.CreateUserContext(ctx, user.ID), &apipb.TranscribeRequest{
			Audio: &apipb.TranscriptionAudio{Source: &apipb.TranscriptionAudio_Content{Content: []byte("OggS")}, ContentType: "audio/ogg; codecs=opus"},
		})
		require.NoError(t, err)
		require.Equal(t, "你好", resp.Text)
	})

	t.Run("detects the audio type when none is given", func(t *testing.T) {
		ts := NewTestService(t)
		defer ts.Cleanup()
		user, err := ts.CreateRegularUser(ctx, "untyped")
		require.NoError(t, err)
		upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			_, header, err := r.FormFile("file")
			if !assert.NoError(t, err) {
				return
			}
			w.Header().Set("Content-Type", "application/json")
			assert.NoError(t, json.NewEncoder(w).Encode(map[string]string{"text": header.Header.Get("Content-Type")}))
		}))
		defer upstream.Close()
		_, err = ts.Store.UpsertInstanceSetting(ctx, &storepb.InstanceSetting{
			Key: storepb.InstanceSettingKey_AI,
			Value: &storepb.InstanceSetting_AiSetting{AiSetting: &storepb.InstanceAISetting{
				Providers:     []*storepb.AIProviderConfig{{Id: "openai", Type: storepb.AIProviderType_OPENAI, Endpoint: upstream.URL, ApiKey: "test-key"}},
				Transcription: &storepb.TranscriptionConfig{ProviderId: "openai", Model: "whisper-1"},
			}},
		})
		require.NoError(t, err)

		for want, content := range map[string]string{
			"audio/wav":  "RIFF\x24\x00\x00\x00WAVEfmt ",
			"audio/ogg":  "OggS\x00\x02",
			"audio/mpeg": "ID3\x03\x00",
		} {
			resp, err := ts.Service.Transcribe(ts.CreateUserContext(ctx, user.ID), &apipb.TranscribeRequest{
				Audio: &apipb.TranscriptionAudio{Source: &apipb.TranscriptionAudio_Content{Content: []byte(content)}},
			})
			require.NoError(t, err, want)
			require.Equal(t, want, resp.Text)
		}
	})

	t.Run("returns provider error without rewriting it", func(t *testing.T) {
		ts := NewTestService(t)
		defer ts.Cleanup()

		user, err := ts.CreateRegularUser(ctx, "notfound-user")
		require.NoError(t, err)
		userCtx := ts.CreateUserContext(ctx, user.ID)

		openAIServer := httptest.NewServer(http.NotFoundHandler())
		defer openAIServer.Close()

		_, err = ts.Store.UpsertInstanceSetting(ctx, &storepb.InstanceSetting{
			Key: storepb.InstanceSettingKey_AI,
			Value: &storepb.InstanceSetting_AiSetting{
				AiSetting: &storepb.InstanceAISetting{
					Providers: []*storepb.AIProviderConfig{
						{
							Id:       "openai-main",
							Title:    "OpenAI",
							Type:     storepb.AIProviderType_OPENAI,
							Endpoint: openAIServer.URL,
							ApiKey:   "sk-test",
						},
					},
					Transcription: &storepb.TranscriptionConfig{
						ProviderId: "openai-main",
						Model:      "gpt-transcribe",
					},
				},
			},
		})
		require.NoError(t, err)

		_, err = ts.Service.Transcribe(userCtx, &apipb.TranscribeRequest{
			Audio: &apipb.TranscriptionAudio{
				Source:      &apipb.TranscriptionAudio_Content{Content: []byte("RIFF")},
				Filename:    "voice.wav",
				ContentType: "audio/wav",
			},
		})
		require.Error(t, err)
		require.Contains(t, err.Error(), "failed to transcribe audio")
	})

	t.Run("transcribes audio file with Gemini provider", func(t *testing.T) {
		ts := NewTestService(t)
		defer ts.Cleanup()

		user, err := ts.CreateRegularUser(ctx, "gemini-user")
		require.NoError(t, err)
		userCtx := ts.CreateUserContext(ctx, user.ID)

		geminiServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			require.Equal(t, "/v1beta/models/gemini-2.5-flash:generateContent", r.URL.Path)
			require.Equal(t, "gemini-key", r.Header.Get("x-goog-api-key"))
			w.Header().Set("Content-Type", "application/json")
			require.NoError(t, json.NewEncoder(w).Encode(map[string]any{
				"candidates": []map[string]any{
					{
						"finishReason": "STOP",
						"content": map[string]any{
							"parts": []map[string]string{{"text": "gemini transcript"}},
						},
					},
				},
			}))
		}))
		defer geminiServer.Close()

		_, err = ts.Store.UpsertInstanceSetting(ctx, &storepb.InstanceSetting{
			Key: storepb.InstanceSettingKey_AI,
			Value: &storepb.InstanceSetting_AiSetting{
				AiSetting: &storepb.InstanceAISetting{
					Providers: []*storepb.AIProviderConfig{
						{
							Id:       "gemini-main",
							Title:    "Gemini",
							Type:     storepb.AIProviderType_GEMINI,
							Endpoint: geminiServer.URL + "/v1beta",
							ApiKey:   "gemini-key",
						},
					},
					Transcription: &storepb.TranscriptionConfig{
						ProviderId: "gemini-main",
						Model:      "gemini-2.5-flash",
					},
				},
			},
		})
		require.NoError(t, err)

		resp, err := ts.Service.Transcribe(userCtx, &apipb.TranscribeRequest{
			Audio: &apipb.TranscriptionAudio{
				Source:      &apipb.TranscriptionAudio_Content{Content: []byte("mp3 bytes")},
				Filename:    "voice.mp3",
				ContentType: "audio/mp3",
			},
		})
		require.NoError(t, err)
		require.Equal(t, "gemini transcript", resp.Text)
	})

	t.Run("rejects audio the Gemini provider cannot take as InvalidArgument", func(t *testing.T) {
		ts := NewTestService(t)
		defer ts.Cleanup()

		user, err := ts.CreateRegularUser(ctx, "gemini-unsupported")
		require.NoError(t, err)
		userCtx := ts.CreateUserContext(ctx, user.ID)

		geminiServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			t.Error("Gemini must not be called for audio it cannot take")
			w.WriteHeader(http.StatusInternalServerError)
		}))
		defer geminiServer.Close()

		_, err = ts.Store.UpsertInstanceSetting(ctx, &storepb.InstanceSetting{
			Key: storepb.InstanceSettingKey_AI,
			Value: &storepb.InstanceSetting_AiSetting{
				AiSetting: &storepb.InstanceAISetting{
					Providers: []*storepb.AIProviderConfig{
						{
							Id:       "gemini-main",
							Title:    "Gemini",
							Type:     storepb.AIProviderType_GEMINI,
							Endpoint: geminiServer.URL + "/v1beta",
							ApiKey:   "gemini-key",
						},
					},
					Transcription: &storepb.TranscriptionConfig{
						ProviderId: "gemini-main",
						Model:      "gemini-2.5-flash",
					},
				},
			},
		})
		require.NoError(t, err)

		for _, audio := range []*apipb.TranscriptionAudio{
			// Accepted by the API (OpenAI's format list), not by Gemini.
			{Source: &apipb.TranscriptionAudio_Content{Content: []byte("m4a bytes")}, Filename: "memo.m4a", ContentType: "audio/x-m4a"},
			{Source: &apipb.TranscriptionAudio_Content{Content: []byte("mp4 bytes")}, Filename: "recording.mp4", ContentType: "audio/mp4"},
			// Within the API's 25 MiB limit, over Gemini's inline limit.
			{Source: &apipb.TranscriptionAudio_Content{Content: make([]byte, 15<<20)}, Filename: "long.wav", ContentType: "audio/wav"},
		} {
			_, err := ts.Service.Transcribe(userCtx, &apipb.TranscribeRequest{Audio: audio})
			require.Error(t, err, audio.Filename)
			require.Equal(t, codes.InvalidArgument, status.Code(err), "%s: %v", audio.Filename, err)
		}
	})

	t.Run("treats a setting stored without a model as not configured", func(t *testing.T) {
		ts := NewTestService(t)
		defer ts.Cleanup()

		user, err := ts.CreateRegularUser(ctx, "bob")
		require.NoError(t, err)
		userCtx := ts.CreateUserContext(ctx, user.ID)

		openAIServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			t.Error("no model is guessed, so the provider must not be called")
			w.WriteHeader(http.StatusInternalServerError)
		}))
		defer openAIServer.Close()

		_, err = ts.Store.UpsertInstanceSetting(ctx, &storepb.InstanceSetting{
			Key: storepb.InstanceSettingKey_AI,
			Value: &storepb.InstanceSetting_AiSetting{
				AiSetting: &storepb.InstanceAISetting{
					Providers: []*storepb.AIProviderConfig{
						{
							Id:       "openai-main",
							Title:    "OpenAI",
							Type:     storepb.AIProviderType_OPENAI,
							Endpoint: openAIServer.URL,
							ApiKey:   "sk-test",
						},
					},
					Transcription: &storepb.TranscriptionConfig{
						ProviderId: "openai-main",
					},
				},
			},
		})
		require.NoError(t, err)

		_, err = ts.Service.Transcribe(userCtx, &apipb.TranscribeRequest{
			Audio: &apipb.TranscriptionAudio{
				Source:      &apipb.TranscriptionAudio_Content{Content: []byte("RIFF")},
				Filename:    "voice.wav",
				ContentType: "audio/wav",
			},
		})
		require.Equal(t, codes.FailedPrecondition, status.Code(err))
		require.Contains(t, err.Error(), "transcription is not configured")

		// The same holds for every reader of the setting, including the availability flags.
		profile, err := ts.Service.GetInstanceProfile(userCtx, &apipb.GetInstanceProfileRequest{})
		require.NoError(t, err)
		require.False(t, profile.GetAiFeatures().GetTranscription())
	})

	t.Run("rejects non-audio content before provider call", func(t *testing.T) {
		ts := NewTestService(t)
		defer ts.Cleanup()

		user, err := ts.CreateRegularUser(ctx, "charlie")
		require.NoError(t, err)
		userCtx := ts.CreateUserContext(ctx, user.ID)

		_, err = ts.Service.Transcribe(userCtx, &apipb.TranscribeRequest{
			Audio: &apipb.TranscriptionAudio{
				Source:      &apipb.TranscriptionAudio_Content{Content: []byte("not audio")},
				Filename:    "notes.txt",
				ContentType: "text/plain",
			},
		})
		require.Error(t, err)
		require.Contains(t, err.Error(), "not supported")
	})

	t.Run("returns FailedPrecondition when transcription is not configured", func(t *testing.T) {
		ts := NewTestService(t)
		defer ts.Cleanup()

		user, err := ts.CreateRegularUser(ctx, "alice-empty")
		require.NoError(t, err)
		userCtx := ts.CreateUserContext(ctx, user.ID)

		_, err = ts.Service.Transcribe(userCtx, &apipb.TranscribeRequest{
			Audio: &apipb.TranscriptionAudio{
				Source:      &apipb.TranscriptionAudio_Content{Content: []byte("RIFF")},
				Filename:    "voice.wav",
				ContentType: "audio/wav",
			},
		})
		require.Error(t, err)
		require.Contains(t, err.Error(), "transcription is not configured")
	})

	t.Run("limits the filename to 255 characters", func(t *testing.T) {
		ts := NewTestService(t)
		defer ts.Cleanup()
		user, err := ts.CreateRegularUser(ctx, "longname")
		require.NoError(t, err)
		transcribe := func(filename string) error {
			_, err := ts.Service.Transcribe(ts.CreateUserContext(ctx, user.ID), &apipb.TranscribeRequest{
				Audio: &apipb.TranscriptionAudio{
					Source:      &apipb.TranscriptionAudio_Content{Content: []byte("RIFF")},
					Filename:    filename,
					ContentType: "audio/wav",
				},
			})
			return err
		}

		require.ErrorContains(t, transcribe(strings.Repeat("会", 251)+".wav"), "transcription is not configured")
		require.ErrorContains(t, transcribe(strings.Repeat("会", 252)+".wav"), "filename is too long")
	})
}

// The provider catalog and a provider's model list describe the instance's AI
// connections, so they are the administrator's alone.
func TestAIProviderCatalogRequiresAdmin(t *testing.T) {
	ctx := context.Background()
	ts := NewTestService(t)
	defer ts.Cleanup()

	user, err := ts.CreateRegularUser(ctx, "alice")
	require.NoError(t, err)
	userCtx := ts.CreateUserContext(ctx, user.ID)

	// A stored provider, so a refusal is about the caller and not a missing provider.
	_, err = ts.Store.UpsertInstanceSetting(ctx, &storepb.InstanceSetting{
		Key: storepb.InstanceSettingKey_AI,
		Value: &storepb.InstanceSetting_AiSetting{AiSetting: &storepb.InstanceAISetting{
			Providers: []*storepb.AIProviderConfig{{Id: "openai-main", Title: "OpenAI", Type: storepb.AIProviderType_OPENAI, ApiKey: "sk-test"}},
		}},
	})
	require.NoError(t, err)

	for name, callerCtx := range map[string]context.Context{"anonymous": ctx, "regular user": userCtx} {
		want := codes.PermissionDenied
		if callerCtx == ctx {
			want = codes.Unauthenticated
		}
		_, err = ts.Service.ListAIProviderTypes(callerCtx, &apipb.ListAIProviderTypesRequest{})
		require.Equal(t, want, status.Code(err), name)
		_, err = ts.Service.ListAIProviderModels(callerCtx, &apipb.ListAIProviderModelsRequest{ProviderId: "openai-main"})
		require.Equal(t, want, status.Code(err), name)
	}
}
