// Command node runs one member of the peer-to-peer simulation pool.
//
// Every node is identical. It executes simulation tasks sent by other nodes
// (POST /task), and it coordinates a batch of its own whenever a client sends
// it POST /run — dispatching tasks to every node in the static peer list,
// including itself (in-process). There is no permanent coordinator.
//
// Configuration (environment variables):
//
//	NODE_ID       this node's id; must appear in the peer list (default: hostname)
//	PEERS_CONFIG  static peer list shared by all nodes (default "/app/config/peers.yaml")
//	NODE_CONFIG   optional YAML: timeouts, retry policy, execution limits, run defaults
//	LOG_LEVEL     debug | info | warn | error (default "info")
//	POOL_TOKEN    shared secret required on node calls (except GET /health)
//	NODE_ADMIN_TOKEN    secret only this machine's gateway knows; lets it switch
//	              sharing on or off and start work while sharing is off
//	SHARING_STATE_FILE  where the sharing setting is saved (default: memory only)
//	LISTEN_ADDR, REQUEST_TIMEOUT, HEALTH_TIMEOUT, MAX_ATTEMPTS, BACKOFF_INITIAL,
//	BACKOFF_MAX, PHASE_TIMEOUT, SIM_TIMEOUT, MAX_CONCURRENT_TASKS, PYTHON_BIN,
//	SIM_SCRIPT    override individual settings
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"

	"github.com/p2p-sim/node/internal/api"
	"github.com/p2p-sim/node/internal/batch"
	"github.com/p2p-sim/node/internal/config"
	"github.com/p2p-sim/node/internal/dispatch"
	"github.com/p2p-sim/node/internal/guard"
	"github.com/p2p-sim/node/internal/netbatch"
	"github.com/p2p-sim/node/internal/pdes"
	"github.com/p2p-sim/node/internal/peers"
	"github.com/p2p-sim/node/internal/resources"
	"github.com/p2p-sim/node/internal/sharing"
	"github.com/p2p-sim/node/internal/sim"
	"github.com/p2p-sim/node/internal/worker"
)

func main() {
	var level slog.LevelVar
	if v := os.Getenv("LOG_LEVEL"); v != "" {
		_ = level.UnmarshalText([]byte(v))
	}
	logger := slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{Level: &level}))
	if err := run(logger); err != nil {
		logger.Error("node exited", "error", err)
		os.Exit(1)
	}
}

func run(logger *slog.Logger) error {
	nodeID := os.Getenv("NODE_ID")
	if nodeID == "" {
		nodeID, _ = os.Hostname()
	}
	cfg, err := config.Load(os.Getenv("NODE_CONFIG"), os.Getenv)
	if err != nil {
		return err
	}
	peersPath := os.Getenv("PEERS_CONFIG")
	if peersPath == "" {
		peersPath = "/app/config/peers.yaml"
	}
	peerList, err := peers.Load(peersPath)
	if err != nil {
		return err
	}
	if !contains(peerList, nodeID) {
		return fmt.Errorf("NODE_ID %q is not listed in %s: every node must appear in the shared peer list", nodeID, peersPath)
	}

	logger = logger.With("node_id", nodeID)
	for _, p := range peerList {
		logger.Info("peer configured", "peer_id", p.ID, "url", p.URL, "self", p.ID == nodeID)
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	// Executing side.
	// netsim.py and attacksim.py sit next to simulate.py.
	simDir := filepath.Dir(cfg.SimScript)
	netScript := filepath.Join(simDir, "netsim.py")
	attackScript := filepath.Join(simDir, "attacksim.py")
	runner := &sim.SimRunner{
		Cmd:       sim.ExecCommandRunner{},
		Python:    cfg.PythonBin,
		Script:    cfg.SimScript,
		NetScript: netScript,
		Timeout:   cfg.SimTimeout,
	}
	executor := worker.New(runner, nodeID, cfg.MaxConcurrentTasks, logger)

	// POOL_TOKEN, when set, is required on every request but GET /health and
	// sent on every call this node makes to its peers.
	poolToken := os.Getenv("POOL_TOKEN")

	// Whether this node shares its compute with the pool (see package
	// sharing). Saved in SHARING_STATE_FILE so it survives restarts; only a
	// caller with NODE_ADMIN_TOKEN (this machine's gateway) may change it.
	adminToken := os.Getenv("NODE_ADMIN_TOKEN")
	if adminToken != "" && adminToken == poolToken {
		return errors.New("NODE_ADMIN_TOKEN must differ from POOL_TOKEN: every machine in the pool knows the pool token")
	}
	share, err := sharing.Load(os.Getenv("SHARING_STATE_FILE"))
	if err != nil {
		return err
	}
	if enabled, _ := share.Snapshot(); !enabled {
		logger.Info("sharing is off: refusing new work from other machines until it is switched back on")
	}
	remote := dispatch.NewHTTPClient(cfg.RequestTimeout, cfg.HealthTimeout)
	remote.HTTP.Transport = guard.Transport{Token: poolToken}

	// Coordinating side: tasks for this node run in-process, others over HTTP.
	client := dispatch.RoutingClient{
		SelfID: nodeID,
		Local:  dispatch.LocalClient{Exec: executor},
		Remote: remote,
	}
	dispatcher := &dispatch.Dispatcher{
		Client: client,
		Config: dispatch.Config{
			MaxAttempts:    cfg.MaxAttempts,
			BackoffInitial: cfg.BackoffInitial,
			BackoffMax:     cfg.BackoffMax,
		},
		Logger: logger,
	}
	slot := &dispatch.CoordinatorSlot{}
	manager := batch.NewManager(ctx, dispatcher, peerList, nodeID, cfg.Defaults, slot, cfg.PhaseTimeout, logger)
	netsim := &sim.Network{Python: cfg.PythonBin, Script: netScript}
	netManager := netbatch.NewManager(ctx, dispatcher, peerList, nodeID, sim.BatchValidator{Network: netsim}, slot, cfg.PhaseTimeout, logger)
	pdesHost := pdes.NewHost(ctx, (pdes.ProcessFactory{Python: cfg.PythonBin, Script: netScript}).New,
		executor, 60*time.Second)
	defer pdesHost.Close()
	pdesPeers := pdes.NewPeerClient(cfg.RequestTimeout)
	pdesPeers.HTTP.Transport = guard.Transport{Token: poolToken}
	pdesManager := pdes.NewManager(ctx, netsim, pdesHost, peerList, nodeID, client,
		pdesPeers, cfg.PDEStepTimeout, cfg.PhaseTimeout)
	attackOpts := pdes.Options{
		Kind: "attack", RunPrefix: "attack", EndpointPrefix: "/attack", StartPath: "/attackrun",
	}
	attackSim := &sim.Network{Python: cfg.PythonBin, Script: attackScript}
	attackHost := pdes.NewHost(ctx, (pdes.ProcessFactory{Python: cfg.PythonBin, Script: attackScript}).New,
		executor, 60*time.Second)
	defer attackHost.Close()
	attackPeers := pdes.NewPeerClientWithPrefix(cfg.RequestTimeout, attackOpts.EndpointPrefix)
	attackPeers.HTTP.Transport = guard.Transport{Token: poolToken}
	attackManager := pdes.NewManagerWithOptions(ctx, attackSim, attackHost, peerList, nodeID, client,
		attackPeers,
		cfg.PDEStepTimeout, cfg.PhaseTimeout, attackOpts)

	// POST /task can take up to SimTimeout; GET /peers up to HealthTimeout.
	writeTimeout := cfg.SimTimeout + 5*time.Second
	if pdesWriteTimeout := cfg.PDEStepTimeout + 5*time.Second; pdesWriteTimeout > writeTimeout {
		writeTimeout = pdesWriteTimeout
	}
	if w := cfg.HealthTimeout + 10*time.Second; w > writeTimeout {
		writeTimeout = w
	}
	// Live traffic streams run on this node and share its simulation slots.
	streamer := &sim.Streamer{Python: cfg.PythonBin, Script: cfg.SimScript}
	routes := http.NewServeMux()
	usage := resources.NewSampler(nodeID, executor)
	go usage.Run(ctx, 2*time.Second)
	routes.HandleFunc("GET /resources", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(usage.Snapshot())
	})
	streams := executor.Streams()
	routes.Handle("GET /stream", api.StreamHandler(streamer, streams, nodeID, logger))
	routes.Handle("POST /attackstream", api.AttackStreamHandler(attackSim, streams, logger))
	routes.Handle("/", pdes.NewHandlerWithOptions(attackHost, attackManager,
		pdes.NewHandler(pdesHost, pdesManager,
			api.NetworkHandler(netManager, netsim, streams, nodeID, logger,
				api.NewHandler(manager, nodeID, peerList, client, executor, share.Enabled, logger))),
		attackOpts))
	peerURLs := make([]string, len(peerList))
	for i, p := range peerList {
		peerURLs[i] = p.URL
	}
	handler := guard.Handler(guard.Options{
		Token: poolToken,
		// NODE_ALLOWED_HOSTS adds DNS names this node may be reached by,
		// beyond the peer list, localhost, IPs and *.ts.net.
		Hosts: append(guard.HostsFromURLs(peerURLs), guard.SplitList(os.Getenv("NODE_ALLOWED_HOSTS"))...),
	}, sharing.Gate(share, adminToken, routes))
	srv := &http.Server{
		Addr:              cfg.ListenAddr,
		Handler:           handler,
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       10 * time.Second,
		WriteTimeout:      writeTimeout,
		IdleTimeout:       60 * time.Second,
	}

	errCh := make(chan error, 1)
	go func() {
		logger.Info("node listening",
			"addr", cfg.ListenAddr,
			"peers", len(peerList),
			"sim_script", cfg.SimScript,
			"sim_timeout", cfg.SimTimeout.String(),
			"max_concurrent_tasks", cfg.MaxConcurrentTasks,
			"request_timeout", cfg.RequestTimeout.String(),
			"max_attempts", cfg.MaxAttempts,
			"pool_token", poolToken != "",
		)
		errCh <- srv.ListenAndServe()
	}()

	select {
	case err := <-errCh:
		return err
	case <-ctx.Done():
	}

	logger.Info("shutting down")
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := srv.Shutdown(shutdownCtx); err != nil && !errors.Is(err, context.DeadlineExceeded) {
		return err
	}
	return nil
}

func contains(list []peers.Peer, id string) bool {
	for _, p := range list {
		if p.ID == id {
			return true
		}
	}
	return false
}
