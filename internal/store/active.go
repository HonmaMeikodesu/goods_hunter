package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"

	"github.com/go-sql-driver/mysql"

	"github.com/HonmaMeikodesu/goods_hunter/internal/model"
)

type ActiveProduct struct {
	ID      uint64
	Site    model.Site
	Item    model.Item
	FoundAt time.Time
}

func (s *Store) ActiveMode(ctx context.Context, owner string) (bool, error) {
	return activeMode(ctx, s.db, owner)
}

func activeMode(ctx context.Context, db interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}, owner string) (bool, error) {
	var active bool
	err := db.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM active_search_mode WHERE userEmail=?)", owner).Scan(&active)
	return active, err
}

func (s *Store) SetActiveMode(ctx context.Context, owner string, active bool) error {
	query := "DELETE FROM active_search_mode WHERE userEmail=?"
	if active {
		query = "INSERT INTO active_search_mode (userEmail) VALUES (?) ON DUPLICATE KEY UPDATE userEmail=userEmail"
	}
	_, err := s.db.ExecContext(ctx, query, owner)
	return err
}

func saveActiveProducts(ctx context.Context, tx *sql.Tx, owner string, site model.Site, items []model.Item, notify bool) (int, error) {
	// An account's discovery IDs must be visible in order of commit for reconnecting clients.
	var account string
	if err := tx.QueryRowContext(ctx, "SELECT email FROM `user` WHERE email=? FOR UPDATE", owner).Scan(&account); err != nil {
		return 0, err
	}
	count := 0
	for _, item := range items {
		payload, err := json.Marshal(struct {
			model.Item
			Notify bool `json:"notify,omitempty"`
		}{item, notify})
		if err != nil {
			return 0, err
		}
		_, err = tx.ExecContext(ctx, "INSERT INTO active_search_product (userEmail,site,itemId,item) VALUES (?,?,?,?)",
			owner, site, item.ID, payload)
		var conflict *mysql.MySQLError
		switch {
		case err == nil:
			count++
		case errors.As(err, &conflict) && conflict.Number == 1062:
		default:
			return 0, err
		}
	}
	return count, nil
}

// AcceptSnapshotUpdate saves the App discovery and advances the watcher together.
func (s *Store) AcceptSnapshotUpdate(ctx context.Context, w model.Watcher, next model.Snapshot, site model.Site, item model.Item, removeWatcher bool) error {
	return s.transaction(ctx, func(tx *sql.Tx) error {
		if removeWatcher {
			if err := deleteWatcher(ctx, tx, w.Site, w.ID, w.Owner); err != nil {
				return err
			}
		} else {
			snapshot, err := json.Marshal(next)
			if err != nil {
				return err
			}
			if err := saveSnapshot(ctx, tx, w, string(snapshot)); err != nil {
				return err
			}
		}
		_, err := saveActiveProducts(ctx, tx, w.Owner, site, []model.Item{item}, true)
		return err
	})
}

type DiscoveryUpdate struct {
	Cursor         uint64                 `json:"cursor,string"`
	Alerts         int                    `json:"alerts"`
	TrackingChange *TrackingChangePreview `json:"trackingChange,omitempty"`
}

type TrackingChangePreview struct {
	Site               model.Site               `json:"site"`
	Name               string                   `json:"name"`
	Price              string                   `json:"price,omitempty"`
	AvailabilityChange model.AvailabilityChange `json:"availabilityChange,omitempty"`
}

func (s *Store) DiscoveryUpdate(ctx context.Context, owner string, after *uint64) (DiscoveryUpdate, error) {
	var update DiscoveryUpdate
	if after == nil {
		err := s.db.QueryRowContext(ctx, "SELECT COALESCE(MAX(id),0) FROM active_search_product WHERE userEmail=?", owner).Scan(&update.Cursor)
		return update, err
	}
	const notify = "viewed=0 AND JSON_UNQUOTE(JSON_EXTRACT(item,'$.notify'))='true'"
	const availability = "JSON_UNQUOTE(JSON_EXTRACT(item,'$.AvailabilityChange')) IN ('restocked','sold_out')"
	const price = "JSON_UNQUOTE(JSON_EXTRACT(item,'$.PriceChange'))='true'"
	var trackedID uint64
	err := s.db.QueryRowContext(ctx, "SELECT COALESCE(MAX(id),0),"+
		" COUNT(CASE WHEN "+notify+" THEN 1 END),"+
		" COALESCE(MAX(CASE WHEN "+notify+" AND "+availability+" THEN id END),"+
		" MAX(CASE WHEN "+notify+" AND "+price+" THEN id END),0)"+
		" FROM active_search_product WHERE userEmail=? AND id>?", owner, *after).Scan(&update.Cursor, &update.Alerts, &trackedID)
	if update.Cursor == 0 {
		update.Cursor = *after
	}
	if err != nil || trackedID == 0 {
		return update, err
	}
	var site model.Site
	var tracked []byte
	err = s.db.QueryRowContext(ctx, "SELECT site,item FROM active_search_product WHERE id=? AND userEmail=? AND viewed=0",
		trackedID, owner).Scan(&site, &tracked)
	if errors.Is(err, sql.ErrNoRows) {
		return update, nil
	}
	if err != nil {
		return update, err
	}
	var item model.Item
	if json.Unmarshal(tracked, &item) == nil {
		update.TrackingChange = &TrackingChangePreview{Site: site, Name: item.Name, Price: item.Price, AvailabilityChange: item.AvailabilityChange}
	}
	return update, nil
}

func (s *Store) ActiveProducts(ctx context.Context, owner string) ([]ActiveProduct, error) {
	rows, err := s.db.QueryContext(ctx, "SELECT id,site,item,foundAt FROM active_search_product"+
		" WHERE userEmail=? AND viewed=0 ORDER BY foundAt DESC,id DESC", owner)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	products := make([]ActiveProduct, 0)
	for rows.Next() {
		var product ActiveProduct
		var payload []byte
		if err := rows.Scan(&product.ID, &product.Site, &payload, &product.FoundAt); err != nil {
			return nil, err
		}
		if err := json.Unmarshal(payload, &product.Item); err != nil {
			return nil, err
		}
		products = append(products, product)
	}
	return products, rows.Err()
}

func (s *Store) MarkActiveProductsViewed(ctx context.Context, owner string, ids []uint64) error {
	return s.transaction(ctx, func(tx *sql.Tx) error {
		const batchSize = 500
		for start := 0; start < len(ids); start += batchSize {
			batch := ids[start:min(len(ids), start+batchSize)]
			args := make([]any, 1, len(batch)+1)
			args[0] = owner
			for _, id := range batch {
				args = append(args, id)
			}
			if _, err := tx.ExecContext(ctx, "UPDATE active_search_product SET viewed=1"+
				" WHERE userEmail=? AND id IN ("+placeholders(len(batch))+")", args...); err != nil {
				return err
			}
		}
		return nil
	})
}
