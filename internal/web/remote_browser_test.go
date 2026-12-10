package web

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"github.com/HonmaMeikodesu/goods_hunter/internal/config"
)

func TestRemoteBrowserTicketAndViewerAccess(t *testing.T) {
	const owner, other = "owner@example.invalid", "other@example.invalid"
	const origin = "https://watch.example.invalid"
	browsers, err := newRemoteBrowsers(map[string]string{owner: "127.0.0.1:19100", other: "127.0.0.1:19101"})
	if err != nil {
		t.Fatal(err)
	}
	for _, account := range []string{owner, other} {
		browsers.targets[account] = http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			fmt.Fprint(w, account)
		})
	}
	s := &server{mobile: config.Mobile{Origin: origin}, browsers: browsers}
	mux := http.NewServeMux()
	s.registerRemoteBrowserRoutes(mux)
	call := func(method, path string, headers map[string]string, cookie *http.Cookie, form url.Values) *httptest.ResponseRecorder {
		t.Helper()
		r := httptest.NewRequest(method, origin+path, strings.NewReader(form.Encode()))
		if form != nil {
			r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		}
		r.Header.Set("Origin", origin)
		for key, value := range headers {
			r.Header.Set(key, value)
		}
		if cookie != nil {
			r.AddCookie(cookie)
		}
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		return w
	}
	t.Cleanup(func() {
		browsers.revoke(owner, "phone", "")
		browsers.revoke(other, "other-phone", "")
	})
	if res := call(http.MethodPost, remoteBrowserPath, nil, nil, nil); res.Code != http.StatusUnauthorized {
		t.Fatalf("anonymous start returned %d", res.Code)
	}
	if _, err := browsers.issue("unconfigured@example.invalid", "phone"); err == nil {
		t.Fatal("unconfigured account received a ticket")
	}
	ticket, err := browsers.issue(owner, "phone")
	if err != nil {
		t.Fatal(err)
	}
	form := url.Values{"ticket": {ticket}}
	connect := call(http.MethodPost, remoteBrowserPath+"/connect", nil, nil, form)
	cookies := connect.Result().Cookies()
	if connect.Code != http.StatusSeeOther || len(cookies) != 1 {
		t.Fatalf("bootstrap returned %d and %d cookies", connect.Code, len(cookies))
	}
	cookie := cookies[0]
	if cookie.Value == ticket || !cookie.HttpOnly || !cookie.Secure || cookie.SameSite != http.SameSiteLaxMode ||
		cookie.Path != remoteViewPath {
		t.Fatal("viewer cookie was not scoped to the remote browser")
	}
	if res := call(http.MethodPost, remoteBrowserPath+"/connect", nil, nil, form); res.Code != http.StatusUnauthorized {
		t.Fatalf("used ticket was accepted with status %d", res.Code)
	}
	view := remoteViewPath + "vnc.html"
	if res := call(http.MethodGet, view, nil, &http.Cookie{Name: remoteCookie, Value: ticket}, nil); res.Code != http.StatusUnauthorized {
		t.Fatalf("bootstrap ticket worked as a viewer cookie, status %d", res.Code)
	}
	if res := call(http.MethodGet, remoteViewPath+"websockify", map[string]string{
		"Upgrade": "websocket", "Origin": "https://other.example.invalid",
	}, cookie, nil); res.Code != http.StatusForbidden {
		t.Fatalf("cross-origin socket returned %d", res.Code)
	}
	if _, err := browsers.issue(other, "other-phone"); err != nil {
		t.Fatal(err)
	}
	browsers.revoke(owner, "another-phone", ticket)
	if res := call(http.MethodGet, view, nil, cookie, nil); res.Code != http.StatusOK || res.Body.String() != owner {
		t.Fatalf("viewer routed away from its owner: status %d", res.Code)
	}
	_, leaseContext := browsers.view(cookie.Value)
	browsers.revoke(owner, "phone", ticket)
	if leaseContext.Err() == nil {
		t.Fatal("closing the viewer did not cancel its stream context")
	}
	if res := call(http.MethodGet, view, nil, cookie, nil); res.Code != http.StatusUnauthorized {
		t.Fatalf("closed viewer remained accessible with status %d", res.Code)
	}
}

func TestRemoteBrowserTargetsArePrivateAndUnique(t *testing.T) {
	mappedLoopback := "[::ffff:" + "127.0.0.1]:19100"
	for _, input := range []map[string]string{
		{"owner@example.invalid": "192.0.2.1:19100"},
		{"owner@example.invalid": "127.0.0.1:0"},
		{"owner@example.invalid": "127.0.0.1:19100", "other@example.invalid": mappedLoopback},
	} {
		if _, err := newRemoteBrowsers(input); err == nil {
			t.Fatal("unexpected remote browser target accepted")
		}
	}
}
