package store

import (
	"context"
	"database/sql"
	"time"

	"github.com/HonmaMeikodesu/goods_hunter/internal/model"
)

func rememberPhoneSearch(ctx context.Context, tx *sql.Tx, w model.Watcher) error {
	_, err := tx.ExecContext(ctx, "INSERT INTO last_phone_search(userEmail,site,watcherId,completedAt)"+
		" VALUES (?,?,?,CURRENT_TIMESTAMP(3)) ON DUPLICATE KEY UPDATE completedAt=GREATEST(completedAt,CURRENT_TIMESTAMP(3))",
		w.Owner, w.Site, w.ID)
	return err
}

func (s *Store) LastPhoneSearches(ctx context.Context, owner string) (map[model.Site]map[string]time.Time, error) {
	rows, err := s.db.QueryContext(ctx, "SELECT site,watcherId,completedAt FROM last_phone_search WHERE userEmail=?", owner)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	last := make(map[model.Site]map[string]time.Time)
	for rows.Next() {
		var site model.Site
		var id string
		var completedAt time.Time
		if err := rows.Scan(&site, &id, &completedAt); err != nil {
			return nil, err
		}
		if last[site] == nil {
			last[site] = make(map[string]time.Time)
		}
		last[site][id] = completedAt
	}
	return last, rows.Err()
}
