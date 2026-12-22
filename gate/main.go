// amemo-gate gives the cloud port of a local amemo a public https address through Tailscale Funnel.
//
// It joins the person's own tailnet as one node (tailscale.com/tsnet, no system client, no admin rights), keeps its
// state in the directory amemo passes, serves Funnel on 443 and forwards to 127.0.0.1:<cloud port> only. amemo
// starts it after the person's click and reads its state from JSON lines on stdout:
//
//	{"state":"starting"}
//	{"state":"needs_sign_in","url":"https://login.tailscale.com/a/…"}   the person signs in to Tailscale
//	{"state":"needs_approval","url":"https://login.tailscale.com/…"}    the person allows public addresses (HTTPS
//	                                                                     and Funnel) for the tailnet, one consent page
//	{"state":"ready","address":"https://amemo.<tailnet>.ts.net"}        node up, Funnel serving, certificate issued
//	{"state":"error","detail":"…"}                                      then it exits with status 1
//	{"state":"lost","detail":"…"}         after ready: the node left the tailnet or lost Funnel; exits with status 3
//	{"state":"stopped"}
//
// It stops cleanly when its stdin closes (amemo stops it or amemo itself ends) or on SIGINT/SIGTERM.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"tailscale.com/client/local"
	"tailscale.com/ipn/ipnstate"
	"tailscale.com/tailcfg/nodecap"
	"tailscale.com/tsnet"
)

// version is the protocol of the JSON lines; it is not the amemo version, so the binary stays the same between
// amemo releases and its pinned checksum does not change.
const version = "1"

// servicePort is the main port of amemo (its whole API and the person's session): the helper never forwards there.
const servicePort = 8767

var hostnameRe = regexp.MustCompile(`^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$`)

type event struct {
	State   string `json:"state"`
	URL     string `json:"url,omitempty"`
	Address string `json:"address,omitempty"`
	Detail  string `json:"detail,omitempty"`
}

var outMu sync.Mutex

func emit(e event) {
	outMu.Lock()
	defer outMu.Unlock()
	line, _ := json.Marshal(e)
	os.Stdout.Write(append(line, '\n'))
}

func main() {
	dir := flag.String("dir", "", "state directory of the node (absolute path)")
	port := flag.Int("port", 0, "cloud port of amemo on 127.0.0.1")
	hostname := flag.String("hostname", "amemo", "name of the node in the tailnet")
	showVersion := flag.Bool("version", false, "print the version and exit")
	flag.Parse()
	if *showVersion {
		fmt.Println("amemo-gate", version)
		return
	}
	if err := validate(*dir, *port, *hostname); err != nil {
		emit(event{State: "error", Detail: err.Error()})
		os.Exit(2)
	}
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	go func() { // amemo closes stdin to stop the helper; it also closes when amemo dies
		_, _ = io.Copy(io.Discard, os.Stdin)
		cancel()
	}()
	if err := run(ctx, *dir, *port, *hostname); err != nil {
		var gone *lostError
		if errors.As(err, &gone) {
			emit(event{State: "lost", Detail: gone.Error()})
			os.Exit(3)
		}
		emit(event{State: "error", Detail: err.Error()})
		os.Exit(1)
	}
	emit(event{State: "stopped"})
}

func validate(dir string, port int, hostname string) error {
	if dir == "" || !filepath.IsAbs(dir) {
		return errors.New("the state directory must be an absolute path")
	}
	if port < 1 || port > 65535 {
		return errors.New("the cloud port must be 1..65535")
	}
	if port == servicePort {
		return fmt.Errorf("port %d is the amemo service itself: only the cloud port may be public", servicePort)
	}
	if !hostnameRe.MatchString(hostname) {
		return errors.New("the node name must be lowercase letters, digits and dashes")
	}
	return nil
}

func run(ctx context.Context, dir string, port int, hostname string) error {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("cannot create the state directory: %w", err)
	}
	srv := &tsnet.Server{
		Dir:      dir,
		Hostname: hostname,
		UserLogf: func(string, ...any) {}, // the sign-in link comes from the status, not from log text
	}
	defer srv.Close()
	emit(event{State: "starting"})
	if err := srv.Start(); err != nil {
		return fmt.Errorf("cannot start: %w", err)
	}
	lc, err := srv.LocalClient()
	if err != nil {
		return fmt.Errorf("cannot start: %w", err)
	}
	if err := waitUntilAllowed(ctx, lc); err != nil {
		return err
	}
	if ctx.Err() != nil {
		return nil
	}
	ln, err := srv.ListenFunnel("tcp", ":443", tsnet.FunnelOnly())
	if err != nil {
		return fmt.Errorf("the public address is not available: %w", err)
	}
	domains := srv.CertDomains()
	if len(domains) == 0 {
		return errors.New("the tailnet gave no https name: turn on HTTPS for the tailnet")
	}
	// ready means: the node is up, Funnel serves this listener and the certificate is issued. amemo takes this as
	// the address being ready; a check from the same computer cannot see a Funnel-only listener when the person
	// already runs Tailscale there, so it is not the test of readiness.
	if err := waitForCertificate(ctx, lc, domains[0]); err != nil {
		return err
	}
	if ctx.Err() != nil {
		return nil
	}
	proxy := newProxy(port)
	// the public side: headers and request bodies have deadlines and a size cap, idle connections close, and the
	// number of open connections is capped; responses have no deadline, so MCP streams keep going
	server := &http.Server{Handler: guard(proxy), ReadHeaderTimeout: 15 * time.Second, IdleTimeout: 2 * time.Minute}
	ln = limit(ln, maxConns)
	serving, stopServing := context.WithCancel(ctx)
	defer stopServing()
	go func() {
		<-serving.Done()
		shutdown, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = server.Shutdown(shutdown)
	}()
	var lost error
	var lostMu sync.Mutex
	go func() { // after ready: the node must stay up and allowed, or amemo is told the address is gone
		reason := watchNode(serving, lc)
		if reason != nil {
			lostMu.Lock()
			lost = reason
			lostMu.Unlock()
			stopServing()
		}
	}()
	emit(event{State: "ready", Address: "https://" + domains[0]})
	err = server.Serve(ln)
	lostMu.Lock()
	defer lostMu.Unlock()
	switch {
	case lost != nil:
		return &lostError{lost}
	case err != nil && !errors.Is(err, http.ErrServerClosed):
		return &lostError{fmt.Errorf("the public address stopped: %w", err)}
	}
	return nil
}

var (
	maxBody      int64 = 8 << 20          // bytes in one request body (MCP messages are far smaller)
	bodyDeadline       = 60 * time.Second // to read one request body; a client that trickles it is cut
	maxConns           = 256              // open connections from the internet at once
)

// guard caps the request body and gives reading it a deadline. The deadline ends with the body: a background read
// that hits it later would cancel a long response (an MCP stream), so requests without a body get none.
func guard(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Body != nil && r.Body != http.NoBody && r.ContentLength != 0 {
			rc := http.NewResponseController(w)
			_ = rc.SetReadDeadline(time.Now().Add(bodyDeadline))
			r.Body = &bodyRead{ReadCloser: http.MaxBytesReader(w, r.Body, maxBody),
				done: func() { _ = rc.SetReadDeadline(time.Time{}) }}
		}
		next.ServeHTTP(w, r)
	})
}

type bodyRead struct {
	io.ReadCloser
	done func()
	once sync.Once
}

func (b *bodyRead) Read(p []byte) (int, error) {
	n, err := b.ReadCloser.Read(p)
	if err != nil {
		b.once.Do(b.done)
	}
	return n, err
}

// limit lets at most n connections be open at once; Accept waits for a free place.
func limit(ln net.Listener, n int) net.Listener {
	return &limitListener{Listener: ln, places: make(chan struct{}, n), closed: make(chan struct{})}
}

type limitListener struct {
	net.Listener
	places chan struct{}
	closed chan struct{}
	once   sync.Once
}

func (l *limitListener) Accept() (net.Conn, error) {
	select {
	case l.places <- struct{}{}:
	case <-l.closed:
		return nil, net.ErrClosed
	}
	c, err := l.Listener.Accept()
	if err != nil {
		<-l.places
		return nil, err
	}
	return &limitConn{Conn: c, free: func() { <-l.places }}, nil
}

func (l *limitListener) Close() error {
	l.once.Do(func() { close(l.closed) })
	return l.Listener.Close()
}

type limitConn struct {
	net.Conn
	free func()
	once sync.Once
}

func (c *limitConn) Close() error {
	err := c.Conn.Close()
	c.once.Do(c.free)
	return err
}

// clientHeaders name the client's address; a client on the internet must not choose them. amemo keys its limit of
// failed sign-ins by the client's address, so only the proxy's own X-Forwarded-For may reach it.
var clientHeaders = []string{"X-Real-Ip", "Cf-Connecting-Ip", "True-Client-Ip", "X-Client-Ip", "Fastly-Client-Ip"}

// newProxy forwards to 127.0.0.1:<port> only: the target is fixed here, whatever the request says.
func newProxy(port int) *httputil.ReverseProxy {
	target := &url.URL{Scheme: "http", Host: net.JoinHostPort("127.0.0.1", strconv.Itoa(port))}
	return &httputil.ReverseProxy{Rewrite: func(r *httputil.ProxyRequest) {
		r.SetURL(target)
		r.Out.Host = r.In.Host // amemo checks that the request names its public address
		for _, name := range clientHeaders {
			r.Out.Header.Del(name)
		}
		for name := range r.Out.Header {
			if strings.HasPrefix(http.CanonicalHeaderKey(name), "Tailscale-") {
				r.Out.Header.Del(name)
			}
		}
		r.SetXForwarded()
	}}
}

// lostError: the address worked and is gone now. amemo shows that and starts the helper again later.
type lostError struct{ err error }

func (e *lostError) Error() string { return e.err.Error() }
func (e *lostError) Unwrap() error { return e.err }

// watchNode follows the node after the address is ready: signed out (key expiry, device removed) or without the
// HTTPS or Funnel permission any more, the address cannot work. A failed status read is tried again.
func watchNode(ctx context.Context, lc *local.Client) error {
	tick := time.NewTicker(30 * time.Second)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return nil
		case <-tick.C:
		}
		st, err := lc.StatusWithoutPeers(ctx)
		if ctx.Err() != nil {
			return nil
		}
		if err != nil {
			continue
		}
		if st.BackendState != "Running" {
			return fmt.Errorf("the node is not running any more (%s)", st.BackendState)
		}
		if !allowed(st.Self) {
			return errors.New("the node may not serve a public address any more")
		}
	}
}

// waitForCertificate asks for the certificate of the address before it is called ready. Let's Encrypt can take a
// while for a new name, so a failure is tried again for about five minutes.
func waitForCertificate(ctx context.Context, lc *local.Client, domain string) error {
	var last error
	for attempt := 0; attempt < 20; attempt++ {
		_, _, err := lc.CertPair(ctx, domain)
		if err == nil || ctx.Err() != nil {
			return nil
		}
		last = err
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(15 * time.Second):
		}
	}
	return fmt.Errorf("the address got no certificate: %w", last)
}

// waitUntilAllowed follows the node until it is signed in and may use Funnel. It reports the sign-in link and the
// one consent link that turns on HTTPS and Funnel for the tailnet (the same link the Tailscale CLI prints).
func waitUntilAllowed(ctx context.Context, lc *local.Client) error {
	tick := time.NewTicker(time.Second)
	defer tick.Stop()
	var shown string
	var asked time.Time
	show := func(state, link string) {
		if link != "" && link != shown {
			shown = link
			emit(event{State: state, URL: link})
		}
	}
	for {
		st, err := lc.StatusWithoutPeers(ctx)
		if err == nil {
			switch st.BackendState {
			case "NeedsLogin":
				show("needs_sign_in", st.AuthURL)
			case "NeedsMachineAuth":
				show("needs_approval", "https://login.tailscale.com/admin/machines")
			case "Running":
				if allowed(st.Self) {
					return nil
				}
				if time.Since(asked) > 20*time.Second {
					asked = time.Now()
					info, err := lc.QueryFeature(ctx, "funnel")
					switch {
					case err != nil:
						if ctx.Err() == nil {
							return fmt.Errorf("cannot ask the tailnet about public addresses: %w", err)
						}
					case info.Complete:
						// already allowed: the capabilities reach the node with the next network map
					case info.URL != "":
						show("needs_approval", info.URL)
					default:
						return errors.New("this tailnet does not allow public addresses: its admin must turn on Funnel")
					}
				}
			}
		}
		select {
		case <-ctx.Done():
			return nil
		case <-tick.C:
		}
	}
}

func allowed(self *ipnstate.PeerStatus) bool {
	return self != nil && self.HasCap(nodecap.HTTPS) && self.HasCap(nodecap.Funnel)
}
