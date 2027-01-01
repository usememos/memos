package email

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"encoding/base64"
	"math/big"
	"net"
	"net/smtp"
	"net/textproto"
	"strings"
	"testing"
	"time"

	"github.com/pkg/errors"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestNewClient(t *testing.T) {
	config := &Config{
		SMTPHost:     "smtp.example.com",
		SMTPPort:     587,
		SMTPUsername: "user@example.com",
		SMTPPassword: "password",
		FromEmail:    "noreply@example.com",
		FromName:     "Test App",
		UseTLS:       true,
	}

	client := NewClient(config)

	assert.NotNil(t, client)
	assert.Equal(t, config, client.config)
}

func TestClientValidateConfig(t *testing.T) {
	tests := []struct {
		name    string
		config  *Config
		wantErr bool
	}{
		{
			name: "valid config",
			config: &Config{
				SMTPHost:  "smtp.example.com",
				SMTPPort:  587,
				FromEmail: "test@example.com",
			},
			wantErr: false,
		},
		{
			name:    "nil config",
			config:  nil,
			wantErr: true,
		},
		{
			name: "invalid config",
			config: &Config{
				SMTPHost: "",
				SMTPPort: 587,
			},
			wantErr: true,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			client := NewClient(tt.config)
			err := client.validateConfig()
			if tt.wantErr {
				assert.Error(t, err)
			} else {
				assert.NoError(t, err)
			}
		})
	}
}

func TestClientSendValidation(t *testing.T) {
	config := &Config{
		SMTPHost:  "smtp.example.com",
		SMTPPort:  587,
		FromEmail: "test@example.com",
	}
	client := NewClient(config)

	tests := []struct {
		name    string
		message *Message
		wantErr bool
	}{
		{
			name: "valid message",
			message: &Message{
				To:      []string{"recipient@example.com"},
				Subject: "Test",
				Body:    "Test body",
			},
			wantErr: false, // Will fail on actual send, but passes validation
		},
		{
			name:    "nil message",
			message: nil,
			wantErr: true,
		},
		{
			name: "invalid message",
			message: &Message{
				To:      []string{},
				Subject: "Test",
				Body:    "Test",
			},
			wantErr: true,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			err := client.Send(tt.message)
			// We expect validation errors for invalid messages
			// For valid messages, we'll get connection errors (which is expected in tests)
			if tt.wantErr {
				assert.Error(t, err)
				// Should fail validation before attempting connection
				assert.NotContains(t, err.Error(), "dial")
			}
			// Note: We don't assert NoError for valid messages because
			// we don't have a real SMTP server in tests
		})
	}
}

func TestClientTLSConfigUnwrapsBracketedIPv6(t *testing.T) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	require.NoError(t, err)
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(1),
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(time.Hour),
		IPAddresses:  []net.IP{net.ParseIP("::1"), net.ParseIP("2001:db8::1")},
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	require.NoError(t, err)
	cert, err := x509.ParseCertificate(der)
	require.NoError(t, err)

	tests := []struct {
		name       string
		host       string
		wantServer string
		verifyCert bool
	}{
		{name: "bracketed ipv6 loopback", host: "[::1]", wantServer: "::1", verifyCert: true},
		{name: "bracketed ipv6 address", host: "[2001:db8::1]", wantServer: "2001:db8::1", verifyCert: true},
		{name: "bare ipv6 loopback", host: "::1", wantServer: "::1", verifyCert: true},
		{name: "ipv4", host: "127.0.0.1", wantServer: "127.0.0.1"},
		{name: "hostname", host: "smtp.example.com", wantServer: "smtp.example.com"},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			client := NewClient(&Config{SMTPHost: tt.host, SMTPPort: 587})
			tlsCfg := client.createTLSConfig()
			assert.Equal(t, tt.wantServer, tlsCfg.ServerName)
			if tt.verifyCert {
				require.NoError(t, cert.VerifyHostname(tlsCfg.ServerName))
			}
		})
	}
}

func TestClientPlainAuthUnwrapsBracketedIPv6(t *testing.T) {
	client := NewClient(&Config{
		SMTPHost:     "[::1]",
		SMTPPort:     25,
		SMTPUsername: "user",
		SMTPPassword: "secret",
	})

	auth := client.createAuth()
	require.NotNil(t, auth)
	protoName, _, err := auth.Start(&smtp.ServerInfo{
		Name: "::1",
		TLS:  false,
		Auth: []string{"PLAIN"},
	})
	require.NoError(t, err)
	assert.Equal(t, "PLAIN", protoName)
}

func TestSendBracketedIPv6LoopbackPlainAuth(t *testing.T) {
	listener, err := net.Listen("tcp6", "[::1]:0")
	if err != nil {
		t.Skipf("IPv6 loopback unavailable: %v", err)
	}
	defer listener.Close()

	type delivery struct {
		body []byte
		err  error
	}
	received := make(chan delivery, 1)
	config := &Config{
		SMTPHost:     "[::1]",
		SMTPPort:     listener.Addr().(*net.TCPAddr).Port,
		SMTPUsername: "user",
		SMTPPassword: "secret",
		FromEmail:    "sender@example.com",
		UseTLS:       false,
		UseSSL:       false,
	}
	go func() {
		body, srvErr := serveMinimalPlainAuthSMTP(listener, config.SMTPUsername, config.SMTPPassword)
		received <- delivery{body: body, err: srvErr}
	}()
	message := &Message{
		To:      []string{"recipient@example.com"},
		Subject: "IPv6 loopback auth",
		Body:    "Hello from bracketed IPv6.",
	}

	require.NoError(t, Send(config, message))
	select {
	case result := <-received:
		require.NoError(t, result.err)
		assert.Contains(t, string(result.body), "Hello from bracketed IPv6.")
	case <-time.After(5 * time.Second):
		t.Fatal("SMTP server did not receive the message")
	}
}

// Relays such as smtp-relay.gmail.com close the connection on "EHLO localhost".
func TestSendGreetsWithAddressLiteral(t *testing.T) {
	tests := []struct {
		network, host, want string
	}{
		{network: "tcp4", host: "127.0.0.1", want: "EHLO [127.0.0.1]"},
		{network: "tcp6", host: "::1", want: "EHLO [IPv6:::1]"},
	}
	for _, tt := range tests {
		t.Run(tt.network, func(t *testing.T) {
			listener, err := net.Listen(tt.network, net.JoinHostPort(tt.host, "0"))
			if err != nil {
				t.Skipf("%s loopback unavailable: %v", tt.network, err)
			}

			greeting := make(chan string, 1)
			go func() {
				defer close(greeting)
				conn, err := listener.Accept()
				if err != nil {
					return
				}
				defer conn.Close()
				tp := textproto.NewConn(conn)
				if err := tp.PrintfLine("220 localhost ESMTP"); err != nil {
					return
				}
				if line, err := tp.ReadLine(); err == nil {
					greeting <- line
				}
			}()

			// The server hangs up after the greeting, so sending fails.
			require.Error(t, Send(&Config{
				SMTPHost:  tt.host,
				SMTPPort:  listener.Addr().(*net.TCPAddr).Port,
				FromEmail: "sender@example.com",
			}, &Message{To: []string{"recipient@example.com"}, Subject: "Greeting", Body: "Hello"}))
			// Ends a pending Accept, so a client that never connected fails the test instead of blocking it.
			require.NoError(t, listener.Close())
			assert.Equal(t, tt.want, <-greeting)
		})
	}
}

func serveMinimalPlainAuthSMTP(listener net.Listener, username, password string) ([]byte, error) {
	conn, err := listener.Accept()
	if err != nil {
		return nil, errors.Wrap(err, "accept SMTP connection")
	}
	defer conn.Close()
	if err := conn.SetDeadline(time.Now().Add(5 * time.Second)); err != nil {
		return nil, errors.Wrap(err, "set SMTP connection deadline")
	}
	tp := textproto.NewConn(conn)
	if err := tp.PrintfLine("220 localhost ESMTP"); err != nil {
		return nil, errors.Wrap(err, "write greeting")
	}
	wantAuth := "AUTH PLAIN " + base64.StdEncoding.EncodeToString([]byte("\x00"+username+"\x00"+password))
	var body []byte
	authed := false
	for {
		line, err := tp.ReadLine()
		if err != nil {
			return nil, errors.Wrap(err, "read command")
		}
		cmd, _, _ := strings.Cut(line, " ")
		switch cmd {
		case "EHLO":
			if err := tp.PrintfLine("250-localhost"); err != nil {
				return nil, errors.Wrap(err, "write EHLO")
			}
			err = tp.PrintfLine("250 AUTH PLAIN")
		case "AUTH":
			if line != wantAuth {
				return nil, errors.Errorf("unexpected AUTH command: %s", line)
			}
			authed = true
			err = tp.PrintfLine("235 2.7.0 Authentication successful")
		case "MAIL":
			if !authed {
				return nil, errors.New("MAIL received before AUTH")
			}
			err = tp.PrintfLine("250 OK")
		case "RCPT":
			err = tp.PrintfLine("250 OK")
		case "DATA":
			if err := tp.PrintfLine("354 Start mail input"); err != nil {
				return nil, errors.Wrap(err, "write DATA")
			}
			body, err = tp.ReadDotBytes()
			if err != nil {
				return nil, errors.Wrap(err, "read body")
			}
			err = tp.PrintfLine("250 Accepted")
		case "QUIT":
			if err := tp.PrintfLine("221 Bye"); err != nil {
				return nil, errors.Wrap(err, "write QUIT")
			}
			return body, nil
		default:
			return nil, errors.Errorf("unexpected SMTP command: %s", line)
		}
		if err != nil {
			return nil, errors.Wrapf(err, "write %s response", cmd)
		}
	}
}
