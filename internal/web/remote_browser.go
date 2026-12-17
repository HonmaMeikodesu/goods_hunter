package web

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"net"
	"net/http"
	"net/http/httputil"
	"net/netip"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/HonmaMeikodesu/goods_hunter/internal/problem"
)

const (
	remoteBrowserPath = "/api/mobile/remote-browser"
	remoteViewPath    = remoteBrowserPath + "/view/"
	remoteCookie      = "goods_hunter_browser"
	remoteLifetime    = 15 * time.Minute
	remoteTicketAge   = time.Minute
)

type remoteBrowsers struct {
	targets map[string]http.Handler
	mu      sync.Mutex
	leases  map[string]*browserLease
}

type browserLease struct {
	login    [32]byte
	ticket   string
	redeemBy time.Time
	cookie   string
	ctx      context.Context
	cancel   context.CancelFunc
}

func newRemoteBrowsers(addresses map[string]string) (*remoteBrowsers, error) {
	b := &remoteBrowsers{targets: make(map[string]http.Handler), leases: make(map[string]*browserLease)}
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.Proxy = nil
	transport.DialContext = (&net.Dialer{Timeout: 5 * time.Second}).DialContext
	transport.ResponseHeaderTimeout = 8 * time.Second
	used := make(map[netip.AddrPort]bool)
	for owner, address := range addresses {
		parsed, err := netip.ParseAddrPort(address)
		if err != nil || owner == "" || strings.TrimSpace(owner) != owner || parsed.Port() == 0 ||
			!parsed.Addr().Unmap().IsLoopback() || parsed.Addr().Zone() != "" {
			return nil, errors.New("remote-browsers.json requires an account and a numeric loopback address with port")
		}
		endpoint := netip.AddrPortFrom(parsed.Addr().Unmap(), parsed.Port())
		if used[endpoint] {
			return nil, errors.New("remote-browsers.json assigns a browser to multiple accounts")
		}
		used[endpoint] = true
		target := &url.URL{Scheme: "http", Host: endpoint.String()}
		proxy := &httputil.ReverseProxy{
			Transport: transport,
			Rewrite: func(req *httputil.ProxyRequest) {
				req.SetURL(target)
				req.Out.Header.Del("Authorization")
				req.Out.Header.Del("Cookie")
			},
			ModifyResponse: func(reply *http.Response) error {
				reply.Header.Del("Set-Cookie")
				reply.Header.Del("Cache-Control")
				if reply.StatusCode >= 300 && reply.StatusCode < 400 && reply.StatusCode != http.StatusNotModified {
					return errors.New("unexpected remote browser redirect")
				}
				return nil
			},
			ErrorHandler: func(w http.ResponseWriter, _ *http.Request, _ error) {
				http.Error(w, "容器浏览器暂时无法连接", http.StatusBadGateway)
			},
		}
		b.targets[owner] = http.StripPrefix(strings.TrimSuffix(remoteViewPath, "/"), proxy)
	}
	return b, nil
}

func (b *remoteBrowsers) has(owner string) bool {
	return b != nil && b.targets[owner] != nil
}

func newRemoteSecret() string {
	var secret [32]byte
	rand.Read(secret[:])
	return base64.RawURLEncoding.EncodeToString(secret[:])
}

func (b *remoteBrowsers) issue(owner, login string) (string, error) {
	if !b.has(owner) {
		return "", problem.RemoteBrowserUnavailable
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	if previous := b.leases[owner]; previous != nil {
		previous.cancel()
	}
	ctx, cancel := context.WithTimeout(context.Background(), remoteLifetime)
	lease := &browserLease{
		login: sha256.Sum256([]byte(login)), ticket: newRemoteSecret(),
		redeemBy: time.Now().Add(remoteTicketAge), ctx: ctx, cancel: cancel,
	}
	b.leases[owner] = lease
	return lease.ticket, nil
}

func (b *remoteBrowsers) redeem(ticket string) string {
	if len(ticket) != 43 {
		return ""
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	for _, lease := range b.leases {
		if lease.ticket == ticket && lease.cookie == "" && lease.ctx.Err() == nil && time.Now().Before(lease.redeemBy) {
			lease.cookie = newRemoteSecret()
			return lease.cookie
		}
	}
	return ""
}

func (b *remoteBrowsers) view(cookie string) (http.Handler, context.Context) {
	if len(cookie) != 43 {
		return nil, nil
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	for owner, lease := range b.leases {
		if lease.cookie == cookie && lease.ctx.Err() == nil {
			return b.targets[owner], lease.ctx
		}
	}
	return nil, nil
}

func (b *remoteBrowsers) revoke(owner, login, ticket string) {
	if !b.has(owner) {
		return
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	if lease := b.leases[owner]; lease != nil && lease.login == sha256.Sum256([]byte(login)) &&
		(ticket == "" || lease.ticket == ticket) {
		lease.cancel()
		delete(b.leases, owner)
	}
}

func (s *server) registerRemoteBrowserRoutes(mux *http.ServeMux) {
	mux.HandleFunc("POST "+remoteBrowserPath, s.mobileHTTPS(s.withMobileLogin(s.openRemoteBrowser)))
	mux.HandleFunc("POST "+remoteBrowserPath+"/close", s.mobileHTTPS(s.withMobileLogin(s.closeRemoteBrowser)))
	mux.HandleFunc("POST "+remoteBrowserPath+"/connect", s.mobileHTTPS(s.connectRemoteBrowser))
	mux.HandleFunc("GET "+remoteViewPath, s.mobileHTTPS(s.viewRemoteBrowser))
}

func (s *server) openRemoteBrowser(r *http.Request, owner string) (any, error) {
	if site := r.URL.Query().Get("repair"); site != "" {
		if !s.browsers.has(owner) {
			return nil, problem.RemoteBrowserUnavailable
		}
		if err := s.hunters.OpenRepair(r.Context(), owner, site); err != nil {
			return nil, err
		}
	}
	ticket, err := s.browsers.issue(owner, mobileToken(r))
	return map[string]string{"ticket": ticket}, err
}

func (s *server) closeRemoteBrowser(r *http.Request, owner string) (any, error) {
	var input struct{ Ticket string }
	if err := decodeJSON(r, &input); err != nil || len(input.Ticket) != 43 {
		return nil, problem.InvalidRequest
	}
	s.browsers.revoke(owner, mobileToken(r), input.Ticket)
	return nil, nil
}

func (s *server) connectRemoteBrowser(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	r.Body = http.MaxBytesReader(w, r.Body, 256)
	if err := r.ParseForm(); err != nil {
		http.Error(w, "远程操作会话无效", http.StatusBadRequest)
		return
	}
	cookie := s.browsers.redeem(r.PostForm.Get("ticket"))
	if cookie == "" {
		http.Error(w, "远程操作会话已失效，请从 App 重新打开", http.StatusUnauthorized)
		return
	}
	// The WebView starts with a top-level POST and follows a GET redirect.
	http.SetCookie(w, &http.Cookie{
		Name: remoteCookie, Value: cookie, Path: remoteViewPath, MaxAge: int(remoteLifetime.Seconds()),
		Secure: r.TLS != nil || s.mobile.Origin != "", HttpOnly: true, SameSite: http.SameSiteLaxMode,
	})
	http.Redirect(w, r, remoteViewPath+"vnc.html?autoconnect=1&resize=scale&path=websockify", http.StatusSeeOther)
}

func (s *server) viewRemoteBrowser(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("X-Frame-Options", "DENY")
	cookie, err := r.Cookie(remoteCookie)
	if err != nil {
		http.Error(w, "请从 App 打开容器浏览器", http.StatusUnauthorized)
		return
	}
	proxy, session := s.browsers.view(cookie.Value)
	if proxy == nil {
		http.Error(w, "远程操作会话已失效，请从 App 重新打开", http.StatusUnauthorized)
		return
	}
	upgrade := r.Header.Get("Upgrade")
	socket := r.URL.Path == remoteViewPath+"websockify"
	if (!socket && upgrade != "") ||
		(socket && (!strings.EqualFold(upgrade, "websocket") || r.Header.Get("Origin") != s.browserOrigin(r))) {
		http.Error(w, "远程浏览器连接无效", http.StatusForbidden)
		return
	}
	ctx, cancel := context.WithCancel(r.Context())
	stop := context.AfterFunc(session, cancel)
	defer func() {
		stop()
		cancel()
	}()
	proxy.ServeHTTP(w, r.WithContext(ctx))
}

func (s *server) browserOrigin(r *http.Request) string {
	if s.mobile.Origin != "" {
		return s.mobile.Origin
	}
	if r.TLS != nil {
		return "https://" + r.Host
	}
	return "http://" + r.Host
}
