package market

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/HonmaMeikodesu/goods_hunter/internal/config"
)

type Client struct {
	profile   string
	endpoints config.Collector
	yahoo     config.Yahoo
	http      *http.Client
}

func New(endpoints config.Collector, yahoo config.Yahoo) *Client {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.Proxy = nil
	transport.DisableKeepAlives = true
	return &Client{
		endpoints: endpoints,
		yahoo:     yahoo,
		http: &http.Client{
			Transport: transport,
			Timeout:   120 * time.Second,
			CheckRedirect: func(*http.Request, []*http.Request) error {
				return http.ErrUseLastResponse
			},
		},
	}
}

type htmlRequest struct {
	TargetURL   string     `json:"target_url"`
	Assertion   string     `json:"page_loaded_assertion,omitempty"`
	Cookies     *[]cookie  `json:"cookies,omitempty"`
	WaitSeconds int        `json:"max_assertion_wait_seconds,omitempty"`
	Retries     int        `json:"max_retries,omitempty"`
	Evaluate    string     `json:"evaluate_script,omitempty"`
	Search      *pageRules `json:"search,omitempty"`
}

type htmlResponse struct {
	Success     *bool           `json:"success"`
	URL         string          `json:"url"`
	Content     string          `json:"content"`
	Code        string          `json:"code"`
	Error       string          `json:"error"`
	Cloudflare  *bool           `json:"cloudflare_detected"`
	ResultState json.RawMessage `json:"resultState"`
}

func (c *Client) render(ctx context.Context, request htmlRequest) (htmlResponse, error) {
	var response htmlResponse
	if c.profile != "" {
		request.Cookies = nil
		request.Evaluate = ""
	}
	err := c.invoke(ctx, c.endpoints.PageURL, request, &response)
	return response, err
}

func (c *Client) invoke(ctx context.Context, endpoint string, input, output any) error {
	target, err := c.collectorEndpoint(endpoint)
	if err != nil {
		return err
	}
	payload, err := json.Marshal(input)
	if err != nil {
		return InvalidRequest
	}
	return c.request(ctx, http.MethodPost, target, bytes.NewReader(payload), output)
}

func (c *Client) collectorEndpoint(endpoint string) (*url.URL, error) {
	target, err := url.Parse(endpoint)
	if err != nil || target.Hostname() == "" || target.User != nil || target.Fragment != "" ||
		(target.Scheme != "http" && target.Scheme != "https") {
		return nil, CollectorConfiguration
	}
	host := target.Hostname()
	if target.Scheme == "http" &&
		!net.ParseIP(host).IsLoopback() && !strings.EqualFold(host, "localhost") {
		return nil, CollectorConfiguration
	}
	return target, nil
}

func (c *Client) request(ctx context.Context, method string, target *url.URL, payload io.Reader, output any) error {
	request, err := http.NewRequestWithContext(ctx, method, target.String(), payload)
	if err != nil {
		return CollectorConfiguration
	}
	if payload != nil {
		request.Header.Set("Content-Type", "application/json")
	}
	response, err := c.http.Do(request)
	if err != nil {
		var netErr net.Error
		if errors.As(err, &netErr) && netErr.Timeout() {
			return CollectorTimeout
		}
		return CollectorRequestFailed
	}
	defer response.Body.Close()
	const maxResponse = 32 << 20
	raw, err := io.ReadAll(io.LimitReader(response.Body, maxResponse+1))
	if err != nil {
		return CollectorRequestFailed
	}
	if len(raw) > maxResponse {
		return InvalidResponse
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		var reply struct{ Code string }
		_ = json.Unmarshal(raw, &reply)
		if result := knownFailure(reply.Code); result != "" {
			return result
		}
		switch response.StatusCode {
		case 401, 403:
			return CollectorAccessDenied
		case 429:
			return RateLimited
		case 504:
			return CollectorTimeout
		default:
			return CollectorRequestFailed
		}
	}
	if json.Unmarshal(raw, output) != nil {
		return InvalidResponse
	}
	return nil
}

// Check verifies that each endpoint reaches the expected HTTP handler.
func (c *Client) Check(ctx context.Context) error {
	if c.profile != "" {
		return c.checkHealth(ctx, c.profile, "profile")
	}
	for _, endpoint := range []struct{ url, source string }{
		{c.endpoints.PageURL, "page"},
		{c.endpoints.YahooFleamarketURL, "yahooFleamarket"},
		{c.endpoints.XianyuURL, "xianyu"},
	} {
		if err := c.checkHealth(ctx, endpoint.url, endpoint.source); err != nil {
			return fmt.Errorf("%s collector: %w", endpoint.source, err)
		}
	}
	return nil
}

func (c *Client) checkHealth(ctx context.Context, endpoint, source string) error {
	target, err := c.collectorEndpoint(endpoint)
	if err != nil {
		return err
	}
	health := &url.URL{Scheme: target.Scheme, Host: target.Host, Path: "/health"}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	var reply struct {
		Success bool
		Source  string
	}
	if err := c.request(ctx, http.MethodGet, health, nil, &reply); err != nil {
		return err
	}
	if !reply.Success || reply.Source != source {
		return InvalidResponse
	}
	return nil
}
