package main

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"testing"
)

// The proxy goes to the cloud port only and drops the client-address headers a client on the internet could choose;
// X-Forwarded-For is the proxy's own (review R23, R43).
func TestProxyDropsClientAddressHeaders(t *testing.T) {
	var got http.Header
	var host string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got, host = r.Header.Clone(), r.Host
	}))
	defer upstream.Close()
	u, _ := url.Parse(upstream.URL)
	port, _ := strconv.Atoi(u.Port())
	front := httptest.NewServer(newProxy(port))
	defer front.Close()

	req, _ := http.NewRequest(http.MethodPost, front.URL+"/oauth/token", nil)
	req.Host = "amemo.tail0.ts.net"
	for _, name := range []string{"X-Real-IP", "CF-Connecting-IP", "True-Client-IP", "X-Client-IP",
		"Fastly-Client-IP", "Tailscale-User-Login"} {
		req.Header.Set(name, "203.0.113.9")
	}
	req.Header.Set("X-Forwarded-For", "198.51.100.1")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	for _, name := range []string{"X-Real-Ip", "Cf-Connecting-Ip", "True-Client-Ip", "X-Client-Ip",
		"Fastly-Client-Ip", "Tailscale-User-Login"} {
		if v := got.Get(name); v != "" {
			t.Errorf("%s reached amemo: %q", name, v)
		}
	}
	if xff := got.Get("X-Forwarded-For"); xff != "127.0.0.1" {
		t.Errorf("X-Forwarded-For = %q, want only the proxy's own", xff)
	}
	if host != "amemo.tail0.ts.net" {
		t.Errorf("Host = %q", host)
	}
}
