package main

import (
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"testing"
	"time"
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

// A request body over the cap does not reach amemo whole (review R42).
func TestGuardCapsTheRequestBody(t *testing.T) {
	old := maxBody
	maxBody = 1024
	defer func() { maxBody = old }()
	var read int
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n, _ := io.Copy(io.Discard, r.Body)
		read = int(n)
	}))
	defer upstream.Close()
	u, _ := url.Parse(upstream.URL)
	port, _ := strconv.Atoi(u.Port())
	front := httptest.NewServer(guard(newProxy(port)))
	defer front.Close()
	resp, err := http.Post(front.URL+"/mcp", "application/json", strings.NewReader(strings.Repeat("x", 4096)))
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode == http.StatusOK && read == 4096 {
		t.Fatalf("a body of 4096 bytes passed a cap of 1024")
	}
	resp, err = http.Post(front.URL+"/mcp", "application/json", strings.NewReader("{}"))
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || read != 2 {
		t.Fatalf("a small body: status %d, read %d", resp.StatusCode, read)
	}
}

// At most n connections are open at once; a closed one frees its place (review R42).
func TestLimitCapsOpenConnections(t *testing.T) {
	raw, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	ln := limit(raw, 1)
	defer ln.Close()
	accepted := make(chan net.Conn, 2)
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			accepted <- c
		}
	}()
	first, _ := net.Dial("tcp", raw.Addr().String())
	defer first.Close()
	second, _ := net.Dial("tcp", raw.Addr().String())
	defer second.Close()
	one := <-accepted
	select {
	case <-accepted:
		t.Fatal("a second connection was accepted over the cap of 1")
	case <-time.After(200 * time.Millisecond):
	}
	one.Close()
	select {
	case c := <-accepted:
		c.Close()
	case <-time.After(2 * time.Second):
		t.Fatal("the freed place was not given to the waiting connection")
	}
}
