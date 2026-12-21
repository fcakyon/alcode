package main

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"github.com/fcakyon/pbauth/oauth"
	"github.com/pocketbase/pocketbase/apis"
	"github.com/pocketbase/pocketbase/core"
)

func TestConnect(t *testing.T) {
	const issuer = "https://connect.akyonlabs.com"
	const key = "test-only"
	t.Setenv("HF_CLIENT_ID", "hf-id")
	t.Setenv("HF_CLIENT_SECRET", "hf-secret")
	t.Setenv("PBAUTH_EMAIL_AUTH", "true")
	t.Setenv("PBAUTH_OTP_LOGIN", "true")
	app := core.NewBaseApp(core.BaseAppConfig{DataDir: t.TempDir()})
	err := app.Bootstrap()
	if err != nil {
		t.Fatal(err)
	}
	defer app.ClearBootstrap()
	cfg := connectConfig(issuer)
	register(app, cfg, key)
	if err := app.RunAllMigrations(); err != nil {
		t.Fatal(err)
	}
	router, err := apis.NewRouter(app)
	if err != nil {
		t.Fatal(err)
	}
	if err := app.OnServe().Trigger(&core.ServeEvent{App: app, Router: router}); err != nil {
		t.Fatal(err)
	}
	mux, err := router.BuildMux()
	if err != nil {
		t.Fatal(err)
	}
	users, err := app.FindCollectionByNameOrId("users")
	if err != nil {
		t.Fatal(err)
	}
	user := core.NewRecord(users)
	user.SetEmail("connect@example.test")
	user.SetPassword("test-password")
	user.SetVerified(true)
	if err := app.Save(user); err != nil {
		t.Fatal(err)
	}
	session, err := user.NewAuthToken()
	if err != nil {
		t.Fatal(err)
	}
	request := func(method, path, token, body string, status int) map[string]any {
		t.Helper()
		r := httptest.NewRequest(method, path, strings.NewReader(body))
		if token == key {
			r.Header.Set("X-Connect-Key", key)
		} else if token != "" {
			r.Header.Set("Authorization", "Bearer "+token)
		}
		r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		if strings.HasPrefix(body, "{") {
			r.Header.Set("Content-Type", "application/json")
		}
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, r)
		if rec.Code != status {
			t.Fatalf("%s status %d want %d", path, rec.Code, status)
		}
		data := map[string]any{}
		if rec.Body.Len() > 0 && rec.Body.Bytes()[0] == '{' {
			if err := json.Unmarshal(rec.Body.Bytes(), &data); err != nil {
				t.Fatal(err)
			}
		}
		return data
	}
	methods := request("GET", "/api/auth/methods", "", "", 200)
	if methods["providers"].(map[string]any)["huggingface"] != true {
		t.Fatal("Hugging Face sign-in missing from configured methods")
	}
	request("GET", "/internal/users/"+user.Id, session, "", 403)
	if request("GET", "/internal/users/"+user.Id, key, "", 200)["email"] != user.Email() {
		t.Fatal("missing verified email")
	}
	request("POST", "/oauth/device_authorization", "", "client_id=unknown", 400)
	for _, client := range []string{"akyon-cli", "akyon-web", "akyon-desktop", "akyon-mobile"} {
		form := url.Values{"client_id": {client}, "scope": {"openid profile email offline_access"}}
		if client == "akyon-cli" {
			form.Set("label", "work-mac")
		}
		device := request("POST", "/oauth/device_authorization", "", form.Encode(), 200)
		code := device["user_code"].(string)
		preview := request("POST", "/oauth/device/consent", session, `{"user_code":"`+code+`"}`, 200)
		body := map[string]any{"decision": "approve", "user_code": code, "expected_user_id": user.Id, "request_id": preview["request_id"]}
		if client == "akyon-cli" {
			if preview["label"] != "work-mac" {
				t.Fatalf("preview label %v want work-mac", preview["label"])
			}
			body["label"] = "office-laptop"
		}
		decision, _ := json.Marshal(body)
		request("POST", "/oauth/device/consent", session, string(decision), 200)
		form.Del("scope")
		form.Del("label")
		form.Set("device_code", device["device_code"].(string))
		form.Set("grant_type", oauth.GrantTypeDeviceCode)
		grant := request("POST", "/oauth/token", "", form.Encode(), 200)
		info := request("GET", "/oauth/userinfo", grant["access_token"].(string), "", 200)
		if info["client_id"] != client || info["sub"] != user.Id || info["resource"] != issuer+"/connect" || info["email_verified"] != true {
			t.Fatal("unexpected account claims")
		}
		if client == "akyon-cli" {
			grants, _ := request("GET", "/oauth/grants", session, "", 200)["grants"].([]any)
			if len(grants) != 1 || grants[0].(map[string]any)["label"] != "office-laptop" {
				t.Fatalf("unexpected grants before rename: %#v", grants)
			}
			grantID := grants[0].(map[string]any)["id"].(string)
			if got := request("PATCH", "/oauth/grants/"+grantID, session, `{"label":"akyon-server"}`, 200)["label"]; got != "akyon-server" {
				t.Fatalf("renamed label %v want akyon-server", got)
			}
			afterGrants, _ := request("GET", "/oauth/grants", session, "", 200)["grants"].([]any)
			if len(afterGrants) != 1 || afterGrants[0].(map[string]any)["label"] != "akyon-server" {
				t.Fatalf("unexpected grants after rename: %#v", afterGrants)
			}
		}
		request("POST", "/oauth/revoke", "", "token="+grant["refresh_token"].(string), 200)
		request("GET", "/oauth/userinfo", grant["access_token"].(string), "", 401)
	}
	// The desktop CLI also signs in directly in the browser using a loopback redirect.
	verifier := strings.Repeat("x", 48)
	digest := sha256.Sum256([]byte(verifier))
	const callback = "http://127.0.0.1:34338/callback"
	consent, _ := json.Marshal(map[string]string{
		"client_id": "akyon-cli", "decision": "approve", "expected_user_id": user.Id,
		"redirect_uri": callback, "scope": "openid profile email offline_access",
		"code_challenge": base64.RawURLEncoding.EncodeToString(digest[:]), "code_challenge_method": "S256", "state": "browser-login-test",
	})
	approved := request("POST", "/oauth/consent", session, string(consent), 200)
	redirect, err := url.Parse(approved["redirect_to"].(string))
	if err != nil || redirect.Query().Get("state") != "browser-login-test" || redirect.Query().Get("code") == "" {
		t.Fatal("missing CLI callback")
	}
	grant := request("POST", "/oauth/token", "", url.Values{
		"client_id": {"akyon-cli"}, "grant_type": {"authorization_code"}, "code": {redirect.Query().Get("code")},
		"redirect_uri": {callback}, "code_verifier": {verifier},
	}.Encode(), 200)
	if grant["refresh_token"] == nil {
		t.Fatal("missing CLI refresh token")
	}
	if err := app.Delete(user); err != nil {
		t.Fatal(err)
	}
	request("GET", "/oauth/userinfo", grant["access_token"].(string), "", 401)
	var count int
	if err := app.DB().Select("count(*)").From("connect_deletions").Row(&count); err != nil || count != 1 {
		t.Fatal("missing deletion", err)
	}
	request("DELETE", "/internal/deletions/"+user.Id, key, "", 204)
}
