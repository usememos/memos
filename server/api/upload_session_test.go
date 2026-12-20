package api

import (
	"os"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestUploadSessionsEvictCompletedSessionsAtCapacity(t *testing.T) {
	dir := t.TempDir()
	var sessions uploadSessions[int]
	t.Cleanup(sessions.close)

	// Completed uploads keep answering retries for their TTL, but they must not
	// stop new uploads once the map reaches its session cap.
	base := time.Now().Add(uploadTTL)
	completedIDs := make([]string, 0, uploadMaxSessions)
	for i := range uploadMaxSessions {
		id, session, err := sessions.create(dir, "completed-", 1, 0, i)
		require.NoError(t, err)
		session.complete = true
		session.expireTime = base.Add(time.Duration(i) * time.Second)
		require.NoError(t, os.Remove(session.path))
		completedIDs = append(completedIDs, id)
	}

	id, _, err := sessions.create(dir, "new-", 2, 0, -1)
	require.NoError(t, err, "completed uploads must not block a new session")

	sessions.mu.Lock()
	require.Len(t, sessions.entries, uploadMaxSessions)
	_, evicted := sessions.entries[completedIDs[0]]
	_, retained := sessions.entries[completedIDs[len(completedIDs)-1]]
	_, present := sessions.entries[id]
	sessions.mu.Unlock()
	require.False(t, evicted, "the oldest completed session should make room")
	require.True(t, retained)
	require.True(t, present)
}
