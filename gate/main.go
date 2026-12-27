// amemo-gate gives the cloud port of a local amemo a public https address through Tailscale Funnel.
//
// It joins the person's own tailnet as one node (tailscale.com/tsnet, no system client, no admin rights), keeps its
// state in the directory amemo passes, serves Funnel on 443 and forwards to 127.0.0.1:<cloud port> only. amemo
// starts it after the person's click and reads its state from JSON lines on stdout:
//
//	{"state":"starting"}                  at the start, and again when the person has done their part: only the address
//	                                      and its certificate are still to come; "detail": why it takes longer
//	{"state":"needs_sign_in","url":"https://login.tailscale.com/a/…"}   the person signs in to Tailscale
//	{"state":"needs_approval","url":"https://login.tailscale.com/…"}    the person allows public addresses (HTTPS
//	                                                                     and Funnel) for the tailnet, one consent page;
//	                                                                     "detail": what else can hold the permission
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
	"tailscale.com/tailcfg"
	"tailscale.com/tailcfg/nodecap"
	"tailscale.com/tsnet"
)

// version is the protocol of the JSON lines; it is not the amemo version, so the binary stays the same between
// amemo releases and its pinned checksum does not change. A state that comes again and a new "detail" keep it: a reader
// that does not know them loses nothing.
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
	if err := waitUntilAllowed(ctx, lc, emit); err != nil {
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

// tailnet is what waitUntilAllowed asks the node (local.Client; a scripted one in the tests).
type tailnet interface {
	StatusWithoutPeers(context.Context) (*ipnstate.Status, error)
	QueryFeature(context.Context, string) (*tailcfg.QueryFeatureResponse, error)
}

var (
	lookEvery   = time.Second      // between two looks at the node
	askEvery    = 20 * time.Second // between two questions about Funnel
	policyAfter = 2 * time.Minute  // a given permission reaches the node in seconds: then name the policy
	silentAfter = time.Minute      // Tailscale gives neither a sign-in link nor the node: say so
)

const (
	askWait   = 15 * time.Second // for one answer about Funnel
	maxFailed = 5                // questions in a row without an answer: a short loss of the network ends nothing

	machinesPage = "https://login.tailscale.com/admin/machines"
	policyPage   = "https://login.tailscale.com/admin/acls" // which computers of the tailnet may use Funnel

	// the details of a wait: the web interface knows them by their words (web/src/features/cloud/api.ts, detailKey)
	newComputer = "the tailnet asks its admin to approve a new computer"
	notCovered  = "the permission has not reached this computer: the Tailscale policy may not cover it"
	unreachable = "cannot reach Tailscale yet"
)

// waitUntilAllowed follows the node until it is signed in and may use Funnel. It reports the sign-in link and the
// one consent link that turns on HTTPS and Funnel for the tailnet (the same link the Tailscale CLI prints), says
// starting as soon as the person has done their part, and names what holds the permission when it does not come: the
// consent page says «already configured» also when the policy covers other computers only. out gets each change once.
func waitUntilAllowed(ctx context.Context, node tailnet, out func(event)) error {
	tick := time.NewTicker(lookEvery)
	defer tick.Stop()
	starting := event{State: "starting"}
	var (
		said   = starting   // run has said it
		answer = starting   // what the tailnet asks of the person, by its last answer about Funnel
		since  time.Time    // when it began to answer so; zero before the first answer and after a new sign-in
		asked  time.Time    // the last question about Funnel
		failed int          // questions in a row without an answer
		heard  = time.Now() // the last look that led further: a link, or the node itself
	)
	for {
		next := said
		st, err := node.StatusWithoutPeers(ctx)
		if err == nil {
			switch st.BackendState {
			case "NeedsLogin":
				since = time.Time{}
				if st.AuthURL != "" {
					heard = time.Now()
					next = event{State: "needs_sign_in", URL: st.AuthURL}
				}
			case "NeedsMachineAuth":
				since, heard = time.Time{}, time.Now()
				next = event{State: "needs_approval", URL: machinesPage, Detail: newComputer}
			case "Starting": // signed in
				next = starting
			case "Running":
				heard = time.Now()
				if allowed(st.Self) {
					if said != starting {
						out(starting)
					}
					return nil
				}
				if time.Since(asked) > askEvery {
					asked = time.Now()
					asking, stop := context.WithTimeout(ctx, askWait) // a stuck question must not hide the permission
					info, err := node.QueryFeature(asking, "funnel")
					stop()
					switch {
					case ctx.Err() != nil:
						return nil
					case err != nil:
						if failed++; failed == maxFailed {
							return fmt.Errorf("cannot ask the tailnet about public addresses: %w", err)
						}
					case info.Complete || info.URL != "":
						failed = 0
						now := starting // complete: the capabilities reach the node with the next network map
						if !info.Complete {
							now = event{State: "needs_approval", URL: info.URL}
						}
						if since.IsZero() || now.State != answer.State {
							since = time.Now()
						}
						answer = now
					default:
						return errors.New("this tailnet does not allow public addresses: its admin must turn on Funnel")
					}
				}
				next = answer
				if !since.IsZero() && time.Since(since) > policyAfter {
					next = event{State: "needs_approval", URL: answer.URL, Detail: notCovered}
					if next.URL == "" { // the tailnet has nothing more to ask: only its policy is left to look at
						next.URL = policyPage
					}
				}
			}
		}
		if time.Since(heard) > silentAfter {
			next = event{State: "starting", Detail: unreachable}
		}
		if next != said {
			said = next
			out(next)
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
