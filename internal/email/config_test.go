package email

import (
	"net"
	"strconv"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestConfigValidation(t *testing.T) {
	tests := []struct {
		name    string
		config  *Config
		wantErr bool
	}{
		{
			name: "valid config",
			config: &Config{
				SMTPHost:     "smtp.gmail.com",
				SMTPPort:     587,
				SMTPUsername: "user@example.com",
				SMTPPassword: "password",
				FromEmail:    "noreply@example.com",
				FromName:     "Memos",
			},
			wantErr: false,
		},
		{
			name: "missing host",
			config: &Config{
				SMTPPort:     587,
				SMTPUsername: "user@example.com",
				SMTPPassword: "password",
				FromEmail:    "noreply@example.com",
			},
			wantErr: true,
		},
		{
			name: "invalid port",
			config: &Config{
				SMTPHost:     "smtp.gmail.com",
				SMTPPort:     0,
				SMTPUsername: "user@example.com",
				SMTPPassword: "password",
				FromEmail:    "noreply@example.com",
			},
			wantErr: true,
		},
		{
			name: "missing from email",
			config: &Config{
				SMTPHost:     "smtp.gmail.com",
				SMTPPort:     587,
				SMTPUsername: "user@example.com",
				SMTPPassword: "password",
			},
			wantErr: true,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			err := tt.config.Validate()
			if tt.wantErr {
				assert.Error(t, err)
			} else {
				assert.NoError(t, err)
			}
		})
	}
}

func TestConfigGetServerAddress(t *testing.T) {
	tests := []struct {
		name     string
		host     string
		port     int
		expected string
		dialHost string
	}{
		{name: "hostname", host: "smtp.gmail.com", port: 587, expected: "smtp.gmail.com:587", dialHost: "smtp.gmail.com"},
		{name: "ipv4", host: "127.0.0.1", port: 25, expected: "127.0.0.1:25", dialHost: "127.0.0.1"},
		{name: "ipv6 loopback", host: "::1", port: 587, expected: "[::1]:587", dialHost: "::1"},
		{name: "ipv6 address", host: "2001:db8::1", port: 465, expected: "[2001:db8::1]:465", dialHost: "2001:db8::1"},
		{name: "bracketed ipv6", host: "[::1]", port: 587, expected: "[::1]:587", dialHost: "::1"},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			config := &Config{
				SMTPHost: tt.host,
				SMTPPort: tt.port,
			}
			got := config.GetServerAddress()
			assert.Equal(t, tt.expected, got)

			host, port, err := net.SplitHostPort(got)
			require.NoError(t, err)
			assert.Equal(t, tt.dialHost, host)
			assert.Equal(t, strconv.Itoa(tt.port), port)
		})
	}
}
