package notify

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// fakeFirebase is a token endpoint and an FCM endpoint in one test server.
type fakeFirebase struct {
	srv    *httptest.Server
	auth   string
	body   map[string]any
	status int
	reply  string
}

func newFakeFirebase(t *testing.T) *fakeFirebase {
	t.Helper()
	f := &fakeFirebase{status: http.StatusOK, reply: `{"name":"projects/kitty-test/messages/1"}`}
	f.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/token":
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"access_token":"fcm-access","token_type":"Bearer","expires_in":3600}`)
		case r.URL.Path == "/v1/projects/kitty-test/messages:send":
			f.auth = r.Header.Get("Authorization")
			_ = json.NewDecoder(r.Body).Decode(&f.body)
			w.WriteHeader(f.status)
			_, _ = io.WriteString(w, f.reply)
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(f.srv.Close)
	return f
}

// serviceAccount is a Firebase service-account key whose token endpoint is the fake.
func (f *fakeFirebase) serviceAccount(t *testing.T) []byte {
	t.Helper()
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	der, _ := x509.MarshalPKCS8PrivateKey(key)
	b, _ := json.Marshal(map[string]string{
		"type": "service_account", "project_id": "kitty-test", "private_key_id": "k1",
		"private_key":  string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der})),
		"client_email": "pulse@kitty-test.iam.gserviceaccount.com", "token_uri": f.srv.URL + "/token",
	})
	return b
}

func (f *fakeFirebase) pusher(t *testing.T) Pusher {
	t.Helper()
	p, err := NewFCM(f.serviceAccount(t), f.srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	return p
}

var msg = Message{ID: "n1", Title: "Flat 4B", Body: "Sam added Groceries · your share R 150,00", Link: "kitty://groups/g1"}

func TestFCM_SendsMessageWithBearerToken(t *testing.T) {
	f := newFakeFirebase(t)

	res, err := f.pusher(t).Push(context.Background(), "phone-token", msg)

	if err != nil || res != PushSent {
		t.Fatalf("res=%v err=%v", res, err)
	}
	if f.auth != "Bearer fcm-access" {
		t.Fatalf("auth = %q", f.auth)
	}
	m := f.body["message"].(map[string]any)
	d := m["data"].(map[string]any)
	if m["token"] != "phone-token" || d["kitty_id"] != "n1" || d["kitty_title"] != "Flat 4B" || !strings.Contains(d["kitty_body"].(string), "Groceries") ||
		d["kitty_link"] != "kitty://groups/g1" || m["android"].(map[string]any)["priority"] != "HIGH" {
		t.Fatalf("body = %v", f.body)
	}
}

// Android shows a notification block by itself, whoever is signed in, and expo-notifications (the app up to 0.1.1) shows
// or opens these data keys.
func TestFCM_OnlyKittysOwnAppCanShowIt(t *testing.T) {
	f := newFakeFirebase(t)

	if _, err := f.pusher(t).Push(context.Background(), "abc", msg); err != nil {
		t.Fatal(err)
	}

	m := f.body["message"].(map[string]any)
	if _, ok := m["notification"]; ok {
		t.Fatalf("has a notification block: %v", m)
	}
	if _, ok := m["android"].(map[string]any)["notification"]; ok {
		t.Fatalf("has an Android notification block: %v", m)
	}
	d := m["data"].(map[string]any)
	for key, value := range d {
		if !strings.HasPrefix(key, "kitty_") {
			t.Errorf("data key %q isn't Kitty's own", key)
		}
		if value == "abc" {
			t.Errorf("data key %q holds the token", key)
		}
	}
	// SHA-256("abc"), FIPS 180-2's own example.
	if d["kitty_binding"] != "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad" {
		t.Errorf("kitty_binding = %v", d["kitty_binding"])
	}
}

func TestFCM_UnregisteredIsDeadToken(t *testing.T) {
	f := newFakeFirebase(t)
	f.status = http.StatusNotFound
	f.reply = `{"error":{"code":404,"status":"NOT_FOUND","details":[{"@type":"type.googleapis.com/google.firebase.fcm.v1.FcmError","errorCode":"UNREGISTERED"}]}}`

	res, err := f.pusher(t).Push(context.Background(), "old-token", msg)

	if res != PushDeadToken {
		t.Fatalf("res=%v err=%v", res, err)
	}
}

func TestFCM_InvalidTokenIsDeadToken(t *testing.T) {
	f := newFakeFirebase(t)
	f.status = http.StatusBadRequest
	f.reply = `{"error":{"code":400,"message":"The registration token is not a valid FCM registration token","status":"INVALID_ARGUMENT","details":[{"@type":"type.googleapis.com/google.firebase.fcm.v1.FcmError","errorCode":"INVALID_ARGUMENT"}]}}`

	if res, _ := f.pusher(t).Push(context.Background(), "garbage", msg); res != PushDeadToken {
		t.Fatalf("res=%v", res)
	}
}

// A bad message, a wrong project or a deleted Firebase project would otherwise forget every phone pulse tries.
func TestFCM_OtherRejectionsKeepTheToken(t *testing.T) {
	for name, c := range map[string]struct {
		status int
		reply  string
	}{
		"bad payload":   {http.StatusBadRequest, `{"error":{"code":400,"message":"Invalid value at 'message.data[0].value'","status":"INVALID_ARGUMENT","details":[{"errorCode":"INVALID_ARGUMENT"}]}}`},
		"wrong project": {http.StatusNotFound, `{"error":{"code":404,"message":"Requested entity was not found.","status":"NOT_FOUND"}}`},
	} {
		t.Run(name, func(t *testing.T) {
			f := newFakeFirebase(t)
			f.status, f.reply = c.status, c.reply
			if res, _ := f.pusher(t).Push(context.Background(), "phone-token", msg); res != PushFailed {
				t.Fatalf("res=%v, want PushFailed", res)
			}
		})
	}
}

func TestFCM_ServerErrorIsRetry(t *testing.T) {
	f := newFakeFirebase(t)
	f.status = http.StatusServiceUnavailable
	f.reply = `{"error":{"code":503,"status":"UNAVAILABLE"}}`

	res, err := f.pusher(t).Push(context.Background(), "phone-token", msg)

	if res != PushRetry || err == nil {
		t.Fatalf("res=%v err=%v", res, err)
	}
}
