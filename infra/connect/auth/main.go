package main

import (
	"crypto/subtle"
	"log"
	"net/http"
	"net/mail"
	"net/url"
	"os"

	"github.com/fcakyon/pbauth"
	"github.com/fcakyon/pbauth/oauth"
	"github.com/pocketbase/dbx"
	"github.com/pocketbase/pocketbase"
	"github.com/pocketbase/pocketbase/core"
	"github.com/pocketbase/pocketbase/tools/mailer"
)

func connectConfig(issuer string) oauth.Config {
	clients := map[string]oauth.ClientMetadata{}
	for id, name := range map[string]string{"akyon-cli": "Command line", "akyon-desktop": "Desktop", "akyon-web": "Web", "akyon-mobile": "Mobile"} {
		client := oauth.ClientMetadata{
			ClientID: id, ClientName: "AlCode Connect " + name, GrantTypes: []string{oauth.GrantTypeDeviceCode, "refresh_token"},
			Scope: "openid email profile", TokenEndpointAuthMethod: "none",
		}
		if id == "akyon-cli" {
			client.GrantTypes = append(client.GrantTypes, "authorization_code")
			client.RedirectURIs = []string{"http://127.0.0.1:34338/callback"}
		}
		clients[id] = client
	}
	dcr := false
	return oauth.Config{
		PublicURL: issuer, ResourcePath: "/connect", ResourceName: "AlCode Connect", DeviceVerificationPath: "/activate",
		Auth:      pbauth.Config{AllowedProviders: []string{"google", "apple", "github", "huggingface"}, ExposeMethodsRoute: true, EmailAuth: pbauth.EmailAuthFromEnv()},
		EnableDCR: &dcr, EnableUserInfo: true, PredefinedClients: clients,
		Scopes: []oauth.Scope{{Name: "openid", Title: "Identify your account", Default: true}, {Name: "email", Title: "Read your verified email"}, {Name: "profile", Title: "Read your display name"}},
	}
}

func register(app core.App, cfg oauth.Config, internalKey string) {
	pbauth.RegisterMigrations()
	oauth.RegisterMigrations()
	pbauth.Register(app, cfg.Auth)
	oauth.Register(app, cfg)
	// Persist deletion in the user transaction. The relay acknowledges it only after
	// recording the request in its own PostgreSQL queue.
	core.AppMigrations.Register(func(tx core.App) error {
		_, err := tx.DB().NewQuery(`CREATE TABLE connect_deletions (id TEXT PRIMARY KEY, email TEXT NOT NULL);
CREATE TRIGGER connect_user_deleted AFTER DELETE ON users BEGIN
 INSERT INTO connect_deletions(id, email) VALUES (OLD.id, CASE WHEN OLD.verified THEN OLD.email ELSE '' END);
END`).Execute()
		return err
	}, nil, "202612210001_connect_deletions.go")
	app.OnServe().BindFunc(func(se *core.ServeEvent) error {
		se.App.Settings().TrustedProxy = core.TrustedProxyConfig{Headers: []string{"X-Real-IP"}}
		r := se.Router.Group("/internal").BindFunc(func(e *core.RequestEvent) error {
			if internalKey == "" || subtle.ConstantTimeCompare([]byte(e.Request.Header.Get("X-Connect-Key")), []byte(internalKey)) != 1 {
				return e.ForbiddenError("", nil)
			}
			e.Response.Header().Set("Cache-Control", "no-store")
			return e.Next()
		})
		r.GET("/users/{id}", func(e *core.RequestEvent) error {
			user, err := e.App.FindRecordById("users", e.Request.PathValue("id"))
			if err != nil || !user.Verified() {
				return e.NotFoundError("", nil)
			}
			return e.JSON(http.StatusOK, map[string]string{"email": user.Email()})
		})
		r.GET("/deletions", func(e *core.RequestEvent) error {
			rows := []struct {
				ID    string `db:"id" json:"id"`
				Email string `db:"email" json:"email"`
			}{}
			if err := e.App.DB().Select("id", "email").From("connect_deletions").Limit(100).All(&rows); err != nil {
				return err
			}
			return e.JSON(http.StatusOK, rows)
		})
		r.DELETE("/deletions/{id}", func(e *core.RequestEvent) error {
			if _, err := e.App.DB().Delete("connect_deletions", dbx.HashExp{"id": e.Request.PathValue("id")}).Execute(); err != nil {
				return err
			}
			return e.NoContent(http.StatusNoContent)
		})
		r.POST("/notice", func(e *core.RequestEvent) error {
			var body struct {
				Email string `json:"email"`
			}
			if err := e.BindBody(&body); err != nil {
				return err
			}
			addr, err := mail.ParseAddress(body.Email)
			if err != nil {
				return e.BadRequestError("", err)
			}
			meta := e.App.Settings().Meta
			err = e.App.NewMailClient().Send(&mailer.Message{
				From: mail.Address{Name: meta.SenderName, Address: meta.SenderAddress}, To: []mail.Address{*addr},
				Subject: "Your AlCode Connect account was deleted",
				Text:    "We deleted your account, linked environments and notification registrations. Your local threads and files remain on your devices. Contact support@akyonlabs.com if you did not request this.",
			})
			if err != nil {
				return e.InternalServerError("Could not send deletion notice.", nil)
			}
			return e.NoContent(http.StatusNoContent)
		})
		return se.Next()
	})
}

func main() {
	app := pocketbase.New()
	if user := os.Getenv("SES_SMTP_USERNAME"); user != "" {
		smtp := url.URL{Scheme: "smtp", Host: "email-smtp.eu-north-1.amazonaws.com:2587", User: url.UserPassword(user, os.Getenv("SES_SMTP_PASSWORD"))}
		if err := os.Setenv("SMTP_URL", smtp.String()); err != nil {
			log.Fatal(err)
		}
	}
	register(app, connectConfig(os.Getenv("PUBLIC_URL")), os.Getenv("CONNECT_INTERNAL_KEY"))
	if err := app.Start(); err != nil {
		log.Fatal(err)
	}
}
