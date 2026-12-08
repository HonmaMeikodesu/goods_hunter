package hunter

import (
	"context"
	"time"

	"github.com/HonmaMeikodesu/goods_hunter/internal/store"
)

func (s *Service) signalDiscoveries(owner string) {
	s.discoveryMu.Lock()
	defer s.discoveryMu.Unlock()
	if changed := s.discoverySignals[owner]; changed != nil {
		delete(s.discoverySignals, owner)
		close(changed)
	}
}

func (s *Service) discoverySignal(owner string) <-chan struct{} {
	s.discoveryMu.Lock()
	defer s.discoveryMu.Unlock()
	if s.discoverySignals[owner] == nil {
		s.discoverySignals[owner] = make(chan struct{})
	}
	return s.discoverySignals[owner]
}

// WaitForDiscoveries waits using an in-process signal and always reads updates from MySQL.
func (s *Service) WaitForDiscoveries(ctx context.Context, owner string, after *uint64) (store.DiscoveryUpdate, error) {
	if after == nil {
		return s.db.DiscoveryUpdate(ctx, owner, nil)
	}
	// Subscribe before reading so a commit between the query and the wait also wakes us.
	changed := s.discoverySignal(owner)
	update, err := s.db.DiscoveryUpdate(ctx, owner, after)
	if err != nil || update.Cursor != *after {
		return update, err
	}
	timer := time.NewTimer(20 * time.Second)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return store.DiscoveryUpdate{}, ctx.Err()
	case <-changed:
		return s.db.DiscoveryUpdate(ctx, owner, after)
	case <-timer.C:
		return update, nil
	}
}
