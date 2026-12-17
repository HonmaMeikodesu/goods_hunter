package config

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	_ "time/tzdata"
)

type Config struct {
	Addr      string
	PublicURL string
	MySQLDSN  string
	RedisURL  string
	CookieKey string
	Location  *time.Location
	Email     Email
	Collector Collector
	Yahoo     Yahoo
	Mobile    Mobile
}

type Mobile struct {
	Origin            string
	Code              string
	UpdatesDir        string
	RemoteBrowsers    map[string]string
	ProfileCollectors map[string]string
}

type Email struct {
	User               string
	Password           string
	Host               string
	SystemOwner        string
	ContactSystemOwner string
}

type CollectorBackend string

const (
	CollectorSelfHosted CollectorBackend = "self-hosted"
	CollectorPhone      CollectorBackend = "phone"
)

type Collector struct {
	PageURL            string
	YahooFleamarketURL string
	XianyuURL          string
}

type Yahoo struct {
	SessionFile           string
	LegacyFile            string
	MaxAge                time.Duration
	AuthenticatedSelector string
}

func Load() (Config, error) {
	dir := env("GOODS_HUNTER_CONFIG_DIR", "src/private")
	cfg := Config{
		Addr:      env("GOODS_HUNTER_ADDR", ":7001"),
		MySQLDSN:  os.Getenv("GOODS_HUNTER_MYSQL_DSN"),
		RedisURL:  env("GOODS_HUNTER_REDIS_URL", "redis://127.0.0.1:6379/0"),
		CookieKey: os.Getenv("GOODS_HUNTER_COOKIE_KEY"),
		Yahoo: Yahoo{
			SessionFile:           os.Getenv("YAHOO_SESSION_FILE"),
			LegacyFile:            env("YAHOO_COOKIE_FILE", filepath.Join(dir, "yahoo.json")),
			AuthenticatedSelector: os.Getenv("YAHOO_AUTH_SELECTOR"),
		},
	}
	var err error
	cfg.Collector = SelfHostedCollector()
	cfg.Location, err = time.LoadLocation("Asia/Shanghai")
	if err != nil {
		return Config{}, err
	}
	var server struct{ ServerHost string }
	for name, dest := range map[string]any{
		"server.json": &server,
		"email.json":  &cfg.Email,
	} {
		if err := readConfig(filepath.Join(dir, name), dest); err != nil {
			return Config{}, err
		}
	}
	cfg.PublicURL = env("GOODS_HUNTER_PUBLIC_URL", server.ServerHost)
	if cfg.PublicURL == "" {
		cfg.PublicURL = "http://localhost:7001"
	} else if !strings.Contains(cfg.PublicURL, "://") {
		cfg.PublicURL = "http://" + cfg.PublicURL
	}
	public, parseErr := url.Parse(cfg.PublicURL)
	if parseErr != nil || public.Hostname() == "" || public.User != nil ||
		(public.Scheme != "http" && public.Scheme != "https") ||
		(public.Path != "" && public.Path != "/") || public.RawQuery != "" || public.Fragment != "" {
		return Config{}, errors.New("invalid public URL")
	}
	cfg.PublicURL = strings.TrimRight(cfg.PublicURL, "/")
	maxAge, err := strconv.ParseInt(env("YAHOO_SESSION_MAX_AGE_SECONDS", "21600"), 10, 32)
	if err != nil || maxAge <= 0 {
		return Config{}, errors.New("YAHOO_SESSION_MAX_AGE_SECONDS must be a positive integer")
	}
	cfg.Yahoo.MaxAge = time.Duration(maxAge) * time.Second
	cfg.Mobile = Mobile{
		Origin:     strings.TrimRight(os.Getenv("GOODS_HUNTER_MOBILE_ORIGIN"), "/"),
		Code:       os.Getenv("GOODS_HUNTER_MOBILE_CODE"),
		UpdatesDir: os.Getenv("GOODS_HUNTER_UPDATES_DIR"),
	}
	if err := readConfig(filepath.Join(dir, "remote-browsers.json"), &cfg.Mobile.RemoteBrowsers); err != nil {
		return Config{}, err
	}
	if err := readConfig(filepath.Join(dir, "profile-collectors.json"), &cfg.Mobile.ProfileCollectors); err != nil {
		return Config{}, err
	}
	if err := cfg.Mobile.validateProfiles(); err != nil {
		return Config{}, err
	}
	if cfg.Mobile.Origin != "" {
		origin, err := url.Parse(cfg.Mobile.Origin)
		if err != nil || origin.Scheme != "https" || origin.Hostname() == "" || origin.User != nil ||
			origin.Path != "" || origin.RawQuery != "" || origin.Fragment != "" || len(cfg.Mobile.Code) < 32 {
			return Config{}, errors.New("mobile production configuration requires an HTTPS origin and a strong connection code")
		}
	}
	return cfg, nil
}

func SelfHostedCollector() Collector {
	return Collector{
		PageURL:            env("GOODS_HUNTER_COLLECTOR_PAGE_URL", "http://127.0.0.1:19000/"),
		YahooFleamarketURL: env("GOODS_HUNTER_COLLECTOR_YAHOO_FLEAMARKET_URL", "http://127.0.0.1:19001/search"),
		XianyuURL:          env("GOODS_HUNTER_COLLECTOR_XIANYU_URL", "http://127.0.0.1:19002/search"),
	}
}

func env(key, fallback string) string {
	if value := os.Getenv(key); value != "" {
		return value
	}
	return fallback
}

func readConfig(path string, dest any) error {
	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("read %s: %w", filepath.Base(path), err)
	}
	if json.Unmarshal(data, dest) != nil {
		return fmt.Errorf("invalid JSON in %s", filepath.Base(path))
	}
	return nil
}

func (m Mobile) validateProfiles() error {
	used := map[netip.AddrPort]bool{}
	for _, address := range m.RemoteBrowsers {
		if a, err := netip.ParseAddrPort(address); err == nil {
			used[netip.AddrPortFrom(a.Addr().Unmap(), a.Port())] = true
		}
	}
	for owner, address := range m.ProfileCollectors {
		a, err := netip.ParseAddrPort(address)
		if err != nil || !a.Addr().Unmap().IsLoopback() || a.Addr().Zone() != "" || a.Port() == 0 || m.RemoteBrowsers[owner] == "" {
			return errors.New("profile-collectors.json requires a remote browser account and a numeric loopback address with port")
		}
		key := netip.AddrPortFrom(a.Addr().Unmap(), a.Port())
		if used[key] {
			return errors.New("profile collector endpoints must be unique and separate from viewer ports")
		}
		used[key] = true
	}
	return nil
}
