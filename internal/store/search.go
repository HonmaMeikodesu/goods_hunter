package store

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"github.com/HonmaMeikodesu/goods_hunter/internal/model"
	"github.com/HonmaMeikodesu/goods_hunter/internal/problem"
)

// AcceptSearch records app discoveries and returns items due for email delivery.
func (s *Store) AcceptSearch(ctx context.Context, w model.Watcher, search model.Condition, items []model.Item, manual bool) ([]model.Item, error) {
	return s.acceptSearch(ctx, w, search, items, manual, false)
}

// AcceptPhoneResults records a single page without completing the scheduled baseline.
func (s *Store) AcceptPhoneResults(ctx context.Context, w model.Watcher, search model.Condition, items []model.Item) error {
	_, err := s.acceptSearch(ctx, w, search, items, false, true)
	return err
}

func (s *Store) acceptSearch(ctx context.Context, w model.Watcher, search model.Condition, items []model.Item, manual, phone bool) ([]model.Item, error) {
	var pending []model.Item
	table := tables[w.Site]
	err := s.transaction(ctx, func(tx *sql.Tx) error {
		current, err := lockWatcher(ctx, tx, w.Site, w.ID)
		if errors.Is(err, problem.TaskNotFound) {
			return nil
		}
		if err != nil {
			return err
		}
		if current.Owner != w.Owner || current.Condition != w.Condition {
			return nil
		}
		if phone {
			active, err := activeMode(ctx, tx, w.Owner)
			if err != nil {
				return err
			}
			if !active {
				return problem.ActiveModeOff
			}
		}
		seen, err := existingIDs(ctx, tx, table, w.ID, items)
		if err != nil {
			return err
		}
		if table.baseline {
			pending, err = acceptBaselineSearch(ctx, tx, current, search, items, seen, !phone)
		} else {
			for _, item := range items {
				if !seen[item.ID] {
					pending = append(pending, item)
				}
			}
		}
		if err != nil || len(pending) == 0 {
			return err
		}
		if !manual && !phone {
			active, err := activeMode(ctx, tx, w.Owner)
			if err != nil || !active {
				return err
			}
		}
		if err := saveActiveProducts(ctx, tx, w, pending); err != nil {
			return err
		}
		if err := resolveSearchItems(ctx, tx, w, pending, false); err != nil {
			return err
		}
		pending = nil
		return nil
	})
	return pending, err
}

func acceptBaselineSearch(ctx context.Context, tx *sql.Tx, w model.Watcher, search model.Condition, items []model.Item, seen map[string]bool, initialize bool) ([]model.Item, error) {
	for _, item := range items {
		if !seen[item.ID] {
			if err := insertItem(ctx, tx, w, item, w.Initialized || search.NotifyExisting); err != nil {
				return nil, err
			}
			continue
		}
		if w.Site == model.Xianyu && item.Image != "" {
			if _, err := tx.ExecContext(ctx, "UPDATE xianyu_goods_record SET thumbnailImageUrl=?"+
				" WHERE hunterInstanceId=? AND id=? AND thumbnailImageUrl=''", item.Image, w.ID, item.ID); err != nil {
				return nil, err
			}
		}
	}
	if initialize && !w.Initialized {
		if _, err := tx.ExecContext(ctx, "UPDATE "+tables[w.Site].watchers+" SET initialized=1 WHERE hunterInstanceId=?", w.ID); err != nil {
			return nil, err
		}
	}
	return readPending(ctx, tx, w)
}

func existingIDs(ctx context.Context, tx *sql.Tx, table siteTables, watcherID string, items []model.Item) (map[string]bool, error) {
	seen := make(map[string]bool, len(items))
	const batchSize = 500
	for start := 0; start < len(items); start += batchSize {
		batch := items[start:min(len(items), start+batchSize)]
		args := make([]any, 1, len(batch)+1)
		args[0] = watcherID
		for _, item := range batch {
			args = append(args, item.ID)
		}
		rows, err := tx.QueryContext(ctx, "SELECT "+table.recordID+" FROM "+table.records+" WHERE "+table.foreignKey+
			"=? AND "+table.recordID+" IN ("+placeholders(len(batch))+")", args...)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var id string
			if err := rows.Scan(&id); err != nil {
				rows.Close()
				return nil, err
			}
			seen[id] = true
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return nil, err
		}
	}
	return seen, nil
}

func insertItem(ctx context.Context, tx *sql.Tx, w model.Watcher, item model.Item, pending bool) error {
	table := tables[w.Site]
	args := []any{w.ID, item.ID, item.Name}
	switch w.Site {
	case model.Yahoo:
		args = append(args, item.Amount, item.BuyNow, item.BidCount)
	case model.YahooFleamarket:
		args = append(args, item.Amount, item.Image, item.URL, item.Status, item.PublishedAt, pending)
	case model.Xianyu:
		args = append(args, item.Amount, item.Image, item.URL, item.PublishedAt, pending)
	case model.Surugaya:
		args = append(args, nullable(item.Price), nullable(item.MarketPrice))
	default:
		args = append(args, nullable(item.Price))
	}
	_, err := tx.ExecContext(ctx, "INSERT INTO "+table.records+" ("+table.foreignKey+","+table.recordFields+
		") VALUES ("+placeholders(len(args))+")", args...)
	return err
}

func nullable(value string) any {
	if value == "" {
		return nil
	}
	return value
}

func readPending(ctx context.Context, tx *sql.Tx, w model.Watcher) ([]model.Item, error) {
	query := "SELECT id,name,priceFen,thumbnailImageUrl,itemUrl,'' FROM xianyu_goods_record"
	if w.Site == model.YahooFleamarket {
		query = "SELECT id,name,price,thumbnailImageUrl,itemUrl,status FROM yahoo_fleamarket_goods_record"
	}
	rows, err := tx.QueryContext(ctx, query+" WHERE hunterInstanceId=? AND notificationPending=1 ORDER BY createdAt,id", w.ID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var pending []model.Item
	for rows.Next() {
		var item model.Item
		if err := rows.Scan(&item.ID, &item.Name, &item.Amount, &item.Image, &item.URL, &item.Status); err != nil {
			return nil, err
		}
		pending = append(pending, item)
	}
	return pending, rows.Err()
}

// AcknowledgeDelivery is called only after SMTP accepts the notification.
func (s *Store) AcknowledgeDelivery(ctx context.Context, w model.Watcher, items []model.Item) error {
	if len(items) == 0 {
		return nil
	}
	return s.transaction(ctx, func(tx *sql.Tx) error {
		return resolveSearchItems(ctx, tx, w, items, true)
	})
}

func resolveSearchItems(ctx context.Context, tx *sql.Tx, w model.Watcher, items []model.Item, emailed bool) error {
	table := tables[w.Site]
	if !table.baseline {
		for _, item := range items {
			if err := insertItem(ctx, tx, w, item, false); err != nil {
				return err
			}
		}
		return nil
	}
	fields := "notificationPending=0"
	if emailed {
		fields += ", notifiedAt=CURRENT_TIMESTAMP"
	}
	const batchSize = 500
	for start := 0; start < len(items); start += batchSize {
		batch := items[start:min(len(items), start+batchSize)]
		args := make([]any, 1, len(batch)+1)
		args[0] = w.ID
		for _, item := range batch {
			args = append(args, item.ID)
		}
		if _, err := tx.ExecContext(ctx, "UPDATE "+table.records+" SET "+fields+
			" WHERE hunterInstanceId=? AND id IN ("+placeholders(len(batch))+")", args...); err != nil {
			return err
		}
	}
	return nil
}

type ScanCount struct {
	Total     int
	Succeeded int
}

func (c ScanCount) SuccessRate() *float64 {
	if c.Total == 0 {
		return nil
	}
	rate := float64(c.Succeeded) * 100 / float64(c.Total)
	return &rate
}

type SiteScanCounts struct {
	Overall ScanCount
	Tasks   map[string]ScanCount
}

func (s *Store) RecordScan(ctx context.Context, watcher model.Watcher, outcome string, completedAt time.Time) error {
	_, err := s.db.ExecContext(ctx, "INSERT INTO search_scan_record(site,watcherId,outcome,completedAt) VALUES (?,?,?,?)",
		watcher.Site, watcher.ID, outcome, completedAt.Truncate(time.Millisecond))
	return err
}

func (s *Store) ScanCounts(ctx context.Context, start, end time.Time) (map[model.Site]SiteScanCounts, error) {
	rows, err := s.db.QueryContext(ctx, "SELECT site,watcherId,COUNT(*),COUNT(CASE WHEN outcome='VALID' THEN 1 END)"+
		" FROM search_scan_record WHERE completedAt>=? AND completedAt<? GROUP BY site,watcherId", start, end)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	counts := make(map[model.Site]SiteScanCounts)
	for rows.Next() {
		var site model.Site
		var watcherID sql.NullString
		var count ScanCount
		if err := rows.Scan(&site, &watcherID, &count.Total, &count.Succeeded); err != nil {
			return nil, err
		}
		group := counts[site]
		group.Overall.Total += count.Total
		group.Overall.Succeeded += count.Succeeded
		if watcherID.Valid {
			if group.Tasks == nil {
				group.Tasks = make(map[string]ScanCount)
			}
			group.Tasks[watcherID.String] = count
		}
		counts[site] = group
	}
	return counts, rows.Err()
}
