package store

import "context"

func (s *Store) ScheduledCollectors(ctx context.Context) (map[string]string, error) {
	rows, err := s.db.QueryContext(ctx, "SELECT userEmail,backend FROM scheduled_collector")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	saved := make(map[string]string)
	for rows.Next() {
		var owner, backend string
		if err := rows.Scan(&owner, &backend); err != nil {
			return nil, err
		}
		saved[owner] = backend
	}
	return saved, rows.Err()
}

func (s *Store) SetScheduledCollector(ctx context.Context, owner, backend string) error {
	_, err := s.db.ExecContext(ctx, "INSERT INTO scheduled_collector(userEmail,backend) VALUES (?,?) ON DUPLICATE KEY UPDATE backend=?", owner, backend, backend)
	return err
}
