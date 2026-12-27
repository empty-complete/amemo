package main

import (
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"tailscale.com/ipn/ipnstate"
	"tailscale.com/tailcfg"
	"tailscale.com/tailcfg/nodecap"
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

// look is what the node says at one look at it, and what the tailnet answers about Funnel then (nil: no connection).
type look struct {
	state   string
	link    string
	allowed bool
	answer  *tailcfg.QueryFeatureResponse
}

// scripted is a node that says its looks one by one and stays at the last one.
type scripted struct {
	looks []look
	now   look
}

func (s *scripted) StatusWithoutPeers(context.Context) (*ipnstate.Status, error) {
	s.now = s.looks[0]
	if len(s.looks) > 1 {
		s.looks = s.looks[1:]
	}
	self := &ipnstate.PeerStatus{}
	if s.now.allowed {
		self.CapMap = tailcfg.NodeCapMap{nodecap.HTTPS: nil, nodecap.Funnel: nil}
	}
	return &ipnstate.Status{BackendState: s.now.state, AuthURL: s.now.link, Self: self}, nil
}

func (s *scripted) QueryFeature(context.Context, string) (*tailcfg.QueryFeatureResponse, error) {
	if s.now.answer == nil {
		return nil, errors.New("no connection")
	}
	return s.now.answer, nil
}

// follow runs waitUntilAllowed over the looks, a look each millisecond, until it ends or has said enough lines.
func follow(t *testing.T, looks []look, enough int, policy, silence time.Duration) ([]event, error) {
	t.Helper()
	old := [...]time.Duration{lookEvery, askEvery, policyAfter, silentAfter}
	lookEvery, askEvery, policyAfter, silentAfter = time.Millisecond, 0, policy, silence
	defer func() { lookEvery, askEvery, policyAfter, silentAfter = old[0], old[1], old[2], old[3] }()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	var said []event
	err := waitUntilAllowed(ctx, &scripted{looks: looks}, func(e event) {
		said = append(said, e)
		if len(said) == enough {
			cancel()
		}
	})
	return said, err
}

const (
	signIn  = "https://login.tailscale.com/a/x"
	consent = "https://login.tailscale.com/f/funnel?node=x"
)

// The person has done their part: amemo hears starting at once and not only with the finished address, which can take
// minutes. A lost connection on the way ends nothing.
func TestStartingIsSaidWhenThePermissionIsThere(t *testing.T) {
	ask, done := &tailcfg.QueryFeatureResponse{URL: consent}, &tailcfg.QueryFeatureResponse{Complete: true}
	starting, approve := event{State: "starting"}, event{State: "needs_approval", URL: consent}
	for name, c := range map[string]struct {
		looks []look
		want  []event
	}{
		"the capabilities come first": {
			[]look{{state: "NoState"}, {state: "NeedsLogin"}, {state: "NeedsLogin", link: signIn}, {state: "Starting"},
				{state: "Running", answer: ask}, {state: "Running"}, {state: "Running", allowed: true}},
			[]event{{State: "needs_sign_in", URL: signIn}, starting, approve, starting},
		},
		"the tailnet says complete first": {
			[]look{{state: "Running", answer: ask}, {state: "Running", answer: done},
				{state: "Running", allowed: true}},
			[]event{approve, starting},
		},
		"allowed before": {[]look{{state: "Starting"}, {state: "Running", allowed: true}}, nil},
	} {
		said, err := follow(t, c.looks, -1, time.Minute, time.Minute)
		if err != nil || !slices.Equal(said, c.want) {
			t.Errorf("%s: said %v, error %v; want %v", name, said, err, c.want)
		}
	}
}

// A wait that leads nowhere is named: the policy covers other computers only, a new computer needs its approval,
// Tailscale does not answer.
func TestAWaitThatLeadsNowhereIsNamed(t *testing.T) {
	const soon, never = 10 * time.Millisecond, time.Hour
	ask, done := &tailcfg.QueryFeatureResponse{URL: consent}, &tailcfg.QueryFeatureResponse{Complete: true}
	for name, c := range map[string]struct {
		stays           look
		policy, silence time.Duration
		want            []event
	}{
		"the tailnet says complete": {look{state: "Running", answer: done}, soon, never,
			[]event{{State: "needs_approval", URL: policyPage, Detail: notCovered}}},
		"the consent page is still offered": {look{state: "Running", answer: ask}, soon, never,
			[]event{{State: "needs_approval", URL: consent},
				{State: "needs_approval", URL: consent, Detail: notCovered}}},
		"a new computer": {look{state: "NeedsMachineAuth"}, never, never,
			[]event{{State: "needs_approval", URL: machinesPage, Detail: newComputer}}},
		"no answer": {look{state: "NeedsLogin"}, never, soon, []event{{State: "starting", Detail: unreachable}}},
	} {
		said, err := follow(t, []look{c.stays}, len(c.want), c.policy, c.silence)
		if err != nil || !slices.Equal(said, c.want) {
			t.Errorf("%s: said %v, error %v; want %v", name, said, err, c.want)
		}
	}
	if _, err := follow(t, []look{{state: "Running"}}, -1, never, never); err == nil ||
		!strings.Contains(err.Error(), "about public addresses") {
		t.Errorf("a tailnet that never answers about Funnel: %v", err)
	}
}
